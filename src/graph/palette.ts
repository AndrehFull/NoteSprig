import type { AnalyzedNode } from './analysis';

export type ColorMode = 'regions' | 'folders' | 'types' | 'none';

// Hand-tuned hues with similar perceived lightness, ordered for maximum contrast between
// neighbouring regions. Dark variants glow on dark backgrounds; light variants hold contrast on white.
const DARK = ['#e0b07a', '#86c5a4', '#82a9e0', '#e08f9c', '#cdbb62', '#ab9ae6', '#6fc3c7', '#e39a72', '#a8c46e', '#d494cc'];
const LIGHT = ['#a8692a', '#2f8a5f', '#3d6bb3', '#b2475c', '#8a7716', '#6a54b8', '#1f8489', '#b35a2c', '#5c7f1f', '#9c4a90'];

export type Theme = {
  dark: boolean;
  background: string;
  line: string;
  lineDim: string;
  label: string;
  labelDim: string;
  neutral: string;
  unresolved: string;
  accent: string;
  pulse: string;
};

export function readTheme(): Theme {
  const dark = document.documentElement.dataset.theme !== 'light';
  const styles = getComputedStyle(document.documentElement);
  return dark
    ? { dark, background: styles.getPropertyValue('--bg').trim() || '#1e1e1e', line: '#4a4753', lineDim: '#2c2a31', label: '#cfcbd6', labelDim: '#6d6977', neutral: '#aaa6b5', unresolved: '#625f6b', accent: styles.getPropertyValue('--accent').trim() || '#a78bfa', pulse: '#fff4dc' }
    : { dark, background: styles.getPropertyValue('--bg').trim() || '#ffffff', line: '#c4bdd0', lineDim: '#ece8f1', label: '#3f3a48', labelDim: '#b0a9ba', neutral: '#7d7689', unresolved: '#b9b3c3', accent: styles.getPropertyValue('--accent').trim() || '#7854bb', pulse: '#2a2433' };
}

function hash(value: string) {
  let result = 2166136261;
  for (let i = 0; i < value.length; i++) result = Math.imul(result ^ value.charCodeAt(i), 16777619);
  return result >>> 0;
}

export function hue(index: number, theme: Theme) {
  const list = theme.dark ? DARK : LIGHT;
  return list[((index % list.length) + list.length) % list.length];
}

export function nodeColor(node: AnalyzedNode, mode: ColorMode, theme: Theme) {
  if (node.kind === 'unresolved') return theme.unresolved;
  if (node.kind === 'ambiguous') return theme.dark ? '#e2b86f' : '#a87a1d';
  if (mode === 'types') return node.kind === 'tag' ? hue(1, theme) : node.kind === 'attachment' ? hue(2, theme) : theme.neutral;
  if (mode === 'folders') return node.folder ? hue(hash(node.folder), theme) : theme.neutral;
  if (mode === 'regions') return node.cluster >= 0 ? hue(node.cluster, theme) : theme.neutral;
  return theme.neutral;
}

/** Mix a hex color with another, `amount` = 0 keeps the first. */
export function mix(a: string, b: string, amount: number) {
  const parse = (value: string) => {
    const hex = value.replace('#', '');
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) || 0);
  };
  const [x, y] = [parse(a), parse(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * amount).toString(16).padStart(2, '0')).join('')}`;
}
