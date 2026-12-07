// Lexical similarity index: pruned BM25 vectors, inverted index, CSLS hubness correction.
// Pure computation (no I/O) so the same code runs in the API process and in the rebuild worker.
import { jaccard } from '../../shared/suggestions/text.mjs';

export const LEXICAL_VERSION = 1;
const NEIGHBOURS = 20, REFRESH_CAP = 50, COMMON_SHARE = 0.2, K1 = 1.2, B = 0.75;
export const DUPLICATE_JACCARD = 0.8, DUPLICATE_COSINE = 0.8;

export class LexicalIndex {
  constructor({ maxTerms = Number(process.env.NOTESPRIG_LEXICAL_TERMS) || 128 } = {}) {
    this.maxTerms = maxTerms;
    this.terms = new Map(); this.termList = [];
    this.docs = []; // id -> { id, path, terms: Int32Array, weights: Float32Array, length, shingles: Uint32Array } | null
    this.byPath = new Map();
    this.postings = new Map(); // termId -> { ids: number[], weights: number[] }
    this.generation = { id: 0, count: 0, avgLength: 1, df: new Map() };
    this.neighbours = new Map(); // id -> [{ id, score }] sorted desc, at most NEIGHBOURS
    this.inbound = new Map(); // id -> Set of ids listing it
    this.r = new Map();
    this.threshold = -Infinity;
    this.pending = new Set();
    this.changedSinceGeneration = 0;
  }
  get size() { return this.byPath.size; }
  k() { return Math.max(1, Math.min(10, Math.ceil(this.size / 20))); }
  termId(term) { let id = this.terms.get(term); if (id === undefined) { id = this.termList.length; this.terms.set(term, id); this.termList.push(term); } return id; }

  /** Freeze document frequencies and average length for a new generation. */
  freeze(tokenLists) {
    const df = new Map(); let total = 0;
    for (const tokens of tokenLists) { total += tokens.length; for (const term of new Set(tokens)) { const id = this.termId(term); df.set(id, (df.get(id) || 0) + 1); } }
    this.generation = { id: this.generation.id + 1, count: Math.max(1, tokenLists.length), avgLength: Math.max(1, total / Math.max(1, tokenLists.length)), df };
    this.changedSinceGeneration = 0;
  }
  idf(id) { const df = this.generation.df.get(id) || 0, n = this.generation.count; return Math.log(1 + (n - df + 0.5) / (df + 0.5)); }
  isCommon(id) { return (this.generation.df.get(id) || 0) > Math.max(5, this.generation.count * COMMON_SHARE); }

