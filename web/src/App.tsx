import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  generateSampleCsv,
  guessMapping,
  mappingError,
  type ColumnMapping,
  type CsvPreview,
} from './csvImport';
import { readTransactionFileHead } from './parquetImport';
import { explainWalkStep } from './nlGraph';
import { labelsCsv, parseCaseBundle, type CaseBundle } from './caseBundle';
import { buildEvidenceCardSvg } from './evidenceCard';
import { createEngineClient } from './engineClient';
import { GraphCanvas } from './GraphCanvas';
import AgentPanel from './AgentPanel';
import { collectStrings } from './agentTools';
import SemanticSearch from './SemanticSearch';
import type { SemanticBundle, SemanticHit } from './semantic';
import {
  computeNameCandidates,
  formatAmount,
  NAME_CANDIDATE_LIMIT,
  isAgentActor,
  type AccountRiskRow,
  type CaseJudgment,
  type DatasetKey,
  type DuplicateCandidate,
  type ExposureParams,
  type EvasionResult,
  type FeedbackStatus,
  type FreezeBlast,
  type GraphEdge,
  type GraphNode,
  type HopExploreResult,
  type MergeUnlock,
  type NodeHit,
  type PatternMode,
  type PatternParams,
  type PatternRow,
  type QueryRun,
  type WalkResult,
  type Workspace,
} from './relateEngine';
import bench from './generated/reactive_benchmark.json';

type SideTab = 'explore' | 'agent' | 'merger' | 'evasion' | 'pipeline';
type FinderMode = PatternMode | 'risk' | 'exposure';

interface EvasionState {
  smurfed: boolean;
  extraHop: boolean;
  delayed: boolean;
  burnerDevice: boolean;
}

/** What the canvas shows: 1-hop neighborhood of `focus`, `flagged` in crimson, `path` edges in ink. */
interface View {
  focus: string[];
  flagged: string[];
  path: string[];
}

/** A loaded CSV: the file is streamed again on each load, so a reload needs no copy of its rows. */
interface CsvSource {
  name: string;
  file: File;
  mapping: ColumnMapping;
  skipped: number;
  currency?: string;
}

interface CsvModal {
  name: string;
  file: File | null;
  csv: CsvPreview | null;
  mapping: ColumnMapping;
  currency: string;
  error: string | null;
}

const CURRENCY_OPTIONS: Array<[code: string, label: string]> = [
  ['', 'Plain (no symbol)'],
  ['INR', 'INR (₹)'],
  ['USD', 'USD ($)'],
  ['EUR', 'EUR (€)'],
  ['GBP', 'GBP (£)'],
  ['AED', 'AED'],
  ['SGD', 'SGD (S$)'],
];

const DATASETS: Array<{ key: Exclude<DatasetKey, 'custom' | 'case'>; label: string; file: string; rl: string; labelled: boolean }> = [
  { key: 'ibm', label: 'IBM AMLworld (Banks)', file: 'mule_case.json', rl: 'mule_daily_case.rl', labelled: true },
  { key: 'paysim', label: 'PaySim (Mobile Money)', file: 'paysim_case.json', rl: 'paysim_case.rl', labelled: true },
  { key: 'atlas', label: 'ICIJ Bridge Atlas (full leak graph)', file: 'bridge_atlas.json', rl: 'icij_full.rl', labelled: false },
  { key: 'icij', label: 'ICIJ Offshore (Real Shells)', file: 'icij_case.json', rl: 'icij_offshore_case.rl', labelled: false },
];

const LOAD_CSV = '__load_csv';
/** The synthetic payments demo: scripts/make_demo_payments.py output, loaded through the same CSV import. */
const PAYMENTS = '__payments';
const PAYMENTS_CSV = 'demo_payments.csv';
const FRM_MULTIHOP = '__frm_multihop';
const FRM_MULTIHOP_PQ = 'frm_multihop_demo.parquet';
const OPEN_CASE = '__open_case';
const AGENT_SESSION_CASE = '__agent_session_case';
const DATASET_KEY = 'redstring-dataset';
const EMPTY_VIEW: View = { focus: [], flagged: [], path: [] };
const NO_EVASION: EvasionState = { smurfed: false, extraHop: false, delayed: false, burnerDevice: false };
const DEFAULT_PARAMS: PatternParams & { minScore: number } & Pick<ExposureParams, 'minConvicted' | 'minTransfers' | 'maxCounterparties'> = {
  minPassPct: 75,
  maxDelayMin: 60,
  minConnections: 5,
  maxLoopHops: 4,
  loopWindowMin: 240,
  minScore: 35,
  minConvicted: 2,
  minTransfers: 3,
  maxCounterparties: 200,
};
/** Convicted Exposure's non-slider settings. */
const DEFAULT_EXPOSURE_OPTS: Pick<ExposureParams, 'direction' | 'kind' | 'includeFailed'> = { direction: 'both', kind: '', includeFailed: false };
/** Slider values read "at least"; the rest read "at most". */
const AT_LEAST = new Set(['minPassPct', 'minConnections', 'minScore', 'minConvicted', 'minTransfers']);
const WALK_HOPS = 5;
const WALK_STEP_MS = 900;
/** Dwell per scripted beat, after its engine work has finished. */
const DEMO_BEAT_MS = 2400;
const DEMO_HOP_MS = 1700;

/** Cut a board label, marking the cut. */
const clip = (s: string, n = 22): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Stable short tag for a bundle version, so a new dataset build gets a fresh OPFS store. */
const storeTag = (v: unknown): string => {
  let h = 0x811c9dc5;
  for (const ch of String(v ?? '')) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(36);
};

/** One spelling bridge from `bridge_atlas.json` `meta.bridges` (scripts/spelling_bridges.py). */
interface Bridge {
  a: string;
  b: string;
  a_name: string;
  b_name: string;
  rule: string;
  reason: string;
  tier: string;
  evidence: string[];
  cross_leak: boolean;
  a_source: string;
  b_source: string;
  component_sizes: [number, number];
  reach_before: { a: number; b: number };
  reach_after: { a: number; b: number };
  bundle_reach_before?: { a: number; b: number };
  bundle_reach_after?: { a: number; b: number };
}

const FINDINGS_URL = 'https://github.com/bettersandeep/redstring/blob/main/data/findings/spelling-bridges-judgments.csv';
/** Hand-checked precision sample from data/findings/spelling-bridges-judgments.csv, used when the bundle meta does not carry it. */
const PRECISION_SAMPLE = { same: 46, judged: 50 };
/** The strongest real bridge: QUANTOCK LIMITED, Panama Papers 10076801 and Pandora Papers 240024102. */
const DEMO_BRIDGE = { a: '10076801', b: '240024102' };

/** "Pandora Papers - Alemán, Cordero, ..." reads as "Pandora Papers". */
const leakName = (src: string): string => src.split(' - ')[0];

interface Freeze {
  id: string | null;
  cut: Set<string>;
}
const NO_FREEZE: Freeze = { id: null, cut: new Set() };

interface DemoCaption {
  title: string;
  beat: number;
  total: number;
  text: string;
  running: boolean;
}

class DemoStopped extends Error {}

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

const initialDataset = (): DatasetKey => {
  const saved = localStorage.getItem(DATASET_KEY);
  return DATASETS.some((d) => d.key === saved) ? (saved as DatasetKey) : 'ibm';
};

/** Hops that actually moved the cursor; only the final step can have no chosen edge. */
/** Name-pair search compares every pair, so it is skipped above NAME_CANDIDATE_LIMIT names (as for a loaded CSV). */
const nameCandidates = (items: Array<{ id: string; name: string }>, twins?: boolean) =>
  items.length <= NAME_CANDIDATE_LIMIT ? computeNameCandidates(items, twins) : [];

const AUTO_RISK_MAX_NODES = 20000;

const walkedHops = (w: WalkResult): number => w.steps.filter((s) => s.chosen).length;

/** Ordered board ids for the first `hops` hops, with the shared device / IP of each bridge leg in between. */
const walkPathIds = (w: WalkResult, hops: number): string[] => [
  w.seedId,
  ...w.steps.slice(0, hops).flatMap((s) => (s.chosen ? (s.chosen.via ? [s.chosen.via, s.chosen.toId] : [s.chosen.toId]) : [])),
];

const RING_IDS = ['MULE-V01', 'MULE-V02', 'MULE-HUB1', 'MULE-L2A', 'MULE-L2B', 'MULE-GHOST', 'MULE-L3', 'MULE-CASH'];

const SLIDERS: Record<FinderMode, Array<{ key: keyof typeof DEFAULT_PARAMS; label: string; min: number; max: number; step: number; unit: string }>> = {
  passthrough: [
    { key: 'minPassPct', label: 'Min Pass-Through', min: 50, max: 100, step: 5, unit: '%' },
    { key: 'maxDelayMin', label: 'Max Hop Delay', min: 15, max: 240, step: 15, unit: ' min' },
  ],
  hubs: [{ key: 'minConnections', label: 'Min Connections', min: 2, max: 10, step: 1, unit: '' }],
  cycles: [
    { key: 'maxLoopHops', label: 'Max Loop Length', min: 2, max: 5, step: 1, unit: ' hops' },
    { key: 'loopWindowMin', label: 'Max Loop Window', min: 15, max: 240, step: 15, unit: ' min' },
  ],
  risk: [{ key: 'minScore', label: 'Min Risk Score', min: 0, max: 100, step: 5, unit: '' }],
  exposure: [
    { key: 'minConvicted', label: 'Linked Flagged Accounts', min: 1, max: 20, step: 1, unit: '' },
    { key: 'minTransfers', label: 'Min Transfers With Flagged', min: 1, max: 50, step: 1, unit: '' },
    { key: 'maxCounterparties', label: 'Hide Hubs / Gateways (over N accounts)', min: 10, max: 2000, step: 10, unit: '' },
  ],
};

const MODES: Array<[FinderMode, string]> = [
  ['passthrough', 'Pass-Through'],
  ['hubs', 'Hubs'],
  ['cycles', 'Cycles'],
  ['risk', 'Auto Risk'],
  ['exposure', 'Flagged'],
];

const datasetLabel = (key: DatasetKey, fileName: string | null) =>
  key === 'custom'
    ? fileName === FRM_MULTIHOP_PQ
      ? 'FRM Multi-Hop Demo (1-3 Hops + Devices + Locations)'
      : fileName === PAYMENTS_CSV
      ? 'Synthetic Payments (199k transfers)'
      : `Your CSV · ${fileName ?? ''}`
    : key === 'case'
      ? `Case · ${fileName ?? ''}`
      : DATASETS.find((d) => d.key === key)!.label;

/** extract_case.py defaults (scripts/extract_case.py argparse); keep in step if those change. */
const EXTRACT_HOPS = 3;
const EXTRACT_MAX_DEGREE = 200;
/** Half-even, so 0.9825 reads 98.2% exactly as reactive_benchmark.py prints it. */
const pct = (v: number, d = 1) =>
  new Intl.NumberFormat('en-US', { style: 'percent', minimumFractionDigits: d, maximumFractionDigits: d, roundingMode: 'halfEven' } as Intl.NumberFormatOptions).format(v);

const PIPELINE_CLI = [
  ['01 Carve a capped case around a seed', 'python3 scripts/extract_case.py \\\n  --seed <ACC> --hops 3 --max-degree 200'],
  ['02 Blind (unlabeled) daily scan', 'python3 scripts/daily_mule_scan.py \\\n  --mode blind'],
  ['03 Reactive latency benchmark', 'python3 scripts/reactive_benchmark.py'],
  ['04 Serve a case over MCP', 'relate serve --mcp 7475 \\\n  -d data/cases/blind_scan_case.rl'],
] as const;

