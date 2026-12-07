import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type ForceCollide, type ForceLink, type ForceManyBody, type ForceX, type ForceY, type SimulationNodeDatum } from 'd3-force';
import { spreadActivation, type AnalyzedNode } from './analysis';
import { mix, readTheme, type Theme } from './palette';
import { colorFor, layoutCache, layoutSignature, prefersReducedMotion, sizeFor, strengthFor, type GraphController, type RendererOptions } from './settings';

type Node = AnalyzedNode & SimulationNodeDatum;
type Edge = { source: Node; target: Node };

const HOP_MS = 480;
const CYCLE_MS = 2300;

export function mount2D(canvas: HTMLCanvasElement, options: RendererOptions): GraphController {
  const { host, analysis, compact, focusPath, layoutKey } = options;
  const context = canvas.getContext('2d')!;
  const signature = layoutSignature(analysis);
  const cached = layoutCache.get(layoutKey);
  const reuse = cached?.ids === signature;
  const nodes: Node[] = analysis.nodes.map((node) => ({ ...node, ...(cached?.positions.get(node.id) || {}) }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: Edge[] = analysis.edges.map((edge) => ({ source: byId.get(edge.source)!, target: byId.get(edge.target)! }));
  const neighbors = analysis.neighbors;
  const reduced = prefersReducedMotion();
  let theme: Theme = readTheme();
  const font = getComputedStyle(document.documentElement).fontFamily || 'system-ui, sans-serif';

  let width = 1, height = 1, scale = compact ? 0.7 : 1, offsetX = 0, offsetY = 0;
  let hovered: Node | null = null;
  let activation: { hops: Map<string, number>; paths: { from: Node; to: Node; hop: number }[]; start: number } | null = null;
  let region: number | null = null;
  let gesture: { id: number; x: number; y: number; moved: boolean; node: Node | null } | null = null;
  let frame = 0;
  let disposed = false;
  let firstLayout = true;

  // Seed fresh layouts by region so related notes start together and the layout settles quickly.
  if (!reuse) {
    const regions = Math.max(1, analysis.regions.length);
    nodes.forEach((node, i) => {
      if (node.x !== undefined) return;
      const angle = node.cluster >= 0 ? (node.cluster / regions) * Math.PI * 2 : (i * 2.399963);
      const spread = node.cluster >= 0 ? 60 + Math.sqrt(regions) * 70 : 280 + (i % 7) * 25;
      node.x = Math.cos(angle) * spread + (Math.random() - 0.5) * 80;
      node.y = Math.sin(angle) * spread + (Math.random() - 0.5) * 80;
    });
  }

  const settings = options.settings;
  const radius = (node: Node) => sizeFor(node, settings(), compact);

  const simulation = forceSimulation(nodes)
    .force('link', forceLink<Node, Edge>(edges).id((node) => node.id))
    .force('charge', forceManyBody<Node>().distanceMax(1000).theta(0.85))
    .force('collide', forceCollide<Node>())
    .force('x', forceX<Node>(0))
    .force('y', forceY<Node>(0))
    .alphaDecay(0.026)
    .velocityDecay(0.38)
    .on('tick', redraw)
    .stop();

  function applyForces() {
    const value = settings();
    (simulation.force('link') as ForceLink<Node, Edge>).distance(value.distance).strength(value.linkForce);
    (simulation.force('charge') as ForceManyBody<Node>).strength(-value.repulsion);
    (simulation.force('collide') as ForceCollide<Node>).radius((node) => radius(node) + 5).strength(0.8);
    (simulation.force('x') as ForceX<Node>).strength(value.centerForce);
    (simulation.force('y') as ForceY<Node>).strength(value.centerForce);
  }
  applyForces();
  if (!reuse) {
    if (reduced) simulation.alpha(1).tick(300);
    else simulation.alpha(1).tick(40).alpha(0.45).restart();
  }

  function redraw() {
    if (!disposed && !frame) frame = requestAnimationFrame(draw);
  }

  function inFocus(node: Node) {
    if (region !== null) return node.cluster === region ? 1 : 0.12;
    if (!activation) return 1;
    const hop = activation.hops.get(node.id);
    return hop === undefined ? 0.1 : hop <= 1 ? 1 : 0.5;
  }

  function shape(ctx: CanvasRenderingContext2D, node: Node, r: number) {
    const x = node.x || 0, y = node.y || 0;
    ctx.beginPath();
    if (node.kind === 'tag') {
      ctx.moveTo(x, y - r * 1.15); ctx.lineTo(x + r * 1.15, y); ctx.lineTo(x, y + r * 1.15); ctx.lineTo(x - r * 1.15, y); ctx.closePath();
    }
    else if (node.kind === 'attachment') {
      const s = r * 0.95;
      ctx.roundRect(x - s, y - s, s * 2, s * 2, s * 0.35);
    }
    else ctx.arc(x, y, r, 0, Math.PI * 2);
  }

  function draw(now: number) {
    frame = 0;
    const ctx = context;
    const value = settings();
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(width / 2 + offsetX, height / 2 + offsetY);
    ctx.scale(scale, scale);
    const colors = new Map(nodes.map((node) => [node.id, colorFor(node, value, theme)]));
    const elapsed = activation ? (now - activation.start) % CYCLE_MS : 0;
    const lineWidth = value.linkWidth / Math.sqrt(scale);

    // Connections: fibres inside a region take its hue; bridges between regions stay neutral.
    for (const edge of edges) {
      const a = edge.source, b = edge.target;
      const focus = Math.min(inFocus(a), inFocus(b));
      const active = activation && (activation.hops.get(a.id) ?? 9) + (activation.hops.get(b.id) ?? 9) <= 1;
      const sameRegion = value.colorBy !== 'none' && colors.get(a.id) === colors.get(b.id) && a.kind === 'note' && b.kind === 'note';
      ctx.globalAlpha = (active ? 0.95 : focus < 1 ? focus * 0.6 : 0.55) * Math.min(strengthFor(a, value), strengthFor(b, value));
      ctx.strokeStyle = active ? colors.get(hovered!.id)! : sameRegion ? mix(theme.line, colors.get(a.id)!, theme.dark ? 0.42 : 0.5) : theme.line;
      ctx.lineWidth = active ? lineWidth * 1.6 : lineWidth;
      ctx.beginPath();
      ctx.moveTo(a.x || 0, a.y || 0);
      ctx.lineTo(b.x || 0, b.y || 0);
      ctx.stroke();
      if (value.arrows && !compact) {
        const angle = Math.atan2((b.y || 0) - (a.y || 0), (b.x || 0) - (a.x || 0));
        const tip = radius(b) + 2.5, size = 6 / Math.sqrt(scale);
        const x = (b.x || 0) - Math.cos(angle) * tip, y = (b.y || 0) - Math.sin(angle) * tip;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - Math.cos(angle - 0.42) * size, y - Math.sin(angle - 0.42) * size);
        ctx.lineTo(x - Math.cos(angle + 0.42) * size, y - Math.sin(angle + 0.42) * size);
        ctx.fill();
      }
    }

    // Suggested links: neutral long dashes (unresolved nodes use short dots), never part of the layout.
    const suggested = options.suggested?.() || [];
    if (suggested.length) {
      ctx.save();
      ctx.setLineDash([7 / Math.sqrt(scale), 5 / Math.sqrt(scale)]);
      ctx.lineWidth = Math.max(0.8, value.linkWidth) / Math.sqrt(scale);
      ctx.strokeStyle = theme.dark ? '#d9d3c7' : '#5f5a69';
      for (const edge of suggested) {
        const a = byId.get(edge.source), b = byId.get(edge.target);
        if (!a || !b) continue;
        ctx.globalAlpha = 0.6 * Math.min(inFocus(a), inFocus(b));
        ctx.beginPath(); ctx.moveTo(a.x || 0, a.y || 0); ctx.lineTo(b.x || 0, b.y || 0); ctx.stroke();
      }
      ctx.restore();
    }

    // Signal travelling outwards from the hovered note, hop by hop.
    if (activation && value.pulses && !reduced) {
      for (const path of activation.paths) {
        const progress = (elapsed - (path.hop - 1) * HOP_MS) / HOP_MS;
        if (progress <= 0 || progress >= 1) continue;
        const eased = 1 - Math.pow(1 - progress, 2);
        const fx = path.from.x || 0, fy = path.from.y || 0, tx = path.to.x || 0, ty = path.to.y || 0;
        const x = fx + (tx - fx) * eased, y = fy + (ty - fy) * eased;
        const tail = Math.max(0, eased - 0.22);
        const color = colors.get(hovered!.id)!;
        const gradient = ctx.createLinearGradient(fx + (tx - fx) * tail, fy + (ty - fy) * tail, x, y);
        gradient.addColorStop(0, `${color}00`);
        gradient.addColorStop(1, color);
        ctx.globalAlpha = path.hop === 1 ? 1 : 0.7;
        ctx.strokeStyle = gradient;
        ctx.lineWidth = lineWidth * 2.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(fx + (tx - fx) * tail, fy + (ty - fy) * tail);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.fillStyle = theme.pulse;
        ctx.beginPath();
        ctx.arc(x, y, (path.hop === 1 ? 2.2 : 1.6) / Math.sqrt(scale), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineCap = 'butt';
    }

    for (const node of nodes) {
      const r = radius(node);
      const focus = inFocus(node);
      const strength = strengthFor(node, value);
      const color = colors.get(node.id)!;
      const x = node.x || 0, y = node.y || 0;
      const isHovered = hovered?.id === node.id;
      // Soft halo around hubs: influence is visible before reading any label.
      if (value.glow && (node.rank > 0.3 || isHovered) && focus > 0.4) {
        const halo = r * (isHovered ? 4 : 2.6 + node.rank * 1.4);
        const gradient = ctx.createRadialGradient(x, y, r * 0.6, x, y, halo);
        gradient.addColorStop(0, `${color}${theme.dark ? '55' : '30'}`);
        gradient.addColorStop(1, `${color}00`);
        ctx.globalAlpha = focus * strength;
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(x, y, halo, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = focus * strength;
      shape(ctx, node, r);
      if (node.kind === 'unresolved' || node.kind === 'ambiguous') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.3 / scale;
        ctx.setLineDash(node.kind === 'unresolved' ? [2.2 / scale, 2.2 / scale] : []);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      else {
        ctx.fillStyle = isHovered ? mix(color, theme.dark ? '#ffffff' : '#000000', 0.25) : color;
        ctx.fill();
      }
      // Arrival ring: the node "fires" when the signal reaches it.
      if (activation && value.pulses && !reduced) {
        const hop = activation.hops.get(node.id);
        if (hop !== undefined) {
          const since = (elapsed - hop * HOP_MS) / 520;
          if (since > 0 && since < 1) {
            ctx.globalAlpha = (1 - since) * (hop <= 1 ? 0.9 : 0.55);
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.2 / scale;
            ctx.beginPath();
            ctx.arc(x, y, r + 2 + since * 9, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }
      if (node.id === focusPath) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = theme.accent;
        ctx.lineWidth = 1.2 / scale;
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Labels fade in with zoom; influential notes surface first, like recall cues.
    const fontSize = (compact ? 10 : 11.5) / Math.sqrt(scale);
    ctx.font = `${fontSize}px ${font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const candidates: { node: Node; alpha: number; forced: boolean; text: string; y: number; w: number }[] = [];
    for (const node of nodes) {
      const focus = inFocus(node);
      const hop = activation?.hops.get(node.id);
      const forced = hovered?.id === node.id || (hop !== undefined && hop <= 1) || (region !== null && focus === 1 && node.rank > 0.2);
      let alpha = forced ? 1 : value.labels && (!compact || scale > 0.8) ? Math.min(1, Math.max(0, (scale * (1 + node.rank * 2.4) - 0.85) / 0.3)) : 0;
      alpha *= forced ? 1 : focus * strengthFor(node, value);
      if (alpha < 0.04) continue;
      const text = node.label.length > 42 ? `${node.label.slice(0, 40)}…` : node.label;
      candidates.push({ node, alpha, forced, text, y: (node.y || 0) + radius(node) + 5 / Math.sqrt(scale), w: ctx.measureText(text).width });
    }
    // Greedy placement: forced and influential labels first, anything colliding is skipped.
    candidates.sort((a, b) => Number(b.forced) - Number(a.forced) || (hovered?.id === b.node.id ? 1 : 0) - (hovered?.id === a.node.id ? 1 : 0) || b.node.rank - a.node.rank);
    const cell = 60 / scale;
    const grid = new Map<string, { x0: number; x1: number; y0: number; y1: number }[]>();
    const placed = candidates.filter((item) => {
      const pad = 3 / scale;
      const box = { x0: (item.node.x || 0) - item.w / 2 - pad, x1: (item.node.x || 0) + item.w / 2 + pad, y0: item.y - pad, y1: item.y + fontSize + pad };
      const keys: string[] = [];
      for (let gx = Math.floor(box.x0 / cell); gx <= Math.floor(box.x1 / cell); gx++) for (let gy = Math.floor(box.y0 / cell); gy <= Math.floor(box.y1 / cell); gy++) keys.push(`${gx},${gy}`);
      const clash = keys.some((k) => grid.get(k)?.some((o) => box.x0 < o.x1 && box.x1 > o.x0 && box.y0 < o.y1 && box.y1 > o.y0));
      if (clash && !(item.forced && hovered?.id === item.node.id)) return false;
      for (const k of keys) { if (!grid.has(k)) grid.set(k, []); grid.get(k)!.push(box); }
      return true;
    });
    for (const { node, alpha, forced, text, y } of placed) {
      const focus = inFocus(node);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = theme.background;
      ctx.lineWidth = 3.2 / Math.sqrt(scale);
      ctx.strokeText(text, node.x || 0, y);
      ctx.fillStyle = forced ? theme.label : focus < 1 ? theme.labelDim : theme.label;
      ctx.fillText(text, node.x || 0, y);
    }
    ctx.globalAlpha = 1;
    if (activation && value.pulses && !reduced) redraw();
  }

  function setZoom(next: number, x = width / 2, y = height / 2) {
    const value = Math.max(0.06, Math.min(6, next));
    offsetX = x - width / 2 - ((x - width / 2 - offsetX) / scale) * value;
    offsetY = y - height / 2 - ((y - height / 2 - offsetY) / scale) * value;
    scale = value;
    options.onZoom(Math.round(scale * 100));
    redraw();
  }

  function fit() {
    if (!nodes.length) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const node of nodes) {
      const r = radius(node);
      minX = Math.min(minX, (node.x || 0) - r); maxX = Math.max(maxX, (node.x || 0) + r);
      minY = Math.min(minY, (node.y || 0) - r); maxY = Math.max(maxY, (node.y || 0) + r);
    }
    scale = Math.max(0.06, Math.min(compact ? 1 : 1.6, (width - 80) / (maxX - minX + 60), (height - 90) / (maxY - minY + 60)));
    offsetX = -((minX + maxX) / 2) * scale;
    offsetY = -((minY + maxY) / 2) * scale;
    options.onZoom(Math.round(scale * 100));
    redraw();
  }

  function setHover(node: Node | null) {
    if (node?.id === hovered?.id) return;
    hovered = node;
    activation = null;
    if (node) {
      const spread = spreadActivation(node.id, neighbors, compact ? 1 : 2);
      activation = { hops: spread.hops, paths: spread.paths.map((path) => ({ from: byId.get(path.from)!, to: byId.get(path.to)!, hop: path.hop })), start: performance.now() };
    }
    options.onHover(node);
    canvas.style.cursor = node ? 'pointer' : 'grab';
    redraw();
  }

  const observer = new ResizeObserver(([entry]) => {
    width = Math.max(1, entry.contentRect.width);
    height = Math.max(1, entry.contentRect.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (firstLayout) {
      firstLayout = false;
      if (reuse && cached?.view) {
        ({ scale, offsetX, offsetY } = cached.view);
        options.onZoom(Math.round(scale * 100));
        redraw();
      }
      else fit();
      // Re-fit once the animated settle has spread the layout out.
      if (!reuse && !reduced) setTimeout(() => { if (!disposed && !gesture) fit(); }, 900);
    }
    else redraw();
  });
  observer.observe(host);
  const themeObserver = new MutationObserver(() => { theme = readTheme(); redraw(); });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  function toWorld(x: number, y: number) { return { x: (x - width / 2 - offsetX) / scale, y: (y - height / 2 - offsetY) / scale }; }
  function hit(x: number, y: number) {
    const world = toWorld(x, y);
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (Math.hypot((node.x || 0) - world.x, (node.y || 0) - world.y) < radius(node) + 6 / scale) return node;
    }
    return null;
  }
  function suggestedAt(x: number, y: number) {
    const world = toWorld(x, y), tolerance = 6 / scale;
    let best: { edge: NonNullable<ReturnType<NonNullable<typeof options.suggested>>>[number]; distance: number } | null = null;
    for (const edge of options.suggested?.() || []) {
      const a = byId.get(edge.source), b = byId.get(edge.target); if (!a || !b) continue;
      const ax = a.x || 0, ay = a.y || 0, dx = (b.x || 0) - ax, dy = (b.y || 0) - ay, length = dx * dx + dy * dy || 1;
      const along = Math.max(0, Math.min(1, ((world.x - ax) * dx + (world.y - ay) * dy) / length));
      const distance = Math.hypot(world.x - (ax + along * dx), world.y - (ay + along * dy));
      if (distance < tolerance && (!best || distance < best.distance)) best = { edge, distance };
    }
    return best?.edge || null;
  }
  function position(event: PointerEvent | WheelEvent) { const rect = canvas.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; }
  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    const { x, y } = position(event);
    const node = hit(x, y);
    gesture = { id: event.pointerId, x, y, node, moved: false };
    canvas.setPointerCapture(event.pointerId);
    canvas.focus();
    if (node) { node.fx = node.x; node.fy = node.y; }
  }
  function pointerMove(event: PointerEvent) {
    const { x, y } = position(event);
    if (gesture && gesture.id === event.pointerId) {
      const dx = x - gesture.x, dy = y - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) > 3) {
        gesture.moved = true;
        if (gesture.node) simulation.alphaTarget(0.25).restart();
      }
      if (!gesture.moved) return;
      if (gesture.node) {
        const world = toWorld(x, y);
        gesture.node.fx = world.x;
        gesture.node.fy = world.y;
        if (reduced) { gesture.node.x = world.x; gesture.node.y = world.y; }
      }
      else { offsetX += dx; offsetY += dy; }
      gesture.x = x;
      gesture.y = y;
      redraw();
    }
    else setHover(hit(x, y));
  }
  function pointerUp(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    const previous = gesture;
    gesture = null;
    if (previous.node) {
      previous.node.fx = null;
      previous.node.fy = null;
      simulation.alphaTarget(0);
    }
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (event.type !== 'pointercancel' && !previous.moved && previous.node) options.onOpen(previous.node);
    else if (event.type !== 'pointercancel' && !previous.moved && options.onSuggestedClick) {
      const edge = suggestedAt(previous.x, previous.y);
      if (edge) options.onSuggestedClick(edge, event.clientX, event.clientY);
    }
  }
  function leave() { if (!gesture) setHover(null); }
  function wheel(event: WheelEvent) { event.preventDefault(); const { x, y } = position(event); setZoom(scale * Math.exp(-event.deltaY * 0.0015), x, y); }
  function keydown(event: KeyboardEvent) {
    if (event.key === '+' || event.key === '=') setZoom(scale * 1.2);
    else if (event.key === '-') setZoom(scale / 1.2);
    else if (event.key === 'Home' || event.key === '0') fit();
    else if (event.key.startsWith('Arrow')) {
      const step = event.shiftKey ? 100 : 30;
      if (event.key === 'ArrowLeft') offsetX += step;
      if (event.key === 'ArrowRight') offsetX -= step;
      if (event.key === 'ArrowUp') offsetY += step;
      if (event.key === 'ArrowDown') offsetY -= step;
      redraw();
    }
    else return;
    event.preventDefault();
  }
  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerUp);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('keydown', keydown);

  return {
    zoom: (factor) => setZoom(scale * factor),
    fit,
    refresh() {
      (simulation.force('collide') as ForceCollide<Node>).radius((node) => radius(node) + 5);
      redraw();
    },
    forces() {
      applyForces();
      if (reduced) { simulation.alpha(1).tick(220); redraw(); }
      else simulation.alpha(Math.max(simulation.alpha(), 0.7)).restart();
    },
    highlightRegion(next) { region = next; redraw(); },
    dispose() {
      layoutCache.set(layoutKey, { ids: signature, view: { scale, offsetX, offsetY }, positions: new Map(nodes.map((node) => [node.id, { x: node.x || 0, y: node.y || 0 }])) });
      disposed = true;
      simulation.stop();
      observer.disconnect();
      themeObserver.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', pointerUp);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('keydown', keydown);
    },
  };
}
