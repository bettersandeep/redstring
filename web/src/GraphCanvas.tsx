import React, { useEffect, useMemo, useRef, useState } from 'react';
import cytoscape, { type Core } from 'cytoscape';
import { Maximize2, Pause, Play, RotateCcw, SkipForward, ZoomIn, ZoomOut } from 'lucide-react';
import type { GraphEdge, GraphNode } from './relateEngine';

interface Props {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId: string | null;
  onSelectNode: (node: GraphNode) => void;
  showTimelapse: boolean;
}

interface Hover {
  node: GraphNode;
  x: number;
  y: number;
}

const STEP_MS = 900;

const fmtTs = (ts: number): string => new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/');

const NODE_COLORS: Record<string, string> = {
  Account: '#33557A',
  Device: '#C63D2F',
  IPSubnet: '#A64D2E',
  Entity: '#237054',
  Officer: '#B87D22',
  Intermediary: '#5E4B8B',
  Address: '#6D685E',
  Judgment: '#1F2421',
};

export const GraphCanvas: React.FC<Props> = ({ nodes, edges, selectedId, onSelectNode, showTimelapse }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cyRef = useRef<Core | null>(null);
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
        data: {
          id: n.id,
          label: n.label,
          nodeType: n.type,
          bg: n.frozen
            ? '#3B82F6'
            : n.flagged
              ? '#C63D2F'
              : NODE_COLORS[n.type] || '#33557A',
          borderColor: n.frozen ? '#1D4ED8' : n.flagged ? '#7F1D1D' : '#FFFDF8',
          borderWidth: n.flagged || n.frozen ? 3 : 2,
          size: n.type === 'Device' || n.type === 'IPSubnet' || n.type === 'Intermediary' ? 36 : n.flagged ? 34 : 26,
          raw: n,
        },
      })),
      ...edges.map((e) => ({
        data: {
          id: e.id,
          source: e.source,
          target: e.target,
          label: e.label || '',
          lineColor: e.severed
            ? '#9CA3AF'
            : e.isRedString
              ? '#C63D2F'
              : e.highlighted
                ? '#B87D22'
                : '#9A8F7A',
          lineStyle: e.severed || e.isRedString ? 'dashed' : 'solid',
          width: e.isRedString ? 2.6 : e.highlighted ? 2.8 : 1.4,
          ts: e.ts ?? null,
        },
      })),
    ];

    const cy = cytoscape({
      container: containerRef.current,
      elements,
      maxZoom: 1.6,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': 'data(bg)',
            label: 'data(label)',
            color: '#1F2421',
            'font-size': '10px',
            'font-family': 'Inter, sans-serif',
            'font-weight': 600,
            'text-valign': 'bottom',
            'text-margin-y': 5,
            'text-background-color': '#FFFDF8',
            'text-background-opacity': 0.85,
            'text-background-padding': '2px',
            'border-color': 'data(borderColor)',
            'border-width': 'data(borderWidth)',
            width: 'data(size)',
            height: 'data(size)',
          },
        },
        {
          selector: 'node:selected',
          style: {
            'border-color': '#111827',
            'border-width': 4,
          },
        },
        {
          selector: 'edge',
          style: {
            width: 'data(width)',
            'line-color': 'data(lineColor)',
            'target-arrow-color': 'data(lineColor)',
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier',
            'line-style': 'data(lineStyle)' as any,
            label: 'data(label)',
            'font-size': '9px',
            'font-family': 'JetBrains Mono, monospace',
            color: '#4A463D',
            'text-rotation': 'autorotate',
            'text-background-color': '#F6F1E7',
            'text-background-opacity': 0.88,
            'text-background-padding': '2px',
          },
        },
        {
          selector: 'edge.tl-future',
          style: { opacity: 0.12 },
        },
        {
          selector: 'edge.tl-active',
          style: {
            'line-color': '#C63D2F',
            'target-arrow-color': '#C63D2F',
            width: 4,
            'underlay-color': '#F2B33D',
            'underlay-opacity': 0.55,
            'underlay-padding': 4,
            color: '#7F1D1D',
            'font-weight': 700,
          } as any,
        },
      ],
      layout: {
        name: 'cose',
        animate: false,
        nodeRepulsion: () => 9500,
        idealEdgeLength: () => 95,
        padding: 36,
      },
    });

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

    cyRef.current = cy;
    return () => {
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
  }, [selectedId]);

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
          <button className="btn tl-btn" onClick={togglePlay} title={playing ? 'Pause' : 'Play'}>
            {playing ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            className="btn tl-btn"
            onClick={() => {
              setPlaying(false);
              setStep((s) => (s === null ? 0 : Math.min(s + 1, last)));
            }}
            disabled={step === last}
            title="Step"
          >
            <SkipForward size={12} />
          </button>
          <button
            className="btn tl-btn"
            onClick={() => {
              setPlaying(false);
              setStep(null);
            }}
            disabled={step === null}
            title="Reset to full graph"
          >
            <RotateCcw size={12} />
          </button>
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
              ? `${steps.length} timestamps · full graph`
              : `${currentLabel} · $${Math.round(volume).toLocaleString()} moved · ${step! + 1}/${steps.length}`}
          </span>
        </div>
      )}
      <div className="canvas-wrap">
        <div ref={containerRef} className="cy-container" />
        <div className="canvas-controls">
          <button className="btn tl-btn" onClick={() => cyRef.current?.fit(undefined, 36)} title="Fit graph">
            <Maximize2 size={13} />
          </button>
          <button className="btn tl-btn" onClick={() => zoomBy(1.25)} title="Zoom in">
            <ZoomIn size={13} />
          </button>
          <button className="btn tl-btn" onClick={() => zoomBy(0.8)} title="Zoom out">
            <ZoomOut size={13} />
          </button>
        </div>
        {hover && (
          <div className="node-tooltip" style={{ left: hover.x + 14, top: hover.y + 14 }}>
            <span className="tag tag-blue">{hover.node.type}</span>
            <div className="node-tooltip-label">{hover.node.fullLabel ?? hover.node.label}</div>
            <div className="mono node-tooltip-id">{hover.node.id}</div>
          </div>
        )}
        <div className="legend-float">
          <span><span className="legend-dot" style={{ background: '#C63D2F' }} />Flagged / Red String</span>
          <span><span className="legend-dot" style={{ background: '#B87D22' }} />Money / Officer</span>
          <span><span className="legend-dot" style={{ background: '#33557A' }} />Account</span>
          <span><span className="legend-dot" style={{ background: '#237054' }} />Shell Entity</span>
          <span><span className="legend-dot" style={{ background: '#3B82F6' }} />Frozen Node</span>
        </div>
      </div>
    </>
  );
};
