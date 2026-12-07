// Optional semantic layer. SemanticRuntime (one per server) owns the model files and a child process
// for inference; SemanticIndex (one per vault) keeps note vectors and merges them with lexical scores.
import { fork } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareText } from '../../shared/suggestions/text.mjs';
import { titleOf } from '../../shared/suggestions/mentions.mjs';
import { DEFAULT_MODEL, downloadModel, folderName, modelInfo, onnxFile, removeModel, verifyModel } from './models.mjs';

const CHILD = fileURLToPath(new URL('./semantic-child.mjs', import.meta.url));
const STANDOUT_Z = 2.5, IDLE_MS = 5 * 60_000, MAX_CRASHES = 3, NEIGHBOURS = 20, CHUNK_CHARS = 1500, MAX_CHUNKS = 32;
const budgetMB = () => Number(process.env.NOTESPRIG_SEMANTIC_MAX_MB) || 900;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/** Memory that can still be used: the container limit when one is set, otherwise MemAvailable. */
export async function availableMemoryMB() {
  try {
    const limit = (await readFile('/sys/fs/cgroup/memory.max', 'utf8')).trim();
    if (limit !== 'max') return (Number(limit) - Number((await readFile('/sys/fs/cgroup/memory.current', 'utf8')).trim())) / 1024 ** 2;
  } catch { /* No cgroup v2 limit. */ }
  try { const match = (await readFile('/proc/meminfo', 'utf8')).match(/MemAvailable:\s+(\d+)/); if (match) return Number(match[1]) / 1024; } catch { /* Not Linux. */ }
  return os.freemem() / 1024 ** 2;
}
async function rssMB(pid) { try { const match = (await readFile(`/proc/${pid}/status`, 'utf8')).match(/VmRSS:\s+(\d+)/); return match ? Number(match[1]) / 1024 : null; } catch { return null; } }
export async function runtimeAvailable() { try { await import('onnxruntime-node'); await import('@huggingface/tokenizers'); return true; } catch { return false; } }

export class SemanticRuntime {
  constructor(modelsDir, { modelId = DEFAULT_MODEL, problem = '' } = {}) {
    this.modelsDir = modelsDir; this.model = modelInfo(modelId);
    this.state = problem ? 'error' : 'idle'; this.reason = problem; this.download = null;
    this.users = new Set(); this.child = null; this.loading = null; this.pending = new Map(); this.queue = Promise.resolve(); this.crashes = 0; this.lastRss = null; this.verified = false; this.nextId = 1;
  }
  get directory() { return path.join(this.modelsDir, folderName(this.model)); }
  status() { return { model: this.model.label, state: this.state, reason: this.reason, download: this.download, rssMB: this.lastRss === null ? undefined : Math.round(this.lastRss), downloadMB: Math.round(this.model.files.filter((file) => !file.arch || file.arch === process.arch).reduce((sum, file) => sum + file.size, 0) / 1024 ** 2), budgetMB: budgetMB() }; }

  /** Verify the model files, downloading them if needed (only when the owner enabled the feature). */
  async ensureModel({ allowDownload = true } = {}) {
    if (this.verified) return true;
    if (!this.modelsDir) throw fail(this.reason || 'The models folder is not configured.', 500);
    const problem = await verifyModel(this.modelsDir, this.model);
    if (!problem) { this.verified = true; return true; }
    if (!allowDownload) { this.reason = problem; return false; }
    if (!this.downloading) {
      this.state = 'downloading'; this.reason = ''; this.download = { received: 0, total: 0 };
      this.downloading = downloadModel(this.modelsDir, this.model, { onProgress: (received, total) => { this.download = { received, total }; } })
        .then(() => { this.verified = true; this.state = 'idle'; this.download = null; })
        .catch((error) => { this.state = 'error'; this.reason = error.message; this.download = null; throw error; })
        .finally(() => { this.downloading = null; });
    }
    await this.downloading;
    return true;
  }
  async removeModel() { this.stop(); this.verified = false; await removeModel(this.modelsDir, this.model); this.state = 'idle'; this.reason = ''; }

