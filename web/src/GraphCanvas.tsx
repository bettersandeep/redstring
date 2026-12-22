import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import cytoscape, { type Core } from 'cytoscape';
import { formatAmount, type GraphEdge, type GraphNode } from './relateEngine';

interface Props {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId: string | null;
  onSelectNode: (node: GraphNode) => void;
  showTimelapse: boolean;
  emptyText: string;
  /** Graph-walking cursor overlay: ordered walked node ids so far, plus the branches inspected at the head. */
  walkPath?: string[];
  walkAlts?: string[];
  /** Time of the transfer each money hop followed, keyed `from\u0000to`: only that edge of a parallel bundle is drawn as the walk. */
  walkLegTs?: Record<string, number>;
  /** Drawn over the board's top-left corner (scripted-demo captions). */
  overlay?: React.ReactNode;
  /** Display currency code (e.g. INR, USD, EUR, or empty for plain numbers). */
  currency?: string;
}

interface Hover {
  node: GraphNode;
  x: number;
  y: number;
}

const STEP_MS = 900;

const fmtTs = (ts: number): string => new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/');

interface NodeLook {
  shape: string;
  bg: string;
  border: string;
  borderWidth: number;
  borderStyle: 'solid' | 'dashed';
  size: number;
}

const PAPER = '#FFFDF9';
const FLAG: NodeLook = { shape: 'ellipse', bg: '#B8291E', border: '#FBF9F4', borderWidth: 2.5, borderStyle: 'solid', size: 32 };

/** Published-graphic node vocabulary: hollow rings for people, sharp glyphs for infrastructure. */
const STEEL = '#1D4ED8';
/** Cut off downstream of a freeze: the node keeps its shape, takes a steel wash. */
const CUT_BG = '#E4E9F6';

function lookFor(n: GraphNode): NodeLook {
  if (n.frozen) return { shape: 'ellipse', bg: '#FFFFFF', border: STEEL, borderWidth: 2.5, borderStyle: 'dashed', size: 30 };
  const base = baseLook(n);
  return n.cutOff && n.type !== 'Judgment' ? { ...base, bg: CUT_BG, border: STEEL, borderWidth: 1.5, borderStyle: 'solid' } : base;
}

function baseLook(n: GraphNode): NodeLook {
  switch (n.type) {
    case 'Device':
    case 'IPSubnet':
      return { shape: 'diamond', bg: '#141615', border: '#B8291E', borderWidth: 2, borderStyle: 'solid', size: 30 };
    case 'Entity':
      return n.flagged
        ? { ...FLAG, shape: 'round-rectangle', size: 28 }
        : { shape: 'round-rectangle', bg: PAPER, border: '#1E6046', borderWidth: 2, borderStyle: 'solid', size: 24 };
    case 'Officer':
      return n.flagged ? { ...FLAG, size: 30 } : { shape: 'ellipse', bg: PAPER, border: '#9E6B1E', borderWidth: 2, borderStyle: 'solid', size: 24 };
    case 'Intermediary':
      return { shape: 'hexagon', bg: '#141615', border: n.flagged ? '#B8291E' : '#141615', borderWidth: 2, borderStyle: 'solid', size: 30 };
    case 'Address':
      return { shape: 'rectangle', bg: PAPER, border: '#8C8577', borderWidth: 1.5, borderStyle: 'solid', size: 16 };
    case 'Judgment':
      return n.agent
        ? { shape: 'rectangle', bg: PAPER, border: '#B8291E', borderWidth: 2.5, borderStyle: 'solid', size: 16 }
        : { shape: 'rectangle', bg: '#141615', border: '#141615', borderWidth: 1, borderStyle: 'solid', size: 14 };
    default:
      return n.flagged ? FLAG : { shape: 'ellipse', bg: PAPER, border: '#2A4359', borderWidth: 2, borderStyle: 'solid', size: 24 };
  }
}

const HALO_TYPES = new Set(['Account', 'Entity', 'Officer']);

/** Never zoom past this when framing: a small frame at max zoom blows labels up to poster size. */
const MAX_FRAME_ZOOM = 1.2;
const FRAME_PAD = 36;