  vector(tokens) {
    const counts = new Map();
    for (const term of tokens) { const id = this.termId(term); counts.set(id, (counts.get(id) || 0) + 1); }
    const scored = [];
    for (const [id, tf] of counts) {
      const saturation = (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * tokens.length) / this.generation.avgLength));
      scored.push([id, saturation * this.idf(id)]);
    }
    scored.sort((a, b) => b[1] - a[1]);
    const kept = scored.slice(0, this.maxTerms);
    const norm = Math.hypot(...kept.map(([, weight]) => weight)) || 1;
    return { terms: Int32Array.from(kept, ([id]) => id), weights: Float32Array.from(kept, ([, weight]) => weight / norm) };
  }

  addPostings(doc) { doc.terms.forEach((term, index) => { let list = this.postings.get(term); if (!list) { list = { ids: [], weights: [] }; this.postings.set(term, list); } list.ids.push(doc.id); list.weights.push(doc.weights[index]); }); }
  removePostings(doc) {
    for (const term of doc.terms) { const list = this.postings.get(term); if (!list) continue; const at = list.ids.indexOf(doc.id); if (at >= 0) { list.ids.splice(at, 1); list.weights.splice(at, 1); } if (!list.ids.length) this.postings.delete(term); }
  }

  /** Cosine scores against every note sharing a non-common term. Returns [[id, score], …] desc. */
  scores(doc) {
    const accumulated = new Map();
    doc.terms.forEach((term, index) => {
      if (this.isCommon(term)) return;
      const list = this.postings.get(term); if (!list) return;
      const weight = doc.weights[index];
      for (let at = 0; at < list.ids.length; at++) { const other = list.ids[at]; if (other !== doc.id) accumulated.set(other, (accumulated.get(other) || 0) + weight * list.weights[at]); }
    });
    return [...accumulated].sort((a, b) => b[1] - a[1]);
  }

  isDuplicate(a, b, score) { return score >= DUPLICATE_COSINE && jaccard(a.shingles, b.shingles) >= DUPLICATE_JACCARD; }
  setNeighbours(id, list) {
    for (const old of this.neighbours.get(id) || []) this.inbound.get(old.id)?.delete(id);
    this.neighbours.set(id, list);
    for (const entry of list) { if (!this.inbound.has(entry.id)) this.inbound.set(entry.id, new Set()); this.inbound.get(entry.id).add(id); }
    this.updateR(id);
  }
  updateR(id) {
    const doc = this.docs[id]; if (!doc) return;
    const list = (this.neighbours.get(id) || []).filter((entry) => this.docs[entry.id] && !this.isDuplicate(doc, this.docs[entry.id], entry.score)).slice(0, this.k());
    this.r.set(id, list.length ? list.reduce((sum, entry) => sum + entry.score, 0) / list.length : 0);
  }
  requery(id) { const doc = this.docs[id]; if (!doc) return []; const ranked = this.scores(doc); this.setNeighbours(id, ranked.slice(0, NEIGHBOURS).map(([other, score]) => ({ id: other, score }))); return ranked; }

  /** Insert or replace a note; refreshes the neighbour lists it affects (capped, the rest is queued). */
  upsert(path, tokens, shingleSet) {
    const previous = this.byPath.get(path);
    if (previous !== undefined) this.removePostings(this.docs[previous]);
    const id = previous ?? this.docs.length;
    const doc = { id, path, ...this.vector(tokens), length: tokens.length, shingles: shingleSet };
    this.docs[id] = doc; this.byPath.set(path, id); this.addPostings(doc);
    this.changedSinceGeneration++;
    const ranked = this.requery(id);
    const touched = new Set(this.inbound.get(id) || []);
    let refreshed = 0;
    for (const [other, score] of ranked) {
      const list = this.neighbours.get(other) || [];
      const minimum = list.length >= NEIGHBOURS ? list.at(-1).score : -Infinity;
      if (score > minimum || touched.has(other)) {
        if (refreshed++ < REFRESH_CAP) this.insertNeighbour(other, id, score); else this.pending.add(other);
        touched.delete(other);
      }
    }
    // Notes that listed this one but no longer share terms with it.
    for (const other of touched) { if (refreshed++ < REFRESH_CAP) this.requery(other); else this.pending.add(other); }
    return id;
  }
  insertNeighbour(id, other, score) {
    const list = (this.neighbours.get(id) || []).filter((entry) => entry.id !== other);
    list.push({ id: other, score }); list.sort((a, b) => b.score - a.score);
    if (list.length > NEIGHBOURS) list.length = NEIGHBOURS;
    this.setNeighbours(id, list);
  }
  remove(path) {
    const id = this.byPath.get(path); if (id === undefined) return;
    const doc = this.docs[id]; this.removePostings(doc);
    for (const entry of this.neighbours.get(id) || []) this.inbound.get(entry.id)?.delete(id);
    const listing = [...(this.inbound.get(id) || [])];
    this.docs[id] = null; this.byPath.delete(path); this.neighbours.delete(id); this.inbound.delete(id); this.r.delete(id);
    this.changedSinceGeneration++;
    for (const other of listing) { if (this.docs[other]) this.pending.add(other); }
  }
  rename(from, to) { const id = this.byPath.get(from); if (id === undefined) return; this.byPath.delete(from); this.byPath.set(to, id); this.docs[id].path = to; }
  /** Work through queued refreshes, at most `limit` per call. */
  drain(limit = REFRESH_CAP) { let done = 0; for (const id of this.pending) { if (done++ >= limit) break; this.pending.delete(id); if (this.docs[id]) this.requery(id); } return this.pending.size; }

  csls(source, entry) { return 2 * entry.score - (this.r.get(source) || 0) - (this.r.get(entry.id) || 0); }
  /** Relative threshold: the 60th percentile of every note's top-5 CSLS scores. */
  calibrate() {
    const values = [];
    for (const [id, list] of this.neighbours) for (const entry of list.slice(0, 5)) values.push(this.csls(id, entry));
    values.sort((a, b) => a - b);
    this.threshold = values.length ? values[Math.floor(values.length * 0.6)] : -Infinity;
  }

  /** Ranked candidates for a note: [{ path, score, csls, duplicate }]. */
  similar(path) {
    const id = this.byPath.get(path); if (id === undefined) return [];
    const doc = this.docs[id];
    return (this.neighbours.get(id) || []).filter((entry) => this.docs[entry.id]).map((entry) => ({ path: this.docs[entry.id].path, score: entry.score, csls: this.csls(id, entry), duplicate: this.isDuplicate(doc, this.docs[entry.id], entry.score) })).sort((a, b) => b.csls - a.csls);
  }
  duplicates() {
    const pairs = [];
    for (const [id, list] of this.neighbours) for (const entry of list) if (entry.id > id && this.docs[entry.id] && this.isDuplicate(this.docs[id], this.docs[entry.id], entry.score)) pairs.push({ a: this.docs[id].path, b: this.docs[entry.id].path, score: entry.score, overlap: jaccard(this.docs[id].shingles, this.docs[entry.id].shingles) });
    return pairs.sort((a, b) => b.overlap - a.overlap);
  }
  topTerms(path, limit = 12) { const id = this.byPath.get(path); if (id === undefined) return []; const doc = this.docs[id]; return [...doc.terms].slice(0, limit).map((term) => this.termList[term]); }

  /** Full rebuild from [{ path, tokens, shingles }]. Used by the worker. */
  static build(entries) {
    const index = new LexicalIndex();
    index.freeze(entries.map((entry) => entry.tokens));
    for (const entry of entries) { const id = index.docs.length; const doc = { id, path: entry.path, ...index.vector(entry.tokens), length: entry.tokens.length, shingles: entry.shingles }; index.docs[id] = doc; index.byPath.set(entry.path, id); index.addPostings(doc); }
    for (const doc of index.docs) index.setNeighbours(doc.id, index.scores(doc).slice(0, NEIGHBOURS).map(([other, score]) => ({ id: other, score })));
    for (const doc of index.docs) index.updateR(doc.id);
    index.changedSinceGeneration = 0;
    index.calibrate();
    return index;
  }

  serialize() {
    const live = this.docs.filter(Boolean);
    const remap = new Map(live.map((doc, index) => [doc.id, index]));
    return {
      version: LEXICAL_VERSION, terms: this.termList,
      generation: { id: this.generation.id, count: this.generation.count, avgLength: this.generation.avgLength, df: [...this.generation.df] },
      docs: live.map((doc) => ({ path: doc.path, terms: [...doc.terms], weights: [...doc.weights], length: doc.length, shingles: [...doc.shingles] })),
      neighbours: live.map((doc) => (this.neighbours.get(doc.id) || []).filter((entry) => remap.has(entry.id)).map((entry) => [remap.get(entry.id), Math.round(entry.score * 1e5) / 1e5])),
      changedSinceGeneration: this.changedSinceGeneration,
    };
  }
  static deserialize(data) {
    if (data?.version !== LEXICAL_VERSION) return null;
    const index = new LexicalIndex();
    index.termList = data.terms; data.terms.forEach((term, id) => index.terms.set(term, id));
    index.generation = { id: data.generation.id, count: data.generation.count, avgLength: data.generation.avgLength, df: new Map(data.generation.df) };
    data.docs.forEach((entry, id) => { const doc = { id, path: entry.path, terms: Int32Array.from(entry.terms), weights: Float32Array.from(entry.weights), length: entry.length, shingles: Uint32Array.from(entry.shingles) }; index.docs[id] = doc; index.byPath.set(doc.path, id); index.addPostings(doc); });
    data.neighbours.forEach((list, id) => index.setNeighbours(id, list.map(([other, score]) => ({ id: other, score }))));
    for (const doc of index.docs) index.updateR(doc.id);
    index.changedSinceGeneration = data.changedSinceGeneration || 0;
    index.calibrate();
    return index;
  }
}
