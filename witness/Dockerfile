# The Apostille witness image. Build from the repo root (the witness reuses log/ and indexer/ code and the program IDL):
#   docker build -f witness/Dockerfile -t apostille-witness .
# Run (the key file is yours; it pays the Witness bond, rent and fees; it is mounted read-only and never printed):
#   docker run -d --name apostille-witness --restart unless-stopped \
#     -v $HOME/.config/apostille/witness.json:/keys/witness.json:ro -v apostille-witness:/data \
#     apostille-witness --rpc https://<your rpc> --log-store https://<log mirror>/log/raw --key /keys/witness.json --owner <payout pubkey>
FROM node:20.18.1-bookworm-slim
ENV NODE_ENV=production APOSTILLE_WITNESS_STATE=/data/state.json
WORKDIR /app
COPY log/package.json log/package-lock.json log/
COPY witness/package.json witness/package-lock.json witness/
RUN cd log && npm ci --omit=dev --ignore-scripts && cd ../witness && npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY log/lib log/lib
COPY indexer/lib indexer/lib
COPY witness/lib witness/lib
COPY witness/bin witness/bin
COPY witness/roots witness/roots
COPY program/idl/apostille.json program/idl/apostille.json
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
ENTRYPOINT ["node", "witness/bin/witness.mjs"]
