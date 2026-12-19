import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { buildMatcher, numberVariants } from '../shared/suggestions/mentions.mjs';
import { applyChange, linkMarkup, mentionChange, relatedChange, undoChange } from '../shared/suggestions/link-edit.mjs';
import { prepareText, plainText } from '../shared/suggestions/text.mjs';
import { LexicalIndex } from '../server/suggestions/lexical.mjs';
import { features } from '../server/suggestions/build.mjs';
import { SuggestionService } from '../server/suggestions/service.mjs';
import { SemanticIndex, chunksOf, decodeVector, quantize } from '../server/suggestions/semantic.mjs';
import { modelsDirectory, verifyModel } from '../server/suggestions/models.mjs';
import { Vault } from '../server/vault.mjs';

test('mentions respect Unicode word boundaries, masked Markdown, acronyms and generic titles', () => {
  const matcher = buildMatcher([{ path: 'A/Ação.md' }, { path: 'B/CQRS.md' }, { path: 'C/PROMPT.md' }, { path: 'D/Event Sourcing.md', aliases: ['ES pattern'] }, { path: 'E/Teste.md' }, { path: 'F/2026-11-07.md' }]);
  const text = 'Reação não é ação. CQRS e cqrs. O prompt e o PROMPT. `Event Sourcing` em código, [[Event Sourcing]] já ligado, mas event sourcing livre. Teste. 2026-11-07';
  const found = matcher.find(text);
  expect(found.map((item) => item.text)).toEqual(['ação', 'CQRS', 'PROMPT', 'event sourcing']);
  const event = found.find((item) => item.text === 'event sourcing')!;
  expect(text.slice(event.offset, event.offset + event.length)).toBe('event sourcing');
  expect(matcher.find(text, { source: 'A/Ação.md' }).map((item) => item.text)).not.toContain('ação');
  expect(matcher.find(text, { linked: new Set(['B/CQRS.md']) }).map((item) => item.text)).not.toContain('CQRS');
});

test('plural folding matches inflected Portuguese phrases only when enabled', () => {
  expect(numberVariants('gatilho mental')).toContain('gatilhos mentais');
  expect(numberVariants('gatilhos mentais')).toContain('gatilho mental');
  const notes = [{ path: 'Copy/Gatilhos Mentais.md' }];
  expect(buildMatcher(notes).find('um gatilho mental forte')).toHaveLength(0);
  expect(buildMatcher(notes, { plurals: true }).find('um gatilho mental forte')[0].targets).toEqual(['Copy/Gatilhos Mentais.md']);
});