const riskToPattern = (rows: AccountRiskRow[], minScore: number): PatternRow[] =>
  rows
    .filter((r) => r.score > 0 && r.score >= minScore)
    .slice(0, 25)
    .map((r) => ({ id: r.id, label: r.holder, type: 'Account', metric: String(r.score), detail: r.reasons.join(' · '), groundTruth: r.groundTruth }));

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function App() {
  const engine = useMemo(createEngineClient, []);
  const [dataset, setDataset] = useState<DatasetKey>(initialDataset);
  const [csvSource, setCsvSource] = useState<CsvSource | null>(null);
  const [caseSource, setCaseSource] = useState<{ name: string; bundle: CaseBundle } | null>(null);
  const [sideTab, setSideTab] = useState<SideTab>('explore');
  const [loadingMsg, setLoadingMsg] = useState<string>('Booting @relate/relate-wasm v1.6.0…');
  const [caseMeta, setCaseMeta] = useState<any>(null);
  /** The loaded bundle, for Semantic Search (its `semantic` block holds the precomputed embeddings). */
  const [semanticBundle, setSemanticBundle] = useState<SemanticBundle | null>(null);
  /** The engine as Semantic Search sees it: every statement it runs lands in the Cypher X-Ray. */
  /** The engine as the live agent sees it: reads run in Relate's read mode, and every statement lands in the Cypher X-Ray. */
  const agentEngine = useMemo(
    () => ({
      run: async (label: string, cypher: string, params?: Record<string, unknown>) => {
        const r = await engine.run(label, cypher, params);
        if (!label.startsWith('Agent: ids')) setLastRun(r);
        return r;
      },
      runRead: async (label: string, cypher: string, params?: Record<string, unknown>) => {
        const r = await engine.runRead(label, cypher, params);
        if (!label.startsWith('Agent: ids')) setLastRun(r);
        return r;
      },
    }),
    [engine],
  );
  const xrayEngine = useMemo(
    () => ({
      run: async (label: string, cypher: string, params?: Record<string, unknown>) => {
        const r = await engine.run(label, cypher, params);
        setLastRun(r);
        setCustomCypher(r.cypher);
        return r;
      },
    }),
    [engine],
  );
  const [loadStats, setLoadStats] = useState<{ loadMs: number; nodes: number; edges: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);

  const [graphNodes, setGraphNodes] = useState<GraphNode[]>([]);
  const [graphEdges, setGraphEdges] = useState<GraphEdge[]>([]);
  const viewRef = useRef<View>(EMPTY_VIEW);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [frozenId, setFrozenId] = useState<string | null>(null);
  const freezeRef = useRef<Freeze>(NO_FREEZE);
  const [freezeMetrics, setFreezeMetrics] = useState<FreezeBlast | null>(null);
  const [feedback, setFeedback] = useState<Record<string, FeedbackStatus>>({});
  const [feedbackNote, setFeedbackNote] = useState<string | null>(null);
  const [riskRows, setRiskRows] = useState<AccountRiskRow[]>([]);
  /** Accounts the generator planted (`synthetic: true`) to calibrate detectors; never counted as findings. */
  const [planted, setPlanted] = useState<Set<string>>(new Set());
  const [walk, setWalk] = useState<WalkResult | null>(null);
  const [walkHop, setWalkHop] = useState(0);
  const [walkPlaying, setWalkPlaying] = useState(false);
  const [walkNote, setWalkNote] = useState<string | null>(null);
  const [hopResult, setHopResult] = useState<HopExploreResult | null>(null);
  const [selectedHops, setSelectedHops] = useState<1 | 2 | 3>(2);
  const [currency, setCurrency] = useState<string>('');
  const currencyRef = useRef<string>('');
  const [graphMinAmt, setGraphMinAmt] = useState('');
  const [graphDirection, setGraphDirection] = useState<'both' | 'out' | 'in'>('both');
  const [graphOnlyCompleted, setGraphOnlyCompleted] = useState(false);
  const [graphHideGateways, setGraphHideGateways] = useState(true);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpLiveStatus, setMcpLiveStatus] = useState<'local' | 'connected'>('local');
  const [mcpConnectInfo, setMcpConnectInfo] = useState<{
    email?: string;
    mcpUrl: string;
    claudeCmd: string;
    geminiJson: string;
  } | null>(null);
  const [mcpCopied, setMcpCopied] = useState<'claude' | 'gemini' | null>(null);
  /** Agent-written (:Judgment) nodes in the whole case, and every judgment on the selected node. */
  const [agentJudgments, setAgentJudgments] = useState<CaseJudgment[]>([]);
  const [nodeJudgments, setNodeJudgments] = useState<CaseJudgment[]>([]);
  const [selectedJudgment, setSelectedJudgment] = useState<CaseJudgment | null>(null);
  const [citeNote, setCiteNote] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<NodeHit[]>([]);
  const searchSeq = useRef(0);
  const [pathFrom, setPathFrom] = useState('');
  const [pathTo, setPathTo] = useState('');
  const [pathMsg, setPathMsg] = useState<string | null>(null);
  const [finderMode, setFinderMode] = useState<FinderMode>('passthrough');
  const [params, setParams] = useState(DEFAULT_PARAMS);
  const [finderArmed, setFinderArmed] = useState(false);
  const [patternRows, setPatternRows] = useState<PatternRow[] | null>(null);
  /** A failed pattern query: shown instead of "no matches", which would read as an empty result. */
  const [patternError, setPatternError] = useState<string | null>(null);
  const [exposureOpts, setExposureOpts] = useState(DEFAULT_EXPOSURE_OPTS);
  /** Account kinds in the loaded data; empty hides the kind filter. */
  const [accountKinds, setAccountKinds] = useState<string[]>([]);
  const [exposureNote, setExposureNote] = useState<string | null>(null);
  /** A finder query is running: on 2M transfers Exposure takes seconds, and the button says so. */
  const [finding, setFinding] = useState(false);

  const [candidates, setCandidates] = useState<DuplicateCandidate[]>([]);
  /** Bridge Atlas: full-graph spelling bridges from `meta.bridges`, keyed by `a|b` in the Merger. */
  const [bridges, setBridges] = useState<Bridge[]>([]);
  const [evasion, setEvasion] = useState<EvasionState>(NO_EVASION);
  const [evasionMatrix, setEvasionMatrix] = useState<EvasionResult[]>([]);
  const [tightened, setTightened] = useState<boolean>(false);

  const [xrayOpen, setXrayOpen] = useState<boolean>(false);
  const [customCypher, setCustomCypher] = useState<string>('');
  const [lastRun, setLastRun] = useState<QueryRun | null>(null);
  const lastRunRef = useRef<QueryRun | null>(null);
  lastRunRef.current = lastRun;
  const [guideOpen, setGuideOpen] = useState<boolean>(() => !localStorage.getItem('redstring-guide-seen'));
  const [csvModal, setCsvModal] = useState<CsvModal | null>(null);
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [demo, setDemo] = useState<DemoCaption | null>(null);
  const demoToken = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const caseInputRef = useRef<HTMLInputElement | null>(null);
  const bootRef = useRef<Promise<void>>(Promise.resolve());

  const meta = DATASETS.find((d) => d.key === dataset);
  const hasFlow = dataset !== 'icij' && dataset !== 'atlas' && !(dataset === 'case' && caseSource?.bundle.kind === 'icij');
  /** A case without per-edge time (`meta.has_timestamps: false`) turns off time sliders, time signals and the Film Reel. */
  const timed = caseMeta?.has_timestamps !== false;
  const hasAmounts = hasFlow;
  const sourceName = dataset === 'case' ? caseSource?.name ?? null : csvSource?.name ?? null;
  const feedbackCount = Object.keys(feedback).length;

  // Scripted beats call into the newest render, never a stale closure.
  const latest = useRef({ candidates, bridges, evasion, tightened });
  latest.current = { candidates, bridges, evasion, tightened };

  function closeGuide() {
    localStorage.setItem('redstring-guide-seen', '1');
    setGuideOpen(false);
  }

  useEffect(() => {
    if (!guideOpen && !csvModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (csvModal) setCsvModal(null);
      else closeGuide();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [guideOpen, csvModal]);

  function record(run: QueryRun) {
    setLastRun(run);
    setCustomCypher(run.cypher);
  }

  interface BootOpts {
    csv?: CsvSource | null;
    caseFile?: { name: string; bundle: CaseBundle } | null;
    /** Empty this dataset's saved workspace and import the bundle again. */
    clear?: boolean;
  }

  async function bootDataset(key: DatasetKey, opts: BootOpts = {}) {
    const csv = key === 'custom' ? (opts.csv ?? csvSource ?? null) : null;
    const caseFile = key === 'case' ? (opts.caseFile ?? caseSource ?? null) : null;
    if ((key === 'custom' && !csv) || (key === 'case' && !caseFile)) {
      return bootDataset('ibm', opts);
    }
    setLoadError(null);
    setDemo((d) => (d?.running ? d : null));
    setLoadingMsg(`Loading ${csv?.name ?? caseFile?.name ?? datasetLabel(key, null)} into RelateDB WASM…`);
    setSelectedNode(null);
    setSelectedJudgment(null);
    setFrozenId(null);
    freezeRef.current = NO_FREEZE;
    setFreezeMetrics(null);
    setFeedback({});
    setFeedbackNote(null);
    setRiskRows([]);
    setWalk(null);
    setHits([]);
    setQuery('');
    setPathFrom('');
    setPathTo('');
    setPathMsg(null);
    setFinderArmed(false);
    setPatternRows(null);
    setPatternError(null);
    setEvasion(NO_EVASION);
    setTightened(false);
    setEvasionMatrix([]);
    setLastRun(null);
    setCustomCypher('');
    setPlanted(new Set());
    setSemanticBundle(null);
    setBridges([]);
    latest.current.bridges = [];
    setAgentJudgments([]);
    setNodeJudgments([]);
    setCiteNote(null);
    setWorkspace(null);
    viewRef.current = EMPTY_VIEW;
    setGraphNodes([]);
    setGraphEdges([]);

    const t0 = performance.now();
    let ws: Workspace;
    let cands: DuplicateCandidate[];
    if (csv) {
      ws = await engine.open(null);
      const loaded = await engine.loadTransactionCsv(csv.file, csv.mapping, csv.currency ?? '');
      setLoadStats(loaded);
      setCsvSource({ ...csv, skipped: loaded.skipped });
      setCaseMeta({ title: `Your file: ${csv.name} (${loaded.edges.toLocaleString()} links)` });
      cands = computeNameCandidates(loaded.holders);
    } else {
      const d = DATASETS.find((x) => x.key === key);
      const bundle: any = caseFile ? caseFile.bundle.data : await (await fetch(`data/${d!.file}`)).json();
      const kind = key === 'icij' || key === 'atlas' || caseFile?.bundle.kind === 'icij' ? 'icij' : 'mule';
      setCaseMeta(bundle.meta ?? { title: `Case file: ${caseFile?.name}` });
      setSemanticBundle(bundle.semantic?.items?.length ? bundle : null);
      // One OPFS store per built-in dataset and bundle version. Opened case files and CSVs stay in memory.
      ws = await engine.open(d ? `rs-${d.key}-${storeTag(bundle.meta?.generated_at ?? bundle.meta?.case_id)}` : null, Boolean(opts.clear));
      if (ws.restored) {
        const g = await engine.run('Restored Workspace Size', `MATCH (n) WHERE NOT n:Judgment WITH count(n) AS nodes
OPTIONAL MATCH ()-[r]->() WHERE type(r) <> 'DECIDED' RETURN nodes, count(r) AS edges`);
        setLoadStats({ loadMs: Number((performance.now() - t0).toFixed(1)), nodes: Number(g.rows[0]?.nodes ?? 0), edges: Number(g.rows[0]?.edges ?? 0) });
      } else {
        setLoadStats(await engine.importBundle(kind, bundle));
      }
      const atlas = (bundle.meta?.bridges ?? []) as Bridge[];
      setBridges(key === 'atlas' ? atlas : []);
      latest.current.bridges = key === 'atlas' ? atlas : [];
      cands =
        key === 'atlas'
          ? // The Bridge Atlas lists the full-graph bridges, not fuzzy pairs found inside the capped bundle.
            atlas.map((b) => ({ id: `${b.a}|${b.b}`, aId: b.a, aName: b.a_name, bId: b.b, bName: b.b_name, reason: b.reason, merged: false }))
          : kind === 'icij'
          ? nameCandidates((bundle.nodes as any[]).filter((n) => n.label === 'Officer' || n.label === 'Entity').map((n) => ({ id: n.id, name: n.name })))
          : // Simulated holder names collide by chance, so identical twins are never merge candidates here.
            nameCandidates((bundle.accounts as any[]).map((a) => ({ id: a.id, name: a.holder_name })), false);
    }
    await engine.ensureIndexes();
    setAccountKinds(await engine.accountKinds());
    const detectedCurr = csv?.currency !== undefined && csv.currency !== '' ? csv.currency : await engine.detectCurrency();
    currencyRef.current = detectedCurr;
    setCurrency(detectedCurr);
    setExposureNote(null);

    if (ws.restored) {
      const st = await engine.workspaceState();
      const merged = new Map(st.merges.flatMap((m) => [[`${m.aId}|${m.bId}`, m], [`${m.bId}|${m.aId}`, m]] as const));
      cands = cands.map((c) => {
        const m = merged.get(`${c.aId}|${c.bId}`);
        return m ? { ...c, merged: true, unlock: m.unlock } : c;
      });
      setFeedback(Object.fromEntries(st.feedback));
      setEvasion(st.evasion);
      latest.current.evasion = st.evasion;
      if (st.frozen) {
        const { blast } = await engine.freezeBlast(st.frozen);
        freezeRef.current = { id: st.frozen, cut: new Set(blast.cutOffIds) };
        setFrozenId(st.frozen);
      }
    }
    setCandidates(cands);
    latest.current.candidates = cands;
    if (key === 'ibm') setEvasionMatrix(await engine.evaluateEvasion(false));
    setPlanted(csv ? new Set() : await engine.plantedIds());
    const agents = (await engine.judgments()).filter((j) => isAgentActor(j.actor));
    setAgentJudgments(agents);
    setWorkspace(ws);
    setLoadingMsg('');
    // An agent's case opens on its first cited path, so the round trip is visible at once.
    const first = agents.find((j) => (j.cites ?? []).length > 1);
    if (first) await showCites(first);
    // The Atlas opens on its headline: one company filed in two leaks, with no link between the records.
    // IBM opens on the case: the reported account and its planted mule ring.
    else if (key === 'ibm') await showView({ focus: RING_IDS, flagged: RING_IDS, path: [] });
    else if (key === 'atlas') await showView({ focus: [DEMO_BRIDGE.a, DEMO_BRIDGE.b], flagged: [DEMO_BRIDGE.a, DEMO_BRIDGE.b], path: [] });
  }

  /** The one way to change dataset; resolves when the store is ready. */
  function switchDataset(key: DatasetKey, opts: BootOpts = {}): Promise<void> {
    setDataset(key);
    if (DATASETS.some((d) => d.key === key)) localStorage.setItem(DATASET_KEY, key);
    const p = bootDataset(key, opts).catch((err) => {
      setLoadingMsg('');
      setLoadError(`Load failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    });
    bootRef.current = p.catch(() => undefined);
    return p;
  }

  useEffect(() => {
    switchDataset(dataset).catch(() => undefined);
  }, []);

  /** Render a view; returns how many nodes are now on the board. */
  async function showView(view: View, freeze: Freeze = freezeRef.current): Promise<number> {
    viewRef.current = view;
    setDemo((d) => (d?.running ? d : null));
    if (view.focus.length === 0) {
      setGraphNodes([]);
      setGraphEdges([]);
      return 0;
    }
    const flagged = new Set(view.flagged);
    const pathPairs = new Set(view.path.slice(1).flatMap((id, i) => [`${view.path[i]}|${id}`, `${id}|${view.path[i]}`]));
    // ponytail: 120 focus nodes and a 360-link context budget keep Cytoscape responsive; raise both together.
    const res = await engine.boardProjection(view.focus.slice(0, 120));

    const nodeMap = new Map<string, GraphNode>();
    const edgeList: GraphEdge[] = [];
    const seenEdge = new Set<string>();
    const addNode = (id: string, type: string, label: string, gt: boolean, actor: unknown, suspected: boolean) => {
      if (nodeMap.has(id)) return;
      const agent = type === 'Judgment' && isAgentActor(String(actor ?? ''));
      const full = agent ? String(actor) : label;
      nodeMap.set(id, {
        id,
        label: clip(full),
        fullLabel: full,
        type,
        flagged: flagged.has(id) && type !== 'Device' && type !== 'IPSubnet',
        frozen: freeze.id === id,
        cutOff: freeze.cut.has(id),
        agent,
        groundTruth: gt,
        suspected,
      });
    };

    for (const row of res.rows) {
      addNode(String(row.a_id), String(row.a_type || 'Node'), String(row.a_label), Boolean(row.a_gt), row.a_actor, row.a_suspected === true);
      addNode(String(row.b_id), String(row.b_type || 'Node'), String(row.b_label), Boolean(row.b_gt), row.b_actor, row.b_suspected === true);
      const rType = String(row.r_type || 'LINK');
      const sId = String(row.s_id);
      const eId = String(row.e_id);
      const eKey = `${sId}|${rType}|${eId}|${row.amt ?? ''}|${row.ts ?? ''}`;
      if (seenEdge.has(eKey)) continue;
      seenEdge.add(eKey);
      edgeList.push({
        id: eKey,
        source: sId,
        target: eId,
        type: rType,
        label: rType === 'SENT' && row.amt ? formatAmount(Number(row.amt), currencyRef.current) : rType,
        isRedString: rType === 'USED_DEVICE' || rType === 'LOGGED_IN_FROM' || rType === 'SAME_AS',
        highlighted: view.path.length > 0 ? pathPairs.has(`${sId}|${eId}`) : flagged.has(sId) && flagged.has(eId),
        severed: freeze.id !== null && (sId === freeze.id || eId === freeze.id),
        cutOff: rType !== 'DECIDED' && freeze.cut.has(eId) && (freeze.cut.has(sId) || sId === freeze.id),
        ts: row.ts == null ? undefined : Number(row.ts),
        tsStr: row.ts_str == null ? undefined : String(row.ts_str),
        amount: row.amt == null ? undefined : Number(row.amt),
      });
    }
    setGraphNodes(Array.from(nodeMap.values()));
    setGraphEdges(edgeList);
    return nodeMap.size;
  }

  async function handleSelectNode(node: GraphNode) {
    setSelectedNode(node);
    setDemo((d) => (d?.running ? d : null));
    setFeedbackNote(null);
    setCiteNote(null);
    if (node.type === 'Judgment') {
      setFreezeMetrics(null);
      setNodeJudgments([]);
      setSelectedJudgment(await engine.judgment(node.id));
      return;
    }
    setSelectedJudgment(null);
    const { run, blast } = await engine.freezeBlast(node.id);
    setFreezeMetrics(blast);
    setNodeJudgments(await engine.judgments(node.id));
    // The headline names the account; the X-Ray still shows the blast-radius query behind the dossier.
    record({ ...run, label: `Dossier · ${node.fullLabel ?? node.label}` });
  }

  /** Put one node at the center of a fresh canvas and open its dossier. */
  async function focusNode(hit: { id: string; label: string; type: string; groundTruth: boolean }) {
    setWalk(null);
    await showView({ focus: [hit.id], flagged: [hit.id], path: [] });
    await handleSelectNode({ id: hit.id, label: clip(hit.label), fullLabel: hit.label, type: hit.type, flagged: true, groundTruth: hit.groundTruth });
  }

  /** A semantic hit on the board: the node, its folded identical twins, and its 1-hop neighbours. */
  async function showSemanticHit(h: SemanticHit) {
    setWalk(null);
    await showView({ focus: [h.id, ...h.twinIds, ...h.neighbours.map((n) => n.id)], flagged: [h.id, ...h.twinIds], path: [] });
    // Opening the dossier runs its own queries; keep the hybrid search as the board's headline query.
    const searchRun = lastRunRef.current;
    await handleSelectNode({ id: h.id, label: clip(h.name), fullLabel: h.name, type: h.label, flagged: true });
    if (searchRun) setLastRun(searchRun);
  }

  /** Draw a judgment's cited node ids on the board. Cites are a set of nodes the author queried, not one chain. */
  async function showCites(j: CaseJudgment) {
    const ids = j.cites ?? [];
    if (ids.length === 0) return;
    setWalk(null);
    const shown = await showView({ focus: Array.from(new Set([...ids, j.target_id])), flagged: ids, path: citesArePath(j) ? ids : [] });
    setCiteNote(shown > 0 ? `${ids.length} cited node${ids.length === 1 ? '' : 's'} highlighted: ${ids.join(' · ')}` : 'None of the cited ids are in this case.');
  }

  /** The live agent's trail: what its latest query returned is flagged, earlier finds stay on the board for context. */
  const agentTrail = useRef<string[]>([]);
  async function showAgentTouch(ids: string[]) {
    setWalk(null);
    agentTrail.current = Array.from(new Set([...ids, ...agentTrail.current])).slice(0, 120);
    await showView({ focus: agentTrail.current, flagged: ids, path: [] });
  }

  /** After an answer: reload agent judgments and draw the newest one's cites. */
  async function refreshAgentJudgments() {
    agentTrail.current = [];
    const agents = (await engine.judgments()).filter((j) => isAgentActor(j.actor));
    setAgentJudgments(agents);
    const newest = [...agents].sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))[0];
    if (newest && (newest.cites ?? []).length > 0) await showCites(newest);
  }

  async function handleSearch(q: string) {
    setQuery(q);
    setDemo((d) => (d?.running ? d : null));
    const seq = ++searchSeq.current;
    if (!q.trim()) {
      setHits([]);
      return;
    }
    const found = await engine.searchNodes(q);
    if (seq !== searchSeq.current) return; // a newer keystroke owns the list
    setHits(found);
    if (engine.lastRun) setLastRun(engine.lastRun);
  }

  async function handleTracePath(fromId = pathFrom, toId = pathTo): Promise<string[]> {
    const from = fromId.trim();
    const to = toId.trim();
    if (!from || !to) return [];
    if (from === to) {
      setPathMsg('From and To are the same node.');
      return [];
    }
    const { run, ids } = await engine.shortestPath(from, to);
    record(run);
    if (run.error) {
      setPathMsg(`Query error: ${run.error}`);
      return [];
    }
    if (ids.length === 0) {
      setPathMsg(`No connection within 6 hops between ${from} and ${to}.`);
      return [];
    }
    setPathMsg(`Connected in ${ids.length - 1} hop${ids.length === 2 ? '' : 's'}: ${ids.join(' → ')}`);
    setWalk(null);
    await showView({ focus: ids, flagged: ids, path: ids });
    setSelectedNode(null);
    setFreezeMetrics(null);
    return ids;
  }

  const exposureParams = (): ExposureParams => ({
    minConvicted: params.minConvicted,
    minTransfers: params.minTransfers,
    maxCounterparties: params.maxCounterparties,
    ...exposureOpts,
  });

  async function runFinder(mode: FinderMode = finderMode) {
    setFinding(true);
    try {
      return await findPatterns(mode);
    } finally {
      setFinding(false);
    }
  }

  async function findPatterns(mode: FinderMode = finderMode): Promise<PatternRow[]> {
    let rows: PatternRow[];
    // Exposure draws each suspect with the convicted accounts it dealt with, so the reason is on the board.
    let context: string[] = [];
    try {
      if (mode === 'exposure') {
        const res = await engine.findExposure(exposureParams());
        record(res.run);
        if (res.run.error) throw new Error(res.run.error);
        rows = res.rows.map((r) => ({
          id: r.id,
          label: r.label,
          type: r.type,
          metric: String(r.convicted),
          detail: `${r.convicted} flagged · ${r.transfers} transfers · ${Math.round(r.amount).toLocaleString('en-US')} total · ${r.counterparties} connected accounts`,
          groundTruth: false,
        }));
        context = res.rows.slice(0, 10).flatMap((r) => r.convictedIds.slice(0, 3));
      } else if (mode === 'risk') {
        // ponytail: Auto Risk scores every account in one pass; past this size it runs for many minutes and blocks the tab.
        if ((loadStats?.nodes ?? 0) > AUTO_RISK_MAX_NODES)
          throw new Error(
            `Auto Risk scores every account at once, so it is limited to ${AUTO_RISK_MAX_NODES.toLocaleString('en-US')} accounts; this graph has ${loadStats!.nodes.toLocaleString('en-US')}. Use Exposure, Pass-Through, Hubs or Cycles here.`,
          );
        const res = await engine.computeAutoRiskScores();
        setRiskRows(res.rows);
        record(res.run);
        rows = riskToPattern(res.rows, params.minScore);
      } else {
        const res = await engine.findPattern(mode, params, timed);
        record(res.run);
        if (res.run.error) throw new Error(res.run.error);
        rows = res.rows;
      }
    } catch (err) {
      setPatternError(err instanceof Error ? err.message : String(err));
      setPatternRows([]);
      return [];
    }
    setPatternError(null);
    setPatternRows(rows);
    if (rows.length === 0) return rows; // keep the current board instead of blanking it
    setWalk(null);
    const top = rows.slice(0, 10).map((r) => r.id);
    await showView({ focus: Array.from(new Set([...top, ...context])), flagged: top, path: [] });
    setSelectedNode(null);
    setFreezeMetrics(null);
    return rows;
  }

  // Thresholds re-query live once the investigator has asked for a pattern on this dataset.
  useEffect(() => {
    if (!finderArmed || loadingMsg || finderMode === 'exposure') return;
    const t = setTimeout(() => void runFinder(), 120);
    return () => clearTimeout(t);
  }, [finderArmed, finderMode, params, exposureOpts, loadingMsg]);

  async function handleStampExposure() {
    setFinding(true);
    try {
      const res = await engine.stampExposure(exposureParams());
      res.runs.forEach(record);
      setExposureNote(
        `Stamped ${res.stamped.toLocaleString('en-US')} (:Judgment {actor: 'rule:convicted-exposure', status: 'SUSPECTED'})` +
          `${res.cleared > 0 ? `, after clearing ${res.cleared.toLocaleString('en-US')} older stamp${res.cleared === 1 ? '' : 's'}` : ''}. ` +
          'Suspects now carry an amber dashed ring on every board, and an agent over MCP can read them.',
      );
      await showView(viewRef.current);
    } catch (err) {
      setExposureNote(`Stamp failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setFinding(false);
    }
  }

  async function handleExploreHops(
    hops: 1 | 2 | 3,
    seedOverride?: string,
    filterOverride?: { direction?: 'both' | 'out' | 'in'; onlyCompleted?: boolean; hideGateways?: boolean },
  ) {
    const fallbackNode = graphNodes.find((n) => n.groundTruth || n.flagged) ?? graphNodes[0];
    const seedId = seedOverride ?? selectedNode?.id ?? hopResult?.seedId ?? fallbackNode?.id;
    if (!seedId) return;
    setSelectedHops(hops);
    const dir = filterOverride?.direction ?? graphDirection;
    const onlyComp = filterOverride?.onlyCompleted ?? graphOnlyCompleted;
    const hideGw = filterOverride?.hideGateways ?? graphHideGateways;
    const minAmt = Number(graphMinAmt.replace(/[^0-9.]/g, '')) || 0;
    const res = await engine.exploreHops(seedId, {
      hops,
      direction: dir,
      minAmount: minAmt,
      onlyCompleted: onlyComp,
      hideGateways: hideGw,
      currency: currencyRef.current,
    });
    setHopResult(res);
    setWalk(null);
    if (res.nodeIds.length > 0) {
      await showView({ focus: res.nodeIds, flagged: [seedId], path: [] });
    }
    setFeedbackNote(res.summary[0] ?? `Loaded ${hops}-hop view around ${seedId}.`);
  }

  async function openMcpConnectModal() {
    setMcpModalOpen(true);
    setMcpCopied(null);
    const activeCaseId =
      csvSource?.name?.replace(/\.(parquet|pq|csv\.gz|csv|rl)$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_') ||
      DATASETS.find((d) => d.key === dataset)?.rl.replace(/\.rl$/, '') ||
      'active_case';
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(activeCaseId)}/start`, { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as { mcp_url: string; claude_cmd: string };
        const meRes = await fetch('/api/me');
        const me = meRes.ok ? ((await meRes.json()) as { email?: string; mcp_token?: string }) : {};
        setMcpConnectInfo({
          email: me.email,
          mcpUrl: data.mcp_url,
          claudeCmd: data.claude_cmd,
          geminiJson: JSON.stringify(
            {
              mcpServers: {
                redstring: {
                  httpUrl: data.mcp_url,
                  ...(me.mcp_token ? { headers: { Authorization: `Bearer ${me.mcp_token}` } } : {}),
                },
              },
            },
            null,
            2,
          ),
        });
        return;
      }
    } catch {
      // Running in standalone browser mode without the remote SSO router.
    }
    const localUrl = 'http://127.0.0.1:8765/mcp';
    setMcpConnectInfo({
      mcpUrl: localUrl,
      claudeCmd: `claude mcp add --transport http redstring ${localUrl}`,
      geminiJson: JSON.stringify({ mcpServers: { redstring: { httpUrl: localUrl } } }, null, 2),
    });
  }

  // Subscribe to live MCP query results when running behind the remote SSO Case Router.
  useEffect(() => {
    const activeCaseId =
      csvSource?.name?.replace(/\.(parquet|pq|csv\.gz|csv|rl)$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_') ||
      DATASETS.find((d) => d.key === dataset)?.rl.replace(/\.rl$/, '') ||
      '';
    if (!activeCaseId || typeof EventSource === 'undefined') return;
    let closed = false;
    const es = new EventSource(`/api/sessions/${encodeURIComponent(activeCaseId)}/events`);
    es.onmessage = async (ev) => {
      if (closed) return;
      try {
        const msg = JSON.parse(ev.data) as { type?: string; ids?: string[]; tool?: string };
        if (msg.type === 'connected') {
          setMcpLiveStatus('connected');
        } else if (msg.type === 'mcp_result' && Array.isArray(msg.ids) && msg.ids.length > 0) {
          setMcpLiveStatus('connected');
          const check = await engine.runRead(
            'Live MCP Sync',
            'MATCH (n) WHERE n.id IN $ids AND NOT n:Judgment RETURN n.id AS id LIMIT 120',
            { ids: msg.ids },
          );
          const known = check.rows.map((r) => String(r.id));
          if (known.length > 0) {
            await showView({ focus: known, flagged: known.slice(0, 10), path: [] });
            setFeedbackNote(`Synced ${known.length} nodes from Claude MCP (${msg.tool ?? 'read_cypher'}).`);
          }
        }
      } catch {
        // Ignore malformed keepalives.
      }
    };
    es.onerror = () => {
      setMcpLiveStatus('local');
      es.close();
    };
    return () => {
      closed = true;
      es.close();
    };
  }, [dataset, csvSource?.name]);

  /** Walk from `seedId`; the board shows hop `startHop` (the full walk by default). */
  async function runWalk(seedId: string, startHop?: number): Promise<WalkResult | null> {
    let w: WalkResult;
    try {
      w = await engine.runGraphWalk(seedId, WALK_HOPS);
    } catch (err) {
      setFeedbackNote(`Walk failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    if (engine.lastRun) record(engine.lastRun);
    // A walk that found no hop keeps the board: replacing it with the lone seed reads as "the walk wiped my graph".
    const moved = walkedHops(w) > 0;
    if (moved) {
      // Board = the whole walk plus every bridged device / IP, laid out once; stepping only restyles it.
      const vias = w.steps.flatMap((s) => s.alternatives.flatMap((a) => (a.via ? [a.via] : [])));
      await showView({ focus: Array.from(new Set([...walkPathIds(w, WALK_HOPS), ...vias])), flagged: [w.seedId], path: [] });
    }
    setWalk(w);
    setWalkHop(startHop ?? walkedHops(w));
    setWalkPlaying(false);
    setWalkNote(null);
    const money = moved ? null : await engine.moneyDegree(w.seedId);
    setFeedbackNote(
      moved
        ? null
        : money && money.out === 0 && money.in > 0
          ? `${w.seedId} only receives money in this data (${money.in.toLocaleString('en-US')} payments in, none out), so Auto-Walk has nothing to follow out of it. Expand +1 Hop shows who pays it; Auto-Walk from one of them. The board is unchanged.`
          : `Auto-Walk took no hop from ${w.seedId}: ${w.summary.replace(/^Walk from \S+ \([^)]*\) /, '')} The board is unchanged.`,
    );
    return w;
  }

  function handleWalkPlay() {
    if (!walk) return;
    if (walkPlaying) return setWalkPlaying(false);
    if (walkHop >= walkedHops(walk)) setWalkHop(0);
    setWalkPlaying(true);
  }

  useEffect(() => {
    if (!walkPlaying || !walk) return;
    if (walkHop >= walkedHops(walk)) {
      setWalkPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setWalkHop((h) => h + 1), WALK_STEP_MS);
    return () => window.clearTimeout(t);
  }, [walkPlaying, walkHop, walk]);

  function handleSelectBranch(id: string) {
    const node = graphNodes.find((n) => n.id === id);
    if (node) void handleSelectNode(node);
    else void focusNode({ id, label: id, type: walk?.mode === 'transaction' ? 'Account' : 'Node', groundTruth: false });
  }

  async function handleStampWalk() {
    if (!walk) return;
    try {
      const run = await engine.stampWalkJudgment(walk);
      record(run);
      setWalkNote(`(:Judgment {id: '${String(run.rows[0]?.judgment_id)}'})-[:DECIDED]->(${walk.seedId}) written to RelateDB. See Cypher X-Ray.`);
      if (selectedNode) setNodeJudgments(await engine.judgments(selectedNode.id));
    } catch (err) {
      setWalkNote(`Stamp failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleToggleFreeze() {
    if (!selectedNode) return;
    const next = frozenId === selectedNode.id ? null : selectedNode.id;
    const run = await engine.setFreeze(next);
    let freeze = NO_FREEZE;
    if (next) {
      const { blast } = await engine.freezeBlast(next);
      freeze = { id: next, cut: new Set(blast.cutOffIds) };
      setFreezeMetrics(blast);
    }
    freezeRef.current = freeze;
    setFrozenId(next);
    record(run);
    await showView(viewRef.current, freeze);
    setNodeJudgments(await engine.judgments(selectedNode.id));
  }

  /** Stamp or clear analyst feedback; if risk scores exist, re-score and report propagation. */
  async function handleFeedback(id: string, status: FeedbackStatus | null) {
    const run = await engine.setAccountFeedback(id, status);
    record(run);
    setFeedback((f) => {
      const next = { ...f };
      if (status) next[id] = status;
      else delete next[id];
      return next;
    });
    let raisedNote = '';
    if (riskRows.length > 0) {
      const before = new Map(riskRows.map((r) => [r.id, r.score]));
      const { rows } = await engine.computeAutoRiskScores();
      setRiskRows(rows);
      const raised = rows.filter((r) => r.id !== id && r.score > (before.get(r.id) ?? 0));
      if (status === 'CONFIRMED_MULE') {
        raisedNote = ` ${raised.length} neighbor${raised.length === 1 ? '' : 's'} got a higher risk score${raised.length ? `: ${raised.slice(0, 4).map((r) => r.id).join(', ')}${raised.length > 4 ? '…' : ''}` : '.'}`;
      }
      // Refresh the list in place; the board and the open dossier stay put.
      if (finderMode === 'risk' && finderArmed) setPatternRows(riskToPattern(rows, params.minScore));
    }
    setNodeJudgments(await engine.judgments(id));
    setFeedbackNote(
      status === 'CONFIRMED_MULE'
        ? `Confirmed suspicious. A (:Judgment) audit node is written.${raisedNote}`
        : status === 'WHITELISTED_BENIGN'
          ? 'Whitelisted as benign. Auto Risk now scores this node 0.'
          : 'Feedback cleared.',
    );
  }

  async function handleToggleMerge(cand: DuplicateCandidate): Promise<MergeUnlock | undefined> {
    let unlock = cand.unlock;
    if (!cand.merged) {
      const res = await engine.merge(cand);
      unlock = res.unlock;
      record(res.run);
    } else {
      record(await engine.unmerge(cand));
      unlock = undefined;
    }
    setCandidates((prev) => prev.map((c) => (c.id === cand.id ? { ...c, merged: !cand.merged, unlock } : c)));
    setWalk(null);
    await showView({ focus: [cand.aId, cand.bId], flagged: [cand.aId, cand.bId], path: [] });
    return unlock;
  }

  async function applyEvasionMutation(key: keyof EvasionState) {
    setEvasion((e) => ({ ...e, [key]: true }));
    latest.current.evasion = { ...latest.current.evasion, [key]: true };
    record(await engine.applyEvasionMutation(key));
    setPlanted(await engine.plantedIds());
    setEvasionMatrix(await engine.evaluateEvasion(latest.current.tightened));
    setWalk(null);
    await showView({ focus: RING_IDS, flagged: RING_IDS, path: [] });
  }

  async function handleTighten() {
    setTightened(true);
    setEvasionMatrix(await engine.evaluateEvasion(true));
  }

  async function handleExportCase() {
    try {
      const data = await engine.exportCase(hasFlow ? 'mule' : 'icij', { ...(caseMeta ?? {}), source_dataset: dataset });
      download(`redstring-case-${dataset}.json`, JSON.stringify(data), 'application/json;charset=utf-8');
      if (engine.lastRun) setLastRun(engine.lastRun);
    } catch (err) {
      setLoadError(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function openAgentSessionCase() {
    try {
      const name = 'agent_roundtrip_case.json';
      const bundle = parseCaseBundle(await (await fetch(`data/${name}`)).text());
      const src = { name, bundle };
      setCaseSource(src);
      setSideTab('explore');
      await switchDataset('case', { caseFile: src });
    } catch (err) {
      setLoadError(`Cannot open the agent session case: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /* ---------- Scripted demos: every beat awaits its engine work, then dwells so a viewer can read it. ---------- */

  function stopDemo() {
    demoToken.current++;
    setDemo(null);
  }

  async function runDemo(title: string, total: number, script: (say: (beat: number, text: string) => void, dwell: (ms: number) => Promise<void>) => Promise<void>) {
    closeGuide();
    const token = ++demoToken.current;
    const alive = () => {
      if (demoToken.current !== token) throw new DemoStopped();
    };
    const say = (beat: number, text: string) => {
      alive();
      setDemo({ title, beat, total, text, running: true });
    };
    const dwell = async (ms: number) => {
      await sleep(ms);
      alive();
    };
    try {
      await bootRef.current;
      await script(say, dwell);
      alive();
      setDemo((d) => d && { ...d, running: false });
    } catch (err) {
      if (err instanceof DemoStopped) return;
      setDemo({ title, beat: 0, total, text: `Stopped: ${err instanceof Error ? err.message : String(err)}`, running: false });
    }
  }

  const runRingDemo = () =>
    runDemo('60-second case', 7, async (say, dwell) => {
      say(1, 'Loading the IBM AMLworld ledger into Relate, inside this browser tab.');
      if (dataset !== 'ibm' || workspace === null) await switchDataset('ibm');
      setSideTab('evasion');
      await showView({ focus: RING_IDS, flagged: RING_IDS, path: [] });
      say(2, 'A planted calibration ring. Flat bank rules and multi-hop graph checks both catch it.');
      await dwell(DEMO_BEAT_MS);
      if (!latest.current.evasion.smurfed) await applyEvasionMutation('smurfed');
      say(3, 'Attack 1: split the $9,400 transfer into 4 × $2,350. The flat amount rule now misses it.');
      await dwell(DEMO_BEAT_MS);
      if (!latest.current.evasion.delayed) await applyEvasionMutation('delayed');
      say(4, 'Attack 2: wait 45 minutes between hops. The velocity rule misses too. Every graph check still catches the ring.');
      await dwell(DEMO_BEAT_MS + 800);
      setSideTab('explore');
      const [hub] = await engine.searchNodes('MULE-HUB1');
      await focusNode(hub ?? { id: 'MULE-HUB1', label: 'MULE-HUB1', type: 'Account', groundTruth: false });
      say(5, 'Start at MULE-HUB1, tagged as planted. Auto-Walk follows the money one real edge at a time.');
      await dwell(DEMO_BEAT_MS);
      const w = await runWalk('MULE-HUB1', 0);
      if (!w) throw new Error('the walk returned no result');
      const hops = w.steps.filter((s) => s.chosen);
      for (let h = 1; h <= hops.length; h++) {
        const s = hops[h - 1];
        setWalkHop(h);
        say(6, `Hop ${h} of ${hops.length}: ${s.fromId} → ${s.chosen!.toId}. ${s.chosen!.reasons.filter((r) => !r.startsWith('stop:')).slice(0, 2).join(', ')}.`);
        await dwell(DEMO_HOP_MS);
      }
      const stop = w.steps[w.steps.length - 1]?.stopReason ?? 'NO_FORWARD_EDGES';
      say(7, `Stopped with ${stop} at ${hops[hops.length - 1]?.chosen?.toId ?? w.seedId}. Flat rules missed this ring. The graph walk did not.`);
    });

  /** Fetch the bundled 1-3 hop + Device + Location Parquet demo and open a 3-hop ring immediately. */
  async function loadFrmMultihop() {
    setLoadingMsg('Loading FRM Multi-Hop Parquet (10.4k transfers, Devices, Locations)…');
    try {
      const blob = await (await fetch(`data/${FRM_MULTIHOP_PQ}`)).blob();
      const file = new File([blob], FRM_MULTIHOP_PQ, { type: 'application/octet-stream' });
      const src: CsvSource = { name: FRM_MULTIHOP_PQ, file, mapping: guessMapping((await readTransactionFileHead(file)).header), skipped: 0 };
      setCsvSource(src);
      await switchDataset('custom', { csv: src });
      setGraphDirection('out');
      setGraphOnlyCompleted(true);
      setGraphHideGateways(true);
      setSelectedNode({ id: 'MULE-SEED-01', label: 'MULE-SEED-01', type: 'Account', groundTruth: true });
      await handleExploreHops(3, 'MULE-SEED-01', { direction: 'out', onlyCompleted: true, hideGateways: true });
    } finally {
      setLoadingMsg('');
    }
  }

  /** Fetch the bundled synthetic payments CSV and load it like an uploaded one. */
  async function loadPayments() {
    setLoadingMsg('Downloading the synthetic payments CSV…');
    try {
      const blob = await (await fetch(`data/${PAYMENTS_CSV}`)).blob();
      const file = new File([blob], PAYMENTS_CSV, { type: 'text/csv' });
      const src: CsvSource = { name: PAYMENTS_CSV, file, mapping: guessMapping((await readTransactionFileHead(file)).header), skipped: 0 };
      setCsvSource(src);
      await switchDataset('custom', { csv: src });
    } finally {
      setLoadingMsg('');
    }
  }

  const runPaymentsDemo = () =>
    runDemo('Convicted exposure', 5, async (say, dwell) => {
      say(1, 'Loading 199,361 synthetic payments around 1,300 reported members into Relate, inside this browser tab.');
      if (dataset !== 'custom' || csvSource?.name !== PAYMENTS_CSV || workspace === null) await loadPayments();
      setSideTab('explore');
      setFinderMode('exposure');
      say(2, 'Convicted Exposure: who dealt with 2 or more reported members, in 3 or more transfers? Gateways with over 200 counterparties drop out.');
      const rows = await runFinder('exposure');
      if (!rows?.length) throw new Error('no account matched');
      await dwell(DEMO_BEAT_MS);
      say(3, `Top match ${rows[0].id}: ${rows[0].detail}.`);
      await dwell(DEMO_BEAT_MS);
      await handleStampExposure();
      say(4, 'Every match is stamped SUSPECTED as a (:Judgment) that cites the reported accounts. An agent over MCP reads the same stamps.');
      await dwell(DEMO_BEAT_MS);
      await focusNode(rows[0]);
      say(5, `${rows[0].id} and the reported members it paid or was paid by. The same Cypher runs in relate run redstring exposure on demo_payments.rl.`);
    });

  const runIcijDemo = () =>
    runDemo('Real data: one spelling bridge', 6, async (say, dwell) => {
      say(1, 'Loading the Bridge Atlas: top spelling bridges found in the full 2,016,521-node Offshore Leaks graph.');
      if (dataset !== 'atlas' || workspace === null) await switchDataset('atlas');
      setSideTab('explore');
      const cands = latest.current.candidates;
      const cand = cands.find((c) => c.aId === DEMO_BRIDGE.a && c.bId === DEMO_BRIDGE.b) ?? cands[0];
      const br = latest.current.bridges.find((x) => x.a === cand?.aId && x.b === cand?.bId);
      if (!cand || !br) throw new Error('the Bridge Atlas has no bridges');
      // Show the honest "before": undo a merge this workspace already holds; it is merged again in beat 4.
      if (cand.merged) await handleToggleMerge(cand);
      const [srcA, srcB] = [leakName(br.a_source), leakName(br.b_source)];
      // Each record with its direct links: readable at 1280x720, and the counts below are exactly what the board shows.
      const [islA, islB] = await Promise.all([engine.reachIds(br.a, 1), engine.reachIds(br.b, 1)]);
      const islands = [br.a, br.b];
      await showView({ focus: islands, flagged: [br.a, br.b], path: [] });
      say(2, `${br.a_name} is filed twice: a ${srcA} island of ${islA.length} records and a ${srcB} island of ${islB.length} records, with no link between them.`);
      await dwell(DEMO_BEAT_MS + 600);

      setPathFrom(br.a);
      setPathTo(br.b);
      const before = await handleTracePath(br.a, br.b);
      if (before.length === 0) await showView({ focus: islands, flagged: [br.a, br.b], path: [] });
      say(
        3,
        before.length === 0
          ? `Trace ${br.a} to ${br.b}: no path within 6 hops. ICIJ links neither record. Evidence: ${br.evidence.join('; ')}.`
          : `Trace ${br.a} to ${br.b}: already ${before.length - 1} hops apart.`,
      );
      await dwell(DEMO_BEAT_MS + 1400);

      setSideTab('merger');
      await dwell(150); // let the Merger tab render before scrolling to the pair
      document.querySelector(`[data-cand="${cand.id}"]`)?.scrollIntoView({ block: 'center' });
      const [preA, preB] = await Promise.all([engine.reachIds(br.a, 3), engine.reachIds(br.b, 3)]);
      const unlock = await handleToggleMerge({ ...cand, merged: false });
      say(4, 'Merge writes one reversible [:SAME_AS] edge and an auditable (:Judgment). Nothing else changes.');
      await dwell(DEMO_BEAT_MS);

      const [postA, postB] = await Promise.all([engine.reachIds(br.a, 3), engine.reachIds(br.b, 3)]);
      const fresh = Array.from(new Set([...postA.filter((x) => !preA.includes(x)), ...postB.filter((x) => !preB.includes(x))]));
      await showView({ focus: islands, flagged: fresh, path: [br.a, br.b] });
      const gained = unlock ? unlock.reachAAfter - unlock.reachABefore + (unlock.reachBAfter - unlock.reachBBefore) : fresh.length;
      say(
        5,
        `+${gained} nodes now connected within 3 hops (in red). In the full graph the ${srcA} record reaches ${br.reach_before.a.toLocaleString('en-US')} → ${br.reach_after.a.toLocaleString('en-US')} nodes.`,
      );
      await dwell(DEMO_BEAT_MS + 1000);

      setSideTab('explore');
      const after = await handleTracePath(br.a, br.b);
      if (after.length > 0) await showView({ focus: islands, flagged: after, path: after });
      say(
        6,
        after.length > 0
          ? `Trace again: connected in ${after.length - 1} hop${after.length === 2 ? '' : 's'}. A candidate spelling twin with evidence, not a proven identity.`
          : 'Trace again: still no connection.',
      );
    });

  async function openCsv(file: File) {
    const csv = await readTransactionFileHead(file);
    setCsvModal({
      name: file.name,
      file,
      csv,
      mapping: guessMapping(csv.header),
      currency: 'AUTO',
      error: csv.header.length < 2 ? 'This file needs a header row with at least 2 columns.' : null,
    });
  }

  async function handleCsvFile(file: File | undefined) {
    if (file) await openCsv(file);
  }

  function handleLoadCsv() {
    if (!csvModal?.file) return;
    const bad = mappingError(csvModal.mapping);
    if (bad) {
      setCsvModal({ ...csvModal, error: bad });
      return;
    }
    // Rows are read, checked and counted in the engine worker as the file streams in; problems show as a load error.
    const chosenCurrency = csvModal.currency === 'AUTO' ? '' : csvModal.currency;
    const src: CsvSource = { name: csvModal.name, file: csvModal.file, mapping: csvModal.mapping, skipped: 0, currency: chosenCurrency };
    setCsvSource(src);
    setSideTab('explore');
    setCsvModal(null);
    switchDataset('custom', { csv: src }).catch(() => undefined);
  }

  async function handleCaseFile(file: File | undefined) {
    if (!file) return;
    try {
      const src = { name: file.name, bundle: parseCaseBundle(await file.text()) };
      setCaseSource(src);
      setSideTab('explore');
      await switchDataset('case', { caseFile: src });
    } catch (err) {
      setLoadError(`Cannot open ${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function handleExportLabels() {
    download('redstring-labels.csv', labelsCsv(feedback, new Date().toISOString()), 'text/csv;charset=utf-8');
  }

  async function handleRunCustomCypher() {
    if (!customCypher.trim()) return;
    const run = await engine.run('Custom Cypher Query', customCypher);
    setLastRun(run);
    if (run.error) return;
    // Draw what the query returned: its strings that are node ids (the board ignores the rest), in result order.
    const found = new Set<string>();
    collectStrings(run.rows, found);
    const ids = Array.from(found).slice(0, 120);
    if (ids.length === 0) return;
    setWalk(null);
    setSelectedNode(null);
    await showView({ focus: ids, flagged: ids, path: [] });
  }

  function handleExportSar() {
    const md = [
      `# RedString Investigation SAR Dossier`,
      ``,
      `- **Case:** ${caseMeta?.title || dataset}`,
      `- **Exported At:** ${new Date().toISOString()}`,
      `- **Engine:** RelateDB WASM v1.6.0 (100% client-side, zero cloud PII upload)`,
      `- **Last Action:** ${lastRun?.label ?? 'None'}`,
      `- **Selected Node:** ${selectedNode ? `${selectedNode.fullLabel ?? selectedNode.label} (${selectedNode.id})` : 'None'}`,
      `- **Frozen Node Simulation:** ${frozenId || 'None'}`,
      freezeMetrics
        ? `- **Freeze Blast Radius:** ${freezeMetrics.downstreamAccounts} downstream nodes (1-3 hops), ${freezeMetrics.directTransfersCut} direct links cut${hasAmounts ? `, ${formatAmount(freezeMetrics.volumeHalted, currency)} volume halted` : ''}`
        : '',
      `- **Analyst Feedback:** ${Object.entries(feedback).map(([id, s]) => `${id}=${s}`).join(', ') || 'None'}`,
      `- **Entity-Resolution Merges Applied:** ${candidates.filter((c) => c.merged).length}`,
      ``,
      `## Last Verified Cypher Query`,
      '```cypher',
      lastRun?.cypher || '',
      '```',
      `- **Execution Time:** ${lastRun?.elapsedMs ?? 0} ms | **Rows:** ${lastRun?.rows.length ?? 0}`,
      ``,
      `## Escalation Checklist`,
      meta
        ? `- [ ] Attach single-file RelateDB store (\`data/cases/${meta.rl}\`)`
        : `- [ ] Attach the source ${dataset === 'case' ? 'case bundle' : 'CSV'} (\`${sourceName}\`)`,
      `- [ ] Escalate confirmed mule ring to MHA (I4C / CFCFRMS), RBI, or Cyber Police`,
    ]
      .filter(Boolean)
      .join('\n');
    download(`redstring-sar-${dataset}.md`, md, 'text/markdown;charset=utf-8');
  }

  function handleSealCard() {
    const svg = buildEvidenceCardSvg({
      caseTitle: caseMeta?.title || dataset,
      activeLens: lastRun?.label || 'Explore',
      nodeCount: graphNodes.length,
      edgeCount: graphEdges.length,
      cypher: lastRun?.cypher || '',
      elapsedMs: lastRun?.elapsedMs ?? 0,
      frozenId: frozenId ?? selectedNode?.id ?? null,
      freeze: freezeMetrics,
      mergesApplied: candidates.filter((c) => c.merged).length,
    });
    download(`redstring-evidence-card-${dataset}.svg`, svg, 'image/svg+xml;charset=utf-8');
  }

  const selectedRisk = selectedNode ? riskRows.find((r) => r.id === selectedNode.id) : undefined;
  const selectedFeedback = selectedNode ? feedback[selectedNode.id] : undefined;
  const canAct = selectedNode !== null && selectedNode.type !== 'Judgment';
  const realRows = patternRows?.filter((r) => !planted.has(r.id)) ?? [];
  const gtCount = realRows.filter((r) => r.groundTruth).length;
  const plantedCount = (patternRows?.length ?? 0) - realRows.length;
  const walkPlanted = walk ? [walk.seedId, ...walk.steps.flatMap((s) => (s.chosen ? [s.chosen.toId] : []))].some((id) => planted.has(id)) : false;
  const walkTotal = walk ? walkedHops(walk) : 0;
  // No hop walked: no overlay, so the board is not faded around a lone seed.
  const walkPath = useMemo(() => (walk && walkTotal > 0 ? walkPathIds(walk, walkHop) : []), [walk, walkHop, walkTotal]);
  const walkAlts = useMemo(
    () => (walk && walkHop > 0 ? walk.steps[walkHop - 1].alternatives.map((a) => a.toId) : []),
    [walk, walkHop],
  );
  const walkLegTs = useMemo(() => {
    const legs: Record<string, number> = {};
    walk?.steps.forEach((s) => {
      if (s.chosen?.edgeType === 'SENT' && s.chosen.ts !== undefined) legs[`${s.fromId}\u0000${s.chosen.toId}`] = s.chosen.ts;
    });
    return legs;
  }, [walk]);
  const walkStop = walk?.steps[walk.steps.length - 1]?.stopReason ?? null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img
            src="./logo.png"
            alt="RedString emblem"
            width={24}
            height={24}
            style={{ borderRadius: 2, display: 'block', border: '1px solid rgba(255,255,255,0.18)' }}
          />
          <span className="brand-title">RedString</span>
          <span className="brand-sub">MULE RING INVESTIGATOR</span>
        </div>

        <label className="dataset-picker">
          <span className="dataset-kicker">Dataset</span>
          <select
            className="dataset-select"
            value={dataset}
            disabled={Boolean(loadingMsg)}
            onChange={(e) => {
              if (e.target.value === LOAD_CSV) setCsvModal({ name: '', file: null, csv: null, mapping: { source: -1, target: -1, amount: -1, ts: -1 }, currency: 'AUTO', error: null });
              else if (e.target.value === OPEN_CASE) caseInputRef.current?.click();
              else if (e.target.value === AGENT_SESSION_CASE) void openAgentSessionCase();
              else if (e.target.value === FRM_MULTIHOP) loadFrmMultihop().catch(() => undefined);
              else if (e.target.value === PAYMENTS) loadPayments().catch(() => undefined);
              else if (e.target.value === 'case') switchDataset('case', { caseFile: caseSource }).catch(() => undefined);
              else if (e.target.value === 'custom') switchDataset('custom', { csv: csvSource }).catch(() => undefined);
              else switchDataset(e.target.value as DatasetKey).catch(() => undefined);
            }}
          >
            {DATASETS.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
            {csvSource?.name !== FRM_MULTIHOP_PQ && (
              <option value={FRM_MULTIHOP}>FRM Multi-Hop Demo (1-3 Hops + Devices + Locations)</option>
            )}
            {csvSource?.name !== PAYMENTS_CSV && <option value={PAYMENTS}>Synthetic Payments (199k transfers)</option>}
            {csvSource && <option value="custom">{datasetLabel('custom', csvSource.name)}</option>}
            {caseSource && <option value="case">{datasetLabel('case', caseSource.name)}</option>}
            <option value={LOAD_CSV}>Load Parquet or CSV…</option>
            <option value={OPEN_CASE}>Open Case File (.json)…</option>
            <option value={AGENT_SESSION_CASE}>Open Real Agent Session (Claude over MCP)</option>
          </select>
          <input
            ref={caseInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              void handleCaseFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>

        <div className="topbar-actions">
          <span className="load-stat">
            <span className={`status-dot ${loadStats && !loadingMsg ? 'dot-forest' : 'dot-muted'}`} />
            {loadStats && !loadingMsg ? `${loadStats.nodes} nodes · ${loadStats.edges} edges · ${loadStats.loadMs} ms` : 'Loading'}
          </span>
          <a className="top-link" href="./how-it-works.html" target="_blank" rel="noopener">
            How It Works
          </a>
          <button className="top-link" onClick={() => (guideOpen ? closeGuide() : setGuideOpen(true))}>
            Guide
          </button>
          <button className="top-link" onClick={handleSealCard} title="Download the case card (.svg)">
            Seal Card
          </button>
          <button className="top-link" onClick={() => void handleExportCase()} title="Download the whole case with every judgment and merge (.json)">
            Export Case
          </button>
          <button className="top-link primary" onClick={handleExportSar} title="Download the SAR dossier (.md)">
            Export SAR
          </button>
        </div>
      </header>

      <div className="workspace">
        {/* LEFT SIDEBAR */}
        <aside className="sidebar">
          <nav className="sidebar-tabs" aria-label="Tools">
            {(
              [
                ['explore', 'Explore'],
                ['agent', 'Agent'],
                ['merger', 'Merger'],
                ['evasion', 'Evasion'],
                ['pipeline', 'Pipeline'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={`sidebar-tab ${sideTab === id ? 'active' : ''}`} onClick={() => setSideTab(id)}>
                {label}
              </button>
            ))}
          </nav>

          <div className="sidebar-body">
            {sideTab === 'explore' && (
              <>
                <section className="section">
                  <div className="section-label">
                    01 Search <span className="aside">full-text, fuzzy, ranked</span>
                  </div>
                  <input
                    className="field-input"
                    type="search"
                    placeholder="Name or ID, e.g. bigland or mule hub…"
                    value={query}
                    onChange={(e) => void handleSearch(e.target.value)}
                    aria-label="Search nodes"
                  />
                  {query.trim() && hits.length === 0 && <p className="note">No node matches “{query.trim()}”.</p>}
                  {hits.length > 0 && (
                    <div className="list">
                      {hits.map((h) => (
                        <button
                          key={h.id}
                          className={`list-row ${selectedNode?.id === h.id ? 'active' : ''}`}
                          onClick={() => {
                            void focusNode(h);
                            void handleSearch('');
                          }}
                        >
                          <span className="row-main">
                            <span className="row-title">{h.label}</span>
                            <span className="row-sub">
                              {h.type} · {h.id}
                              {planted.has(h.id) && <PlantedTag />}
                            </span>
                          </span>
                          {h.score !== undefined && <span className="row-num muted">{h.score.toFixed(2)}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section className="section">
                  <div className="section-label">
                    02 Find Connection <span className="aside">shortest path ≤ 6 hops</span>
                  </div>
                  <div className="path-grid">
                    {(
                      [
                        ['From ID', pathFrom, setPathFrom],
                        ['To ID', pathTo, setPathTo],
                      ] as const
                    ).map(([label, value, set]) => (
                      <div key={label} className="field">
                        <div className="field-head">
                          <span>{label}</span>
                          <button className="text-btn small" disabled={!canAct} onClick={() => selectedNode && set(selectedNode.id)}>
                            Use selected
                          </button>
                        </div>
                        <input
                          className="field-input mono"
                          value={value}
                          placeholder={label}
                          onChange={(e) => set(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && void handleTracePath()}
                          aria-label={label}
                        />
                      </div>
                    ))}
                  </div>
                  <button className="btn btn-primary" disabled={!pathFrom.trim() || !pathTo.trim()} onClick={() => void handleTracePath()}>
                    Trace Path
                  </button>
                  {pathMsg && <div className="callout mono-callout">{pathMsg}</div>}
                </section>

                <section className="section">
                  <div className="section-label">
                    03 Pattern Finder <span className="aside">your thresholds</span>
                  </div>
                  <div className="segmented" role="tablist" aria-label="Pattern">
                    {MODES.map(([id, label]) => (
                      <button
                        key={id}
                        role="tab"
                        aria-selected={finderMode === id}
                        className={finderMode === id ? 'active' : ''}
                        onClick={() => {
                          setFinderMode(id);
                          setFinderArmed(true);
                          // Exposure runs on Find only, so another mode's rows must not stand in for its result.
                          if (id === 'exposure') setPatternRows(null);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {SLIDERS[finderMode].filter((s) => timed || (s.key !== 'maxDelayMin' && s.key !== 'loopWindowMin')).map((s) => (
                    <label key={s.key} className="slider">
                      <span className="slider-head">
                        <span>{s.label}</span>
                        <span className="mono">
                          {AT_LEAST.has(s.key) ? '≥ ' : '≤ '}
                          {params[s.key]}
                          {s.unit}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={s.min}
                        max={s.max}
                        step={s.step}
                        value={params[s.key]}
                        onChange={(e) => {
                          setParams({ ...params, [s.key]: Number(e.target.value) });
                          setFinderArmed(true);
                        }}
                      />
                    </label>
                  ))}
                  {finderMode === 'exposure' && (
                    <div className="exposure-opts">
                      <label className="field-inline">
                        <span>Direction</span>
                        <select
                          value={exposureOpts.direction}
                          onChange={(e) => {
                            setExposureOpts({ ...exposureOpts, direction: e.target.value as ExposureParams['direction'] });
                            setFinderArmed(true);
                          }}
                        >
                          <option value="both">Money in or out</option>
                          <option value="in">Received from flagged</option>
                          <option value="out">Sent to flagged</option>
                        </select>
                      </label>
                      {accountKinds.length > 0 && (
                        <label className="field-inline">
                          <span>Account kind</span>
                          <select
                            value={exposureOpts.kind}
                            onChange={(e) => {
                              setExposureOpts({ ...exposureOpts, kind: e.target.value });
                              setFinderArmed(true);
                            }}
                          >
                            <option value="">Any kind</option>
                            {accountKinds.map((k) => (
                              <option key={k} value={k}>
                                {k}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label className="field-inline check">
                        <input
                          type="checkbox"
                          checked={exposureOpts.includeFailed}
                          onChange={(e) => {
                            setExposureOpts({ ...exposureOpts, includeFailed: e.target.checked });
                            setFinderArmed(true);
                          }}
                        />
                        <span>Count failed transfers too</span>
                      </label>
                    </div>
                  )}
                  <div className="button-row">
                    <button
                      className="btn btn-primary"
                      disabled={Boolean(loadingMsg) || finding}
                      onClick={() => (finderArmed ? runFinder() : setFinderArmed(true))}
                    >
                      {finding ? 'Finding…' : 'Find'}
                    </button>
                    {finderMode === 'exposure' && (patternRows?.length ?? 0) > 0 && (
                      <button className="btn" disabled={Boolean(loadingMsg) || finding} onClick={() => void handleStampExposure()}>
                        Stamp All as Suspected
                      </button>
                    )}
                    {finderMode === 'cycles' && (
                      <span className="note">Loops never pass an account with more than 200 links (a gateway or a big merchant), as Auto-Walk never steps onto one.</span>
                    )}
                    {finderMode === 'exposure' && (
                      <span className="note">
                        Convicted = labelled illicit or judged CONFIRMED_MULE. Labels are the seed here, so the label check below does not apply.
                        Runs on Find, not on each slider move.
                      </span>
                    )}
                    {finderMode === 'risk' && (
                      <span className="note">
                        0 labels used. Signals: pass-through, {timed ? 'fast relay, ' : ''}fan-in/out, loops, shared infra.
                        {!timed && ' No timestamps, so no time signal.'}
                      </span>
                    )}
                  </div>

                  {finderMode === 'exposure' && exposureNote && <div className="callout">{exposureNote}</div>}
                  {patternRows !== null && (
                    <>
                      <div className="result-head">
                        <span>
                          {patternRows.length === 25 ? 'Top 25' : patternRows.length} match{patternRows.length === 1 ? '' : 'es'}
                        </span>
                        {lastRun && <span>{lastRun.elapsedMs} ms</span>}
                      </div>
                      {patternError ? (
                        <div className="import-error">The query failed: {patternError}</div>
                      ) : patternRows.length === 0 ? (
                        <p className="note">
                          {finderMode === 'risk' && !hasFlow
                            ? 'Auto Risk scores money flow between accounts. ICIJ holds ownership links, not transfers. Try Hubs.'
                            : finderMode === 'exposure'
                              ? 'No match. Either no account is labelled convicted in this data, or the thresholds are too tight. Loosen a slider.'
                              : 'No node matches these thresholds. Loosen a slider.'}
                        </p>
                      ) : (
                        <div className="list">
                          {patternRows.map((r, i) => (
                            <button
                              key={r.id}
                              className={`list-row ${selectedNode?.id === r.id ? 'active' : ''}`}
                              onClick={() => focusNode(r)}
                            >
                              <span className="row-rank">{String(i + 1).padStart(2, '0')}</span>
                              <span className="row-main">
                                <span className="row-title">{r.label}</span>
                                <span className="row-sub">
                                  {r.id}
                                  {planted.has(r.id) && <PlantedTag />}
                                </span>
                                {r.detail && <span className="row-reasons">{r.detail}</span>}
                              </span>
                              <span className="row-num">{r.metric}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {meta?.labelled && finderMode !== 'exposure' && patternRows.length > 0 && (
                        <p className="note">
                          Check against dataset labels (never used to search):{' '}
                          <span className="mono">
                            {gtCount} of {realRows.length}
                          </span>{' '}
                          real row{realRows.length === 1 ? '' : 's'} labelled illicit
                          {plantedCount > 0 && (
                            <>
                              {' · '}
                              <span className="mono">{plantedCount}</span> planted calibration row{plantedCount === 1 ? '' : 's'}, not
                              counted
                            </>
                          )}
                          .
                        </p>
                      )}
                    </>
                  )}
                </section>

                {semanticBundle && (
                  <SemanticSearch engine={workspace ? xrayEngine : null} bundle={semanticBundle} onShowOnBoard={(h) => void showSemanticHit(h)} limit={10} />
                )}

                <section className="section">
                  <div className="section-label">Source</div>
                  <p className="note">
                    {dataset === 'custom'
                      ? `${csvSource?.name === PAYMENTS_CSV ? 'Synthetic payments from scripts/make_demo_payments.py (seed 7, made-up ids), parsed in this tab.' : `${csvSource?.name}: parsed in this tab, 0 network bytes.`}${csvSource?.skipped ? ` ${csvSource.skipped.toLocaleString('en-US')} rows skipped (self-transfers or rows without both ids).` : ''}`
                      : dataset === 'case'
                        ? `${caseSource?.name}: ${caseMeta?.title ?? 'case bundle'}. Parsed in this tab, 0 network bytes.`
                        : caseMeta?.synthetic_infra_note ?? caseMeta?.source ?? caseMeta?.title}
                  </p>
                </section>
              </>
            )}

            {sideTab === 'agent' && (
              <AgentPanel
                engine={workspace ? agentEngine : null}
                caseKey={`${dataset}|${caseSource?.name ?? ''}|${csvSource?.name ?? ''}`}
                suggestions={agentSuggestions(dataset, caseSource?.bundle.kind)}
                onTouch={(ids) => void showAgentTouch(ids)}
                onDone={() => void refreshAgentJudgments()}
                onReplay={() => void openAgentSessionCase()}
                commands={surfaceCommands(dataset, selectedNode?.type !== 'Judgment' ? selectedNode?.id : undefined)}
              />
            )}

            {sideTab === 'evasion' && (
              <section className="section">
                <div className="section-label">Flat Bank Rules vs. Graph</div>
                {dataset !== 'ibm' ? (
                  <>
                    <p className="prose">
                      The Evasion Lab mutates the planted mule ring inside <strong>IBM AMLworld (Banks)</strong>. Switch to that
                      dataset to stress-test evasion tricks against flat bank rules.
                    </p>
                    <button className="btn btn-primary" onClick={() => switchDataset('ibm').catch(() => undefined)}>
                      Switch to IBM AMLworld
                    </button>
                  </>
                ) : (
                  <>
                    <p className="prose">
                      Attack your own detection rules. Each click runs a real <strong>Cypher write</strong> on the planted mule ring.
                      Smurfing beats the amount threshold and the delay beats the velocity rule. Every graph check still catches the
                      ring.
                    </p>

                    <div className="mutation-list">
                      {(
                        [
                          ['smurfed', 'Split $9,400 into 4 × $2,350 smurfs'],
                          ['extraHop', 'Insert extra mule hop (MULE-GHOST)'],
                          ['delayed', 'Add 45-min delay between hops'],
                          ['burnerDevice', 'Swap mule to burner device'],
                        ] as const
                      ).map(([key, label], i) => (
                        <button key={key} className="mutation" disabled={evasion[key]} onClick={() => applyEvasionMutation(key)}>
                          <span className="row-rank">{String(i + 1).padStart(2, '0')}</span>
                          {label}
                          {evasion[key] && <span className="done">APPLIED</span>}
                        </button>
                      ))}
                    </div>
                    <div className="button-row">
                      <button className="btn btn-quiet" onClick={() => switchDataset('ibm', { clear: true }).catch(() => undefined)}>
                        Reset Clean Ring
                      </button>
                      {!tightened && evasionMatrix.some((r) => r.status === 'missed') && (
                        <button className="btn btn-primary" onClick={handleTighten}>
                          Tighten Cypher Rule
                        </button>
                      )}
                    </div>

                    {evasionMatrix.length > 0 && (
                      <table className="mini-table">
                        <thead>
                          <tr>
                            <th>Check</th>
                            <th>Hits</th>
                            <th>Result</th>
                          </tr>
                        </thead>
                        <tbody>
                          {evasionMatrix.map((r) => (
                            <tr key={r.id}>
                              <td>
                                <div style={{ fontWeight: 500 }}>
                                  <span className="kind-label">{r.kind === 'flat' ? 'FLAT' : 'GRAPH'}</span>
                                  {r.title}
                                </div>
                                <div className="row-note">{r.note}</div>
                              </td>
                              <td className="mono">{r.hits}</td>
                              <td className="mono">
                                <span className={`meta ${STATUS_TEXT[r.status]}`}>
                                  <span className={`status-dot ${STATUS_DOT[r.status]}`} />
                                  {r.status === 'caught' ? 'CAUGHT' : r.status === 'missed' ? 'MISSED' : 'N/A'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {tightened && (
                      <div className="callout forest">
                        <strong>Flat rules tightened.</strong> Velocity widened to 2h and the threshold became a 24h
                        anti-structuring sum. Further mutations are scored against the patched rules.
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {sideTab === 'merger' && (
              <section className="section">
                <div className="section-label">Entity Resolution</div>
                <p className="prose">
                  Mule herders and offshore nominees split identities across spelling variants. <strong>Merge</strong> writes a
                  reversible <span className="mono">[:SAME_AS]</span> edge and a <span className="mono">(:Judgment)</span> audit node,
                  so disconnected islands snap together.
                </p>
                {dataset === 'atlas' && (
                  <p className="note">
                    Full Offshore Leaks graph: <span className="mono">{Number(caseMeta?.full_graph?.nodes ?? 2016521).toLocaleString('en-US')}</span> nodes,{' '}
                    <span className="mono">{Number(caseMeta?.counts?.tiers?.strong ?? 749).toLocaleString('en-US')}</span> strong-evidence bridges; a hand check found{' '}
                    <span className="mono">
                      {caseMeta?.precision_sample?.same ?? PRECISION_SAMPLE.same} of {caseMeta?.precision_sample?.judged ?? PRECISION_SAMPLE.judged}
                    </span>{' '}
                    likely the same party. Each bridge is a candidate, not a proven identity.{' '}
                    <a className="text-link" href={FINDINGS_URL} target="_blank" rel="noopener">
                      Hand-checked sample
                    </a>
                    .
                  </p>
                )}
                {dataset === 'ibm' && (
                  <p className="note">
                    IBM AMLworld has no names. Every holder name here is generated, so these pairs show how a merge works, not a
                    finding.
                  </p>
                )}

                {candidates.length === 0 ? (
                  <p className="note">No fuzzy duplicate names in this dataset.</p>
                ) : (
                  <div>
                    {candidates.map((c) => (
                      <div key={c.id} className="candidate" data-cand={c.id}>
                        <div className="candidate-names">
                          {c.aName}
                          <span className="join">=</span>
                          {c.bName}
                        </div>
                        <div className="row-sub">
                          {c.aId} · {c.bId}
                          {(planted.has(c.aId) || planted.has(c.bId)) && <PlantedTag />}
                        </div>
                        <div className="note">{c.reason}</div>
                        {bridges.length > 0 && <BridgeFacts b={bridges.find((x) => x.a === c.aId && x.b === c.bId)} />}
                        {c.merged && c.unlock && <UnlockBadge unlock={c.unlock} />}
                        <div>
                          <button className={`btn ${c.merged ? 'btn-quiet' : ''}`} onClick={() => handleToggleMerge(c)}>
                            {c.merged ? 'Undo Merge' : 'Merge (:SAME_AS)'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {sideTab === 'pipeline' && (
              <>
                <section className="section">
                  <div className="section-label">
                    Architecture <span className="aside">110M txns / month</span>
                  </div>
                  <p className="prose">
                    The browser never holds the full ledger. The <strong>warehouse</strong> triages at scale, carves a small case,
                    and RedString investigates it <strong>locally</strong>. Analyst decisions flow back to SQL.
                  </p>
                  <div className="figures">
                    {typeof caseMeta?.total_parquet_rows_scanned === 'number' && (
                      <Figure value={Number(caseMeta.total_parquet_rows_scanned).toLocaleString('en-US')} label="Rows scanned for this dataset" />
                    )}
                    {typeof caseMeta?.duckdb_scan_ms === 'number' && (
                      <Figure value={`${Math.round(caseMeta.duckdb_scan_ms)} ms`} label="DuckDB scan for this dataset" />
                    )}
                    <Figure value={`${EXTRACT_HOPS} hops`} label="extract_case.py case radius" />
                    <Figure value={`≤${EXTRACT_MAX_DEGREE}`} label="extract_case.py supernode cap" />
                  </div>
                </section>

                <section className="section">
                  <div className="section-label">
                    Reactive Benchmark <span className="aside">{bench.n_seeds} seeds · {bench.days_covered} days</span>
                  </div>
                  <p className="prose">
                    Start from one known laundering account, expand 2 hops forward in time, and count how much of its ring an
                    analyst sees in {bench.methods.redstring.mean_accounts_to_review} accounts per case. Recall is compared with
                    random picks at the same budget, precision with the unfiltered 2-hop neighbourhood.
                  </p>
                  <div className="figures">
                    <Figure value={pct(bench.methods.redstring.recall_mean)} label="Ring recall, RedString" />
                    <Figure value={pct(bench.methods.random_budget.recall_mean)} label="Ring recall, random at same budget" />
                    <Figure value={pct(bench.methods.redstring.precision_mean)} label="Precision, RedString" />
                    <Figure value={pct(bench.methods.unfiltered.precision_mean)} label="Precision, unfiltered 2-hop" />
                  </div>
                  <p className="note">
                    IBM AMLworld HI-Small is simulated. {bench.parquet_rows.toLocaleString('en-US')} rows, {bench.accounts.toLocaleString('en-US')} accounts. Labels pick seeds and
                    score results only; the expansion never reads them. Full table: <span className="mono">data/cases/reactive_benchmark.json</span>.
                  </p>
                </section>

                <section className="section">
                  <div className="section-label">Scale Boundary</div>
                  <dl className="overview-list">
                    <dt>01</dt>
                    <dd>Warehouse / DuckDB scans Parquet with label-free SQL triage.</dd>
                    <dt>02</dt>
                    <dd>
                      <span className="mono">extract_case.py</span> carves a supernode-capped <span className="mono">.rl</span> +{' '}
                      <span className="mono">.json</span> case.
                    </dd>
                    <dt>03</dt>
                    <dd>
                      <em>Open Case File (.json)</em> loads it into RelateDB WASM in this tab.
                    </dd>
                    <dt>04</dt>
                    <dd>
                      <em>Export Labels (.csv)</em> sends analyst decisions back to SQL whitelists and ML training.
                    </dd>
                  </dl>
                  {typeof caseMeta?.rows_in_window === 'number' && (
                    <p className="note">
                      This case: <span className="mono">{Number(caseMeta.rows_in_window).toLocaleString('en-US')}</span> rows in window,
                      DuckDB <span className="mono">{caseMeta.duckdb_scan_ms}{'\u00a0'}ms</span>,{' '}
                      <span className="mono">{caseMeta.account_count ?? '?'}</span> accounts carved.
                    </p>
                  )}
                  <p className="note">
                    Blind evaluation results are in <span className="mono">data/cases/blind_case.json</span>. No accuracy claim is
                    made here.
                  </p>
                </section>

                <section className="section">
                  <div className="section-label">Run Locally</div>
                  <pre className="code-block">
                    {PIPELINE_CLI.map(([title, cmd], i) => (
                      <React.Fragment key={cmd}>
                        {i > 0 && '\n\n'}
                        <span className="c"># {title}</span>
                        {`\n${cmd}`}
                      </React.Fragment>
                    ))}
                  </pre>
                </section>
              </>
            )}
          </div>
        </aside>

        {/* CENTER GRAPH CANVAS + CYPHER X-RAY */}
        <main className="center-col">
          <div className="canvas-toolbar">
            <div className="canvas-title">
              <span className="canvas-kicker">{datasetLabel(dataset, sourceName).toUpperCase()}</span>
              <span className="canvas-headline">{loadError || loadingMsg || lastRun?.label || 'Investigation Board'}</span>
            </div>
            {lastRun && !loadingMsg && (
              <span className="meta">
                <span className="status-dot dot-forest" />
                <strong>{lastRun.elapsedMs} ms</strong> · {lastRun.rows.length} row{lastRun.rows.length === 1 ? '' : 's'}
              </span>
            )}
          </div>

          <div className="frm-filter-bar">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <strong>Hops:</strong>
              {([1, 2, 3] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  className={`btn ${selectedHops === h ? 'btn-primary' : 'btn-quiet'}`}
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() => void handleExploreHops(h)}
                >
                  {h}
                </button>
              ))}
            </span>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>Min Amt</span>
              <input
                className="field-input mono"
                style={{ width: 62, padding: '3px 6px' }}
                placeholder="0"
                value={graphMinAmt}
                onChange={(e) => setGraphMinAmt(e.target.value)}
              />
            </label>
            <select
              className="field-input"
              style={{ width: 'auto', padding: '3px 6px' }}
              aria-label="Display currency"
              value={currency}
              onChange={(e) => {
                const next = e.target.value;
                currencyRef.current = next;
                setCurrency(next);
                void showView(viewRef.current);
              }}
            >
              {CURRENCY_OPTIONS.map(([code, label]) => (
                <option key={code || 'none'} value={code}>
                  {label}
                </option>
              ))}
            </select>
            <select
              className="field-input"
              style={{ width: 'auto', padding: '3px 6px' }}
              aria-label="Flow direction filter"
              value={graphDirection}
              onChange={(e) => setGraphDirection(e.target.value as 'both' | 'out' | 'in')}
            >
              <option value="both">Money In & Out</option>
              <option value="out">Money Out Only</option>
              <option value="in">Money In Only</option>
            </select>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={graphOnlyCompleted}
                onChange={(e) => setGraphOnlyCompleted(e.target.checked)}
              />
              <span>Completed only</span>
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={graphHideGateways}
                onChange={(e) => setGraphHideGateways(e.target.checked)}
              />
              <span>Hide gateways</span>
            </label>
            <button
              type="button"
              className="btn btn-ink frm-mcp-btn"
              style={{ padding: '4px 10px', fontSize: 11.5 }}
              onClick={() => void openMcpConnectModal()}
            >
              <span className={`status-dot ${mcpLiveStatus === 'connected' ? 'dot-forest' : ''}`} />
              {mcpLiveStatus === 'connected' ? 'Claude MCP: Live' : 'Connect Claude MCP'}
            </button>
          </div>

          <GraphCanvas
            nodes={graphNodes}
            edges={graphEdges}
            selectedId={selectedNode?.id || null}
            onSelectNode={handleSelectNode}
            showTimelapse={hasFlow && timed}
            walkPath={walkPath}
            walkAlts={walkAlts}
            walkLegTs={walkLegTs}
            currency={currency}
            overlay={
              demo && (
                <div className="demo-caption" role="status" aria-live="polite">
                  <div className="demo-head">
                    <span className="demo-kicker">
                      {demo.title}
                      {demo.beat > 0 && (
                        <>
                          {' · '}
                          <span className="mono">
                            {String(demo.beat).padStart(2, '0')}/{String(demo.total).padStart(2, '0')}
                          </span>
                        </>
                      )}
                    </span>
                    <button className="text-btn small" onClick={stopDemo}>
                      {demo.running ? 'Stop' : 'Close'}
                    </button>
                  </div>
                  <div className="demo-text">{demo.text}</div>
                </div>
              )
            }
            emptyText={
              loadingMsg
                ? ''
                : viewRef.current.focus.length > 0
                  ? 'No links for this view.'
                  : 'Search a node, trace a path, or run the Pattern Finder.'
            }
          />

          <div className="xray-drawer">
            <div
              className="xray-bar"
              role="button"
              tabIndex={0}
              aria-expanded={xrayOpen}
              onClick={() => setXrayOpen((o) => !o)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setXrayOpen((o) => !o))}
            >
              <span className="xray-label">
                <span className="xray-name">QUERY AUDIT (CYPHER)</span>
                <span>·</span>
                <span className="xray-run">{lastRun?.label || 'Ready'}</span>
                <span>·</span>
                <span>{lastRun?.elapsedMs ?? 0} ms</span>
              </span>
              <span className="xray-actions">
                {xrayOpen && (
                  <button
                    className="xray-run-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRunCustomCypher();
                    }}
                  >
                    Run Cypher
                  </button>
                )}
                <span className="xray-toggle">{xrayOpen ? 'Collapse' : 'Expand'}</span>
              </span>
            </div>
            {xrayOpen && (
              <div className="xray-body">
                <textarea
                  className="cypher-editor"
                  value={customCypher}
                  onChange={(e) => setCustomCypher(e.target.value)}
                  spellCheck={false}
                  aria-label="Cypher query"
                />
                <div className="xray-results">
                  {lastRun?.error ? (
                    <span className="xray-error">ERROR: {lastRun.error}</span>
                  ) : (
                    <pre style={{ margin: 0 }}>{JSON.stringify(lastRun?.rows.slice(0, 12) || [], null, 2)}</pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </main>

        {/* RIGHT INSPECTOR */}
        <aside className="inspector">
          {!selectedNode ? (
            <>
              {agentJudgments.length > 0 && (
                <section className="section">
                  <div className="section-label">
                    Agent Judgments <span className="aside">{agentJudgments.length} in this case</span>
                  </div>
                  <p className="note">Written by an AI agent into the case file. Each one cites the path it rests on.</p>
                  <div className="judgment-list">
                    {agentJudgments.map((j) => (
                      <JudgmentCard key={j.id} j={j} onCites={showCites} />
                    ))}
                  </div>
                  {citeNote && <div className="callout">{citeNote}</div>}
                </section>
              )}
              <section className="section">
                <div className="section-label">Dossier</div>
                <p className="prose">
                  Click any node on the board to open its dossier. Then pick <strong>1 / 2 / 3 Hops</strong> in the top bar or right panel, or{' '}
                  <strong>Follow the Money</strong> to trace the trail step by step.
                </p>
              </section>
            </>
          ) : selectedNode.type === 'Judgment' ? (
            <section className="section">
              <div className="dossier-type">
                <span className="section-label">(:Judgment)</span>
                {selectedJudgment && isAgentActor(selectedJudgment.actor) && <span className="agent-tag flush">AGENT</span>}
              </div>
              <div className="dossier-name mono-name">{selectedNode.id}</div>
              {selectedJudgment ? (
                <>
                  <div className="judgment-list">
                    <JudgmentCard j={selectedJudgment} onCites={showCites} />
                  </div>
                  {citeNote && <div className="callout">{citeNote}</div>}
                </>
              ) : (
                <p className="note">This judgment has no detail.</p>
              )}
            </section>
          ) : (
            <>
              <section className="section">
                <div className="dossier-type">
                  <span className="section-label">{selectedNode.type}</span>
                  {planted.has(selectedNode.id) ? (
                    <PlantedTag flush />
                  ) : selectedNode.groundTruth && (
                    <span className="meta t-crimson">
                      <span className="status-dot sq dot-crimson" />
                      LABELLED ILLICIT
                    </span>
                  )}
                </div>
                <div className="dossier-name">{selectedNode.fullLabel ?? selectedNode.label}</div>
                <div className="row-sub">{selectedNode.id}</div>
                {planted.has(selectedNode.id) && (
                  <p className="note">
                    Planted by <span className="mono">daily_mule_scan.py</span> to calibrate the detectors. Not a dataset row, and its
                    illicit label is ours.
                  </p>
                )}
              </section>

              {canAct && (
                <section className="section">
                  <div className="section-label">Actions</div>
                  <div className="stack">
                    <div className="btn-pair" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                      <button className="btn btn-primary" onClick={() => void handleExploreHops(1)}>
                        1 Hop
                      </button>
                      <button className="btn btn-primary" onClick={() => void handleExploreHops(2)}>
                        2 Hops
                      </button>
                      <button className="btn btn-primary" onClick={() => void handleExploreHops(3)}>
                        3 Hops
                      </button>
                    </div>
                    <button className="btn btn-block btn-ink" onClick={() => void runWalk(selectedNode.id)}>
                      Follow the Money ({WALK_HOPS} hops)
                    </button>
                    <button className="btn btn-block" onClick={handleToggleFreeze}>
                      {frozenId === selectedNode.id ? 'Unfreeze Node' : 'Freeze / Cut Node'}
                    </button>
                    <div className="btn-pair">
                      <button
                        className={`btn ${selectedFeedback === 'CONFIRMED_MULE' ? 'btn-on' : 'btn-quiet'}`}
                        onClick={() => handleFeedback(selectedNode.id, selectedFeedback === 'CONFIRMED_MULE' ? null : 'CONFIRMED_MULE')}
                      >
                        {selectedFeedback === 'CONFIRMED_MULE' ? 'Undo Suspicious' : 'Confirm Suspicious'}
                      </button>
                      <button
                        className={`btn ${selectedFeedback === 'WHITELISTED_BENIGN' ? 'btn-on' : 'btn-quiet'}`}
                        onClick={() =>
                          handleFeedback(selectedNode.id, selectedFeedback === 'WHITELISTED_BENIGN' ? null : 'WHITELISTED_BENIGN')
                        }
                      >
                        {selectedFeedback === 'WHITELISTED_BENIGN' ? 'Undo Benign' : 'Whitelist Benign'}
                      </button>
                    </div>
                  </div>
                  {feedbackNote && <div className="callout">{feedbackNote}</div>}
                  {hopResult && hopResult.seedId === selectedNode.id && (
                    <div className="callout forest" style={{ marginTop: 8 }}>
                      <div className="section-label" style={{ marginBottom: 4 }}>
                        {hopResult.hops}-Hop Pattern Summary <span className="aside">{hopResult.elapsedMs} ms</span>
                      </div>
                      <ul className="reason-list" style={{ margin: 0 }}>
                        {hopResult.summary.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}

              {walk && (
                <section className="section walk">
                  <div className="section-label">
                    Graph-Walking Cursor <span className="aside">{walk.totalElapsedMs} ms</span>
                  </div>
                  <div className="row-sub">
                    Seed {walk.seedId} · {walk.mode} rules
                  </div>
                  {walkPlanted && (
                    <div>
                      <PlantedTag flush />
                    </div>
                  )}
                  <div className="walk-transport">
                    <span className="tl-controls">
                      <button
                        className="tl-btn"
                        disabled={walkTotal === 0}
                        onClick={() => {
                          setWalkPlaying(false);
                          setWalkHop((h) => (h >= walkTotal ? 1 : h + 1));
                        }}
                      >
                        STEP
                      </button>
                      <button className="tl-btn" disabled={walkTotal === 0} onClick={handleWalkPlay}>
                        {walkPlaying ? 'PAUSE' : 'PLAY'}
                      </button>
                      <button
                        className="tl-btn"
                        disabled={walkHop === 0}
                        onClick={() => {
                          setWalkPlaying(false);
                          setWalkHop(0);
                        }}
                      >
                        RESET
                      </button>
                    </span>
                    <span className="meta">
                      Hop <strong>{walkHop}</strong> / {walkTotal}
                    </span>
                  </div>

                  <ol className="walk-ledger" aria-label="Transparent hop ledger">
                    {walk.steps.map((s) => {
                      const c = s.chosen;
                      const shown = c ? s.hop <= walkHop : walkHop >= walkTotal;
                      return (
                        <li key={s.hop} className={`walk-hop ${shown ? '' : 'dim'} ${c && s.hop === walkHop ? 'current' : ''}`}>
                          <div className="walk-hop-head">
                            <span className="row-rank">{String(s.hop).padStart(2, '0')}</span>
                            <span className="walk-leg">
                              {s.fromId} → {c ? c.toId : 'no onward hop'}
                            </span>
                            {c && <span className="row-num">+{c.score}</span>}
                          </div>
                          <div className="prose" style={{ fontSize: 12, margin: '4px 0' }}>
                            {explainWalkStep(s, currency)}
                          </div>
                          {c && (
                            <div className="row-sub walk-edge-facts">
                              :{c.edgeType}
                              {c.amount !== undefined && c.edgeType === 'SENT' ? ` · ${formatAmount(c.amount, currency)}` : ''}
                              {c.tsStr ? ` · ${c.tsStr}` : ''}
                              {c.toLabel !== c.toId ? ` · ${c.toLabel}` : ''}
                            </div>
                          )}
                          {c && (
                            <ul className="reason-list walk-reasons">
                              {c.reasons.map((r) => (
                                <li key={r}>{r}</li>
                              ))}
                            </ul>
                          )}
                          {s.alternatives.length > 0 && (
                            <details className="walk-branches">
                              <summary>Other branches inspected ({s.alternatives.length})</summary>
                              <div className="list">
                                {s.alternatives.map((a) => (
                                  <button
                                    key={a.toId}
                                    className={`list-row ${selectedNode.id === a.toId ? 'active' : ''}`}
                                    onClick={() => handleSelectBranch(a.toId)}
                                  >
                                    <span className="row-main">
                                      <span className="row-title">{a.toId}</span>
                                      <span className={`row-reasons ${a.skippedReason ? 't-crimson' : ''}`}>
                                        {a.skippedReason ? `Skipped: ${a.skippedReason}` : a.reasons.join(' · ')}
                                      </span>
                                    </span>
                                    <span className={`row-num ${a.skippedReason ? 'muted' : ''}`}>+{a.score}</span>
                                  </button>
                                ))}
                              </div>
                            </details>
                          )}
                        </li>
                      );
                    })}
                  </ol>

                  <div className="walk-stop">
                    <span className="section-label">Stop Reason</span>
                    <span className={`walk-stop-code ${walkStop === 'REACHED_CASHOUT_SINK' || walkStop === 'CYCLE_CLOSED' ? 't-crimson' : ''}`}>
                      {walkStop}
                    </span>
                  </div>
                  <div>
                    <div className="section-label">Walk Summary</div>
                    <p className="prose walk-summary">{walk.summary}</p>
                  </div>
                  {walkTotal > 0 && (
                  <button className="btn btn-block" onClick={handleStampWalk}>
                    Stamp Walk as (:Judgment)
                  </button>
                  )}
                  {walkNote && <div className="callout forest">{walkNote}</div>}
                </section>
              )}

              {nodeJudgments.length > 0 && (
                <section className="section">
                  <div className="section-label">
                    Judgments <span className="aside">{nodeJudgments.length} on this node</span>
                  </div>
                  <div className="judgment-list">
                    {nodeJudgments.map((j) => (
                      <JudgmentCard key={j.id} j={j} onCites={showCites} />
                    ))}
                  </div>
                  {citeNote && <div className="callout">{citeNote}</div>}
                </section>
              )}

              {selectedRisk && (
                <section className="section">
                  <div className="section-label">Auto Risk Score</div>
                  <div className="dossier-score">
                    <span className={`score ${TIER_TEXT[selectedRisk.tier]}`}>{selectedRisk.score}</span>
                    <span className="of">/ 100</span>
                    <span className="meta" style={{ marginLeft: 'auto' }}>
                      <span className={`status-dot ${TIER_DOT[selectedRisk.tier]}`} />
                      <strong>{selectedRisk.tier}</strong>
                    </span>
                  </div>
                  {selectedRisk.reasons.length > 0 && (
                    <ul className="reason-list">
                      {selectedRisk.reasons.map((why) => (
                        <li key={why}>{why}</li>
                      ))}
                    </ul>
                  )}
                </section>
              )}

              {canAct && freezeMetrics && (
                <section className={`section ${frozenId === selectedNode.id ? 'frozen-state' : ''}`}>
                  <div className="section-label">
                    Freeze Impact <span className="aside">1-3 hops</span>
                  </div>
                  <div className="figures">
                    <Figure value={freezeMetrics.downstreamAccounts} label="Downstream nodes cut off" />
                    <Figure value={freezeMetrics.directTransfersCut} label="Direct links cut" />
                  </div>
                  {hasAmounts && (
                    <div className="meta">
                      Volume halted <strong>${freezeMetrics.volumeHalted.toLocaleString()}</strong>
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {feedbackCount > 0 && (
            <section className="section">
              <div className="section-label">
                Analyst Labels <span className="aside">feeds SQL / ML</span>
              </div>
              <p className="note">
                <span className="mono">{Object.values(feedback).filter((s) => s === 'CONFIRMED_MULE').length}</span> confirmed ·{' '}
                <span className="mono">{Object.values(feedback).filter((s) => s === 'WHITELISTED_BENIGN').length}</span> whitelisted.
                Join on <span className="mono">account_id</span> in DuckDB or your warehouse.
              </p>
              <button className="btn btn-block" onClick={handleExportLabels} title="Download redstring-labels.csv">
                Export Labels (.csv)
              </button>
            </section>
          )}

          <section className="section">
            <div className="section-label">Overview</div>
            <dl className="overview-list">
              <dt>Case</dt>
              <dd>{caseMeta?.title}</dd>
              <dt>Mode</dt>
              <dd>
                {workspace?.mode === 'opfs' ? 'Relate WASM, OPFS persistent store in this browser' : 'Relate WASM, in-memory in this browser'}.{' '}
                <span className="muted">.rl case files via the relate CLI and MCP.</span>
              </dd>
              <dt>Store</dt>
              <dd>
                {workspace === null
                  ? 'Opening…'
                  : workspace.mode === 'opfs'
                    ? `Workspace saved on this device${workspace.restored ? ', restored on load' : ''}.`
                    : workspace.note ?? 'In memory: opened files and CSVs are not saved. A reload starts fresh.'}
              </dd>
              <dt>Privacy</dt>
              <dd>Zero cloud APIs · Relate WASM, local ONNX embeddings, and local/self-hosted LLM only (PII stays on device)</dd>
            </dl>
            {workspace?.mode === 'opfs' && (
              <button
                className="text-btn"
                disabled={Boolean(loadingMsg)}
                onClick={() => switchDataset(dataset, { clear: true }).catch(() => undefined)}
                title="Delete this dataset's judgments, merges, freezes and walk stamps from this device, then reload the clean bundle"
              >
                Clear workspace
              </button>
            )}
          </section>
        </aside>
      </div>

      {mcpModalOpen && mcpConnectInfo && (
        <div className="guide-backdrop" onClick={() => setMcpModalOpen(false)}>
          <div
            className="guide-card"
            role="dialog"
            aria-modal="true"
            aria-label="Connect Local Claude or Gemini MCP"
            style={{ maxWidth: 640 }}
            onClick={(e) => e.stopPropagation()}
          >
            <button className="guide-close" onClick={() => setMcpModalOpen(false)} aria-label="Close MCP dialog">
              CLOSE ×
            </button>
            <div className="guide-eyebrow">Live MCP Sync</div>
            <h2 className="guide-title">Connect Your Local Claude or Gemini</h2>
            <p className="guide-lead">
              Ask natural-language fraud questions in your own local Claude or Gemini. When your assistant queries this
              RedString MCP server, the returned accounts and links draw automatically on this board.
              {mcpConnectInfo.email ? ` Signed in as ${mcpConnectInfo.email}.` : ''}
            </p>
            <div className="section-label" style={{ marginBottom: 6 }}>
              1. Claude Code (one command)
            </div>
            <pre className="mono" style={{ padding: 10, background: 'var(--canvas)', border: '1px solid var(--rule)', overflowX: 'auto', fontSize: 11 }}>
              {mcpConnectInfo.claudeCmd}
            </pre>
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: 6, marginBottom: 14 }}
              onClick={() => {
                void navigator.clipboard?.writeText(mcpConnectInfo.claudeCmd);
                setMcpCopied('claude');
              }}
            >
              {mcpCopied === 'claude' ? 'Copied Claude Command' : 'Copy Claude Code Command'}
            </button>

            <div className="section-label" style={{ marginBottom: 6 }}>
              2. Gemini CLI / Antigravity (~/.gemini/settings.json)
            </div>
            <pre className="mono" style={{ padding: 10, background: 'var(--canvas)', border: '1px solid var(--rule)', overflowX: 'auto', fontSize: 11 }}>
              {mcpConnectInfo.geminiJson}
            </pre>
            <button
              type="button"
              className="btn btn-quiet"
              style={{ marginTop: 6 }}
              onClick={() => {
                void navigator.clipboard?.writeText(mcpConnectInfo.geminiJson);
                setMcpCopied('gemini');
              }}
            >
              {mcpCopied === 'gemini' ? 'Copied Gemini Config' : 'Copy Gemini MCP Config'}
            </button>
          </div>
        </div>
      )}

      {csvModal && (
        <div className="guide-backdrop" onClick={() => setCsvModal(null)}>
          <div
            className="guide-card csv-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="csv-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button className="guide-close" onClick={() => setCsvModal(null)} aria-label="Close CSV mapper">
              CLOSE ×
            </button>
            <div className="guide-eyebrow">Load Parquet or CSV</div>
            <h2 id="csv-title" className="guide-title">Map Your Columns</h2>
            <p className="guide-lede">
              Any transaction export works. Pick which columns hold the sender and the receiver. The file is parsed in this tab and
              never leaves it.
            </p>

            <div
              className={`dropzone ${dragOver ? 'drag-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleCsvFile(e.dataTransfer.files[0]);
              }}
            >
              <div className="button-row">
                <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                  Choose .csv File
                </button>
                <button className="btn btn-quiet" onClick={() => void openCsv(new File([generateSampleCsv()], 'sample-mule-ring.csv', { type: 'text/csv' }))}>
                  Use Sample CSV
                </button>
                <button
                  className="text-btn"
                  onClick={() => download('redstring-sample-transactions.csv', generateSampleCsv(), 'text/csv;charset=utf-8')}
                >
                  Download Sample CSV
                </button>
              </div>
              <span className="note">
                {csvModal.csv ? (
                  <>
                    <span className="mono">{csvModal.name}</span> ·{' '}
                    {csvModal.csv.rowCount === null
                      ? `${(csvModal.csv.bytes / 1e6).toFixed(1)} MB, rows counted at load`
                      : `${csvModal.csv.rowCount.toLocaleString()} rows`}{' '}
                    ·{' '}
                    {csvModal.csv.header.length} columns
                  </>
                ) : (
                  'Or drop a file here.'
                )}
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".parquet,.pq,.csv,.csv.gz,.gz,text/csv"
                hidden
                onChange={(e) => {
                  void handleCsvFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>

            {csvModal.csv && csvModal.csv.header.length >= 2 && (
              <>
                <div className="map-grid">
                  <label className="field">
                    <span className="field-head">
                      <span>Amount Currency</span>
                      <span className="aside">your choice</span>
                    </span>
                    <select
                      className="field-input"
                      value={csvModal.currency}
                      onChange={(e) => setCsvModal({ ...csvModal, currency: e.target.value })}
                    >
                      <option value="AUTO">Auto-detect from file (or plain number)</option>
                      {CURRENCY_OPTIONS.map(([code, label]) => (
                        <option key={code || 'none'} value={code}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(
                    [
                      ['source', 'Source Column', true, ''],
                      ['target', 'Target Column', true, ''],
                      ['amount', 'Amount Column', false, 'None (every link = 1)'],
                      ['ts', 'Timestamp Column', false, 'None (use row order)'],
                    ] as const
                  ).map(([key, label, required, noneLabel]) => (
                    <label key={key} className="field">
                      <span className="field-head">
                        <span>{label}</span>
                        <span className="aside">{required ? 'required' : 'optional'}</span>
                      </span>
                      <select
                        className="field-input"
                        value={csvModal.mapping[key]}
                        onChange={(e) =>
                          setCsvModal({ ...csvModal, error: null, mapping: { ...csvModal.mapping, [key]: Number(e.target.value) } })
                        }
                      >
                        <option value={-1}>{required ? 'Pick a column…' : noneLabel}</option>
                        {csvModal.csv!.header.map((h, i) => (
                          <option key={i} value={i}>
                            {h || `Column ${i + 1}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>

                <div className="preview-wrap">
                  <table className="mini-table preview-table">
                    <thead>
                      <tr>
                        {csvModal.csv.header.map((h, i) => {
                          const role = (Object.keys(csvModal.mapping) as Array<keyof ColumnMapping>).find((k) => csvModal.mapping[k] === i);
                          return (
                            <th key={i} className={role ? 'mapped' : ''}>
                              {h || `Column ${i + 1}`}
                              {role && <span className="map-role">{ROLE_LABEL[role]}</span>}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {csvModal.csv.preview.map((r, ri) => (
                        <tr key={ri}>
                          {csvModal.csv!.header.map((_, ci) => (
                            <td key={ci}>{r[ci] ?? ''}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {csvModal.error && <div className="import-error">{csvModal.error}</div>}

            <div className="guide-actions">
              <button className="btn btn-quiet" onClick={() => setCsvModal(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={!csvModal.file || !csvModal.csv || csvModal.mapping.source < 0 || csvModal.mapping.target < 0 || Boolean(loadingMsg)}
                onClick={handleLoadCsv}
              >
                Load Into RelateDB
              </button>
            </div>
          </div>
        </div>
      )}

      {guideOpen && (
        <div className="guide-backdrop" onClick={closeGuide}>
          <div className="guide-card" role="dialog" aria-modal="true" aria-labelledby="guide-title" onClick={(e) => e.stopPropagation()}>
            <button className="guide-close" onClick={closeGuide} aria-label="Close guide">
              CLOSE ×
            </button>
            <div className="guide-eyebrow">Quick Guide</div>
            <h2 id="guide-title" className="guide-title">One Reported Account, a Hidden Ring</h2>
            <p className="guide-lede">
              A fraud account is reported. RedString follows its money through the mule ring to the cash-out, with Relate running inside this tab:
              nothing leaves the browser.
            </p>
            <div className="guide-runs">
              <button className="guide-run primary" onClick={() => void runRingDemo()}>
                <span className="guide-run-title">Why flat rules miss it</span>
                <span className="guide-run-sub">Two attacks beat the bank rules. Auto-Walk still follows the money.</span>
              </button>
              <button className="guide-run" onClick={() => void runPaymentsDemo()}>
                <span className="guide-run-title">Who paid the reported accounts</span>
                <span className="guide-run-sub">199,361 synthetic payments: who dealt with 2 or more reported members?</span>
              </button>
              <button
                className="guide-run"
                onClick={() => {
                  closeGuide();
                  setSideTab('agent');
                }}
              >
                <span className="guide-run-title">Ask the local agent</span>
                <span className="guide-run-sub">Ollama or vLLM on your machine runs Cypher here and stamps a judgment.</span>
              </button>
              <button className="guide-run" onClick={() => void runIcijDemo()}>
                <span className="guide-run-title">Real data: join two islands</span>
                <span className="guide-run-sub">QUANTOCK LIMITED, unlinked in two leaks, joined in a 2,016,521-node graph.</span>
              </button>
            </div>
            <ol className="guide-steps">
              <li>
                <span>
                  <strong>Pick a dataset</strong> at the top, <em>Load Your Own CSV</em>, or open a case file an agent wrote.
                </span>
              </li>
              <li>
                <span>
                  <strong>Find a start.</strong> Search a name or ID, set thresholds in the <em>Pattern Finder</em> (<em>Exposure</em> lists
                  who dealt with reported accounts), or use <em>Semantic Search</em>.
                </span>
              </li>
              <li>
                <span>
                  <strong>Click a node.</strong> <em>Auto-Walk</em> follows money that moves on and skips failed transfers.{' '}
                  <em>Freeze / Cut Node</em> shows what stops downstream.
                </span>
              </li>
              <li>
                <span>
                  <strong>Hand it on.</strong> Ask the <em>Agent</em> tab, or <em>Export Case</em> for the Relate CLI and MCP server.
                </span>
              </li>
            </ol>
            <div className="guide-more">
              Your judgments, merges and walk stamps stay saved on this device. The <em>Cypher X-Ray</em> bar shows the exact query
              behind every view.{' '}
              <a href="./how-it-works.html" target="_blank" rel="noopener">
                Playable 2-min explainer
              </a>
              .
            </div>
            <div className="guide-actions">
              <button className="btn btn-quiet" onClick={closeGuide}>
                Start investigating
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const ROLE_LABEL: Record<keyof ColumnMapping, string> = { source: 'SOURCE', target: 'TARGET', amount: 'AMOUNT', ts: 'TIME' };

const TIER_DOT: Record<AccountRiskRow['tier'], string> = {
  HIGH: 'dot-crimson',
  MEDIUM: 'dot-brass',
  LOW: 'dot-slate',
  BENIGN: 'dot-forest',
};

const TIER_TEXT: Record<AccountRiskRow['tier'], string> = {
  HIGH: 't-crimson',
  MEDIUM: 't-brass',
  LOW: 't-slate',
  BENIGN: 't-forest',
};

/** One-click questions for the live agent, per case. */
function agentSuggestions(dataset: DatasetKey, caseKind?: string): string[] {
  if (dataset === 'atlas' || dataset === 'icij' || (dataset === 'case' && caseKind === 'icij')) {
    return [
      'Are QUANTOCK LIMITED 10076801 (Panama Papers) and 240024102 (Pandora Papers) the same company? Check the evidence in the graph and stamp a judgment.',
      'Which officers and intermediaries connect to QUANTOCK LIMITED? Cite the paths.',
    ];
  }
  if (dataset === 'case') {
    return ['Read every judgment in this case, check each one against the graph, and say where you agree or disagree. Stamp your own judgment.'];
  }
  if (dataset === 'ibm') {
    return ['Follow the money out of MULE-HUB1 to the cash-out. Explain each hop with its cited edge and stamp a judgment.'];
  }
  return ['Find the largest chain of transfers labelled fraud and explain it with cited paths.'];
}

/** The same case in the Relate CLI, the RedString extension and the Relate MCP server. */
function surfaceCommands(dataset: DatasetKey, seed?: string): string {
  const start = seed ?? (dataset === 'atlas' ? '10076801' : dataset === 'icij' ? '10076801' : dataset === 'paysim' ? 'C1305486145' : 'MULE-V01');
  return [
    `python3 scripts/case_to_rl.py redstring-case-${dataset}.json case.rl`,
    `relate run redstring walk --seed ${start} -d case.rl`,
    `relate serve --read-only --database case.rl --mcp stdio`,
  ].join('\n');
}

/** Convicted Exposure cites the suspect and its convicted counterparties: a list, not a path. */
const citesArePath = (j: CaseJudgment) => j.actor !== 'rule:convicted-exposure';

/** One (:Judgment): agents (`actor: 'agent:…'`) get the crimson rule and the AGENT tag; cited ids redraw as a path. */
function JudgmentCard({ j, onCites }: { j: CaseJudgment; onCites: (j: CaseJudgment) => void }) {
  const agent = isAgentActor(j.actor);
  const cites = j.cites ?? [];
  return (
    <div className={`judgment ${agent ? 'agent' : ''}`}>
      <div className="judgment-head">
        {agent && <span className="agent-tag flush">AGENT</span>}
        <span className="judgment-actor">{j.actor}</span>
        <span className="judgment-status">{j.status}</span>
      </div>
      {j.note && <p className="judgment-note">{j.note}</p>}
      {cites.length > 0 && (
        <button className="cite-path" onClick={() => onCites(j)} title="Draw the cited path on the board">
          <span className="cite-label">Cites</span>
          <span className="mono">{cites.join(citesArePath(j) ? ' → ' : ', ')}</span>
        </button>
      )}
      <div className="row-sub">
        {j.id} → {j.target_id}
        {j.created_at ? ` · ${j.created_at.slice(0, 16).replace('T', ' ')}` : ''}
      </div>
    </div>
  );
}

function PlantedTag({ flush = false }: { flush?: boolean }) {
  return <span className={`planted-tag ${flush ? 'flush' : ''}`}>PLANTED CALIBRATION RING</span>;
}

const STATUS_DOT: Record<EvasionResult['status'], string> = { caught: 'dot-forest', missed: 'dot-crimson', na: 'dot-muted' };
const STATUS_TEXT: Record<EvasionResult['status'], string> = { caught: 't-forest', missed: 't-crimson', na: '' };

function Figure({ value, label }: { value: React.ReactNode; label: string }) {
  return (
    <div className="figure">
      <div className="figure-val">{value}</div>
      <div className="figure-lbl">{label}</div>
    </div>
  );
}

/** Evidence, leaks, tier and full-graph reach of one Bridge Atlas pair. */
function BridgeFacts({ b }: { b: Bridge | undefined }) {
  if (!b) return null;
  const fmt = (v: number) => v.toLocaleString('en-US');
  return (
    <div className="bridge-facts">
      <div className="bridge-leaks">
        <span className={`bridge-tier ${b.tier === 'strong' ? 'strong' : ''}`}>{b.tier.toUpperCase()}</span>
        <span>
          {leakName(b.a_source)} <span className="join">·</span> {leakName(b.b_source)}
        </span>
        {b.cross_leak && <span className="aside">cross-leak</span>}
      </div>
      <ul className="reason-list">
        {b.evidence.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
      <div className="mono bridge-reach">
        Full graph, 3-hop reach: A {fmt(b.reach_before.a)}→{fmt(b.reach_after.a)} · B {fmt(b.reach_before.b)}→{fmt(b.reach_after.b)}
      </div>
    </div>
  );
}

function UnlockBadge({ unlock }: { unlock: MergeUnlock }) {
  const gained = unlock.reachAAfter - unlock.reachABefore + (unlock.reachBAfter - unlock.reachBBefore);
  return (
    <div className={`unlock ${gained > 0 ? '' : 'unlock-none'}`}>
      <strong>{gained > 0 ? `+${gained} newly bridged nodes` : 'No new reach: already linked within 3 hops'}</strong>
      <span className="mono">
        3-hop reach A {unlock.reachABefore}→{unlock.reachAAfter} · B {unlock.reachBBefore}→{unlock.reachBAfter}
      </span>
    </div>
  );
}

export default App;
