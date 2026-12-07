// Embedding worker process. Runs apart from the API so its memory can be measured and fully released
// by ending the process. Messages: { type: 'load', modelDir, onnx, maxTokens } and { type: 'embed', id, texts }.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

let session = null, tokenizer = null, maxTokens = 512, inputNames = [];

async function load({ modelDir, onnx, maxTokens: limit }) {
  const ort = (await import('onnxruntime-node')).default;
  const { Tokenizer } = await import('@huggingface/tokenizers');
  const [json, config] = await Promise.all(['tokenizer.json', 'tokenizer_config.json'].map(async (name) => JSON.parse(await readFile(path.join(modelDir, name), 'utf8'))));
  tokenizer = new Tokenizer(json, config);
  session = await ort.InferenceSession.create(path.join(modelDir, onnx), { intraOpNumThreads: 1, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false, graphOptimizationLevel: 'all', executionProviders: ['cpu'] });
  inputNames = session.inputNames; maxTokens = limit || 512;
  return { inputNames };
}

async function embed(text) {
  const ort = (await import('onnxruntime-node')).default;
  const encoded = tokenizer.encode(text);
  let ids = encoded.ids, mask = encoded.attention_mask;
  if (ids.length > maxTokens) { ids = [...ids.slice(0, maxTokens - 1), ids.at(-1)]; mask = mask.slice(0, maxTokens); }
  const shape = [1, ids.length];
  const feeds = {};
  for (const name of inputNames) {
    if (name === 'input_ids') feeds[name] = new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), shape);
    else if (name === 'attention_mask') feeds[name] = new ort.Tensor('int64', BigInt64Array.from(mask, BigInt), shape);
    else if (name === 'token_type_ids') feeds[name] = new ort.Tensor('int64', new BigInt64Array(ids.length), shape);
  }
  const output = await session.run(feeds);
  const hidden = output.last_hidden_state || output[session.outputNames[0]];
  const [, length, size] = hidden.dims;
  const vector = new Float32Array(size);
  let count = 0;
  for (let token = 0; token < length; token++) { if (!mask[token]) continue; count++; for (let unit = 0; unit < size; unit++) vector[unit] += hidden.data[token * size + unit]; }
  let norm = 0; for (let unit = 0; unit < size; unit++) { vector[unit] /= Math.max(1, count); norm += vector[unit] ** 2; }
  norm = Math.sqrt(norm) || 1;
  return Array.from(vector, (value) => value / norm);
}

process.on('message', async (message) => {
  try {
    if (message.type === 'load') process.send({ type: 'loaded', ...(await load(message)) });
    else if (message.type === 'embed') { const vectors = []; for (const text of message.texts) vectors.push(await embed(text)); process.send({ type: 'vectors', id: message.id, vectors }); }
  } catch (error) { process.send({ type: 'error', id: message.id, message: error.message }); }
});
process.on('disconnect', () => process.exit(0));
