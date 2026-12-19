// One SuggestionService per vault: keeps the lexical index current, answers suggestion queries, and
// stores dismissals and local statistics. It never writes user documents.
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { buildMatcher, titleOf } from '../../shared/suggestions/mentions.mjs';
import { DEFAULT_RELATED_HEADINGS, fold, plainText, prepareText, visibleLength } from '../../shared/suggestions/text.mjs';
import { detectCommunities } from '../../shared/regions.mjs';
import { LexicalIndex } from './lexical.mjs';
import { buildIndexData, features } from './build.mjs';
import { SuggestionStore } from './store.mjs';
import { SemanticIndex, availableMemoryMB, runtimeAvailable } from './semantic.mjs';

export const DEFAULT_SUGGESTION_SETTINGS = Object.freeze({ mentions: true, similar: true, plurals: false, dailyTargets: false, semantic: false });
const MIN_VISIBLE = 120, PERSIST_DELAY = 20_000, DEBOUNCE = 400, DRIFT_SHARE = 0.05, DAY = 86_400_000;
const LIMITS = { mentions: 10, bridges: 5, nearby: 3 };
const ceiling = () => { const value = (process.env.NOTESPRIG_SUGGESTIONS || 'on').toLowerCase(); return ['off', 'mentions', 'on'].includes(value) ? value : 'on'; };
const stem = (value) => value.replace(/\.md$/i, '');
const isMarkdown = (relative) => /\.md$/i.test(relative) && !relative.split('/').some((part) => part.startsWith('.'));
const pairKey = (...parts) => parts.join('\n');
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/** Folder at depth 2 below any folder shared by every note (a vault kept entirely inside one folder). */
export function folderKey(relative, skip = 0) { return relative.split('/').slice(0, -1).slice(skip, skip + 2).join('/'); }
export function sharedDepth(paths) {
  const folders = paths.map((value) => value.split('/').slice(0, -1));
  if (!folders.length) return 0;
  let depth = 0;
  while (folders.every((parts) => parts.length > depth && parts[depth] === folders[0][depth])) depth++;
  return depth;
}

export class SuggestionService {
  constructor(vault, { worker = true, runtime = null } = {}) {
    this.vault = vault; this.useWorker = worker; this.runtime = runtime;
    this.store = new SuggestionStore(vault.root);
    this.index = null; this.meta = new Map(); this.excluded = [];
    this.queue = new Map(); this.timer = null; this.persistTimer = null; this.rebuilding = null;
    this.progress = { done: 0, total: 0 }; this.state = 'starting'; this.reason = '';
    this.preferences = { dismissed: [], muted: [], shown: [], stats: {}, firstSeen: {}, firstLink: {} };
    this.derived = null; this.matchers = new Map(); this.disposed = false; this.semantic = null;
  }

  // ----- lifecycle -----
  async start() {
    if (ceiling() === 'off') { this.state = 'off'; return this; }
    await this.store.initialize();
    this.preferences = { ...this.preferences, ...(await this.store.loadPreferences() || {}) };
    this.unsubscribe = this.vault.boardTransactions.onCommit((change) => this.onCommit(change));
    const saved = await this.store.load('lexical');
    const index = saved && LexicalIndex.deserialize(saved.index);
    const notes = await this.vault.list();
    this.meta = new Map(notes.map((note) => [note.path, { path: note.path, aliases: note.aliases || [], links: note.links || [], mtime: note.mtime, size: note.size, visible: saved?.meta?.[note.path]?.visible ?? MIN_VISIBLE }]));
    this.invalidate();
    if (!index) { await this.rebuild(); await this.startSemantic(); return this; }
    this.index = index; this.excluded = saved.excluded || []; this.lastRebuild = saved.lastRebuild || Date.now();
    // Reconcile edits made while the server was stopped: compare modification time and size first.
    for (const note of notes) { const stored = saved.meta?.[note.path]; if (!stored || stored.mtime !== note.mtime || stored.size !== note.size || !index.byPath.has(note.path)) this.queue.set(note.path, 'upsert'); }
    for (const known of index.byPath.keys()) if (!this.meta.has(known)) this.queue.set(known, 'delete');
    this.state = 'ready';
    this.schedule();
    await this.startSemantic();
    return this;
  }
  async startSemantic() {
    const settings = await this.settings();
    if (!settings.suggestions.semantic || !this.runtime || ceiling() !== 'on' || this.semantic || this.disposed) return;
    if (!await runtimeAvailable()) { this.reason = 'The optional embedding packages are not installed on this server.'; return; }
    this.semantic = new SemanticIndex(this, this.runtime);
    void this.semantic.start().catch((error) => { if (this.semantic) { this.semantic.state = 'error'; this.semantic.reason = error.message; } });
  }
  dispose() {
    this.disposed = true; this.store.disposed = true; this.unsubscribe?.();
    clearTimeout(this.timer); clearTimeout(this.persistTimer); this.worker?.terminate(); this.semantic?.dispose(); this.semantic = null;
  }

