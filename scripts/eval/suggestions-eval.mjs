#!/usr/bin/env node
// Leak-free evaluation of suggested links on a vault (read-only). Usage:
//   npm run eval:suggestions -- <vault> [--exclude <folder>] [--language pt-BR] [--semantic]
// Ground truth: existing links between notes. Each note's text has link targets and Related sections
// removed before scoring, so the answer cannot leak into what is compared.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { features } from '../../server/suggestions/build.mjs';
import { LexicalIndex } from '../../server/suggestions/lexical.mjs';
import { detectCommunities } from '../../shared/regions.mjs';
import { SemanticRuntime, chunksOf, noteSimilarity, quantize, semanticRanking } from '../../server/suggestions/semantic.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const vault = path.resolve(args.find((value) => !value.startsWith('--') && args[args.indexOf(value) - 1]?.startsWith('--') !== true) || '.');
const exclude = flag('--exclude', null), language = flag('--language', 'pt-BR');

async function walk(directory, prefix = '', acc = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (exclude && relative === exclude) continue;
    if (entry.isDirectory()) await walk(path.join(directory, entry.name), relative, acc);
    else if (entry.name.endsWith('.md')) acc.push(relative);
  }
  return acc;
}
const paths = (await walk(vault)).sort();
const contents = new Map(await Promise.all(paths.map(async (relative) => [relative, (await readFile(path.join(vault, relative), 'utf8')).normalize('NFC')])));
const key = (value) => value.toLocaleLowerCase().replace(/\.md$/i, '').split('/').at(-1);
const byTitle = new Map(); for (const relative of paths) { const k = key(relative); byTitle.set(k, byTitle.has(k) ? null : relative); }
const links = new Map(paths.map((relative) => [relative, new Set()]));
for (const relative of paths) for (const match of contents.get(relative).matchAll(/\[\[([^\]|#^\n]+)/g)) { const target = byTitle.get(key(match[1].trim())); if (target && target !== relative) { links.get(relative).add(target); links.get(target).add(relative); } }
const folder = (relative) => relative.split('/').slice(0, -1).slice(0, 3).join('/');

const started = performance.now();
const index = LexicalIndex.build(paths.map((relative) => ({ path: relative, ...features(contents.get(relative), { language, title: key(relative) }) })));
const buildMs = performance.now() - started;
const ranked = new Map(paths.map((relative) => [relative, index.similar(relative).filter((entry) => !entry.duplicate).map((entry) => entry.path)]));

const regions = (held) => { const neighbours = new Map(paths.map((relative) => [relative, new Set(links.get(relative))])); if (held) { neighbours.get(held[0]).delete(held[1]); neighbours.get(held[1]).delete(held[0]); } return detectCommunities(paths, neighbours); };
let seed = 11; const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
function evaluate(rank) {
  const per = { all: [], across: [], bridges: [] };
  for (const relative of paths) {
    const truth = [...links.get(relative)]; if (!truth.length) continue;
    const top = new Set(rank(relative).slice(0, 10));
    const share = (list) => list.length ? list.filter((target) => top.has(target)).length / list.length : null;
    per.all.push(share(truth));
    const across = truth.filter((target) => folder(target) !== folder(relative)); if (across.length) per.across.push(share(across));
  }
  return per;
}
const bridgeRecall = (rank) => {
  const values = [];
  for (const relative of paths) for (const target of links.get(relative)) {
    if (target < relative) continue;
    const r = regions([relative, target]);
    if (r.get(relative) === r.get(target)) continue;
    values.push(rank(relative).slice(0, 10).includes(target) ? 1 : 0);
  }
  return values;
};
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const interval = (values) => { const means = []; for (let b = 0; b < 1000; b++) means.push(mean(values.map(() => values[Math.floor(random() * values.length)]))); means.sort((a, b) => a - b); return `${(mean(values) * 100).toFixed(1)}% [${(means[25] * 100).toFixed(1)}–${(means[974] * 100).toFixed(1)}]`; };
const hub = (rank) => { const counts = new Map(); for (const relative of paths) for (const target of rank(relative).slice(0, 5)) counts.set(target, (counts.get(target) || 0) + 1); const sorted = [...counts.values()].sort((a, b) => b - a); return sorted.slice(0, Math.max(1, Math.ceil(paths.length * 0.01))).reduce((s, v) => s + v, 0) / (paths.length * 5); };

let hybridRanked = null;
if (args.includes('--semantic')) {
  // Requires the model in NOTESPRIG_MODELS_DIR (enable it once in the app, or run server/models-fetch.mjs).
  const runtime = new SemanticRuntime(flag('--models', process.env.NOTESPRIG_MODELS_DIR || path.resolve('data/models')));
  if (!await runtime.ensureModel({ allowDownload: false })) throw new Error(`Model not found: ${runtime.reason}`);
  const vectors = new Map();
  const started = performance.now();
  for (const relative of paths) vectors.set(relative, { chunks: (await runtime.embed(chunksOf(contents.get(relative), key(relative)).map((chunk) => chunk.text))).map(quantize) });
  runtime.dispose();
  const top = new Map(paths.map((relative) => [relative, paths.filter((other) => other !== relative).map((other) => ({ path: other, score: noteSimilarity(vectors.get(relative).chunks, vectors.get(other).chunks) })).sort((a, b) => b.score - a.score).slice(0, 20)]));
  const k = Math.max(1, Math.min(10, Math.ceil(paths.length / 20)));
  const r = new Map([...top].map(([relative, list]) => { const kept = list.filter((entry) => entry.score < 0.97).slice(0, k); return [relative, kept.reduce((sum, entry) => sum + entry.score, 0) / Math.max(1, kept.length)]; }));
  hybridRanked = new Map(paths.map((relative) => [relative, semanticRanking(relative, vectors, r, new Set(index.similar(relative).filter((entry) => entry.duplicate).map((entry) => entry.path))).filter((entry) => !entry.duplicate).map((entry) => entry.path)]));
  console.log(`semantic embedding ${Math.round(performance.now() - started)} ms for ${paths.length} notes`);
}
const systems = {
  'random': (relative) => paths.filter((other) => other !== relative).sort(() => random() - 0.5),
  'same folder, random': (relative) => paths.filter((other) => other !== relative).map((other) => [other, (folder(other) === folder(relative) ? 1 : 0) + random() * 0.01]).sort((a, b) => b[1] - a[1]).map(([other]) => other),
  'lexical (shipped)': (relative) => ranked.get(relative),
  ...(hybridRanked ? { 'semantic (shipped)': (relative) => hybridRanked.get(relative) } : {}),
};
console.log(`notes ${paths.length} · notes with links ${[...links.values()].filter((set) => set.size).length} · lexical build ${Math.round(buildMs)} ms · terms/note ${index.maxTerms}`);
for (const [name, rank] of Object.entries(systems)) {
  const per = evaluate(rank), bridges = bridgeRecall(rank);
  console.log(`${name.padEnd(22)} all ${interval(per.all)} · across subfolders (n=${per.across.length}) ${interval(per.across)} · bridges (n=${bridges.length}) ${interval(bridges)} · top-1% share ${(hub(rank) * 100).toFixed(1)}%`);
}
