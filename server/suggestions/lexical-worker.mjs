// Full rebuilds run here so the API's event loop never blocks on vault-wide scoring.
import { parentPort, workerData } from 'node:worker_threads';
import { buildIndexData } from './build.mjs';
parentPort.postMessage(buildIndexData(workerData));