  async start() {
    if (this.child) return this.loading;
    if (this.state === 'paused') throw fail(this.reason, 503);
    const child = fork(CHILD, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, NODE_OPTIONS: '' } });
    this.child = child;
    try { os.setPriority(child.pid, 19); } catch { /* Lower priority is best effort. */ }
    child.on('message', (message) => this.onMessage(message));
    child.on('exit', (code, signal) => this.onExit(child, code, signal));
    this.watch = setInterval(async () => {
      const rss = await rssMB(child.pid); this.lastRss = rss;
      if (rss !== null && rss > budgetMB()) { this.reason = `The model used ${Math.round(rss)} MB, above the ${budgetMB()} MB limit.`; child.kill('SIGKILL'); }
    }, 1000);
    this.watch.unref?.();
    this.loading = new Promise((resolve, reject) => { this.pending.set('load', { resolve, reject }); });
    child.send({ type: 'load', modelDir: this.directory, onnx: onnxFile(this.model), maxTokens: this.model.maxTokens });
    this.state = 'loading';
    try { await this.loading; }
    catch (error) {
      // A failed load must not leave a half-started child behind: clean up so a later call can retry.
      const failed = this.child; this.child = null; this.loading = null; clearInterval(this.watch);
      failed?.kill('SIGKILL');
      this.state = 'error'; this.reason = error.message;
      throw error;
    }
    this.state = 'running';
    return this.loading;
  }
  onMessage(message) {
    if (message.type === 'loaded') { this.pending.get('load')?.resolve(message); this.pending.delete('load'); this.crashes = 0; }
    else if (message.type === 'vectors') { this.pending.get(message.id)?.resolve(message.vectors); this.pending.delete(message.id); }
    else if (message.type === 'error') { const key = message.id ?? 'load'; this.pending.get(key)?.reject(fail(message.message, 500)); this.pending.delete(key); }
  }
  onExit(child, code, signal) {
    if (this.child !== child) return;
    clearInterval(this.watch); clearTimeout(this.idle); this.child = null; this.loading = null;
    const expected = this.stopping; this.stopping = false;
    for (const { reject } of this.pending.values()) reject(fail(this.reason || 'The embedding process stopped.', 503));
    this.pending.clear();
    if (expected) { this.state = 'idle'; return; }
    this.crashes++;
    if (this.crashes >= MAX_CRASHES) { this.state = 'paused'; this.reason = this.reason || `The embedding process stopped ${this.crashes} times (${signal || code}).`; }
    else this.state = 'idle';
  }
  stop() { if (!this.child) return; this.stopping = true; this.child.kill('SIGTERM'); }
  resume() { if (this.state === 'paused') { this.state = 'idle'; this.reason = ''; this.crashes = 0; } }

  /** Serialized: one batch at a time across every vault. Backs off after a crash. */
  embed(texts) {
    const run = this.queue.then(async () => {
      if (this.crashes) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** this.crashes));
      await this.start();
      clearTimeout(this.idle);
      const id = this.nextId++;
      const result = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
      this.child.send({ type: 'embed', id, texts });
      const vectors = await result;
      this.idle = setTimeout(() => this.stop(), IDLE_MS); this.idle.unref?.();
      return vectors;
    });
    this.queue = run.catch(() => {});
    return run;
  }
  dispose() { this.stop(); clearInterval(this.watch); }
}

// ----- per-vault index -----
/**
 * Decode a stored vector. Node returns small Buffers as views into a shared 8 KB pool, so the bytes
 * must be copied from the view's own range (buffer.slice(0) would copy the whole pool).
 */
export function decodeVector(value) { const bytes = Buffer.from(value, 'base64'); return new Int8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }
export const quantize = (vector) => Int8Array.from(vector, (value) => Math.max(-127, Math.min(127, Math.round(value * 127))));
function dot(a, b) { let sum = 0; for (let index = 0; index < a.length; index++) sum += a[index] * b[index]; return sum / (127 * 127); }
/** Note similarity: mean of the two best chunk pairs, so one long note does not dominate. */
export function noteSimilarity(a, b) {
  const scores = [];
  for (const x of a) for (const y of b) scores.push(dot(x, y));
  scores.sort((p, q) => q - p);
  return scores.length > 1 ? (scores[0] + scores[1]) / 2 : scores[0] ?? 0;
}
/**
 * Semantic ranking shared by the service and the evaluation script: CSLS over every other note.
 * On the owner's vault this beat both the lexical ranking and lexical/semantic blends, so when the
 * engine is on it ranks alone; the lexical index still flags near-duplicates.
 */
