// Optional embedding models: pinned manifest, verified download, and location checks.
// The only outbound request NoteSprig makes for suggestions, and only when the owner enables it.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import manifest from './models.json' with { type: 'json' };

export const MODEL_MANIFEST = manifest;
export const DEFAULT_MODEL = 'bekko-a25m';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function modelInfo(id = DEFAULT_MODEL) { const model = manifest.models[id]; if (!model) throw fail('Unknown model.'); return { id, ...model }; }
/** Files needed on this machine: shared files plus the ONNX file for this CPU architecture. */
export function filesFor(model) { return model.files.filter((file) => !file.arch || file.arch === process.arch); }
export function onnxFile(model) { const file = filesFor(model).find((entry) => entry.path.endsWith('.onnx')); if (!file) throw fail(`The model has no build for this processor (${process.arch}).`); return file.path; }
export const folderName = (model) => `${model.id}@${model.revision.slice(0, 12)}`;

/** Models live outside every vault so they are never indexed, synced or backed up as notes. */
export function modelsDirectory(defaultVault, vaultsDirectory) {
  const directory = path.resolve(process.env.NOTESPRIG_MODELS_DIR || path.join(path.dirname(path.resolve(defaultVault)), 'models'));
  for (const root of [defaultVault, vaultsDirectory].filter(Boolean).map((value) => path.resolve(value))) {
    const relative = path.relative(root, directory);
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) throw fail(`NOTESPRIG_MODELS_DIR must not be inside a vault folder (${directory}).`, 500);
  }
  return directory;
}

async function sha256File(file) { const hash = createHash('sha256'); await pipeline(createReadStream(file), hash); return hash.digest('hex'); }

/** Check every required file's size and checksum. Returns null when valid, or the first problem. */
export async function verifyModel(directory, model) {
  const root = path.join(directory, folderName(model));
  for (const file of filesFor(model)) {
    const target = path.join(root, file.path);
    try {
      const info = await lstat(target);
      if (!info.isFile() || info.isSymbolicLink()) return `${file.path} is not a regular file.`;
      if (info.size !== file.size) return `${file.path} has the wrong size.`;
      if (await sha256File(target) !== file.sha256) return `${file.path} failed its checksum.`;
    } catch { return `${file.path} is missing.`; }
  }
  return null;
}

function allowedHost(host, patterns) { return patterns.some((pattern) => (pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern)); }
/** HTTPS only, generic user agent, redirects followed only to hosts listed in the manifest. */
async function fetchAllowed(url, model, signal) {
  let current = new URL(url);
  for (let hop = 0; hop < 6; hop++) {
    if (current.protocol !== 'https:' || !allowedHost(current.hostname, model.hosts)) throw fail(`Blocked download host: ${current.hostname}.`, 502);
    const response = await fetch(current, { redirect: 'manual', signal, headers: { 'User-Agent': 'NoteSprig' } });
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) { current = new URL(response.headers.get('location'), current); continue; }
    if (!response.ok || !response.body) throw fail(`Download failed (${response.status}).`, 502);
    return response;
  }
  throw fail('Too many redirects while downloading the model.', 502);
}

/** Download into a .partial folder, verify each file, then move it into place atomically. */
export async function downloadModel(directory, model, { onProgress = () => {}, signal } = {}) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const files = filesFor(model), total = files.reduce((sum, file) => sum + file.size, 0);
  const space = await statfs(directory);
  if (space.bavail * space.bsize < total * 1.2 + 50 * 1024 ** 2) throw fail(`Not enough disk space for the model (${Math.ceil(total / 1024 ** 2)} MB needed).`, 507);
  const partial = path.join(directory, `.partial-${model.id}-${randomBytes(4).toString('hex')}`);
  let received = 0;
  try {
    for (const file of files) {
      const target = path.join(partial, file.path);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const response = await fetchAllowed(`https://huggingface.co/${model.repository}/resolve/${model.revision}/${file.path}`, model, signal);
      const hash = createHash('sha256');
      let size = 0;
      const source = Readable.fromWeb(response.body);
      source.on('data', (chunk) => { size += chunk.length; received += chunk.length; if (size > file.size) source.destroy(fail(`${file.path} is larger than expected.`, 502)); hash.update(chunk); onProgress(received, total); });
      await pipeline(source, createWriteStream(target, { mode: 0o600 }));
      if (size !== file.size || hash.digest('hex') !== file.sha256) throw fail(`${file.path} failed its checksum. The download was discarded.`, 502);
    }
    const final = path.join(directory, folderName(model));
    await rm(final, { recursive: true, force: true });
    await rename(partial, final);
    // Remove older revisions of the same model once the new one is in place.
    for (const entry of await readdir(directory)) if (entry.startsWith(`${model.id}@`) && entry !== folderName(model)) await rm(path.join(directory, entry), { recursive: true, force: true });
    return final;
  } catch (error) { await rm(partial, { recursive: true, force: true }); throw error; }
}

export async function removeModel(directory, model) { await rm(path.join(directory, folderName(model)), { recursive: true, force: true }); }
