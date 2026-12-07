export type Change = { from: number; to: number; insert: string; removed: string };
export function linkMarkup(targetPath: string, display: string | null, options?: { ambiguous?: boolean; inTable?: boolean }): string;
export function mentionChange(content: string, mention: { offset: number; length: number; text: string }, targetPath: string, options?: { ambiguous?: boolean }): Change | null;
export function linksTo(content: string, targetPath: string): boolean;
export function relatedChange(content: string, targetPath: string, options?: { heading?: string; ambiguous?: boolean }): Change | null;
export function applyChange(content: string, change: { from: number; to: number; insert: string }): string;
export function undoChange(content: string, change: Change): { from: number; to: number; insert: string } | null;
