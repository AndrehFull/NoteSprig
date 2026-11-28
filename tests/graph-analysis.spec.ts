import { test, expect, type Page } from '@playwright/test';
import { analyzeGraph, spreadActivation } from '../src/graph/analysis';
import type { KnowledgeGraph, KnowledgeNode } from '../src/knowledge';

const node = (id: string): KnowledgeNode => ({ id, path: `${id}.md`, label: id, kind: 'note', tags: [], degree: 0 });
function clique(prefix: string, size: number) {
  const ids = Array.from({ length: size }, (_v, i) => `${prefix}${i}`);
  const edges = ids.flatMap((a, i) => ids.slice(i + 1).map((b) => ({ source: a, target: b })));
  return { ids, edges };
}

test('detects separate regions joined by a single bridge and ranks hubs', () => {
  const a = clique('a', 6), b = clique('b', 5);
  const graph: KnowledgeGraph = {
    nodes: [...a.ids, ...b.ids, 'hub', 'lonely'].map(node),
    edges: [...a.edges, ...b.edges, { source: 'a0', target: 'b0' }, ...a.ids.map((id) => ({ source: 'hub', target: id }))],
  };
  const now = Date.now();
  const analysis = analyzeGraph(graph, new Map([['a0.md', now], ['b1.md', now - 365 * 86_400_000]]), now);
  const cluster = (id: string) => analysis.nodes.find((item) => item.id === id)!.cluster;
  expect(analysis.regions).toHaveLength(2);
  expect(new Set(a.ids.map(cluster)).size).toBe(1);
  expect(new Set(b.ids.map(cluster)).size).toBe(1);
  expect(cluster('a1')).not.toBe(cluster('b1'));
  expect(cluster('lonely')).toBe(-1);
  // The largest region is listed first and named after its most influential note.
  expect(analysis.regions[0].size).toBeGreaterThan(analysis.regions[1].size);
  expect(['hub', 'a0']).toContain(analysis.regions[0].hubId);
  const rank = (id: string) => analysis.nodes.find((item) => item.id === id)!.rank;
  expect(rank('a0')).toBe(1);
  expect(rank('lonely')).toBeLessThan(rank('b2'));
  const recency = (id: string) => analysis.nodes.find((item) => item.id === id)!.recency;
  expect(recency('a0')).toBeCloseTo(1, 3);
  expect(recency('b1')).toBeLessThan(0.05);
});

test('spreading activation reaches neighbours hop by hop without revisiting nodes', () => {
  const neighbors = new Map<string, Set<string>>([
    ['s', new Set(['x', 'y'])], ['x', new Set(['s', 'y', 'z'])], ['y', new Set(['s', 'x'])], ['z', new Set(['x', 'far'])], ['far', new Set(['z'])],
  ]);
  const { hops, paths } = spreadActivation('s', neighbors, 2);
  expect(Object.fromEntries(hops)).toEqual({ s: 0, x: 1, y: 1, z: 2 });
  expect(paths).toEqual([{ from: 's', to: 'x', hop: 1 }, { from: 's', to: 'y', hop: 1 }, { from: 'x', to: 'z', hop: 2 }]);
});

async function login(page: Page) {
  await page.request.post('/api/login', { data: { password: 'test-session-only' } });
  await page.goto('/');
  await expect(page.getByRole('tab', { name: 'Grafo global', exact: true })).toBeVisible();
}

test('force settings move the layout immediately', async ({ page }) => {
  await login(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const graph = page.getByRole('region', { name: 'Grafo global', exact: true });
  const canvas = graph.locator('canvas');
  await graph.getByRole('button', { name: 'Configurações do grafo', exact: true }).click();
  await page.getByText('Forças', { exact: true }).click();
  const snapshot = () => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL());
  const before = await snapshot();
  await page.getByLabel('Repulsão', { exact: true }).fill('800');
  await expect.poll(snapshot).not.toBe(before);
  const spread = await snapshot();
  await page.getByLabel('Distância dos links', { exact: true }).fill('20');
  await expect.poll(snapshot).not.toBe(spread);
});

test('switches between the 2D and 3D views and keeps the choice', async ({ page }) => {
  await login(page);
  const graph = page.getByRole('region', { name: 'Grafo global', exact: true });
  await expect(graph).toHaveAttribute('data-mode', '2d');
  await expect(graph.getByRole('navigation', { name: 'Regiões' })).toBeVisible();
  await graph.getByRole('button', { name: '3D', exact: true }).click();
  // Browsers without WebGL fall back to 2D with an explanation instead of an empty view.
  await expect.poll(async () => {
    if (await graph.locator('.graph-surface-3d canvas').count()) return '3d';
    if (await graph.locator('.graph-notice').count()) return 'fallback';
    return 'pending';
  }, { timeout: 15000 }).not.toBe('pending');
  if (await graph.locator('.graph-surface-3d canvas').count()) {
    await page.reload();
    await expect(page.getByRole('region', { name: 'Grafo global', exact: true })).toHaveAttribute('data-mode', '3d');
    await page.getByRole('region', { name: 'Grafo global', exact: true }).getByRole('button', { name: '2D', exact: true }).click();
  }
  await expect(page.getByRole('region', { name: 'Grafo global', exact: true }).locator('canvas')).toBeVisible();
});