/**
 * Push apart nodes whose glyph + label boxes overlap, along the axis of least overlap.
 * ponytail: O(n^2) per pass, fine for the board's <= ~300 nodes; use a grid index beyond that.
 */
function declutter(cy: Core) {
  const ns = cy.nodes().filter((n) => Boolean(n.data('label')) || n.data('nodeType') === 'Judgment').toArray() as cytoscape.NodeSingular[];
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    const boxes = ns.map((n) => n.boundingBox({ includeLabels: true, includeOverlays: false } as any));
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const ox = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) + 6;
        const oy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) + 4;
        if (ox <= 0 || oy <= 0) continue;
        const [pa, pb] = [ns[i].position(), ns[j].position()];
        const horizontal = ox < oy;
        const sign = (horizontal ? pb.x - pa.x : pb.y - pa.y) >= 0 ? 1 : -1;
        const d = (horizontal ? ox : oy) / 2;
        const shift = horizontal ? { x: sign * d, y: 0 } : { x: 0, y: sign * d };
        ns[i].position({ x: pa.x - shift.x, y: pa.y - shift.y });
        ns[j].position({ x: pb.x + shift.x, y: pb.y + shift.y });
        for (const [k, p] of [[i, -1], [j, 1]] as const) {
          boxes[k] = { ...boxes[k], x1: boxes[k].x1 + p * shift.x, x2: boxes[k].x2 + p * shift.x, y1: boxes[k].y1 + p * shift.y, y2: boxes[k].y2 + p * shift.y };
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/** Fit `eles` into the board minus the caption card on top and the legend at the bottom. */
function frame(cy: Core, eles: cytoscape.Collection, inset: { top: number; bottom: number }, animate: boolean) {
  if (eles.empty()) return;
  const bb = eles.boundingBox();
  const w = cy.width();
  const h = Math.max(cy.height() - inset.top - inset.bottom, 80);
  const zoom = Math.min(MAX_FRAME_ZOOM, (w - 2 * FRAME_PAD) / Math.max(bb.w, 1), (h - 2 * FRAME_PAD) / Math.max(bb.h, 1));
  const pan = { x: w / 2 - (bb.x1 + bb.w / 2) * zoom, y: inset.top + h / 2 - (bb.y1 + bb.h / 2) * zoom };
  cy.stop();
  if (animate) cy.animate({ zoom, pan }, { duration: 350 });
  else cy.viewport({ zoom, pan });
}

export const GraphCanvas: React.FC<Props> = ({ nodes, edges, selectedId, onSelectNode, showTimelapse, emptyText, walkPath, walkAlts, walkLegTs, overlay, currency = '' }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const insetRef = useRef({ top: 0, bottom: 0 });
  /** What the camera frames: everything, or the walk once one is drawn. */
  const frameSel = useRef('*');
  const measureInset = () => {
    const card = overlayRef.current?.firstElementChild as HTMLElement | null;
    const legend = legendRef.current;
    return { top: card ? card.offsetTop + card.offsetHeight + 8 : 0, bottom: legend ? legend.offsetHeight + 18 : 0 };
  };
  const [hover, setHover] = useState<Hover | null>(null);
  // Index into `steps`; null = full graph (timelapse off).
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);

  const sentEdges = useMemo(() => edges.filter((e) => e.type === 'SENT' && e.ts !== undefined), [edges]);
  const steps = useMemo(() => Array.from(new Set(sentEdges.map((e) => e.ts as number))).sort((a, b) => a - b), [sentEdges]);
  const currentTs = step === null ? null : steps[step];
  const volume = useMemo(
    () => (currentTs == null ? 0 : sentEdges.reduce((sum, e) => sum + ((e.ts as number) <= currentTs ? e.amount ?? 0 : 0), 0)),
    [sentEdges, currentTs],
  );
  const currentLabel =
    currentTs == null ? '' : sentEdges.find((e) => e.ts === currentTs && e.tsStr)?.tsStr ?? fmtTs(currentTs);

  useEffect(() => {
    if (!containerRef.current) return;
    if (cyRef.current) {
      cyRef.current.destroy();
    }

    const elements = [
      ...nodes.map((n) => ({
        // Human / rule judgments stay quiet glyphs (detail in the tooltip); agent judgments name their agent.
        data: { id: n.id, label: n.type === 'Judgment' && !n.agent ? '' : n.label, nodeType: n.type, ...lookFor(n), raw: n },
        classes: [n.flagged && !n.frozen && HALO_TYPES.has(n.type) ? 'flagged' : '', n.groundTruth && HALO_TYPES.has(n.type) ? 'illicit' : '', n.suspected && !n.groundTruth && HALO_TYPES.has(n.type) ? 'suspected' : '', n.agent ? 'agent' : '', n.cutOff ? 'cut' : ''].join(' ').trim(),
      })),
      ...edges.map((e) => ({
        data: {
          id: e.id,
          source: e.source,
          target: e.target,
          // The dashed crimson stroke and the legend already say "red string"; text on it only collides.
          label: e.type === 'SAME_AS' ? 'SAME_AS' : e.isRedString || e.type === 'DECIDED' ? '' : e.label || '',
          // A traced path stays ink-black end to end, even through a frozen node.
          lineColor: e.highlighted ? '#141615' : e.severed ? '#B9B2A4' : e.isRedString ? '#B8291E' : e.cutOff ? STEEL : '#8C8577',
          lineStyle: !e.highlighted && (e.severed || e.isRedString) ? 'dashed' : 'solid',
          width: e.isRedString || e.highlighted ? 2.2 : 1.2,
          labelColor: e.highlighted ? '#141615' : e.isRedString ? '#B8291E' : e.cutOff ? STEEL : '#8C8577',
          opacity: e.cutOff && !e.highlighted ? 0.7 : 1,
          ts: e.ts ?? null,
        },
        // An identity merge is the claim on the board: always crimson, thick, cased and named.
        classes: e.type === 'SAME_AS' ? 'same-as' : '',
      })),
    ];

    const cy = cytoscape({
      container: containerRef.current,
      elements,
      maxZoom: 2.5,
      style: [
        {
          selector: 'node',
          style: {
            shape: 'data(shape)' as any,
            'background-color': 'data(bg)',
            'border-color': 'data(border)',
            'border-width': 'data(borderWidth)',
            'border-style': 'data(borderStyle)' as any,
            width: 'data(size)',
            height: 'data(size)',
            label: 'data(label)',
            color: '#141615',
            'font-size': '13px',
            'font-family': 'Inter, sans-serif',
            'font-weight': 500,
            'text-valign': 'bottom',
            'text-margin-y': 6,
            'text-outline-color': '#F5F2EA',
            'text-outline-width': 2.5,
          },
        },
        {
          selector: 'node.flagged',
          style: {
            'outline-color': '#B8291E',
            'outline-width': 1,
            color: '#B8291E',
            'font-weight': 600,
          } as any,
        },
        {
          // Labelled illicit in the data (is_laundering_gt): a crimson ring, whether or not the query returned the node.
          selector: 'node.illicit',
          style: { 'outline-color': '#B8291E', 'outline-width': 3, 'outline-offset': 2 } as any,
        },
        {
          // A rule stamped it SUSPECTED (Convicted Exposure): an amber dashed ring, never crimson, since nobody confirmed it.
          selector: 'node.suspected',
          style: { 'outline-color': '#C27A12', 'outline-width': 3, 'outline-offset': 2, 'outline-style': 'dashed' } as any,
        },
        {
          selector: 'node.cut',
          style: { color: STEEL } as any,
        },
        {
          selector: 'node.agent',
          style: { color: '#B8291E', 'font-family': 'JetBrains Mono, monospace', 'font-size': '11px', 'font-weight': 600 } as any,
        },
        {
          selector: 'node:selected',
          style: {
            'underlay-color': '#141615',
            'underlay-opacity': 0.12,
            'underlay-padding': 8,
            'underlay-shape': 'ellipse',
            'font-weight': 700,
          } as any,
        },
        {
          selector: 'edge',
          style: {
            width: 'data(width)',
            'line-color': 'data(lineColor)',
            'line-style': 'data(lineStyle)' as any,
            opacity: 'data(opacity)',
            'line-dash-pattern': [5, 4],
            'target-arrow-color': 'data(lineColor)',
            'target-arrow-shape': 'triangle',
            'arrow-scale': 0.75,
            'curve-style': 'bezier',
            label: 'data(label)',
            'font-size': '10px',
            'font-family': 'JetBrains Mono, monospace',
            color: 'data(labelColor)',
            'text-rotation': 'autorotate',
            'text-outline-color': '#F5F2EA',
            'text-outline-width': 2.5,
          } as any,
        },
        {
          selector: 'edge.same-as',
          style: {
            'line-color': '#B8291E',
            'target-arrow-color': '#B8291E',
            'target-arrow-shape': 'none',
            'line-style': 'solid',
            width: 4,
            'line-outline-width': 1.5,
            'line-outline-color': '#FBF9F4',
            color: '#B8291E',
            'font-weight': 700,
            'font-size': '10px',
            'z-index': 20,
            opacity: 1,
          } as any,
        },
        {
          selector: '.walk-dim',
          style: { opacity: 0.18 } as any,
        },
        {
          selector: 'node.walk-node',
          style: { 'border-color': '#B8291E', 'border-width': 3, 'border-style': 'solid', color: '#B8291E', 'font-weight': 700 } as any,
        },
        {
          selector: 'node.walk-head',
          style: { 'underlay-color': '#B8291E', 'underlay-opacity': 0.14, 'underlay-padding': 10, 'underlay-shape': 'ellipse' } as any,
        },
        {
          // Branches the cursor inspected but did not take: solid ink ring with a soft ink halo, unlike Frozen's dashed steel.
          selector: 'node.walk-alt',
          style: {
            'border-color': '#141615',
            'border-style': 'solid',
            'border-width': 2,
            'underlay-color': '#141615',
            'underlay-opacity': 0.08,
            'underlay-padding': 6,
            'underlay-shape': 'ellipse',
          } as any,
        },
        {
          selector: 'edge.walk-edge',
          style: {
            'line-color': '#B8291E',
            'target-arrow-color': '#B8291E',
            'line-style': 'solid',
            width: 3.2,
            color: '#B8291E',
            'font-weight': 700,
            'z-index': 10,
          } as any,
        },
        {
          selector: 'edge.tl-future',
          style: { opacity: 0.1 },
        },
        {
          selector: 'edge.tl-active',
          style: {
            'line-color': '#B8291E',
            'target-arrow-color': '#B8291E',
            'line-style': 'solid',
            width: 3,
            color: '#B8291E',
            'font-weight': 700,
          } as any,
        },
      ],
      layout: {
        name: 'cose',
        animate: false,
        nodeDimensionsIncludeLabels: true,
        nodeOverlap: 12,
        gravity: 0.6,
        numIter: 2500,
        nodeRepulsion: () => 5000,
        idealEdgeLength: () => 70,
        componentSpacing: 60,
        fit: false,
      } as any,
    });

    // Labels sit below their nodes, so the force layout alone lets long names collide.
    declutter(cy);
    frameSel.current = '*';
    insetRef.current = measureInset();
    frame(cy, cy.elements(), insetRef.current, false);

    cy.on('tap', 'node', (evt) => {
      const raw = evt.target.data('raw') as GraphNode;
      if (raw) onSelectNode(raw);
    });
    cy.on('mouseover', 'node', (evt) => {
      const raw = evt.target.data('raw') as GraphNode;
      if (raw) setHover({ node: raw, x: evt.renderedPosition.x, y: evt.renderedPosition.y });
    });
    cy.on('mouseout', 'node', () => setHover(null));
    cy.on('pan zoom', () => setHover(null));

    // Cytoscape only listens to window resize; the canvas also changes size when the X-Ray drawer opens.
    const ro = new ResizeObserver(() => cy.resize());
    ro.observe(containerRef.current);

    cyRef.current = cy;
    return () => {
      ro.disconnect();
      cy.destroy();
      cyRef.current = null;
    };
  }, [nodes, edges]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !selectedId) return;
    cy.nodes().unselect();
    const target = cy.getElementById(selectedId);
    if (target.length) {
      target.select();
    }
    // Re-run on rebuild: a fresh Cytoscape instance has no selection.
  }, [selectedId, nodes, edges]);

  // New graph = new timeline.
  useEffect(() => {
    setStep(null);
    setPlaying(false);
    setHover(null);
  }, [edges]);

  // Apply timelapse classes in place (no relayout, no re-query).
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.batch(() => {
      cy.edges().removeClass('tl-future tl-active');
      if (currentTs == null) return;
      cy.edges().forEach((e) => {
        const ts = e.data('ts') as number | null;
        if (ts == null) return;
        if (ts > currentTs) e.addClass('tl-future');
        else if (ts === currentTs) e.addClass('tl-active');
      });
    });
  }, [currentTs, edges]);

  // Walk overlay is applied in place, like the timelapse: stepping never relayouts the board.
  const walkKey = `${(walkPath ?? []).join('\u0000')}|${(walkAlts ?? []).join('\u0000')}|${JSON.stringify(walkLegTs ?? {})}`;
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const path = walkPath ?? [];
    cy.batch(() => {
      cy.elements().removeClass('walk-node walk-head walk-alt walk-edge walk-dim');
      if (path.length === 0) {
        frameSel.current = '*';
        return;
      }
      path.forEach((id) => cy.getElementById(id).addClass('walk-node'));
      cy.getElementById(path[path.length - 1]).addClass('walk-head');
      (walkAlts ?? []).forEach((id) => {
        const n = cy.getElementById(id);
        if (!n.hasClass('walk-node')) n.addClass('walk-alt');
      });
      for (let i = 1; i < path.length; i++) {
        const [u, v] = [path[i - 1], path[i]];
        const pair = cy.edges().filter((e) => e.data('source') === u && e.data('target') === v);
        const ts = walkLegTs?.[`${u}\u0000${v}`];
        const followed = ts === undefined ? pair.slice(0, 0) : pair.filter((e) => e.data('ts') === ts).slice(0, 1);
        const fwd = followed.length ? followed : pair;
        // Bridge legs (account -> device <- account) run against the walk direction.
        (fwd.length ? fwd : cy.edges().filter((e) => e.data('source') === v && e.data('target') === u)).addClass('walk-edge');
      }
      // Fade everything off the walk so the path reads even through a dense hub.
      cy.elements().not('.walk-node, .walk-alt, .walk-edge').addClass('walk-dim');
    });
    // Camera follows the cursor: frame the walked path and the branches inspected at its head, below the caption card.
    if (path.length >= 2) {
      frameSel.current = '.walk-node, .walk-alt, .walk-edge';
      frame(cy, cy.$(frameSel.current), insetRef.current, true);
    }
  }, [walkKey, nodes, edges]);

  // A caption card appearing, growing or closing moves the frame so it never covers framed nodes.
  useLayoutEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const next = measureInset();
    const prev = insetRef.current;
    if (Math.abs(next.top - prev.top) < 8 && Math.abs(next.bottom - prev.bottom) < 8) return;
    insetRef.current = next;
    frame(cy, cy.$(frameSel.current), next, true);
  });

  useEffect(() => {
    if (!playing) return;
    if (step !== null && step >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setStep((s) => (s === null ? 0 : s + 1)), step === null ? 0 : STEP_MS);
    return () => window.clearTimeout(t);
  }, [playing, step, steps.length]);

  const last = steps.length - 1;

  function togglePlay() {
    if (playing) return setPlaying(false);
    if (step !== null && step >= last) setStep(0);
    setPlaying(true);
  }

  function zoomBy(factor: number) {
    const cy = cyRef.current;
    if (!cy) return;
    cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
  }

  return (
    <>
      {showTimelapse && steps.length > 0 && (
        <div className="timelapse-bar">
          <span className="timelapse-title">Film Reel</span>
          <span className="tl-controls">
            <button className="tl-btn" onClick={togglePlay} title={playing ? 'Pause' : 'Play'}>
              {playing ? 'PAUSE' : 'PLAY'}
            </button>
            <button
              className="tl-btn"
              onClick={() => {
                setPlaying(false);
                setStep((s) => (s === null ? 0 : Math.min(s + 1, last)));
              }}
              disabled={step === last}
              title="Step forward one timestamp"
            >
              STEP
            </button>
            <button
              className="tl-btn"
              onClick={() => {
                setPlaying(false);
                setStep(null);
              }}
              disabled={step === null}
              title="Reset to full graph"
            >
              RESET
            </button>
          </span>
          <input
            type="range"
            className="timelapse-range"
            min={0}
            max={last}
            value={step ?? last}
            onChange={(e) => {
              setPlaying(false);
              setStep(Number(e.target.value));
            }}
            aria-label="Timelapse position"
          />
          <span className="timelapse-readout mono">
            {currentTs == null
              ? `${steps.length} timestamp${steps.length === 1 ? "" : "s"} · full graph`
              : `${currentLabel} · ${formatAmount(volume, currency)} moved · ${step! + 1}/${steps.length}`}
          </span>
        </div>
      )}
      <div className="canvas-wrap">
        <div ref={containerRef} className="cy-container" />
        {nodes.length === 0 && emptyText && <div className="empty-canvas">{emptyText}</div>}
        <div ref={overlayRef}>{overlay}</div>
        <div className="canvas-controls">
          <button onClick={() => cyRef.current && frame(cyRef.current, cyRef.current.elements(), insetRef.current, true)} title="Fit graph" aria-label="Fit graph">
            ⤢
          </button>
          <button onClick={() => zoomBy(1.25)} title="Zoom in" aria-label="Zoom in">
            +
          </button>
          <button onClick={() => zoomBy(0.8)} title="Zoom out" aria-label="Zoom out">
            −
          </button>
        </div>
        {hover && (
          <div className="node-tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
            <div className="node-tooltip-type">{hover.node.type}</div>
            <div className="node-tooltip-label">{hover.node.fullLabel ?? hover.node.label}</div>
            <div className="mono node-tooltip-id">{hover.node.id}</div>
          </div>
        )}
        <div className="legend-float" ref={legendRef}>
          {/* Only what the board can show right now. */}
          {nodes.some((n) => n.type === 'Account') && <span className="legend-item"><span className="legend-glyph ring" />Account</span>}
          {nodes.some((n) => n.type === 'Officer') && <span className="legend-item"><span className="legend-glyph officer" />Officer</span>}
          <span className="legend-item"><span className="legend-glyph flag" />Flagged</span>
          {nodes.some((n) => n.groundTruth && HALO_TYPES.has(n.type)) && <span className="legend-item"><span className="legend-glyph lg-illicit" />Labelled illicit</span>}
          {nodes.some((n) => n.suspected && !n.groundTruth && HALO_TYPES.has(n.type)) && <span className="legend-item"><span className="legend-glyph lg-suspected" />Suspected</span>}
          {nodes.some((n) => n.type === 'Device' || n.type === 'IPSubnet') && <span className="legend-item"><span className="legend-glyph diamond" />Device / IP</span>}
          {nodes.some((n) => n.type === 'Entity') && <span className="legend-item"><span className="legend-glyph shell" />Shell entity</span>}
          {nodes.some((n) => n.type === 'Judgment' && !n.agent) && <span className="legend-item"><span className="legend-glyph lg-judgment" />(:Judgment)</span>}
          {nodes.some((n) => n.agent) && <span className="legend-item"><span className="legend-glyph lg-agent" />Agent judgment</span>}
          <span className="legend-item"><span className="legend-glyph string" />Red string</span>
          {edges.some((e) => e.type === 'SAME_AS') && <span className="legend-item"><span className="legend-glyph lg-same" />SAME_AS merge</span>}
          {nodes.some((n) => n.frozen) && <span className="legend-item"><span className="legend-glyph frozen" />Frozen</span>}
          {nodes.some((n) => n.cutOff) && <span className="legend-item"><span className="legend-glyph lg-cut" />Cut off</span>}
          {(walkPath ?? []).length > 0 && (
            <>
              <span className="legend-item"><span className="legend-glyph lg-walk" />Walk</span>
              <span className="legend-item"><span className="legend-glyph lg-branch" />Branch inspected</span>
            </>
          )}
        </div>
      </div>
    </>
  );
};