export function semanticRanking(source, vectors, r, duplicates = new Set(), limit = 40) {
  const own = vectors.get(source); if (!own) return [];
  const rs = r.get(source) || 0, ranked = [];
  for (const [other, entry] of vectors) {
    if (other === source) continue;
    const score = noteSimilarity(own.chunks, entry.chunks);
    ranked.push({ path: other, score, csls: 2 * score - rs - (r.get(other) || 0), duplicate: duplicates.has(other) || score >= 0.97, semantic: true });
  }
  // How far each candidate stands out from this note's similarity to the rest of the vault. A new or
  // isolated note can have a clear best match whose CSLS is pulled below the global threshold because the
  // match sits in a tight cluster (for example chapters of the same book); z keeps those visible.
  const mean = ranked.reduce((sum, entry) => sum + entry.score, 0) / Math.max(1, ranked.length);
  const sd = Math.sqrt(ranked.reduce((sum, entry) => sum + (entry.score - mean) ** 2, 0) / Math.max(1, ranked.length)) || 1;
  for (const entry of ranked) entry.z = (entry.score - mean) / sd;
  return ranked.sort((a, b) => b.csls - a.csls).slice(0, limit);
}

/** Heading-aware chunks of the leak-free text, each prefixed with the title, with character offsets. */
export function chunksOf(content, title) {
  const text = prepareText(content), sections = [];
  let start = 0;
  for (const match of text.matchAll(/^#{1,6}\s/gm)) { if (match.index > start) sections.push([start, match.index]); start = match.index; }
  sections.push([start, text.length]);
  const chunks = [];
  for (const [from, to] of sections) {
    for (let offset = from; offset < to; offset += CHUNK_CHARS) {
      const piece = text.slice(offset, Math.min(to, offset + CHUNK_CHARS)).trim();
      if (!piece) continue;
      const last = chunks.at(-1);
      if (last && last.text.length + piece.length < CHUNK_CHARS / 2) last.text += `\n${piece}`;
      else chunks.push({ offset, text: piece });
    }
  }
  if (!chunks.length) chunks.push({ offset: 0, text: '' });
  return chunks.slice(0, MAX_CHUNKS).map((chunk) => ({ offset: chunk.offset, text: `${title}\n${chunk.text}`.slice(0, CHUNK_CHARS + title.length + 1) }));
}

export class SemanticIndex {
  constructor(service, runtime) { this.service = service; this.runtime = runtime; this.vectors = new Map(); this.top = new Map(); this.r = new Map(); this.threshold = -Infinity; this.queue = new Map(); this.state = 'starting'; this.reason = ''; this.progress = { done: 0, total: 0 }; this.disposed = false; runtime.users?.add(this); }
  status() { return { enabled: true, ...this.runtime.status(), state: this.runtime.state === 'downloading' || this.runtime.state === 'error' || this.runtime.state === 'paused' ? this.runtime.state : this.state, reason: this.reason || this.runtime.reason, done: this.progress.done, total: this.progress.total, notes: this.vectors.size }; }
  ready() { return this.state === 'ready' && this.top.size > 0; }
  // v2: vectors saved before the decoding fix were corrupted after a reload; their files are discarded.
  storeKey() { return `${folderName(this.runtime.model)}:v2`; }

  async start() {
    const saved = await this.service.store.load('semantic');
    if (saved?.model === this.storeKey()) for (const entry of saved.docs) this.vectors.set(entry.path, { mtime: entry.mtime, size: entry.size, chunks: entry.chunks.map(decodeVector) });
    try { await this.runtime.ensureModel(); } catch (error) { this.state = 'error'; this.reason = error.message; return; }
    await this.reconcile([...this.service.meta.values()]);
  }
  /** Embed notes that are new or changed since their vectors were stored; drop removed ones. */
  async reconcile(notes) {
    const live = new Set(notes.map((note) => note.path));
    for (const key of [...this.vectors.keys()]) if (!live.has(key)) this.vectors.delete(key);
    for (const note of notes) { const stored = this.vectors.get(note.path); if (!stored || stored.mtime !== note.mtime || stored.size !== note.size) this.queue.set(note.path, null); }
    await this.drain();
  }
  update(relative, content) { this.queue.set(relative, content); void this.drain(); }
  remove(relative) {
    this.vectors.delete(relative); this.queue.delete(relative); this.top.delete(relative); this.r.delete(relative);
    // Notes that listed the removed one get their list recomputed; everything else stays as is.
    for (const [key, list] of this.top) if (list.some((entry) => entry.path === relative)) this.refreshList(key);
    this.updateR();
  }

  async drain() {
    if (this.draining || this.disposed) return this.draining;
    this.draining = (async () => {
      this.progress = { done: 0, total: this.queue.size };
      if (this.queue.size) this.state = this.vectors.size ? 'ready' : 'indexing';
      while (this.queue.size && !this.disposed) {
        const [relative, given] = this.queue.entries().next().value; this.queue.delete(relative);
        try {
          const note = given === null ? await this.service.vault.read(relative) : null;
          const content = given ?? note.content;
          const meta = note || this.service.meta.get(relative) || {};
          const chunks = chunksOf(content, titleOf(relative));
          const vectors = await this.runtime.embed(chunks.map((chunk) => chunk.text));
          this.vectors.set(relative, { mtime: meta.mtime, size: meta.size, chunks: vectors.map(quantize), offsets: chunks.map((chunk) => chunk.offset) });
          this.refresh(relative);
        } catch (error) {
          if (error.status === 404 || /not found/i.test(error.message)) { this.vectors.delete(relative); continue; }
          if (process.env.NOTESPRIG_DEBUG_SEMANTIC) console.error(error); this.reason = error.message; if (this.runtime.state === 'paused') { this.state = 'paused'; return; }
        }
        this.progress.done++;
        await new Promise((resolve) => setImmediate(resolve));
      }
      // Each embedded note already refreshed its own neighbours; a full pass is only needed after bulk loads.
      if (!this.disposed) { if (this.top.size < this.vectors.size || this.progress.total > 50) this.recomputeAll(); this.state = 'ready'; this.reason = ''; this.service.schedulePersist(); }
    })().finally(() => { this.draining = null; });
    return this.draining;
  }

  /** Update one note's neighbour list and its place in others' lists. */
  refresh(relative) {
    const own = this.vectors.get(relative); if (!own) return;
    const scores = [];
    for (const [other, entry] of this.vectors) if (other !== relative) scores.push({ path: other, score: noteSimilarity(own.chunks, entry.chunks) });
    scores.sort((a, b) => b.score - a.score);
    this.top.set(relative, scores.slice(0, NEIGHBOURS));
    for (const { path: other, score } of scores.slice(0, NEIGHBOURS * 2)) {
      const list = (this.top.get(other) || []).filter((entry) => entry.path !== relative);
      list.push({ path: relative, score }); list.sort((a, b) => b.score - a.score); list.length = Math.min(list.length, NEIGHBOURS);
      this.top.set(other, list);
    }
    this.updateR();
  }
  refreshList(key) {
    const own = this.vectors.get(key); if (!own) { this.top.delete(key); return; }
    const scores = [];
    for (const [other, entry] of this.vectors) if (other !== key) scores.push({ path: other, score: noteSimilarity(own.chunks, entry.chunks) });
    scores.sort((a, b) => b.score - a.score);
    this.top.set(key, scores.slice(0, NEIGHBOURS));
  }
  /** Top neighbours with CSLS, from the stored lists (cheap; used for the vault-wide graph overlay). */
  neighbours(source) {
    const rs = this.r.get(source) || 0;
    return (this.top.get(source) || []).map((entry) => ({ path: entry.path, score: entry.score, csls: 2 * entry.score - rs - (this.r.get(entry.path) || 0), duplicate: entry.score >= 0.97, semantic: true }))
      .filter((entry) => entry.duplicate || entry.csls >= this.threshold).sort((a, b) => b.csls - a.csls);
  }
  /** Full neighbour pass; O(N²·chunks²), only after bulk changes. */
  recomputeAll() { for (const key of this.vectors.keys()) this.top.delete(key); for (const key of this.vectors.keys()) this.refresh(key); this.updateR(); }
  updateR() {
    const k = Math.max(1, Math.min(10, Math.ceil(this.vectors.size / 20)));
    for (const [key, list] of this.top) { const kept = list.filter((entry) => entry.score < 0.97).slice(0, k); this.r.set(key, kept.length ? kept.reduce((sum, entry) => sum + entry.score, 0) / kept.length : 0); }
    // Relative threshold, like the lexical one: the 60th percentile of every note's top-5 CSLS.
    const values = [];
    for (const [key, list] of this.top) for (const entry of list.slice(0, 5)) values.push(2 * entry.score - (this.r.get(key) || 0) - (this.r.get(entry.path) || 0));
    values.sort((a, b) => a - b);
    this.threshold = values.length ? values[Math.floor(values.length * 0.6)] : -Infinity;
  }

  /** Ranking used when the engine is ready; lexical duplicates are still reported as duplicates. */
  hybrid(source, lexical) {
    const duplicates = new Set(lexical.filter((entry) => entry.duplicate).map((entry) => entry.path));
    return semanticRanking(source, this.vectors, this.r, duplicates).filter((entry) => entry.duplicate || entry.csls >= this.threshold || entry.z >= STANDOUT_Z);
  }

  serialize() { return { model: this.storeKey(), docs: [...this.vectors].map(([key, entry]) => ({ path: key, mtime: entry.mtime, size: entry.size, chunks: entry.chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('base64')) })) }; }
  dispose() { this.disposed = true; this.queue.clear(); this.runtime.users?.delete(this); }
}
