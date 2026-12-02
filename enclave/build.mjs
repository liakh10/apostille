#!/usr/bin/env node
// Reproducible notary image (SPEC §6, CONTRACT §5). Builds, without Docker and byte for byte the same on any machine:
//   1. the app layer: an uncompressed POSIX tar of gateway/{package.json, bin, src} (sorted entries, uid/gid 0, fixed modes, mtime =
//      SOURCE_DATE_EPOCH). Uncompressed on purpose: gzip output depends on the zlib build and CPU features, a tar does not.
//   2. the OCI image: the pinned base (node 20.20.2 bookworm-slim, linux/amd64, by digest, its manifest and config committed in
//      enclave/base/ and checked against their digests) plus the app layer; config and manifest serialised deterministically.
//   3. the dstack app: docker-compose.yml pinning the image by digest, app-compose.json, compose_hash = sha256(app-compose.json).
//   4. the measurement the program registers: sha256("APOSTILLE-MEASURE-1" || u8 platform(1 = TDX) || MRTD || RTMR0 || RTMR1 || RTMR2
//      || compose_hash), with MRTD/RTMR0-2 of the dstack OS image in enclave/dstack-os.json.
// Output: enclave/out/ (OCI layout + compose files + build.json). `node enclave/build.mjs --check` rebuilds into a temp dir and fails
// unless every digest equals enclave/build.lock.json (CI runs that; build.sh builds twice and compares).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..');
const NODE_PIN = '20.20.2';
export const IMAGE_REPO = process.env.APOSTILLE_IMAGE_REPO || 'ghcr.io/liakh10/apostille-notary';
// One fixed epoch for the image (a constant, not the commit time, so a rebuild never depends on git metadata). Bump with a release.
export const SOURCE_DATE_EPOCH = Number(process.env.SOURCE_DATE_EPOCH || 1764633600); // 2025-12-02T00:00:00Z
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const canonical = v => JSON.stringify(sortKeys(v)); // deterministic JSON (keys sorted, no whitespace)
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}