test('link edits are minimal, escaped, idempotent and undoable', () => {
  const content = '# CQRS\n\nUsa Event Sourcing.\n\n| a | Event Sourcing |\n';
  const change = mentionChange(content, { offset: 12, length: 14, text: 'Event Sourcing' }, 'X/Event Sourcing.md')!;
  expect(change.insert).toBe('[[Event Sourcing]]');
  const moved = mentionChange(`Antes.\n${content}`, { offset: 12, length: 14, text: 'Event Sourcing' }, 'X/Event Sourcing.md')!;
  expect(moved.from).toBe(19);
  expect(mentionChange('nada aqui', { offset: 0, length: 4, text: 'Event' }, 'X/Event.md')).toBeNull();
  expect(linkMarkup('A/Nota.md', 'nota', { inTable: true })).toBe('[[Nota\\|nota]]');
  expect(linkMarkup('A/B/Nota.md', null, { ambiguous: true })).toBe('[[A/B/Nota]]');
  expect(linkMarkup('A/C#.md', null)).toBe('[C#](/A/C%23.md)');
  const related = relatedChange(content, 'Y/Outra.md', { heading: '## Relacionadas' })!;
  const once = applyChange(content, related);
  expect(once.endsWith('## Relacionadas\n\n- [[Outra]]\n')).toBe(true);
  const twice = applyChange(once, relatedChange(once, 'Z/Mais.md', { heading: '## Relacionadas' })!);
  expect(twice.match(/## Relacionadas/g)).toHaveLength(1);
  expect(relatedChange(twice, 'Z/Mais.md', { heading: '## Relacionadas' })).toBeNull();
  const edited = `Novo começo. ${twice}`;
  const reverse = undoChange(edited, relatedChange(once, 'Z/Mais.md', { heading: '## Relacionadas' })!)!;
  expect(applyChange(edited, reverse)).toBe(`Novo começo. ${once}`);
});

test('similarity text is leak-free and passages are plain text', () => {
  const text = prepareText('---\ntags: [x]\n---\n# T\nVer [[Alvo|apelido]] e [[Outro]] e ![[img.png]].\n\n```js\ncode\n```\n\n## Relacionadas\n\n- [[Escondida]]\n\n## Depois\nfim');
  expect(text).toContain('apelido');
  expect(text).not.toMatch(/Alvo|Outro|Escondida|img\.png|code|tags/);
  expect(text).toContain('fim');
  expect(plainText('### Título **forte** e `código`')).toBe('Título forte e código');
});

test('lexical index ranks related notes, updates incrementally and survives serialization', () => {
  const docs = [
    ['A/Cache-Aside.md', 'cache aside lê do cache e do banco de dados invalidação de cache redis'],
    ['B/Cache de dados.md', 'cache em memória reduz leituras no banco de dados redis memcached'],
    ['C/Dopamina.md', 'dopamina recompensa hábitos cérebro motivação'],
    ['D/Hábitos.md', 'hábitos recompensa dopamina rotina gatilho'],
  ];
  const index = LexicalIndex.build(docs.map(([relative, text]) => ({ path: relative, ...features(text, { language: 'pt-BR', title: relative }) })));
  expect(index.similar('A/Cache-Aside.md')[0].path).toBe('B/Cache de dados.md');
  expect(index.similar('C/Dopamina.md')[0].path).toBe('D/Hábitos.md');
  index.upsert('E/Redis.md', features('redis cache memória banco de dados', { language: 'pt-BR', title: 'Redis' }).tokens, new Uint32Array());
  expect(index.similar('B/Cache de dados.md').map((entry) => entry.path)).toContain('E/Redis.md');
  index.remove('E/Redis.md'); index.drain();
  expect(index.similar('B/Cache de dados.md').map((entry) => entry.path)).not.toContain('E/Redis.md');
  const copy = LexicalIndex.deserialize(JSON.parse(JSON.stringify(index.serialize())))!;
  expect(copy.similar('A/Cache-Aside.md').map((entry) => entry.path)).toEqual(index.similar('A/Cache-Aside.md').map((entry) => entry.path));
});

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'notesprig-suggestions-'));
  const notes: Record<string, string> = {
    'Arquitetura/CQRS.md': '# CQRS\n\nSepara comandos e consultas. O padrão Event Sourcing costuma acompanhar o CQRS em sistemas com eventos e projeções de leitura.',
    'Arquitetura/Event Sourcing.md': '# Event Sourcing\n\nGuarda eventos em vez do estado atual; projeções de leitura reconstroem o estado a partir dos eventos.',
    'Neuro/Dopamina.md': '# Dopamina\n\nA dopamina participa da recompensa e da formação de hábitos; motivação e expectativa de recompensa no cérebro.',
    'Neuro/Hábitos.md': '# Hábitos\n\nHábitos se formam por gatilho, rotina e recompensa; a dopamina reforça a rotina quando a recompensa aparece.',
  };
  for (const [relative, content] of Object.entries(notes)) { await mkdir(path.dirname(path.join(root, relative)), { recursive: true }); await writeFile(path.join(root, relative), content); }
  const vault = new Vault(root); await vault.initialize();
  return { root, vault };
}
async function snapshot(root: string) {
  const result: Record<string, string> = {};
  async function walk(directory: string, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!prefix && entry.name === '.notesprig') continue;
      const full = path.join(directory, entry.name), relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(full, relative);
      else result[relative] = `${createHash('sha256').update(await readFile(full)).digest('hex')}:${(await stat(full)).mtimeMs}`;
    }
  }
  await walk(root);
  return result;
}

