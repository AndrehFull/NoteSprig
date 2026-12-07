// Derived suggestion data in <vault>/.notesprig/index. Generation files plus a manifest with a checksum;
// a missing directory is never recreated after start, so a removed vault folder cannot reappear.
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export const STORE_FORMAT = 1;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function writeDurable(file, data) {
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, file);
  const directory = await open(path.dirname(file), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

export class SuggestionStore {
  constructor(vaultRoot) { this.directory = path.join(vaultRoot, '.notesprig', 'index'); this.preferencesFile = path.join(vaultRoot, '.notesprig', 'suggestions.json'); this.disposed = false; this.chain = Promise.resolve(); }
  /** Writes are serialized so a manifest can never point at a generation another save just removed. */
  serialize(task) { const run = this.chain.then(task, task); this.chain = run.catch(() => {}); return run; }
  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('The suggestion index folder is not a plain directory.');
    return this;
  }
  async usable() { if (this.disposed) return false; try { const info = await lstat(this.directory); return info.isDirectory() && !info.isSymbolicLink(); } catch { return false; } }

  /** Returns the parsed payload of the current generation, or null when absent, corrupt or another format. */
  async load(name) {
    try {
      const manifest = JSON.parse(await readFile(path.join(this.directory, `${name}.manifest.json`), 'utf8'));
      if (manifest.format !== STORE_FORMAT || typeof manifest.file !== 'string' || !/^[\w.-]+$/.test(manifest.file)) return null;
      const bytes = await readFile(path.join(this.directory, manifest.file));
      if (sha256(bytes) !== manifest.sha256) return null;
      return JSON.parse(bytes.toString('utf8'));
    } catch { return null; }
  }
  save(name, payload) { return this.serialize(() => this.saveNow(name, payload)); }
  async saveNow(name, payload) {
    if (!await this.usable()) return false;
    const bytes = Buffer.from(JSON.stringify(payload));
    const generation = `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
    const file = `${name}.${generation}.json`;
    await writeDurable(path.join(this.directory, file), bytes);
    await writeDurable(path.join(this.directory, `${name}.manifest.json`), JSON.stringify({ format: STORE_FORMAT, file, sha256: sha256(bytes), size: bytes.length, savedAt: new Date().toISOString() }));
    for (const entry of await readdir(this.directory)) if (entry.startsWith(`${name}.`) && entry.endsWith('.json') && entry !== file && entry !== `${name}.manifest.json`) await rm(path.join(this.directory, entry), { force: true });
    return true;
  }
  async loadPreferences() { try { const value = JSON.parse(await readFile(this.preferencesFile, 'utf8')); return value?.version === 1 ? value : null; } catch { return null; } }
  savePreferences(value) { return this.serialize(() => this.savePreferencesNow(value)); }
  async savePreferencesNow(value) {
    if (!await this.usable()) return false;
    const bytes = JSON.stringify({ ...value, version: 1 });
    if (bytes.length > 2 * 1024 * 1024) throw Object.assign(new Error('Too many suggestion preferences. Reset dismissed suggestions in Settings.'), { status: 413 });
    await writeDurable(this.preferencesFile, bytes);
    return true;
  }
  clear(name) { return this.serialize(() => this.clearNow(name)); }
  async clearNow(name) { for (const entry of await readdir(this.directory).catch(() => [])) if (entry.startsWith(`${name}.`)) await rm(path.join(this.directory, entry), { force: true }); }
}
