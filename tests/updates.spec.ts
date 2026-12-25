import { test, expect } from '@playwright/test';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UpdateService, newer } from '../server/updates.mjs';

const tags = (names: string[]) => async () => new Response(JSON.stringify(names.map((name) => ({ name }))), { status: 200 });

test('compares versions and finds the newest release tag', async () => {
  expect(newer('0.10.0', '0.9.9')).toBe(true);
  expect(newer('0.3.0', '0.3.0')).toBe(false);
  const service = new UpdateService({ fetchImpl: tags(['v0.2.0', 'v90.4.1', 'nightly', 'v90.4.0']) as never, env: {} });
  const status = await service.status();
  expect(status).toMatchObject({ latest: '90.4.1', available: true, oneClick: false });
  const off = new UpdateService({ fetchImpl: (async () => { throw new Error('should not be called'); }) as never, env: { NOTESPRIG_UPDATE_CHECK: 'off' } });
  expect(await off.status()).toMatchObject({ disabled: true, available: false });
});

test('one-click update saves a snapshot, then calls the updater with its token', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'notesprig-update-'));
  try {
    await mkdir(path.join(root, 'vault', '.notesprig', 'index'), { recursive: true });
    await writeFile(path.join(root, 'vault', 'Nota.md'), '# Nota');
    const calls: { url: string; auth: string | null }[] = [];
    const fetchImpl = async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes('api.github.com')) return tags(['v9.9.9'])();
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return new Response('', { status: 202 });
    };
    const service = new UpdateService({ defaultVault: path.join(root, 'vault'), vaultsDir: path.join(root, 'vaults'), fetchImpl: fetchImpl as never, env: { NOTESPRIG_UPDATER_URL: 'http://notesprig-updater:8080', NOTESPRIG_UPDATER_TOKEN: 'secret' } });
    const result = await service.apply();
    expect(result.to).toBe('9.9.9');
    expect(calls).toEqual([{ url: 'http://notesprig-updater:8080/v1/update?async=true', auth: 'Bearer secret' }]);
    expect((await readdir(path.join(root, 'backups'))).some((name) => name.startsWith('pre-update-') && name.endsWith('.tar.gz'))).toBe(true);
    await expect(new UpdateService({ fetchImpl: tags(['v9.9.9']) as never, env: {} }).apply()).rejects.toThrow(/not set up/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the update notice explains how to update, and one-click shows progress', async ({ page }) => {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  let oneClick = false;
  await page.route('**/api/update', (route) => route.fulfill({ json: { current: '0.3.0', latest: '0.4.0', available: true, notesUrl: 'https://example.com/changelog', oneClick, disabled: false, checkedAt: 1, error: '', updating: null } }));
  await page.route('**/api/update/apply', (route) => route.fulfill({ status: 202, json: { from: '0.3.0', to: '0.4.0', snapshot: 'pre-update.tar.gz' } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Atualização disponível' }).click();
  await expect(page.getByRole('heading', { name: 'NoteSprig 0.4.0 disponível' })).toBeVisible();
  await expect(page.locator('.update-commands')).toContainText('docker compose pull');
  await page.getByRole('button', { name: 'Lembrar depois' }).click();
  await expect(page.getByRole('button', { name: 'Atualização disponível' })).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('notesprig.update.dismissed'));
  oneClick = true;
  await page.reload();
  await page.getByRole('button', { name: 'Atualização disponível' }).click();
  await page.getByRole('button', { name: 'Atualizar agora' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Atualizando para 0.4.0' })).toBeVisible();
});

// Opens Settings from the ribbon once the app has loaded (a reload must finish before clicking).
async function openSettings(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Configurações', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Configurações', exact: true })).toBeVisible();
}

test('settings explain how to enable one-click updates only when the updater is missing', async ({ page }) => {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  let oneClick = false;
  await page.route('**/api/update', (route) => route.fulfill({ json: { current: '0.4.0', latest: '0.4.0', available: false, notesUrl: null, oneClick, disabled: false, checkedAt: 1, error: '', updating: null } }));
  await page.goto('/');
  await openSettings(page);
  await page.getByText('Ativar atualização com um clique').click();
  await expect(page.locator('.one-click-guide .update-commands')).toContainText('compose.updater.yaml');
  oneClick = true;
  await page.reload();
  await openSettings(page);
  await expect(page.getByText('Versão')).toBeVisible();
  await expect(page.getByText('Ativar atualização com um clique')).toHaveCount(0);
});
