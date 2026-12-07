#!/usr/bin/env node
// Download and verify the optional embedding model ahead of time (for example on a host with internet
// access, then copy NOTESPRIG_MODELS_DIR to an air-gapped server). Usage:
//   node server/models-fetch.mjs            (inside Docker: docker compose run --rm notesprig node server/models-fetch.mjs)
import path from 'node:path';
import { DEFAULT_MODEL, downloadModel, modelInfo, modelsDirectory, verifyModel } from './suggestions/models.mjs';

const vault = process.env.NOTESPRIG_VAULT || path.resolve('data/vault');
const directory = modelsDirectory(vault, process.env.NOTESPRIG_VAULTS_DIR || path.join(path.dirname(path.resolve(vault)), 'vaults'));
const model = modelInfo(process.argv[2] || DEFAULT_MODEL);
const problem = await verifyModel(directory, model);
if (!problem) { console.log(`${model.label} is already present and verified in ${directory}.`); process.exit(0); }
console.log(`Downloading ${model.label} (${model.repository} @ ${model.revision.slice(0, 12)}) into ${directory}…`);
let last = 0;
await downloadModel(directory, model, { onProgress: (received, total) => { const percent = Math.floor((received / total) * 100); if (percent >= last + 10) { last = percent; console.log(`${percent}%`); } } });
console.log(await verifyModel(directory, model) ?? 'Verified. The model is ready.');
