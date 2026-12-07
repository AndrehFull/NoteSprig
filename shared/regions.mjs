// Deterministic Louvain community detection shared by the graph view and the suggestion service.
/**
 * Louvain modularity optimisation (local moving + aggregation), deterministic for a
 * given node order so colors stay stable between renders.
 */
export function detectCommunities(ids, neighbors) {
  // Level-0 graph: integer nodes with weighted adjacency.
  let size = ids.length;
  let weights = ids.map(() => new Map());
  const index = new Map(ids.map((id, i) => [id, i]));
  ids.forEach((id, i) => {
    for (const other of neighbors.get(id) || []) {
      const j = index.get(other);
      if (j !== undefined && j !== i) weights[i].set(j, 1);
    }
  });
  let membership = ids.map((_id, i) => i); // original node -> current super node
  for (let level = 0; level < 6; level++) {
    // Aggregated self-loops already hold both endpoints of every internal edge.
    const degree = weights.map((row) => [...row.values()].reduce((sum, w) => sum + w, 0));
    const total = degree.reduce((sum, value) => sum + value, 0);
    if (!total) break;
    const community = Array.from({ length: size }, (_v, i) => i);
    const communityDegree = degree.slice();
    let moved = true;
    let improved = false;
    for (let pass = 0; moved && pass < 20; pass++) {
      moved = false;
      for (let node = 0; node < size; node++) {
        const current = community[node];
        const links = new Map();
        for (const [other, weight] of weights[node]) if (other !== node) links.set(community[other], (links.get(community[other]) || 0) + weight);
        communityDegree[current] -= degree[node];
        let best = current;
        let bestGain = (links.get(current) || 0) - (communityDegree[current] * degree[node]) / total;
        for (const [candidate, weight] of links) {
          const gain = weight - (communityDegree[candidate] * degree[node]) / total;
          if (gain > bestGain + 1e-12) { best = candidate; bestGain = gain; }
        }
        communityDegree[best] += degree[node];
        if (best !== current) { community[node] = best; moved = true; improved = true; }
      }
    }
    if (!improved) break;
    const renumber = new Map();
    for (const value of community) if (!renumber.has(value)) renumber.set(value, renumber.size);
    const next = Array.from({ length: renumber.size }, () => new Map());
    for (let node = 0; node < size; node++) {
      const a = renumber.get(community[node]);
      for (const [other, weight] of weights[node]) {
        const b = renumber.get(community[other]);
        next[a].set(b, (next[a].get(b) || 0) + weight);
      }
    }
    membership = membership.map((value) => renumber.get(community[value]));
    weights = next;
    size = renumber.size;
  }
  return new Map(ids.map((id, i) => [id, membership[i]]));
}
