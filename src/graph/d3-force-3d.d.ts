declare module 'd3-force-3d' {
  type Positional = { strength(value: number): Positional };
  export function forceX(x?: number): Positional;
  export function forceY(y?: number): Positional;
  export function forceZ(z?: number): Positional;
}
