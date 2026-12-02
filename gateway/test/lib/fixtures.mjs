// Provider-shaped answers for the mock upstream and the canonicalisation vectors. Shapes follow each provider's public API docs
// (Anthropic Messages, OpenAI Chat Completions and Responses, Google generateContent, xAI and OpenRouter chat); real captures from
// the live Anthropic run sit next to them in test/vectors/live-*.json.

const sse = events => events.map(([ev, data]) => (ev ? `event: ${ev}\n` : '') + `data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('');

export const anthropic = {
  message: {
    id: 'msg_01TestApostille', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
    content: [{ type: 'text', text: 'Sealed: hello there.' }, { type: 'tool_use', id: 'toolu_01', name: 'stamp', input: { n: 1, note: 'ink' } }],
    stop_reason: 'tool_use', stop_sequence: null,
    usage: { input_tokens: 21, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 17 },
  },
  stream() {
    return sse([
      ['message_start', { type: 'message_start', message: { id: 'msg_01TestApostille', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 21, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['ping', { type: 'ping' }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sealed: ' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello there.' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01', name: 'stamp', input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"n": 1, "no' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'te": "ink"}' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 1 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 17 } }],
      ['message_stop', { type: 'message_stop' }],
    ]);
  },
  thinkingStream() {
    return sse([
      ['message_start', { type: 'message_start', message: { id: 'msg_02', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'EqQBCkYIBxgCKkA' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '', citations: [] } }],
      ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'citations_delta', citation: { type: 'char_location', cited_text: 'ink', document_index: 0, document_title: null, start_char_index: 0, end_char_index: 3 } } }],
      ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Ink dries.' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 1 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } }],
      ['message_stop', { type: 'message_stop' }],
    ]);
  },
  errorStream() {
    return sse([
      ['message_start', { type: 'message_start', message: { id: 'msg_03', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
      ['error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }],
    ]);
  },
};

const chatChunk = (o, extra = {}) => ({ id: 'chatcmpl-T1', object: 'chat.completion.chunk', created: 1764633600, model: 'gpt-test-mini', system_fingerprint: 'fp_1', ...extra, ...o });
export const chat = {
  completion: {
    id: 'chatcmpl-T1', object: 'chat.completion', created: 1764633600, model: 'gpt-test-mini', system_fingerprint: 'fp_1',
    choices: [{ index: 0, message: { role: 'assistant', content: 'Sealed hello.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'stamp', arguments: '{"n":1}' } }] }, finish_reason: 'tool_calls', logprobs: null }],
    usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
  },
  stream(extra = {}) {
    return sse([
      [null, chatChunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null, logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [{ index: 0, delta: { content: 'Sealed ' }, finish_reason: null, logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [{ index: 0, delta: { content: 'hello.' }, finish_reason: null, logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'stamp', arguments: '' } }] }, finish_reason: null, logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"n":' } }] }, finish_reason: null, logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, finish_reason: null, logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls', logprobs: null }] }, extra)],
      [null, chatChunk({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 } }, extra)],
      [null, '[DONE]'],
    ]);
  },
};

export const responses = {
  response: {
    id: 'resp_T1', object: 'response', created_at: 1764633600, status: 'completed', model: 'gpt-test-mini',
    output: [{ type: 'message', id: 'msg_T1', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'Sealed hello.', annotations: [] }] }],
    usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
  },
  stream() {
    const r = responses.response;
    const inProgress = { ...r, status: 'in_progress', output: [], usage: null };
    return sse([
      ['response.created', { type: 'response.created', sequence_number: 0, response: inProgress }],
      ['response.in_progress', { type: 'response.in_progress', sequence_number: 1, response: inProgress }],
      ['response.output_text.delta', { type: 'response.output_text.delta', sequence_number: 2, item_id: 'msg_T1', output_index: 0, content_index: 0, delta: 'Sealed ' }],
      ['response.output_text.delta', { type: 'response.output_text.delta', sequence_number: 3, item_id: 'msg_T1', output_index: 0, content_index: 0, delta: 'hello.' }],
      ['response.completed', { type: 'response.completed', sequence_number: 4, response: r }],
    ]);
  },
};

export const google = {
  response: {
    candidates: [{ content: { role: 'model', parts: [{ text: 'Sealed hello.' }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 },
    modelVersion: 'gemini-test-flash', responseId: 'gR1',
  },
  chunks() {
    return [
      { candidates: [{ content: { role: 'model', parts: [{ text: 'Sealed ' }] }, index: 0 }], usageMetadata: { promptTokenCount: 8, totalTokenCount: 8 }, modelVersion: 'gemini-test-flash', responseId: 'gR1' },
      { candidates: [{ content: { role: 'model', parts: [{ text: 'hello.' }] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 }, modelVersion: 'gemini-test-flash', responseId: 'gR1' },
    ];
  },
  stream() { return sse(google.chunks().map(c => [null, c])); },
};

export const sseText = sse;
