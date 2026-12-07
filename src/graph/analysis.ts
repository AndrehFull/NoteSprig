import type { KnowledgeGraph, KnowledgeNode } from '../knowledge';
import { detectCommunities } from '../../shared/regions.mjs';

export type AnalyzedNode = KnowledgeNode & {
  /** Community index ordered by size (0 = largest), or -1 for isolated singletons. */
  cluster: number;
  /** PageRank normalized to 0..1 within the visible graph. */
  rank: number;
  /** Recency of the last edit, 1 = edited now, decaying towards 0 for old notes. */
  recency: number;
  /** Top-level folder, used by folder coloring. */
  folder: string;
};

export type Region = { id: number; size: number; hub: string; hubId: string };

export type GraphAnalysis = {
  nodes: AnalyzedNode[];
  edges: KnowledgeGraph['edges'];
  neighbors: Map<string, Set<string>>;
  regions: Region[];
};

const HALF_LIFE_DAYS = 60;

function adjacencyOf(graph: KnowledgeGraph) {
  const neighbors = new Map<string, Set<string>>();
  for (const node of graph.nodes) neighbors.set(node.id, new Set());
  for (const edge of graph.edges) {
    neighbors.get(edge.source)?.add(edge.target);
    neighbors.get(edge.target)?.add(edge.source);
  }
  return neighbors;
}

export { detectCommunities };

export function pageRank(ids: string[], neighbors: Map<string, Set<string>>, iterations = 40, damping = 0.85) {
  const count = ids.length || 1;
  let rank = new Map(ids.map((id) => [id, 1 / count]));
  for (let step = 0; step < iterations; step++) {
    const next = new Map(ids.map((id) => [id, (1 - damping) / count]));
    let dangling = 0;
    for (const id of ids) {
      const out = neighbors.get(id)!;
      if (!out.size) { dangling += rank.get(id)!; continue; }
      const share = (damping * rank.get(id)!) / out.size;
      for (const other of out) next.set(other, next.get(other)! + share);
    }
    for (const id of ids) next.set(id, next.get(id)! + (damping * dangling) / count);
    rank = next;
  }
  const max = Math.max(...rank.values(), 1e-9), min = Math.min(...rank.values(), 0);
  return new Map([...rank].map(([id, value]) => [id, max > min ? (value - min) / (max - min) : 0]));
}

export function analyzeGraph(graph: KnowledgeGraph, mtimes: Map<string, number>, now = Date.now()): GraphAnalysis {
  const neighbors = adjacencyOf(graph);
  const ids = graph.nodes.map((node) => node.id);
  const raw = detectCommunities(ids, neighbors);
  const sizes = new Map<number, number>();
  for (const value of raw.values()) sizes.set(value, (sizes.get(value) || 0) + 1);
  // Order regions by size so the palette assigns its clearest hues to the biggest areas.
  const ordered = [...sizes].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([value]) => value);
  const order = new Map(ordered.map((value, i) => [value, i]));
  const ranks = pageRank(ids, neighbors);
  const nodes: AnalyzedNode[] = graph.nodes.map((node) => {
    const mtime = node.path ? mtimes.get(node.path) : undefined;
    const age = mtime ? Math.max(0, now - mtime) / 86_400_000 : Infinity;
    return {
      ...node,
      cluster: order.get(raw.get(node.id)!) ?? -1,
      rank: ranks.get(node.id) || 0,
      recency: mtime ? Math.pow(0.5, age / HALF_LIFE_DAYS) : 0,
      folder: node.path?.includes('/') ? node.path.split('/')[0] : '',
    };
  });
  const regions: Region[] = ordered.map((_value, id) => {
    const members = nodes.filter((node) => node.cluster === id);
    const hub = members.reduce((best, node) => (node.rank > best.rank ? node : best), members[0]);
    return { id, size: members.length, hub: hub.label, hubId: hub.id };
  });
  return { nodes, edges: graph.edges, neighbors, regions };
}

/**
 * Spreading activation: breadth-first from a source, returning the hop at which each
 * node is reached and the tree edges the signal travels along.
 */
export function spreadActivation(source: string, neighbors: Map<string, Set<string>>, maxHops: number) {
  const hops = new Map([[source, 0]]);
  const paths: { from: string; to: string; hop: number }[] = [];
  let frontier = [source];
  for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
    const next: string[] = [];
    for (const id of frontier) for (const other of neighbors.get(id) || []) {
      if (hops.has(other)) continue;
      hops.set(other, hop);
      paths.push({ from: id, to: other, hop });
      next.push(other);
    }
    frontier = next;
  }
  return { hops, paths };
}