// ---- tar (ustar) --------------------------------------------------------------------------------------------------------------
function tarHeader(name, { size = 0, mode, type }) {
  const h = Buffer.alloc(512);
  if (Buffer.byteLength(name) > 100) throw Error('tar: name too long ' + name);
  h.write(name, 0, 100, 'utf8');
  const oct = (v, len) => v.toString(8).padStart(len - 1, '0') + '\0';
  h.write(oct(mode, 8), 100); h.write(oct(0, 8), 108); h.write(oct(0, 8), 116);
  h.write(oct(size, 12), 124); h.write(oct(SOURCE_DATE_EPOCH, 12), 136);
  h.write('        ', 148); h.write(type, 156);
  h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
export function appFiles() {
  const g = path.join(REPO, 'gateway');
  const files = ['package.json', 'bin/gateway.mjs', ...fs.readdirSync(path.join(g, 'src')).filter(f => f.endsWith('.mjs')).map(f => 'src/' + f)];
  return files.sort().map(f => ({ name: 'app/gateway/' + f, data: fs.readFileSync(path.join(g, f)), mode: f.startsWith('bin/') ? 0o755 : 0o644 }));
}
export function buildTar(files) {
  const dirs = new Set();
  for (const f of files) { const parts = f.name.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/') + '/'); }
  const entries = [...[...dirs].map(d => ({ name: d, dir: true })), ...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const out = [];
  for (const e of entries) {
    if (e.dir) { out.push(tarHeader(e.name, { mode: 0o755, type: '5' })); continue; }
    out.push(tarHeader(e.name, { size: e.data.length, mode: e.mode, type: '0' }), e.data);
    const pad = (512 - (e.data.length % 512)) % 512;
    if (pad) out.push(Buffer.alloc(pad));
  }
  out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}

// ---- image ---------------------------------------------------------------------------------------------------------------------
export function loadBase() {
  const man = fs.readFileSync(path.join(here, 'base/manifest.amd64.json'));
  const cfg = fs.readFileSync(path.join(here, 'base/config.amd64.json'));
  const lock = JSON.parse(fs.readFileSync(path.join(here, 'base/base.lock.json'), 'utf8'));
  if ('sha256:' + sha256(man) !== lock.manifest_digest) throw Error('base manifest does not match its pinned digest');
  if ('sha256:' + sha256(cfg) !== lock.config_digest) throw Error('base config does not match its pinned digest');
  return { lock, manifest: JSON.parse(man), config: JSON.parse(cfg) };
}

export function build() {
  if (process.versions.node !== NODE_PIN) console.error(`note: built with node ${process.versions.node}; the image runs node ${NODE_PIN} (the tar does not depend on it)`);
  const base = loadBase();
  const files = appFiles();
  const layer = buildTar(files);
  const layerDigest = 'sha256:' + sha256(layer);
  const created = new Date(SOURCE_DATE_EPOCH * 1000).toISOString();
  const bc = base.config;
  const config = {
    architecture: 'amd64', os: 'linux', created,
    config: {
      Env: [...bc.config.Env, 'NODE_ENV=production', 'APOSTILLE_GRADE=A'],
      Entrypoint: ['node', '--disallow-code-generation-from-strings', '/app/gateway/bin/gateway.mjs'],
      WorkingDir: '/app/gateway', User: 'node', ExposedPorts: { '5891/tcp': {} },
      Labels: { 'org.opencontainers.image.title': 'apostille-notary', 'org.opencontainers.image.source': 'https://github.com/liakh10/apostille' },
    },
    rootfs: { type: 'layers', diff_ids: [...bc.rootfs.diff_ids, layerDigest] },
    history: [...(bc.history || []), { created, created_by: 'apostille enclave/build.mjs: app layer gateway/{package.json,bin,src}', comment: 'reproducible' }],
  };
  const configBytes = Buffer.from(canonical(config));
  const configDigest = 'sha256:' + sha256(configBytes);
  const manifest = {
    schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json',
    config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: configDigest, size: configBytes.length },
    layers: [...base.manifest.layers.map(l => ({ mediaType: l.mediaType, digest: l.digest, size: l.size })), { mediaType: 'application/vnd.oci.image.layer.v1.tar', digest: layerDigest, size: layer.length }],
  };
  const manifestBytes = Buffer.from(canonical(manifest));
  const imageDigest = 'sha256:' + sha256(manifestBytes);
  const imageRef = `${IMAGE_REPO}@${imageDigest}`;

  // ---- dstack app (TDX CVM) ------------------------------------------------------------------------------------------------------
  const pinned = JSON.parse(fs.readFileSync(path.join(here, 'notary.env.json'), 'utf8'));
  const compose = [
    'services:',
    '  notary:',
    `    image: ${imageRef}`,
    '    restart: always',
    '    ports:',
    '      - "5891:5891"',
    '    volumes:',
    '      - /var/run/dstack.sock:/var/run/dstack.sock',
    '      - notary-data:/data',
    '    environment:',
    ...Object.keys(pinned).sort().map(k => `      ${k}: "${pinned[k]}"`),
    '      APOSTILLE_RPCS: ${APOSTILLE_RPCS}',
    'volumes:',
    '  notary-data: {}',
    '',
  ].join('\n');
  const appCompose = {
    manifest_version: 2, name: 'apostille-notary', runner: 'docker-compose', docker_compose_file: compose,
    kms_enabled: true, gateway_enabled: true, public_logs: true, public_sysinfo: true, public_tcbinfo: true,
    local_key_provider_enabled: false, no_instance_id: false, secure_time: true, allowed_envs: ['APOSTILLE_RPCS'],
  };
  const appComposeBytes = Buffer.from(canonical(appCompose));
  const composeHash = sha256(appComposeBytes);

  const os_ = JSON.parse(fs.readFileSync(path.join(here, 'dstack-os.json'), 'utf8'));
  const hx = (h, n) => { const b = Buffer.from(h, 'hex'); if (b.length !== n) throw Error('dstack-os.json: want ' + n + ' bytes'); return b; };
  const measurement = sha256(Buffer.concat([Buffer.from('APOSTILLE-MEASURE-1'), Buffer.from([1]), hx(os_.mrtd, 48), hx(os_.rtmr0, 48), hx(os_.rtmr1, 48), hx(os_.rtmr2, 48), Buffer.from(composeHash, 'hex')]));

  return {
    files: files.map(f => ({ path: f.name, sha256: sha256(f.data), mode: f.mode.toString(8) })),
    layer, layerDigest, configBytes, configDigest, manifestBytes, imageDigest, imageRef, compose, appComposeBytes, composeHash,
    measurement, dstackOs: { version: os_.version, verified: !!os_.verified }, base: base.lock,
  };
}

export function write(b, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  const blobs = path.join(outDir, 'oci/blobs/sha256');
  fs.mkdirSync(blobs, { recursive: true });
  for (const [d, bytes] of [[b.layerDigest, b.layer], [b.configDigest, b.configBytes], [b.imageDigest, b.manifestBytes]]) fs.writeFileSync(path.join(blobs, d.slice(7)), bytes);
  fs.writeFileSync(path.join(outDir, 'oci/oci-layout'), canonical({ imageLayoutVersion: '1.0.0' }));
  fs.writeFileSync(path.join(outDir, 'oci/index.json'), canonical({ schemaVersion: 2, manifests: [{ mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: b.imageDigest, size: b.manifestBytes.length, annotations: { 'org.opencontainers.image.ref.name': 'apostille-notary' } }] }));
  fs.writeFileSync(path.join(outDir, 'docker-compose.yml'), b.compose);
  fs.writeFileSync(path.join(outDir, 'app-compose.json'), b.appComposeBytes);
  const summary = summaryOf(b);
  fs.writeFileSync(path.join(outDir, 'build.json'), JSON.stringify(summary, null, 1) + '\n');
  return summary;
}
export const summaryOf = b => ({
  image: b.imageRef, image_digest: b.imageDigest, config_digest: b.configDigest, app_layer_digest: b.layerDigest, app_layer_bytes: b.layer.length,
  compose_hash: b.composeHash, measurement: b.measurement, measurement_platform: 'tdx',
  measurement_provisional: !b.dstackOs.verified, dstack_os: b.dstackOs.version, base: b.base.ref, base_manifest: b.base.manifest_digest,
  source_date_epoch: SOURCE_DATE_EPOCH, files: b.files,
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const outDir = process.argv.includes('--out') ? path.resolve(process.argv[process.argv.indexOf('--out') + 1]) : check ? fs.mkdtempSync(path.join(os.tmpdir(), 'apostille-enclave-')) : path.join(here, 'out');
  const s = write(build(), outDir);
  const lockFile = path.join(here, 'build.lock.json');
  const keys = ['image_digest', 'config_digest', 'app_layer_digest', 'compose_hash', 'measurement'];
  if (check) {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    const bad = keys.filter(k => lock[k] !== s[k]);
    fs.rmSync(outDir, { recursive: true, force: true });
    if (bad.length) { console.error('enclave: rebuild differs from build.lock.json in ' + bad.join(', ')); process.exit(1); }
    console.log('enclave: rebuild matches build.lock.json: ' + s.image_digest);
  } else {
    if (process.argv.includes('--lock')) fs.writeFileSync(lockFile, JSON.stringify(Object.fromEntries([['image', s.image], ...keys.map(k => [k, s[k]]), ['measurement_provisional', s.measurement_provisional]]), null, 1) + '\n');
    console.log(JSON.stringify(Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'files')), null, 1));
  }
}
