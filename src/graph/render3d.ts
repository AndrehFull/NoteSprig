import ForceGraph3D from '3d-force-graph';
import { forceX, forceY, forceZ } from 'd3-force-3d';
import * as THREE from 'three';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { spreadActivation, type AnalyzedNode } from './analysis';
import { mix, readTheme, type Theme } from './palette';
import { colorFor, layoutCache, layoutSignature, prefersReducedMotion, sizeFor, strengthFor, type GraphController, type RendererOptions } from './settings';

type Node = AnalyzedNode & { x?: number; y?: number; z?: number; fx?: number; fy?: number; fz?: number };
type Link = { source: string | Node; target: string | Node };
type Visual = { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial; halo: THREE.Sprite; haloMaterial: THREE.SpriteMaterial; label: CSS2DObject; element: HTMLDivElement };

const endpoint = (value: string | Node) => (typeof value === 'string' ? value : value.id);
const HOP_MS = 520;

function rgba(hex: string, alpha: number) {
  const value = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) || 0);
  return `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
}

/** Soft radial falloff used for node halos; additive blending makes overlapping halos glow. */
function haloTexture() {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,0.9)');
  gradient.addColorStop(0.18, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(0.5, 'rgba(255,255,255,0.1)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function webglAvailable() {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  }
  catch {
    return false;
  }
}

export function mount3D(options: RendererOptions): GraphController {
  const { host, analysis, layoutKey } = options;
  const key = `${layoutKey}:3d`;
  const signature = layoutSignature(analysis);
  const cached = layoutCache.get(key);
  const settings = options.settings;
  const reduced = prefersReducedMotion();
  let theme: Theme = readTheme();
  let hovered: Node | null = null;
  let hops: Map<string, number> | null = null;
  let region: number | null = null;
  let timers: number[] = [];
  let pulseLoop = 0;
  let fitted = false;

  const nodes: Node[] = analysis.nodes.map((node) => ({ ...node, ...(cached?.ids === signature ? cached.positions.get(node.id) || {} : {}) }));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const links: Link[] = analysis.edges.map((edge) => ({ source: edge.source, target: edge.target }));
  const linkIndex = new Map<string, Link>();
  for (const link of links) {
    linkIndex.set(`${endpoint(link.source)}\n${endpoint(link.target)}`, link);
    linkIndex.set(`${endpoint(link.target)}\n${endpoint(link.source)}`, link);
  }

  const labels = new CSS2DRenderer();
  const graph = new ForceGraph3D(host, { controlType: 'orbit', extraRenderers: [labels as never], rendererConfig: { antialias: true, alpha: false } });
  const geometry = new THREE.SphereGeometry(1, 20, 14);
  const tagGeometry = new THREE.OctahedronGeometry(1.25);
  const fileGeometry = new THREE.BoxGeometry(1.5, 1.5, 1.5);
  const halo = haloTexture();
  const visuals = new Map<string, Visual>();
  const topLabels = new Set([...nodes].sort((a, b) => b.rank - a.rank).slice(0, Math.min(24, Math.ceil(nodes.length * 0.12))).map((node) => node.id));

  function focusOf(node: Node) {
    if (region !== null) return node.cluster === region ? 1 : 0.1;
    if (!hops) return 1;
    const hop = hops.get(node.id);
    return hop === undefined ? 0.08 : hop <= 1 ? 1 : 0.45;
  }

  function visualFor(node: Node) {
    const material = new THREE.MeshBasicMaterial({ transparent: true });
    const mesh = new THREE.Mesh(node.kind === 'tag' ? tagGeometry : node.kind === 'attachment' ? fileGeometry : geometry, material);
    const element = document.createElement('div');
    element.className = 'graph3d-label';
    element.textContent = node.label.length > 42 ? `${node.label.slice(0, 40)}…` : node.label;
    const label = new CSS2DObject(element);
    label.center.set(0.5, -0.6);
    mesh.add(label);
    const haloMaterial = new THREE.SpriteMaterial({ map: halo, transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(haloMaterial);
    mesh.add(sprite);
    const visual = { mesh, material, halo: sprite, haloMaterial, label, element };
    visuals.set(node.id, visual);
    paint(node, visual);
    return mesh;
  }

  function paint(node: Node, visual: Visual) {
    const value = settings();
    const focus = focusOf(node);
    const color = colorFor(node, value, theme);
    const unresolved = node.kind === 'unresolved' || node.kind === 'ambiguous';
    const lit = hovered?.id === node.id ? mix(color, theme.dark ? '#ffffff' : '#000000', 0.3) : color;
    visual.material.color.set(lit);
    visual.material.wireframe = unresolved;
    visual.material.opacity = Math.max(0.06, focus * strengthFor(node, value));
    visual.mesh.scale.setScalar(sizeFor(node, value, false) * 0.55);
    const glow = value.glow && !unresolved ? (hovered?.id === node.id ? 1 : 0.3 + node.rank * 0.7) * focus * strengthFor(node, value) : 0;
    visual.halo.visible = glow > 0.02;
    visual.haloMaterial.color.set(color);
    visual.haloMaterial.blending = theme.dark ? THREE.AdditiveBlending : THREE.NormalBlending;
    visual.haloMaterial.opacity = theme.dark ? glow : glow * 0.45;
    visual.haloMaterial.needsUpdate = true;
    visual.halo.scale.setScalar(hovered?.id === node.id ? 9 : 4.5 + node.rank * 4);
    const forced = hovered?.id === node.id || (hops?.get(node.id) ?? 9) <= 1;
    const show = forced || (value.labels && focus > 0.5 && (topLabels.has(node.id) || (region !== null && node.rank > 0.15)));
    visual.label.visible = show;
    visual.element.classList.toggle('strong', forced);
    visual.element.style.opacity = String(forced ? 1 : Math.min(1, 0.5 + node.rank) * strengthFor(node, value));
  }

  function linkColor(link: Link) {
    const value = settings();
    const a = nodeById.get(endpoint(link.source));
    const b = nodeById.get(endpoint(link.target));
    if (!a || !b) return theme.line;
    const active = hops && (hops.get(a.id) ?? 9) + (hops.get(b.id) ?? 9) <= 1;
    const focus = Math.min(focusOf(a), focusOf(b));
    const color = active && hovered ? colorFor(hovered, value, theme) : a.cluster === b.cluster && a.cluster >= 0 && value.colorBy === 'regions' ? mix(theme.line, colorFor(a, value, theme), 0.55) : theme.line;
    const alpha = (active ? 1 : focus < 1 ? focus * 0.5 : 0.55) * Math.min(strengthFor(a, value), strengthFor(b, value));
    return rgba(color, alpha);
  }

  function repaint() {
    for (const [id, visual] of visuals) { const node = nodeById.get(id); if (node) paint(node, visual); }
    graph.linkColor(linkColor as never);
    graph.linkWidth((link: object) => (hops && (hops.get(endpoint((link as Link).source)) ?? 9) + (hops.get(endpoint((link as Link).target)) ?? 9) <= 1 ? settings().linkWidth * 0.9 : 0) as never);
  }

  function clearPulses() {
    timers.forEach((timer) => clearTimeout(timer));
    timers = [];
    clearInterval(pulseLoop);
    pulseLoop = 0;
  }

  function firePulses(source: Node) {
    const spread = spreadActivation(source.id, analysis.neighbors, 2);
    for (const path of spread.paths) {
      const link = linkIndex.get(`${path.from}\n${path.to}`);
      if (link) timers.push(window.setTimeout(() => graph.emitParticle(link as never), (path.hop - 1) * HOP_MS));
    }
  }

  function setHover(node: Node | null) {
    if (node?.id === hovered?.id) return;
    hovered = node;
    hops = node ? spreadActivation(node.id, analysis.neighbors, 2).hops : null;
    clearPulses();
    if (node && settings().pulses && !reduced) {
      firePulses(node);
      pulseLoop = window.setInterval(() => hovered && firePulses(hovered), 2100);
    }
    host.style.cursor = node ? 'pointer' : 'grab';
    options.onHover(node);
    applyRotation();
    repaint();
  }

  function applyForces() {
    const value = settings();
    const link = graph.d3Force('link') as unknown as { distance(v: number): unknown; strength(v: number): unknown };
    link.distance(value.distance);
    link.strength(value.linkForce);
    (graph.d3Force('charge') as unknown as { strength(v: number): unknown; distanceMax(v: number): unknown }).strength(-value.repulsion * 0.9);
    graph.d3Force('center', null);
    graph.d3Force('x', forceX(0).strength(value.centerForce) as never);
    graph.d3Force('y', forceY(0).strength(value.centerForce) as never);
    graph.d3Force('z', forceZ(0).strength(value.centerForce) as never);
  }

  function applyRotation() {
    const controls = graph.controls() as { autoRotate: boolean; autoRotateSpeed: number };
    controls.autoRotate = settings().rotate && !reduced && !hovered;
    controls.autoRotateSpeed = 0.45;
  }

  function applyAtmosphere() {
    // Depth fog: distant nodes recede into the background, which makes the volume readable.
    graph.scene().fog = new THREE.Fog(theme.background, 1, 2);
    graph.backgroundColor(theme.background);
    updateFog();
  }

  // Fog follows the camera: the near half of the graph stays crisp and the far side recedes.
  function updateFog() {
    const fog = graph.scene().fog as THREE.Fog | null;
    if (!fog) return;
    const target = (graph.controls() as { target: THREE.Vector3 }).target;
    const distance = graph.camera().position.distanceTo(target);
    fog.near = distance * 0.85;
    fog.far = distance * 2.4;
  }



  // Suggested links overlay: dashed segments updated every simulation tick, outside the force layout.
  const overlayMaterial = new THREE.LineDashedMaterial({ color: theme.dark ? 0xd9d3c7 : 0x5f5a69, dashSize: 4, gapSize: 3, transparent: true, opacity: 0.55 });
  const overlay = new THREE.LineSegments(new THREE.BufferGeometry(), overlayMaterial);
  overlay.frustumCulled = false;
  graph.scene().add(overlay);
  function updateOverlay() {
    const edges = (options.suggested?.() || []).filter((edge) => nodeById.has(edge.source) && nodeById.has(edge.target));
    const positions = new Float32Array(edges.length * 6);
    edges.forEach((edge, index) => { const a = nodeById.get(edge.source)!, b = nodeById.get(edge.target)!; positions.set([a.x || 0, a.y || 0, a.z || 0, b.x || 0, b.y || 0, b.z || 0], index * 6); });
    overlay.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    overlay.computeLineDistances();
    overlay.visible = edges.length > 0;
  }

  graph
    .onEngineTick(updateOverlay)
    .backgroundColor(theme.background)
    .showNavInfo(false)
    .nodeId('id')
    .nodeLabel(() => '')
    .nodeThreeObject((node: object) => visualFor(node as Node))
    .linkOpacity(1)
    .linkDirectionalParticleWidth(1.8)
    .linkDirectionalParticleResolution(6)
    .linkDirectionalParticleSpeed(0.028)
    .linkDirectionalParticleColor(() => (hovered ? mix(colorFor(hovered, settings(), theme), theme.pulse, 0.45) : theme.pulse))
    .linkDirectionalArrowLength(() => (settings().arrows ? 3.2 : 0))
    .linkDirectionalArrowRelPos(1)
    .warmupTicks(cached?.ids === signature ? 0 : reduced ? 220 : 40)
    .cooldownTicks(reduced ? 0 : 260)
    .d3AlphaDecay(0.024)
    .d3VelocityDecay(0.36)
    .onNodeHover((node: object | null) => setHover(node as Node | null))
    .onNodeClick((node: object) => options.onOpen(node as Node))
    .onBackgroundClick(() => setHover(null))
    .onNodeDragEnd((node: object) => { const n = node as Node; n.fx = undefined; n.fy = undefined; n.fz = undefined; })
    .onEngineStop(() => { if (!fitted) { fitted = true; graph.zoomToFit(reduced ? 0 : 700, 50); } });
  applyForces();
  graph.graphData({ nodes, links } as never);
  repaint();
  applyAtmosphere();
  applyRotation();
  options.onZoom(null);
  if (cached?.ids === signature) setTimeout(() => { fitted = true; graph.zoomToFit(0, 50); }, 50);

  const resize = new ResizeObserver(([entry]) => {
    graph.width(entry.contentRect.width).height(entry.contentRect.height);
  });
  resize.observe(host);
  const themeObserver = new MutationObserver(() => { theme = readTheme(); overlayMaterial.color.set(theme.dark ? 0xd9d3c7 : 0x5f5a69); applyAtmosphere(); repaint(); });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  // Labels are DOM elements: hide the lower-priority one whenever two overlap on screen.
  const declutter = window.setInterval(() => {
    const shown = [...visuals.entries()].filter(([, visual]) => visual.label.visible).map(([id, visual]) => ({ node: nodeById.get(id)!, visual }));
    shown.sort((a, b) => Number(b.visual.element.classList.contains('strong')) - Number(a.visual.element.classList.contains('strong')) || (hovered?.id === b.node.id ? 1 : 0) - (hovered?.id === a.node.id ? 1 : 0) || b.node.rank - a.node.rank);
    const placed: DOMRect[] = [];
    for (const { visual } of shown) {
      const box = visual.element.getBoundingClientRect();
      const clash = placed.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top);
      visual.element.style.visibility = clash ? 'hidden' : 'visible';
      if (!clash) placed.push(box);
    }
  }, 200);
  const controlsEvents = graph.controls() as unknown as THREE.EventDispatcher<{ change: object }>;
  controlsEvents.addEventListener('change', updateFog);
  const leave = () => setHover(null);
  host.addEventListener('pointerleave', leave);

  return {
    zoom(factor) {
      const camera = graph.cameraPosition();
      const target = (graph.controls() as { target: THREE.Vector3 }).target;
      graph.cameraPosition({ x: target.x + (camera.x - target.x) / factor, y: target.y + (camera.y - target.y) / factor, z: target.z + (camera.z - target.z) / factor }, undefined, reduced ? 0 : 280);
    },
    fit() { graph.zoomToFit(reduced ? 0 : 600, 50); },
    refresh() { applyRotation(); repaint(); updateOverlay(); graph.linkDirectionalArrowLength(graph.linkDirectionalArrowLength()); },
    forces() { applyForces(); graph.d3ReheatSimulation(); },
    highlightRegion(next) { region = next; repaint(); },
    dispose() {
      const current = graph.graphData().nodes as Node[];
      layoutCache.set(key, { ids: signature, positions: new Map(current.map((node) => [node.id, { x: node.x || 0, y: node.y || 0, z: node.z || 0 }])) });
      clearPulses();
      clearInterval(declutter);
      resize.disconnect();
      themeObserver.disconnect();
      host.removeEventListener('pointerleave', leave);
      controlsEvents.removeEventListener('change', updateFog);
      graph._destructor();
      for (const visual of visuals.values()) { visual.material.dispose(); visual.element.remove(); }
      for (const visual of visuals.values()) visual.haloMaterial.dispose();
      geometry.dispose(); tagGeometry.dispose(); fileGeometry.dispose(); halo.dispose(); overlay.geometry.dispose(); overlayMaterial.dispose();
      host.replaceChildren();
    },
  };
}