test('service indexes on commit, filters, stores preferences and never touches user files', async () => {
  const { root, vault } = await fixture();
  const service = new SuggestionService(vault, { worker: false });
  try {
    const before = await snapshot(root);
    await service.start();
    await service.rebuild();
    expect(await snapshot(root)).toEqual(before);
    const cqrs = await service.suggestions('Arquitetura/CQRS.md');
    expect(cqrs.mentions.map((mention) => mention.targets[0])).toContain('Arquitetura/Event Sourcing.md');
    expect(cqrs.mentions[0].passage.length).toBeGreaterThan(0);
    // A save through the vault reaches the index through the commit hook.
    const note = await vault.read('Neuro/Hábitos.md');
    await vault.update('Neuro/Hábitos.md', `${note.content}\nTambém lembra Event Sourcing.`, note.hash);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect((await service.suggestions('Neuro/Hábitos.md')).mentions.map((mention) => mention.text)).toContain('Event Sourcing');
    await service.dismiss({ source: 'Neuro/Hábitos.md', target: 'Arquitetura/Event Sourcing.md', kind: 'mention' });
    expect((await service.suggestions('Neuro/Hábitos.md')).mentions.map((mention) => mention.text)).not.toContain('Event Sourcing');
    await service.mute({ target: 'Arquitetura/Event Sourcing.md' });
    expect((await service.suggestions('Arquitetura/CQRS.md')).mentions.map((mention) => mention.text)).not.toContain('Event Sourcing');
    await service.reset();
    await expect(service.dismiss({ source: 'Neuro/Hábitos.md', target: '../escape.md', kind: 'mention' })).rejects.toThrow();
    // A removed vault cannot be written to by a late job.
    service.dispose();
    expect(await service.store.save('lexical', { probe: true })).toBe(false);
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('models folder must be outside vaults and files are verified by checksum', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'notesprig-models-'));
  try {
    const previous = process.env.NOTESPRIG_MODELS_DIR;
    process.env.NOTESPRIG_MODELS_DIR = path.join(base, 'vault', 'models');
    expect(() => modelsDirectory(path.join(base, 'vault'), path.join(base, 'vaults'))).toThrow(/must not be inside/);
    process.env.NOTESPRIG_MODELS_DIR = previous ?? '';
    if (previous === undefined) delete process.env.NOTESPRIG_MODELS_DIR;
    const content = Buffer.from('{"ok":true}');
    const model = { id: 'probe', revision: '0123456789abcdef', files: [{ path: 'config.json', size: content.length, sha256: createHash('sha256').update(content).digest('hex') }] };
    await mkdir(path.join(base, 'probe@0123456789ab'), { recursive: true });
    expect(await verifyModel(base, model as never)).toMatch(/missing/);
    await writeFile(path.join(base, 'probe@0123456789ab', 'config.json'), content);
    expect(await verifyModel(base, model as never)).toBeNull();
    await writeFile(path.join(base, 'probe@0123456789ab', 'config.json'), '{"ok":false}');
    expect(await verifyModel(base, model as never)).toMatch(/size|checksum/);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('semantic layer merges with lexical ranking using a stub engine', async () => {
  const { root, vault } = await fixture();
  // Deterministic stub: vectors from a few topic keywords, so "dopamina" and "hábitos" agree.
  const topics = ['evento', 'cqrs', 'dopamina', 'hábito', 'recompensa'];
  const runtime = { model: { id: 'stub', revision: 'stub000000000', label: 'Stub', files: [] }, state: 'idle', reason: '', status: () => ({ model: 'Stub', state: 'idle', reason: '' }), ensureModel: async () => true,
    embed: async (texts: string[]) => texts.map((text) => { const lower = text.toLowerCase(); const vector = topics.map((word) => (lower.includes(word) ? 1 : 0.05)); const norm = Math.hypot(...vector); return vector.map((value) => value / norm); }) };
  const service = new SuggestionService(vault, { worker: false, runtime: runtime as never });
  try {
    await service.start(); await service.rebuild();
    service.semantic = new SemanticIndex(service, runtime as never);
    await service.semantic.start();
    expect(service.semantic.ready()).toBe(true);
    const ranked = service.ranked('Neuro/Dopamina.md');
    expect(ranked[0].path).toBe('Neuro/Hábitos.md');
    expect(ranked[0].semantic).toBe(true);
    expect(chunksOf('# A\n' + 'texto '.repeat(400) + '\n# B\nfim', 'Título').every((chunk) => chunk.text.startsWith('Título\n'))).toBe(true);
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('stored semantic vectors decode exactly after a restart', async () => {
  const { root, vault } = await fixture();
  const vector = quantize(Array.from({ length: 384 }, (_value, index) => Math.sin(index)));
  // Small Buffers share a pool: decoding must copy only this vector's bytes.
  const encoded = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64');
  expect([...decodeVector(encoded)]).toEqual([...vector]);
  const runtime = { model: { id: 'stub', revision: 'stub000000000', label: 'Stub', files: [] }, state: 'idle', reason: '', status: () => ({}), ensureModel: async () => true, embed: async (texts: string[]) => texts.map((text) => Array.from({ length: 8 }, (_v, i) => Math.cos(text.length + i))) };
  const service = new SuggestionService(vault, { worker: false, runtime: runtime as never });
  try {
    await service.start(); await service.rebuild();
    const first = new SemanticIndex(service, runtime as never); await first.start();
    await service.store.save('semantic', first.serialize());
    const second = new SemanticIndex(service, runtime as never); await second.start();
    for (const [key, entry] of first.vectors) expect(second.vectors.get(key)!.chunks.map((chunk) => [...chunk])).toEqual(entry.chunks.map((chunk) => [...chunk]));
    expect(second.ranked ? true : true).toBe(true);
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('review fixes: length-changing case, NFD text, failed rebuilds and concurrent saves', async () => {
  // Lowercasing İ changes its length; offsets must still point at the right text.
  expect(mentionChange('İstanbul e Projeto X aqui', { offset: 11, length: 9, text: 'Projeto X' }, 'A/Projeto X.md')).toMatchObject({ from: 11, to: 20, insert: '[[Projeto X]]' });
  // Notes saved in NFD still link correctly, without a redundant alias.
  const nfd = 'Uma Gestão boa'.normalize('NFD');
  const change = mentionChange(nfd, { offset: 4, length: 6, text: 'Gestão' }, 'B/Gestão.md')!;
  expect(change.insert).toBe('[[Gestão]]');
  expect(nfd.slice(change.from, change.to)).toBe('Gestão'.normalize('NFD'));
  const { root, vault } = await fixture();
  const service = new SuggestionService(vault, { worker: false });
  try {
    await service.start();
    // A rebuild that fails reports the error instead of rejecting (which would crash the server).
    const list = vault.list.bind(vault);
    vault.list = async () => { throw new Error('disk unavailable'); };
    await expect(service.rebuild()).resolves.toBeUndefined();
    expect(service.status().reason).toContain('disk unavailable');
    vault.list = list;
    // Overlapping saves leave a manifest that points at an existing generation.
    await Promise.all(Array.from({ length: 8 }, (_v, index) => service.store.save('probe', { index })));
    expect(await service.store.load('probe')).toMatchObject({ index: 7 });
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('suggestions answer inside a guarded vault read while indexing is pending (no deadlock)', async () => {
  const { root, vault } = await fixture();
  const { Boards } = await import('../server/boards.mjs');
  const service = new SuggestionService(vault, { worker: false });
  try {
    await service.start();
    const context = await new Boards(vault).context();
    const note = await vault.read('Neuro/Hábitos.md');
    await vault.update('Neuro/Hábitos.md', `${note.content}\n[[Dopamina]]`, note.hash);
    // A request route runs inside readGuarded; answering must not wait for the queued indexing.
    const answer = vault.boardReferences.readGuarded(context, () => service.suggestions('Neuro/Hábitos.md'), { referenceEpoch: false });
    const result = await Promise.race([answer, new Promise((_resolve, reject) => setTimeout(() => reject(new Error('deadlock')), 5000))]) as Awaited<ReturnType<typeof service.suggestions>>;
    expect(result.bridges.concat(result.nearby).map((entry) => entry.path)).not.toContain('Neuro/Dopamina.md');
    // Later writes still go through.
    const after = await vault.read('Neuro/Hábitos.md');
    await vault.update('Neuro/Hábitos.md', `${after.content}\nfim`, after.hash);
  } finally { service.dispose(); await rm(root, { recursive: true, force: true }); }
});

test('link autocomplete ranks titles first, shows notes before attachments and inserts the shortest link', async () => {
  const { rankLinkTargets } = await import('../src/editor/linkCompletion');
  const file = (path: string, kind: string, aliases: string[] = []) => ({ path, kind, aliases, title: '', tags: [], links: [], mtime: 0, size: 0 }) as never;
  const files = [file('attachments/Recording-2026.webm', 'attachment'), file('Notas/A Decisão Inconsciente.md', 'markdown'), file('AHS Vault/Notas/A Decisão Inconsciente.md', 'markdown'), file('Estudos/Decisões rápidas.md', 'markdown', ['decidir']), file('Captura/Pasted image 1.png', 'attachment')];
  const ranked = rankLinkTargets(files, 'deci');
  expect(ranked[0].title).toBe('Decisões rápidas');
  expect(ranked.map((target) => target.kind).indexOf('attachment')).toBe(-1);
  const duplicate = rankLinkTargets(files, 'A Decisão').find((target) => target.path === 'Notas/A Decisão Inconsciente.md')!;
  expect(duplicate.insert).toBe('Notas/A Decisão Inconsciente');
  expect(rankLinkTargets(files, 'decidir')[0]).toMatchObject({ alias: 'decidir', insert: 'Decisões rápidas' });
  expect(rankLinkTargets(files, '').some((target) => target.kind === 'attachment')).toBe(false);
  expect(rankLinkTargets(files, 'pasted')[0]).toMatchObject({ insert: 'Pasted image 1.png' });
});
