import type { KnowledgeNode } from '../knowledge';
import { matchesQuery } from '../knowledge';
import type { AnalyzedNode, GraphAnalysis } from './analysis';
import { nodeColor, type ColorMode, type Theme } from './palette';

export type GraphSettings = {
  query: string;
  showTags: boolean;
  showUnresolved: boolean;
  showOrphans: boolean;
  showAttachments: boolean;
  depth: number;
  mode: '2d' | '3d';
  colorBy: ColorMode;
  sizeBy: 'links' | 'influence';
  memory: boolean;
  pulses: boolean;
  glow: boolean;
  rotate: boolean;
  suggested: boolean;
  labels: boolean;
  arrows: boolean;
  nodeSize: number;
  linkWidth: number;
  repulsion: number;
  distance: number;
  centerForce: number;
  linkForce: number;
  groups: { query: string; color: string }[];
};

export const defaultSettings: GraphSettings = {
  query: '', showTags: false, showUnresolved: true, showOrphans: true, showAttachments: false, depth: 1,
  mode: '2d', colorBy: 'regions', sizeBy: 'influence', memory: true, pulses: true, glow: true, rotate: false, suggested: false,
  labels: true, arrows: false, nodeSize: 4, linkWidth: 1, repulsion: 220, distance: 70,
  centerForce: 0.04, linkForce: 0.5, groups: [],
};

export const forceKeys = ['repulsion', 'distance', 'centerForce', 'linkForce'] as const;

export function readSettings(scope: string, compact: boolean): GraphSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(`notesprig.graph.${scope}`) || '{}');
    const merged: GraphSettings = { ...defaultSettings, ...stored, groups: Array.isArray(stored.groups) ? stored.groups : [] };
    if (!['2d', '3d'].includes(merged.mode)) merged.mode = '2d';
    if (!['regions', 'folders', 'types', 'none'].includes(merged.colorBy)) merged.colorBy = 'regions';
    if (!['links', 'influence'].includes(merged.sizeBy)) merged.sizeBy = 'influence';
    return compact ? { ...merged, query: '', showOrphans: true, mode: '2d' } : merged;
  }
  catch {
    return compact ? { ...defaultSettings } : defaultSettings;
  }
}

/** Color with user groups taking priority over the automatic coloring. */
export function colorFor(node: AnalyzedNode, settings: GraphSettings, theme: Theme) {
  const group = settings.groups.find((item) => item.query.trim() && matchesQuery(node, item.query));
  return group ? group.color : nodeColor(node, settings.colorBy, theme);
}

export function sizeFor(node: AnalyzedNode, settings: GraphSettings, compact: boolean) {
  const base = compact ? 3 : settings.nodeSize;
  return settings.sizeBy === 'influence' ? base + Math.sqrt(node.rank) * (compact ? 6 : 12) : base + Math.min(12, Math.sqrt(node.degree) * 1.4);
}

/** Notes fade with age like memories; structural nodes keep full strength. */
export function strengthFor(node: AnalyzedNode, settings: GraphSettings) {
  return settings.memory && node.kind === 'note' ? 0.38 + 0.62 * Math.max(node.recency, node.rank * 0.6) : 1;
}

export type RendererOptions = {
  host: HTMLDivElement;
  analysis: GraphAnalysis;
  settings: () => GraphSettings;
  focusPath?: string;
  compact: boolean;
  layoutKey: string;
  onOpen: (node: KnowledgeNode) => void;
  onHover: (node: AnalyzedNode | null) => void;
  onZoom: (percent: number | null) => void;
  /** Suggested links drawn as an overlay; never part of the layout, regions or ranking. */
  suggested?: () => SuggestedEdge[];
  onSuggestedClick?: (edge: SuggestedEdge, x: number, y: number) => void;
};
export type SuggestedEdge = { source: string; target: string; score: number };

export type GraphController = {
  zoom(factor: number): void;
  fit(): void;
  /** Re-read visual settings (colors, labels, sizes) without moving the layout. */
  refresh(): void;
  /** Apply force settings to the running simulation and reheat it. */
  forces(): void;
  highlightRegion(region: number | null): void;
  dispose(): void;
};

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Positions survive tab switches and renderer swaps. */
export const layoutCache = new Map<string, { ids: string; positions: Map<string, { x: number; y: number; z?: number }>; view?: { scale: number; offsetX: number; offsetY: number } }>();

export function layoutSignature(analysis: GraphAnalysis) {
  return JSON.stringify([analysis.nodes.map((node) => node.id), analysis.edges.map((edge) => [edge.source, edge.target])]);
}
