export type Mention = { key: string; targets: string[]; offset: number; length: number; text: string; count: number; passage: string };
export type Matcher = { size: number; targetsOf(key: string): string[]; find(content: string, options?: { source?: string; linked?: Set<string>; budgetMs?: number }): Mention[] };
export function titleOf(path: string): string;
export function numberVariants(phrase: string): string[];
export function isGenericTitle(key: string): boolean;
export function buildMatcher(notes: { path: string; aliases?: string[] }[], options?: { plurals?: boolean; excluded?: string[] }): Matcher;
export function frequentKeys(matcher: Matcher, contents: string[], share?: number): string[];
export function lowerAligned(text: string): string;