  // ----- change tracking -----
  onCommit({ written, deleted }) {
    if (this.disposed || this.state === 'off') return;
    const writtenSet = new Set(written);
    for (const relative of deleted) if (isMarkdown(relative) && !writtenSet.has(relative)) this.queue.set(relative, 'delete');
    for (const relative of written) if (isMarkdown(relative)) this.queue.set(relative, 'upsert');
    this.schedule();
  }
  schedule() { if (this.disposed || this.timer) return; this.timer = setTimeout(() => { this.timer = null; void this.process().catch((error) => { this.reason = error.message; console.error('Suggestion indexing failed:', error); }); }, DEBOUNCE); this.timer.unref?.(); }

  process() {
    if (!this.processing) this.processing = this.processNow().finally(() => { this.processing = null; });
    return this.processing;
  }
  async processNow() {
    if (this.disposed || this.rebuilding || !this.index) return;
    const batch = [...this.queue]; this.queue.clear();
    const settings = await this.settings();
    for (const [relative, action] of batch) {
      if (this.disposed) return;
      if (action === 'delete') { this.index.remove(relative); this.meta.delete(relative); this.semantic?.remove(relative); continue; }
      let note;
      try { note = await this.vault.read(relative); } catch (error) { if (error.status === 404 || /not found|does not exist/i.test(error.message)) { this.index.remove(relative); this.meta.delete(relative); } continue; }
      const { tokens, shingles } = features(note.content, { language: settings.contentLanguage, relatedHeadings: this.relatedHeadings(settings), title: titleOf(relative) });
      this.index.upsert(relative, tokens, shingles);
      if (!this.preferences.firstSeen[relative]) this.preferences.firstSeen[relative] = Date.now();
      this.meta.set(relative, { path: relative, aliases: note.aliases || [], links: note.links || [], mtime: note.mtime, size: note.size, visible: visibleLength(note.content) });
      this.semantic?.update(relative, note.content);
      await new Promise((resolve) => setImmediate(resolve));
    }
    while (this.index.drain() > 0) await new Promise((resolve) => setImmediate(resolve));
    if (batch.length) { this.invalidate(); this.index.calibrate(); this.schedulePersist(); }
    const drift = this.index.changedSinceGeneration / Math.max(1, this.index.size);
    const stale = Date.now() - (this.lastRebuild || Date.now()) > DAY && this.index.changedSinceGeneration > 0;
    if (drift > DRIFT_SHARE || stale) void this.rebuild().catch(() => {});
  }
  invalidate() { this.derived = null; this.matchers.clear(); this.graphCache = null; }

