import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
// @ts-ignore Native server implementation.
import { Vault } from '../server/vault.mjs';

async function fixture(run: (root: string) => Promise<void>) { const root = await mkdtemp(path.join(os.tmpdir(), 'notesprig-rename-history-')); try { await run(root); } finally { await rm(root, { recursive: true, force: true }); } }

test('moving a note with a long history keeps its versions and stays within the transaction budget', async () => fixture(async (root) => {
  const vault = new Vault(root); await vault.initialize(); await vault.folder('Destino');
  let note = await vault.create('Nota.md', '# v0');
  for (let i = 1; i <= 120; i++) { const result = await vault.update(note.path, `# v${i}`, note.hash); note = result.note; }
  await vault.create('Links.md', '[[Nota]]');
  const before = (await vault.versions('Nota.md')).length;
  expect(before).toBeGreaterThanOrEqual(99);
  const moved = await vault.rename('Nota.md', 'Destino/Nota.md');
  expect(moved.path).toBe('Destino/Nota.md');
  expect((await vault.read('Destino/Nota.md')).content).toBe('# v120');
  const after = await vault.versions('Destino/Nota.md');
  expect(after.length).toBeGreaterThanOrEqual(before);
  expect(after.length).toBeLessThanOrEqual(101);
}));

test('moving a folder with many notes works', async () => fixture(async (root) => {
  const vault = new Vault(root); await vault.initialize(); await vault.folder('Destino');
  for (let i = 0; i < 130; i++) await vault.create(`Pasta/Nota ${i}.md`, `# ${i}\n\n[[Nota ${(i + 1) % 130}]]`);
  const moved = await vault.rename('Pasta', 'Destino/Pasta');
  expect(moved.path).toBe('Destino/Pasta');
  expect((await vault.read('Destino/Pasta/Nota 7.md')).content).toContain('# 7');
  expect((await vault.versions('Destino/Pasta/Nota 7.md')).length).toBeGreaterThanOrEqual(1);
}));
