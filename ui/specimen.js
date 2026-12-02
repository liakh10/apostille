// The specimen: the sample receipt the home stamp shows (stamped SPECIMEN) until the first real receipt exists.
// Values are illustrative and say so on the stamp; nothing here is presented as a real call or a real count.
export const SPECIMEN = {
  id: 'specimen',
  status: 'witnessed',
  registered_grade: 'A',
  provider: 'anthropic',
  receipt: {
    version: 1, provider_id: 1, endpoint_id: 1,
    model_requested: 'claude-haiku-5-5', model_reported: 'claude-haiku-5-5',
    request_commit: '9f2c41ab77e0c3d15a092f44b7c2e81d0b6e3a1f9c7d2e4b8a6f0c1d3e5b7a90',
    response_commit: 'e81d5a092f44b7c29f2c41ab77e0c3d191aa0b6e3a1f9c7d2e4b8a6f0c1d3e5b',
    provider_request_id_hash: '0b6e3a1f9c7d2e4b8a6f0c1d3e5b7a909f2c41ab77e0c3d15a092f44b7c2e81d',
    after_slot: '1000', batch_seq: '1', leaf_index: 0, usage_in: 18, usage_out: 2, flags: 10,
  },
  batch: { seq: '1', slot: '1150', size: 1, cosigns: 3, quorum: 3 },
  measurement: { platform: 'TDX', digest: '4c1e00000000000000000000000000000000000000000000000000000000a07f', build: '0.1.0' },
};
