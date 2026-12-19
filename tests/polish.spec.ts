import { test, expect, type Page } from '@playwright/test';

const dir = 'Polimento';
async function login(page: Page) {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Grafo global', exact: true })).toBeVisible();
}
test.beforeAll(async ({ request }) => {
  await request.post('/api/login', { data: { password: 'test-session-only' } });
  await request.post('/api/note', { data: { path: `${dir}/Origem.md`, content: '# Origem\n\nO projeto Atlas aparece aqui.\n' } });
  await request.post('/api/upload', { data: { path: `${dir}/Pasted image 1.png`, base64: Buffer.from('png').toString('base64') } });
});
test.afterAll(async ({ request }) => {
  await request.post('/api/login', { data: { password: 'test-session-only' } });
  await request.delete(`/api/note?path=${encodeURIComponent(dir)}`, { data: {} });
});

test('attachments are hidden from the file list until shown', async ({ page }) => {
  await login(page);
  const image = page.locator(`button.tree-file[title="${dir}/Pasted image 1.png"]`);
  await expect(page.locator(`button.tree-file[title="${dir}/Origem.md"]`)).toBeVisible();
  await expect(image).toHaveCount(0);
  await page.getByRole('button', { name: 'Mostrar imagens e anexos' }).click();
  await expect(image).toBeVisible();
  await page.reload();
  await expect(page.locator(`button.tree-file[title="${dir}/Pasted image 1.png"]`)).toBeVisible();
  await page.getByRole('button', { name: 'Ocultar imagens e anexos' }).click();
  await expect(page.locator(`button.tree-file[title="${dir}/Pasted image 1.png"]`)).toHaveCount(0);
});

test('rename edits the name without the path or extension', async ({ page }) => {
  await login(page);
  await page.locator(`button.tree-file[title="${dir}/Origem.md"]`).click();
  await page.getByRole('button', { name: 'Renomear nota' }).click();
  const name = page.getByLabel('Nome', { exact: true });
  await expect(name).toHaveValue('Origem');
  await expect(page.getByLabel('Pasta', { exact: true })).toHaveValue(dir);
  await name.fill('Origem renomeada');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Origem renomeada', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Renomear nota' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Origem');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Origem', exact: true })).toBeVisible();
});

test('a link typed by hand removes the matching suggestion at once', async ({ page }) => {
  await login(page);
  await page.request.post('/api/suggestions/reset', { data: {} });
  await page.locator(`button.tree-file[title="${dir}/Origem.md"]`).click();
  const section = page.getByRole('region', { name: 'Links sugeridos' });
  await expect(section.getByRole('button', { name: 'Ligar a Atlas' })).toBeVisible({ timeout: 15000 });
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nVer [[Atlas]].');
  await expect(section.getByRole('button', { name: 'Ligar a Atlas' })).toHaveCount(0, { timeout: 4000 });
});

test('drag and drop moves into the hovered folder and accepts files from the computer', async ({ page }) => {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  await page.request.post('/api/note', { data: { path: `${dir}/Mover/Arrastada.md`, content: '# x' } });
  await page.request.post('/api/note', { data: { path: `${dir}/Destino/Já aqui.md`, content: '# y' } });
  await login(page);
  const files = async () => (await (await page.request.get('/api/files')).json()).map((file: { path: string }) => file.path).filter((path: string) => path.startsWith(`${dir}/`));
  // Dropping on a file inside a folder targets that folder (not the vault root).
  await page.locator(`button.tree-file[title="${dir}/Mover/Arrastada.md"]`).dragTo(page.locator(`button.tree-file[title="${dir}/Destino/Já aqui.md"]`));
  await expect.poll(files).toContain(`${dir}/Destino/Arrastada.md`);
  // A folder cannot be dropped into itself.
  const destino = page.getByRole('treeitem', { name: 'Destino', exact: true });
  await destino.locator('.tree-folder').first().dragTo(page.locator(`button.tree-file[title="${dir}/Destino/Já aqui.md"]`));
  await page.waitForTimeout(800);
  expect(await files()).toContain(`${dir}/Destino/Já aqui.md`);
  // Files dragged from the computer: Markdown becomes a note, anything else an attachment in that folder.
  await destino.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# Importada\n'], 'Importada.md', { type: 'text/markdown' }));
    transfer.items.add(new File(['abc'], 'foto.png', { type: 'image/png' }));
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect.poll(files).toEqual(expect.arrayContaining([`${dir}/Destino/Importada.md`, `${dir}/Destino/foto.png`]));
});

test('the inline title renames the note on Enter and Escape cancels', async ({ page }) => {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  await page.request.post('/api/note', { data: { path: `${dir}/Titulo antigo.md`, content: '# Conteúdo\n\nTexto.\n' } });
  await login(page);
  await page.locator(`button.tree-file[title="${dir}/Titulo antigo.md"]`).click();
  const title = page.getByLabel('Título da nota');
  await expect(title).toHaveValue('Titulo antigo');
  await title.fill('Nao vale');
  await title.press('Escape');
  await expect(title).toHaveValue('Titulo antigo');
  await title.fill('Titulo novo');
  await title.press('Enter');
  await expect(page.getByRole('tab', { name: 'Titulo novo', exact: true })).toBeVisible();
  await expect.poll(async () => (await page.request.get(`/api/note?path=${encodeURIComponent(`${dir}/Titulo novo.md`)}`)).status()).toBe(200);
});
