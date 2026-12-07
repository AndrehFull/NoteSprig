import { test, expect, type Page } from '@playwright/test';

const source = 'Fonte sugestoes.md';
async function login(page: Page) {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  await page.request.post('/api/suggestions/reset', { data: {} });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Grafo global', exact: true })).toBeVisible();
}
async function saved(page: Page) { return (await (await page.request.get(`/api/note?path=${encodeURIComponent(source)}`)).json()).content as string; }

test.beforeAll(async ({ request }) => {
  await request.post('/api/login', { data: { password: 'test-session-only' } });
  await request.post('/api/note', { data: { path: source, content: '# Fonte\n\nO projeto Atlas organiza tudo.\n\nMais texto para a nota de exemplo.\n' } });
});
test.afterAll(async ({ request }) => {
  await request.post('/api/login', { data: { password: 'test-session-only' } });
  await expect.poll(async () => { await request.delete(`/api/note?path=${encodeURIComponent(source)}`, { data: {} }); return (await request.get(`/api/note?path=${encodeURIComponent(source)}`)).status(); }, { timeout: 15000 }).toBe(404);
});

test('suggested links write nothing until Link, and Link is undoable with Ctrl+Z', async ({ page }) => {
  await login(page);
  const writes: string[] = [];
  page.on('request', (request) => { if (['PUT', 'POST'].includes(request.method()) && new URL(request.url()).pathname === '/api/note') writes.push(request.method()); });
  await page.locator(`button.tree-file[title="${source}"]`).click();
  const section = page.getByRole('region', { name: 'Links sugeridos' });
  const link = section.getByRole('button', { name: 'Ligar a Atlas' });
  await expect(link).toBeVisible({ timeout: 15000 });
  await expect(section.getByText('Menções sem link')).toBeVisible();
  await page.waitForTimeout(1500);
  expect(writes).toEqual([]);
  await link.click();
  await expect(page.locator('.action-toast')).toContainText('Ligada a Atlas');
  await expect.poll(() => saved(page), { timeout: 10000 }).toContain('[[Atlas]]');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+z');
  await expect.poll(() => saved(page), { timeout: 10000 }).not.toContain('[[Atlas]]');
});

test('dismissing keeps keyboard focus in the list and mentions follow unsaved text offline', async ({ page, context }) => {
  await login(page);
  await page.locator(`button.tree-file[title="${source}"]`).click();
  const section = page.getByRole('region', { name: 'Links sugeridos' });
  await expect(section.getByRole('button', { name: 'Ligar a Atlas' })).toBeVisible({ timeout: 15000 });
  await section.getByRole('button', { name: 'Dispensar Atlas' }).focus();
  await page.keyboard.press('Enter');
  await expect(section.getByRole('button', { name: 'Ligar a Atlas' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.suggested-links')))).toBe(true);
  // Offline, unlinked mentions are still found in the text on screen.
  await context.setOffline(true);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nVer também Ligações para contexto.');
  await expect(section.getByRole('button', { name: 'Ligar a Ligações' })).toBeVisible({ timeout: 10000 });
  await context.setOffline(false);
  // Let the offline draft finish syncing so cleanup does not race with it.
  await expect.poll(() => saved(page), { timeout: 15000 }).toContain('Ver também Ligações');
});
