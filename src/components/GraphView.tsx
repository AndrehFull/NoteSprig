import { getLocale, t } from '../i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Focus, List, Minus, Plus, RotateCcw, Settings2, X } from 'lucide-react';
import { buildKnowledgeGraph, type KnowledgeNode } from '../knowledge';
import type { NoteSummary } from '../types';
import { analyzeGraph, type AnalyzedNode } from '../graph/analysis';
import { hue, readTheme } from '../graph/palette';
import { mount2D } from '../graph/render2d';
import { defaultSettings, readSettings, type GraphController, type GraphSettings, type RendererOptions, type SuggestedEdge } from '../graph/settings';
import { suggestionsApi } from '../suggestions';

function ago(mtime: number) {
  const days = (Date.now() - mtime) / 86_400_000;
  const format = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  if (days < 1) return format.format(-Math.round(days * 24), 'hour');
  if (days < 45) return format.format(-Math.round(days), 'day');
  if (days < 540) return format.format(-Math.round(days / 30), 'month');
  return format.format(-Math.round(days / 365), 'year');
}

export function GraphView({ notes, files = [], focusPath, compact = false, onOpen, onSuggestedLink, onSuggestedDismiss }: {
  notes: NoteSummary[];
  files?: NoteSummary[];
  focusPath?: string;
  compact?: boolean;
  onOpen: (node: KnowledgeNode) => void;
  onSuggestedLink?: (source: string, target: string) => Promise<boolean>;
  onSuggestedDismiss?: (source: string, target: string) => Promise<boolean>;
}) {
  const scope = focusPath ? 'local' : 'global';
  const [settings, setSettings] = useState<GraphSettings>(() => readSettings(scope, compact));
  const [panel, setPanel] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [hover, setHover] = useState<AnalyzedNode | null>(null);
  const [zoomLabel, setZoomLabel] = useState<number | null>(100);
  const [pinnedRegion, setPinnedRegion] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [suggestedEdges, setSuggestedEdges] = useState<SuggestedEdge[]>([]);
  const [popover, setPopover] = useState<{ edge: SuggestedEdge; x: number; y: number } | null>(null);
  const [onlySuggested, setOnlySuggested] = useState(false);
  const showSuggested = settings.suggested && !compact && !focusPath;
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const controller = useRef<GraphController | null>(null);
  const latest = useRef({ settings, onOpen, suggested: [] as SuggestedEdge[] });
  latest.current = { settings, onOpen, suggested: showSuggested ? suggestedEdges : [] };
  const mode = compact ? '2d' : settings.mode;

  const graph = useMemo(() => buildKnowledgeGraph(notes, { ...settings, files, focusPath }), [notes, files, settings.query, settings.showTags, settings.showUnresolved, settings.showOrphans, settings.showAttachments, settings.depth, focusPath]);
  const mtimes = useMemo(() => new Map([...notes, ...files].map((item) => [item.path, item.mtime])), [notes, files]);
  const analysis = useMemo(() => analyzeGraph(graph, mtimes), [graph, mtimes]);
  const regionOf = useMemo(() => new Map(analysis.regions.map((region) => [region.id, region])), [analysis]);

  useEffect(() => {
    if (!compact) localStorage.setItem(`notesprig.graph.${scope}`, JSON.stringify(settings));
  }, [settings, compact, scope]);
  const update = <K extends keyof GraphSettings>(key: K, value: GraphSettings[K]) => setSettings((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    const surface = host.current;
    if (!surface) return;
    let disposed = false;
    let mounted: GraphController | null = null;
    const options: RendererOptions = {
      host: surface,
      analysis,
      settings: () => latest.current.settings,
      focusPath,
      compact,
      layoutKey: compact ? `compact:${focusPath}` : focusPath ? `local:${focusPath}` : 'global',
      onOpen: (node) => latest.current.onOpen(node),
      onHover: setHover,
      onZoom: setZoomLabel,
      suggested: () => latest.current.suggested,
      onSuggestedClick: (edge, x, y) => setPopover({ edge, x, y }),
    };
    if (mode === '3d') {
      void import('../graph/render3d').then((module) => {
        if (disposed) return;
        if (!module.webglAvailable()) {
          setNotice(t('3D view needs WebGL, which this browser does not provide.'));
          setSettings((current) => ({ ...current, mode: '2d' }));
          return;
        }
        mounted = module.mount3D(options);
        controller.current = mounted;
      }).catch(() => {
        if (disposed) return;
        setNotice(t('The 3D view could not be loaded.'));
        setSettings((current) => ({ ...current, mode: '2d' }));
      });
    }
    else if (canvas.current) {
      mounted = mount2D(canvas.current, options);
      controller.current = mounted;
    }
    return () => {
      disposed = true;
      mounted?.dispose();
      if (controller.current === mounted) controller.current = null;
      setHover(null);
    };
  }, [analysis, focusPath, compact, mode]);

  useEffect(() => {
    if (!showSuggested) { setSuggestedEdges([]); return; }
    let cancelled = false;
    void suggestionsApi.graph().then((edges) => { if (!cancelled) setSuggestedEdges(edges); }).catch(() => { if (!cancelled) setSuggestedEdges([]); });
    return () => { cancelled = true; };
  }, [showSuggested, notes]);
  const visibleSuggested = useMemo(() => { const ids = new Set(graph.nodes.map((node) => node.id)); return showSuggested ? suggestedEdges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) : []; }, [graph, suggestedEdges, showSuggested]);
  useEffect(() => { controller.current?.refresh(); }, [visibleSuggested]);
  const resolveSuggested = async (edge: SuggestedEdge, action: 'link' | 'dismiss') => {
    setPopover(null);
    const done = action === 'link' ? await onSuggestedLink?.(edge.source, edge.target) : await onSuggestedDismiss?.(edge.source, edge.target);
    if (done) setSuggestedEdges((current) => current.filter((item) => item !== edge));
  };
  const forceSignature = `${settings.repulsion}|${settings.distance}|${settings.centerForce}|${settings.linkForce}`;
  const appliedForces = useRef(forceSignature);
  useEffect(() => {
    if (appliedForces.current === forceSignature) return;
    appliedForces.current = forceSignature;
    controller.current?.forces();
  }, [forceSignature]);
  useEffect(() => { controller.current?.refresh(); }, [settings.labels, settings.arrows, settings.linkWidth, settings.groups, settings.colorBy, settings.sizeBy, settings.memory, settings.pulses, settings.glow, settings.rotate, settings.nodeSize]);
  useEffect(() => { controller.current?.highlightRegion(pinnedRegion); }, [pinnedRegion, analysis, mode]);
  useEffect(() => { setPinnedRegion(null); }, [analysis]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);

  const theme = readTheme();
  const showLegend = !compact && !listOpen && settings.colorBy === 'regions' && analysis.regions.length > 1 && !settings.groups.some((group) => group.query.trim());
  const range = (label: string, key: 'repulsion' | 'distance' | 'centerForce' | 'linkForce' | 'nodeSize' | 'linkWidth', min: number, max: number, step: number) => <label className="graph-range">
    <span>{label}</span><output>{settings[key]}</output>
    <input aria-label={label} type="range" min={min} max={max} step={step} value={settings[key]} onChange={(event) => update(key, +event.target.value)}/>
  </label>;

  return <section className={`graph-view ${compact ? 'compact-graph' : ''} graph-mode-${mode}`} aria-label={focusPath ? t("Local graph") : t("Global graph")} data-node-count={graph.nodes.length} data-edge-count={graph.edges.length} data-region-count={analysis.regions.length} data-mode={mode} data-suggested-edge-count={visibleSuggested.length}>
    {mode === '2d'
      ? <div ref={host} key="2d" className="graph-surface"><canvas ref={canvas} tabIndex={0} aria-label={t("Connection map. Drag to move; use plus and minus to zoom. Use the node list to open notes with the keyboard.")}/></div>
      : <div ref={host} key="3d" className="graph-surface graph-surface-3d" role="img" aria-label={t("3D connection map. Drag to orbit, scroll to zoom, click a node to open it. Use the node list to open notes with the keyboard.")}/>}
    {!compact && <>
      <div className="graph-heading"><strong>{focusPath ? t("Local graph") : t("Graph view")}</strong><span>{graph.nodes.length}{" " + t("nodes ·") + " "}{graph.edges.length}{" " + t("connections")}</span></div>
      <div className="graph-controls">
        <div className="graph-mode-switch" role="group" aria-label={t("Graph dimension")}>
          <button className={mode === '2d' ? 'active' : ''} aria-pressed={mode === '2d'} onClick={() => update('mode', '2d')} title={t("2D view")}>2D</button>
          <button className={mode === '3d' ? 'active' : ''} aria-pressed={mode === '3d'} onClick={() => update('mode', '3d')} title={t("3D view")}>3D</button>
        </div>
        <button className={listOpen ? 'active icon-button' : 'icon-button'} onClick={() => setListOpen(!listOpen)} title={t("Node list")} aria-label={t("Node list")}><List size={17}/></button>
        <button className={panel ? 'active icon-button' : 'icon-button'} onClick={() => setPanel(!panel)} title={t("Graph settings")} aria-label={t("Graph settings")}><Settings2 size={17}/></button>
      </div>
      {showLegend && <nav className="graph-regions" aria-label={t("Regions")} onMouseLeave={() => controller.current?.highlightRegion(pinnedRegion)}>
        <span className="graph-regions-title">{t("Regions")}</span>
        {analysis.regions.slice(0, 8).map((region) => <button key={region.id} className={pinnedRegion === region.id ? 'active' : ''} aria-pressed={pinnedRegion === region.id}
          onMouseEnter={() => controller.current?.highlightRegion(region.id)} onFocus={() => controller.current?.highlightRegion(region.id)} onBlur={() => controller.current?.highlightRegion(pinnedRegion)}
          onClick={() => setPinnedRegion((current) => current === region.id ? null : region.id)} title={t("Highlight region around {v0}", { v0: region.hub })}>
          <i style={{ background: hue(region.id, theme) }}/><span>{region.hub}</span><small>{region.size}</small>
        </button>)}
        {visibleSuggested.length > 0 && <span className="graph-legend-suggested"><i aria-hidden="true"/>{t("Suggested link")}</span>}
        {analysis.regions.length > 8 && <small className="graph-regions-more">{t("+{v0} smaller regions", { v0: analysis.regions.length - 8 })}</small>}
      </nav>}
      {panel && <aside className="graph-settings" aria-label={t("Graph settings")}>
        <div className="graph-panel-heading"><strong>{t("Graph")}</strong><button className="icon-button" title={t("Restore defaults")} aria-label={t("Restore defaults")} onClick={() => setSettings((current) => ({ ...defaultSettings, mode: current.mode }))}><RotateCcw size={14}/></button><button className="icon-button" onClick={() => setPanel(false)} aria-label={t("Close graph settings")}><X size={15}/></button></div>
        <details open><summary>{t("Filters")}</summary><label className="graph-query-label">{t("Filter files")}<input aria-label={t("Filter graph files")} placeholder={t("name, path:Projects, tag:ideas")} value={settings.query} onChange={(event) => update('query', event.target.value)}/></label>
          {focusPath && <label className="graph-range"><span>{t("Depth")}</span><output>{settings.depth}</output><input aria-label={t("Depth")} type="range" min="1" max="5" value={settings.depth} onChange={(event) => update('depth', +event.target.value)}/></label>}
          <label className="graph-toggle">{t("Tags")}<input type="checkbox" checked={settings.showTags} onChange={(event) => update('showTags', event.target.checked)}/></label>
          <label className="graph-toggle">{t("Attachments and Canvas")}<input type="checkbox" checked={settings.showAttachments} onChange={(event) => update('showAttachments', event.target.checked)}/></label>
          <label className="graph-toggle">{t("Existing files only")}<input type="checkbox" checked={!settings.showUnresolved} onChange={(event) => update('showUnresolved', !event.target.checked)}/></label>
          <label className="graph-toggle">{t("Orphan notes")}<input type="checkbox" checked={settings.showOrphans} onChange={(event) => update('showOrphans', event.target.checked)}/></label>
        </details>
        <details open><summary>{t("Display")}</summary>
          <label className="graph-select">{t("Color by")}<select aria-label={t("Color by")} value={settings.colorBy} onChange={(event) => update('colorBy', event.target.value as GraphSettings['colorBy'])}><option value="regions">{t("Regions (detected)")}</option><option value="folders">{t("Folders")}</option><option value="types">{t("Type")}</option><option value="none">{t("Single color")}</option></select></label>
          <label className="graph-select">{t("Size by")}<select aria-label={t("Size by")} value={settings.sizeBy} onChange={(event) => update('sizeBy', event.target.value as GraphSettings['sizeBy'])}><option value="influence">{t("Influence (PageRank)")}</option><option value="links">{t("Connections")}</option></select></label>
          <label className="graph-toggle" title={t("Notes you have not edited in a while fade, like older memories.")}>{t("Fade older notes")}<input type="checkbox" checked={settings.memory} onChange={(event) => update('memory', event.target.checked)}/></label>
          <label className="graph-toggle" title={t("Hovering a note sends a signal through its connections.")}>{t("Signal pulses")}<input type="checkbox" checked={settings.pulses} onChange={(event) => update('pulses', event.target.checked)}/></label>
          <label className="graph-toggle">{t("Glow")}<input type="checkbox" checked={settings.glow} onChange={(event) => update('glow', event.target.checked)}/></label>
          {mode === '3d' && <label className="graph-toggle">{t("Rotate slowly")}<input type="checkbox" checked={settings.rotate} onChange={(event) => update('rotate', event.target.checked)}/></label>}
          {!focusPath && <label className="graph-toggle" title={t("Dashed lines show suggested links between regions. They do not affect the layout.")}>{t("Suggested links")}<input type="checkbox" checked={settings.suggested} onChange={(event) => update('suggested', event.target.checked)}/></label>}
          <label className="graph-toggle">{t("Note names")}<input type="checkbox" checked={settings.labels} onChange={(event) => update('labels', event.target.checked)}/></label>
          <label className="graph-toggle">{t("Arrows")}<input type="checkbox" checked={settings.arrows} onChange={(event) => update('arrows', event.target.checked)}/></label>
          {range(t("Node size"), 'nodeSize', 2, 12, 0.5)}
          {range(t("Link thickness"), 'linkWidth', 0.3, 4, 0.1)}
        </details>
        <details><summary>{t("Groups")}</summary><p className="graph-description">{t("Use a name, path:, or tag: to color a group.")}</p>{settings.groups.map((group, index) => <div className="graph-group" key={index}><input aria-label={t("Group {v0} color", { v0: index + 1 })} type="color" value={group.color} onChange={(event) => update('groups', settings.groups.map((item, i) => i === index ? { ...item, color: event.target.value } : item))}/><input aria-label={t("Group {v0} filter", { v0: index + 1 })} placeholder={t("path:Projects")} value={group.query} onChange={(event) => update('groups', settings.groups.map((item, i) => i === index ? { ...item, query: event.target.value } : item))}/><button className="mini-icon" onClick={() => update('groups', settings.groups.filter((_item, i) => i !== index))} aria-label={t("Remove group {v0}", { v0: index + 1 })}><X size={13}/></button></div>)}<button className="text-action" onClick={() => update('groups', [...settings.groups, { query: '', color: '#a78bfa' }])}><Plus size={14}/>{" " + t("New group")}</button></details>
        <details><summary>{t("Forces")}</summary>
          {range(t("Center force"), 'centerForce', 0, 0.2, 0.005)}
          {range(t("Repulsion"), 'repulsion', 20, 800, 10)}
          {range(t("Link force"), 'linkForce', 0.05, 1, 0.05)}
          {range(t("Link distance"), 'distance', 20, 300, 5)}
        </details>
      </aside>}
      {listOpen && <div className="graph-node-list" aria-label={t("Graph nodes")}><strong>{t("Notes and connections")}</strong>{visibleSuggested.length > 0 && <label className="graph-toggle">{t("Only suggested links")}<input type="checkbox" checked={onlySuggested} onChange={(event) => setOnlySuggested(event.target.checked)}/></label>}{onlySuggested && visibleSuggested.length > 0 ? <ul className="graph-suggested-list">{visibleSuggested.map((edge) => <li key={`${edge.source}|${edge.target}`}><span>{edge.source.split('/').at(-1)!.replace(/\.md$/i, '')}<small>↔ {edge.target.split('/').at(-1)!.replace(/\.md$/i, '')}</small></span><button className="suggestion-link" onClick={() => void resolveSuggested(edge, 'link')} aria-label={t("Link {v0} to {v1}", { v0: edge.source.split('/').at(-1)!.replace(/\.md$/i, ''), v1: edge.target.split('/').at(-1)!.replace(/\.md$/i, '') })}>{t("Link")}</button><button className="mini-icon" onClick={() => void resolveSuggested(edge, 'dismiss')} aria-label={t("Dismiss {v0}", { v0: edge.target.split('/').at(-1)!.replace(/\.md$/i, '') })}><X size={13}/></button></li>)}</ul> : <>{graph.nodes.map((node) => <button key={node.id} onClick={() => onOpen(node)}><i className={`node-dot ${node.kind}`}/><span>{node.label}<small>{node.kind === 'tag' ? 'Tag' : node.kind === 'ambiguous' ? t("Ambiguous link") : node.path || t("Note not yet created")}</small></span><span>{node.degree}</span></button>)}{!graph.nodes.length && <p>{t("No nodes match the filters.")}</p>}</>}</div>}
      <div className="graph-bottom"><span className="graph-help">{mode === '3d' ? t("Drag to orbit · Right-drag to pan · Scroll to zoom · Click to open") : t("Drag to pan · Scroll to zoom · Click to open")}</span><div><button className="icon-button" onClick={() => controller.current?.zoom(1 / 1.2)} aria-label={t("Zoom out")}><Minus size={16}/></button><span className="graph-zoom-value">{zoomLabel === null ? '3D' : `${zoomLabel}%`}</span><button className="icon-button" onClick={() => controller.current?.zoom(1.2)} aria-label={t("Zoom in")}><Plus size={16}/></button><button className="icon-button" onClick={() => controller.current?.fit()} aria-label={t("Fit graph")}><Focus size={17}/></button></div></div>
    </>}
    {popover && <div className="graph-popover" role="dialog" aria-label={t("Suggested link")} style={{ left: popover.x, top: popover.y }} onKeyDown={(event) => { if (event.key === 'Escape') setPopover(null); }}>
      <strong>{t("Suggested link")}</strong>
      <span>{popover.edge.source.split('/').at(-1)!.replace(/\.md$/i, '')} ↔ {popover.edge.target.split('/').at(-1)!.replace(/\.md$/i, '')}</span>
      <div><button autoFocus className="suggestion-link" onClick={() => void resolveSuggested(popover.edge, 'link')}>{t("Link")}</button><button className="text-action" onClick={() => void resolveSuggested(popover.edge, 'dismiss')}>{t("Dismiss")}</button><button className="mini-icon" aria-label={t("Close")} onClick={() => setPopover(null)}><X size={13}/></button></div>
    </div>}
    {hover && <div className="graph-tooltip"><strong>{hover.label}</strong><span>{hover.path || (hover.kind === 'tag' ? 'Tag' : hover.kind === 'ambiguous' ? t("More than one note matches this link") : t("Note not yet created"))}</span>
      <span className="graph-tooltip-meta">{hover.degree}{" " + t("connections")}{regionOf.get(hover.cluster) && !compact && <> · {t("Region: {v0}", { v0: regionOf.get(hover.cluster)!.hub })}</>}{hover.path && mtimes.get(hover.path) && !compact && <> · {t("Edited {v0}", { v0: ago(mtimes.get(hover.path)!) })}</>}</span></div>}
    {notice && <p className="graph-notice" role="status">{notice}</p>}
    {!graph.nodes.length && <div className="graph-empty"><strong>{notes.length ? t("No notes match the filters.") : t("The graph is empty.")}</strong><p>{notes.length ? t("Adjust filters to see more connections.") : t("Create notes and connect them with [[Note name]].")}</p></div>}
    {!compact && notes.length > 0 && graph.edges.length === 0 && graph.nodes.length > 0 && <p className="graph-no-links">{t("These notes have no visible connections yet. Use [[Note name]] to connect them.")}</p>}
  </section>;
}