  /** Full rebuild (new generation). Reads every note, then scores in a worker thread. */
  async rebuild() {
    if (this.rebuilding) return this.rebuilding;
    this.rebuilding = (async () => {
      this.state = this.index ? 'ready' : 'building'; this.reason = '';
      const settings = await this.settings();
      const listed = await this.vault.list();
      this.progress = { done: 0, total: listed.length };
      const notes = [];
      for (const entry of listed) {
        if (this.disposed) return;
        try { const note = await this.vault.read(entry.path); notes.push({ path: entry.path, aliases: note.aliases || [], content: note.content }); this.meta.set(entry.path, { path: entry.path, aliases: note.aliases || [], links: note.links || [], mtime: note.mtime, size: note.size, visible: visibleLength(note.content) }); } catch { /* Skipped: unreadable or removed meanwhile. */ }
        this.progress.done++;
        if (this.progress.done % 50 === 0) await new Promise((resolve) => setImmediate(resolve));
      }
      const listedPaths = new Set(listed.map((entry) => entry.path));
      for (const known of [...this.meta.keys()]) if (!listedPaths.has(known)) this.meta.delete(known);
      const input = { notes, language: settings.contentLanguage, relatedHeadings: this.relatedHeadings(settings) };
      const result = await this.inWorker(input);
      if (this.disposed) return;
      this.index = LexicalIndex.deserialize(result.index); this.excluded = result.excluded;
      for (const note of notes) if (!this.preferences.firstSeen[note.path]) this.preferences.firstSeen[note.path] = Date.now() - 365 * DAY;
      this.lastRebuild = Date.now(); this.state = 'ready'; this.invalidate();
      await this.persist();
      void this.semantic?.reconcile([...this.meta.values()]);
      if (this.queue.size) this.schedule();
    })().catch((error) => {
      // A failed rebuild keeps the previous index (if any) and reports why; it never crashes the server.
      this.state = this.index ? 'ready' : 'error'; this.reason = `Could not rebuild suggestions: ${error.message}`;
      console.error('Suggestion rebuild failed:', error);
    }).finally(() => { this.rebuilding = null; });
    return this.rebuilding;
  }
  inWorker(input) {
    if (!this.useWorker) return Promise.resolve(buildIndexData(input));
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./lexical-worker.mjs', import.meta.url), { workerData: input });
      this.worker = worker;
      worker.once('message', (value) => { this.worker = null; resolve(value); void worker.terminate(); });
      worker.once('error', (error) => { this.worker = null; console.error('Suggestion worker failed, rebuilding in process:', error); try { resolve(buildIndexData(input)); } catch (fallback) { reject(fallback); } });
    });
  }
  schedulePersist() { if (this.persistTimer || this.disposed) return; this.persistTimer = setTimeout(() => { this.persistTimer = null; void this.persist().catch((error) => console.error('Could not save the suggestion index:', error)); }, PERSIST_DELAY); this.persistTimer.unref?.(); }
  async persist() {
    if (!this.index || this.disposed) return;
    const meta = Object.fromEntries([...this.meta].map(([key, value]) => [key, { mtime: value.mtime, size: value.size, visible: value.visible }]));
    await this.store.save('lexical', { index: this.index.serialize(), meta, excluded: this.excluded, lastRebuild: this.lastRebuild || Date.now() });
    if (this.semantic) await this.store.save('semantic', this.semantic.serialize());
    await this.savePreferences();
  }

  // ----- settings -----
  async settings() {
    if (this.cachedSettings && Date.now() - this.cachedSettings.at < 2000) return this.cachedSettings.value;
    const stored = await this.vault.settings().catch(() => ({}));
    const value = { contentLanguage: stored.contentLanguage || 'en', relatedHeading: stored.relatedHeading || (String(stored.contentLanguage).startsWith('pt') ? '## Relacionadas' : '## Related'), dailyFolder: stored.dailyFolder || '', suggestions: { ...DEFAULT_SUGGESTION_SETTINGS, ...(stored.suggestions || {}) } };
    if (ceiling() === 'mentions') value.suggestions = { ...value.suggestions, similar: false, semantic: false };
    this.cachedSettings = { at: Date.now(), value };
    return value;
  }
  relatedHeadings(settings) { return [...DEFAULT_RELATED_HEADINGS, settings.relatedHeading]; }

  // ----- derived structures (links, regions, matcher) -----
  resolver() {
    const byPath = new Map(), byLast = new Map(), byAlias = new Map();
    for (const note of this.meta.values()) {
      const key = stem(note.path).toLocaleLowerCase();
      byPath.set(key, note.path);
      const last = key.split('/').at(-1); if (!byLast.has(last)) byLast.set(last, []); byLast.get(last).push(note.path);
      for (const alias of note.aliases) { const value = alias.toLocaleLowerCase(); if (!byAlias.has(value)) byAlias.set(value, []); byAlias.get(value).push(note.path); }
    }
    const norm = (value) => stem(path.posix.normalize(value.replace(/^\//, ''))).toLocaleLowerCase();
    return (raw, origin, kind) => {
      let target = String(raw).split('#')[0]; try { target = decodeURIComponent(target); } catch { /* Literal percent. */ }
      if (!target) return null;
      const local = norm(path.posix.join(path.posix.dirname(origin), target)), root = norm(target);
      if (kind === 'markdown' || /^\.\.?\//.test(target)) return byPath.get(target.startsWith('/') ? root : local) || null;
      const direct = byPath.get(root) || byPath.get(local); if (direct) return direct;
      const last = root.split('/').at(-1);
      const candidates = [...new Set([...(byLast.get(last) || []).filter((candidate) => stem(candidate).toLocaleLowerCase().endsWith(`/${root}`) || stem(candidate).toLocaleLowerCase() === root), ...(byAlias.get(root) || [])])];
      return candidates.length === 1 ? candidates[0] : null;
    };
  }
  derive() {
    if (this.derived) return this.derived;
    const resolve = this.resolver(), paths = [...this.meta.keys()].sort();
    const neighbours = new Map(paths.map((key) => [key, new Set()])), outgoing = new Map();
    for (const key of paths) {
      const targets = new Set();
      for (const link of this.meta.get(key).links) { const target = resolve(link.target, key, link.kind); if (target && target !== key) { targets.add(target); neighbours.get(key).add(target); neighbours.get(target)?.add(key); } }
      outgoing.set(key, targets);
    }
    const raw = detectCommunities(paths, neighbours), sizes = new Map();
    for (const value of raw.values()) sizes.set(value, (sizes.get(value) || 0) + 1);
    const order = new Map([...sizes].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([value], index) => [value, index]));
    const region = new Map(paths.map((key) => [key, neighbours.get(key).size ? order.get(raw.get(key)) ?? -1 : -1]));
    const titles = new Map(); for (const key of paths) { const title = fold(titleOf(key)); titles.set(title, (titles.get(title) || 0) + 1); }
    this.derived = { neighbours, outgoing, region, titles, skip: sharedDepth(paths) };
    return this.derived;
  }
  matcher(plurals) {
    const key = String(plurals);
    if (!this.matchers.has(key)) this.matchers.set(key, buildMatcher([...this.meta.values()], { plurals, excluded: this.excluded }));
    return this.matchers.get(key);
  }
  isDaily(relative, settings) { return /^\d{4}-\d{2}-\d{2}$/.test(titleOf(relative)) || (settings.dailyFolder && relative.startsWith(`${settings.dailyFolder}/`)); }

  // ----- queries -----
  status() { return { state: this.state, done: this.progress.done, total: this.progress.total, notes: this.index?.size || 0, generation: this.index?.generation.id || 0, reason: this.reason, ceiling: ceiling(), semantic: this.semantic ? this.semantic.status() : this.runtime ? { enabled: false, ...this.runtime.status() } : null }; }

  // ----- optional semantic engine -----
  async writeSemanticSetting(enabled) {
    const current = await this.vault.settings().catch(() => ({}));
    await this.vault.settings({ ...current, suggestions: { ...DEFAULT_SUGGESTION_SETTINGS, ...(current.suggestions || {}), semantic: enabled } });
    this.cachedSettings = null;
  }
  async enableSemantic() {
    if (!this.runtime) throw fail('The semantic engine is not available on this server.', 503);
    if (ceiling() !== 'on') throw fail('This server limits suggestions (NOTESPRIG_SUGGESTIONS).', 403);
    if (!await runtimeAvailable()) throw fail('The optional embedding packages are not installed on this server.', 503);
    if (!process.env.NOTESPRIG_SEMANTIC_SKIP_MEMORY_CHECK) { const free = await availableMemoryMB(); if (free < 1024) throw fail(`At least 1 GB of free memory is needed; ${Math.round(free)} MB is available.`, 507); }
    this.runtime.resume();
    await this.writeSemanticSetting(true);
    await this.startSemantic();
    return this.status().semantic;
  }
  async disableSemantic({ removeModel = false } = {}) {
    await this.writeSemanticSetting(false);
    this.semantic?.dispose(); this.semantic = null;
    if (removeModel) {
      await this.store.clear('semantic');
      // The model is shared by every vault on this server; keep it while another vault still uses it.
      if (this.runtime?.users.size) return { ...this.status().semantic, reason: 'Turned off for this vault. The model stays installed because another vault uses it.' };
      await this.runtime?.removeModel();
    }
    return this.status().semantic;
  }
  async semanticRoutes(req, res, route, { json }) {
    if (req.method === 'GET' && route === '/semantic') return json(res, 200, this.status().semantic);
    if (req.method === 'POST' && route === '/semantic/enable') return json(res, 202, await this.enableSemantic());
    if (req.method === 'POST' && route === '/semantic/disable') return json(res, 200, await this.disableSemantic());
    if (req.method === 'POST' && route === '/semantic/remove') return json(res, 200, await this.disableSemantic({ removeModel: true }));
    return json(res, 404, { error: 'Not found.' });
  }

  async suggestions(relative) {
    this.vault.normalizeRelative(relative);
    if (this.state === 'off') return { mentions: [], bridges: [], nearby: [], duplicates: [], excluded: [], index: this.status() };
    const settings = await this.settings(), options = settings.suggestions;
    const note = await this.vault.read(relative);
    // Never wait for background indexing here: this handler may run inside a guarded vault read, and
    // indexing needs the same queue (that would deadlock every later write). The links of this note are
    // refreshed from the text just read, so notes linked a moment ago are excluded right away.
    const known = this.meta.get(relative);
    if (known && JSON.stringify(known.links) !== JSON.stringify(note.links || [])) { this.meta.set(relative, { ...known, links: note.links || [], aliases: note.aliases || [] }); this.invalidate(); }
    const { neighbours, outgoing, region, titles, skip } = this.derive();
    const linkedEither = new Set([...(outgoing.get(relative) || []), ...(neighbours.get(relative) || [])]);
    const dismissed = new Set(this.preferences.dismissed), muted = new Set(this.preferences.muted);
    const allowed = (target, kind) => target !== relative && !muted.has(target) && !dismissed.has(pairKey(kind, relative, target)) && !dismissed.has(pairKey('*', relative, target));
    const hiddenMentions = this.preferences.dismissed.map((entry) => entry.split('\n')).filter(([kind, source]) => source === relative && (kind === 'mention' || kind === '*')).map(([, , target]) => target);
    const result = { mentions: [], bridges: [], nearby: [], duplicates: [], excluded: this.excluded, index: this.status(), contentHash: note.hash, hidden: { mentions: hiddenMentions, muted: this.preferences.muted } };
    if (options.mentions) {
      for (const mention of this.matcher(options.plurals).find(note.content, { source: relative, linked: outgoing.get(relative) || new Set() })) {
        const targets = mention.targets.filter((target) => allowed(target, 'mention'));
        if (targets.length) result.mentions.push({ ...mention, targets, ambiguous: targets.length > 1 });
        if (result.mentions.length >= LIMITS.mentions) break;
      }
    }
    if (options.similar && this.index) {
      const mentioned = new Set(result.mentions.flatMap((mention) => mention.targets));
      // A copy of a note that is already linked (same title in another folder) is not a new connection.
      const linkedTitles = new Set([...linkedEither].map((path) => fold(titleOf(path))));
      const candidates = this.ranked(relative);
      const area = (key) => { const value = region.get(key); return value === undefined || value < 0 ? null : value; };
      for (const candidate of candidates) {
        const target = candidate.path, meta = this.meta.get(target);
        if (!meta || linkedEither.has(target) || mentioned.has(target) || linkedTitles.has(fold(titleOf(target)))) continue;
        if (candidate.duplicate) { result.duplicates.push({ path: target, score: candidate.score }); continue; }
        if (!allowed(target, 'similar') || meta.visible < MIN_VISIBLE || (!options.dailyTargets && this.isDaily(target, settings))) continue;
        if (candidate.csls < this.thresholdFor(candidate)) continue;
        const sourceArea = area(relative), targetArea = area(target);
        const bridge = sourceArea !== null && targetArea !== null ? sourceArea !== targetArea : folderKey(relative, skip) !== folderKey(target, skip);
        const group = bridge ? result.bridges : result.nearby;
        if (group.length >= (bridge ? LIMITS.bridges : LIMITS.nearby)) continue;
        group.push({ path: target, title: titleOf(target), folder: target.split('/').slice(0, -1).join('/'), region: targetArea ?? -1, score: Math.round(candidate.score * 1000) / 1000, ambiguous: (titles.get(fold(titleOf(target))) || 0) > 1, semantic: Boolean(candidate.semantic) });
      }
      await this.attachPassages(relative, [...result.bridges, ...result.nearby]);
    }
    return result;
  }
  /** Lexical candidates, merged with semantic ones when the optional engine is ready. */
  ranked(relative) {
    const lexical = this.index.similar(relative);
    return this.semantic?.ready() ? this.semantic.hybrid(relative, lexical) : lexical;
  }
  thresholdFor(candidate) { return candidate.semantic ? -Infinity : this.index.threshold; }

  /** The sentence in the target that shares the most distinctive terms with the source. */
  async attachPassages(relative, items) {
    const terms = new Set(this.index.topTerms(relative, 16));
    for (const item of items) {
      try {
        const target = await this.vault.read(item.path);
        const text = prepareText(target.content);
        let best = '', bestScore = 0;
        for (const match of text.matchAll(/[^\n.!?]{20,}[.!?]?/g)) {
          const words = new Set(fold(match[0]).match(/[\p{L}\p{N}]{2,}/gu) || []);
          let score = 0; for (const term of terms) if (words.has(term)) score++;
          if (score > bestScore) { bestScore = score; best = match[0]; }
        }
        item.passage = best ? plainText(best).slice(0, 180) : '';
      } catch { item.passage = ''; }
    }
  }

  duplicates() { return this.index ? this.index.duplicates().slice(0, 200) : []; }

  /** Vault-wide bridge suggestions for the graph overlay: each note's strongest bridge, deduplicated. */
  async graphBridges(limit = 300) {
    if (!this.index || this.state === 'off') return [];
    if (this.graphCache && Date.now() - this.graphCache.at < 60_000) return this.graphCache.edges;
    const settings = await this.settings(); if (!settings.suggestions.similar) return [];
    const { neighbours, region, skip } = this.derive();
    const dismissed = new Set(this.preferences.dismissed), muted = new Set(this.preferences.muted), seen = new Set(), edges = [];
    for (const source of this.index.byPath.keys()) {
      if (muted.has(source)) continue;
      // Neighbour lists only: a full semantic ranking per note would be quadratic for the whole vault.
      for (const candidate of this.semantic?.ready() ? this.semantic.neighbours(source) : this.index.similar(source)) {
        const target = candidate.path, meta = this.meta.get(target);
        if (!meta || candidate.duplicate || muted.has(target) || neighbours.get(source)?.has(target) || meta.visible < MIN_VISIBLE) continue;
        if (candidate.csls < this.thresholdFor(candidate) || (!settings.suggestions.dailyTargets && this.isDaily(target, settings))) continue;
        if (dismissed.has(pairKey('similar', source, target)) || dismissed.has(pairKey('*', source, target))) continue;
        const a = region.get(source) ?? -1, b = region.get(target) ?? -1;
        const bridge = a >= 0 && b >= 0 ? a !== b : folderKey(source, skip) !== folderKey(target, skip);
        if (!bridge) continue;
        const key = [source, target].sort().join('\n');
        if (!seen.has(key)) { seen.add(key); edges.push({ source, target, score: Math.round(candidate.csls * 1000) / 1000 }); }
        break;
      }
    }
    this.graphCache = { at: Date.now(), edges: edges.sort((x, y) => y.score - x.score).slice(0, limit) };
    return this.graphCache.edges;
  }

  // ----- preferences and statistics -----
  async savePreferences() { this.preferences.shown = this.preferences.shown.slice(-20000); await this.store.savePreferences(this.preferences); }
  validTarget(value) { this.vault.normalizeRelative(value); if (!this.meta.has(value)) throw fail('The note does not exist.', 404); return value; }
  async dismiss({ source, target, kind = 'similar' }, undo = false) {
    this.validTarget(target); this.vault.normalizeRelative(source);
    if (!['mention', 'similar', '*'].includes(kind)) throw fail('Invalid suggestion kind.');
    const key = pairKey(kind, source, target);
    this.preferences.dismissed = this.preferences.dismissed.filter((entry) => entry !== key);
    if (!undo) { this.preferences.dismissed.push(key); this.count(kind === 'mention' ? 'mentions' : 'similar', 'dismissed'); }
    await this.savePreferences();
    return { ok: true };
  }
  async mute({ target }, undo = false) {
    this.validTarget(target);
    this.preferences.muted = this.preferences.muted.filter((entry) => entry !== target);
    if (!undo) this.preferences.muted.push(target);
    await this.savePreferences();
    return { ok: true, muted: this.preferences.muted };
  }
  async reset() { this.preferences.dismissed = []; this.preferences.muted = []; await this.savePreferences(); return { ok: true }; }
  count(group, event) { const stats = this.preferences.stats; stats[group] = stats[group] || { shown: 0, linked: 0, dismissed: 0 }; stats[group][event] = (stats[group][event] || 0) + 1; }
  async event({ type, group, source, target }) {
    if (!['shown', 'linked'].includes(type) || !['bridges', 'nearby', 'mentions'].includes(group)) throw fail('Invalid suggestion event.');
    this.vault.normalizeRelative(source); this.vault.normalizeRelative(target);
    const key = pairKey(group, source, target);
    if (type === 'shown') { if (this.preferences.shown.includes(key)) return { ok: true }; this.preferences.shown.push(key); }
    if (type === 'linked') { this.preferences.linked = this.preferences.linked || []; if (this.preferences.linked.includes(key)) return { ok: true }; this.preferences.linked.push(key); this.preferences.linked = this.preferences.linked.slice(-20000); }
    if (type === 'linked' && !this.preferences.firstLink[source]) this.preferences.firstLink[source] = Date.now();
    this.count(group === 'mentions' ? 'mentions' : group, type);
    this.schedulePersist();
    return { ok: true };
  }
  statistics() {
    const groups = Object.fromEntries(['bridges', 'mentions', 'nearby'].map((group) => { const value = this.preferences.stats[group] || { shown: 0, linked: 0, dismissed: 0 }; return [group, { ...value, acceptance: value.shown ? Math.min(1, value.linked / value.shown) : null }]; }));
    const created = Object.entries(this.preferences.firstSeen).filter(([, at]) => Date.now() - at < 90 * DAY);
    const withLink = created.filter(([key, at]) => this.preferences.firstLink[key] && this.preferences.firstLink[key] - at <= 7 * DAY);
    const delays = created.map(([key, at]) => this.preferences.firstLink[key] ? this.preferences.firstLink[key] - at : null).filter((value) => value !== null).sort((a, b) => a - b);
    return { groups, newNotes: created.length, linkedWithinWeek: created.length ? withLink.length / created.length : null, medianTimeToFirstLinkHours: delays.length ? Math.round(delays[Math.floor(delays.length / 2)] / 36e5 * 10) / 10 : null, dismissed: this.preferences.dismissed.length, muted: this.preferences.muted.length };
  }
}
