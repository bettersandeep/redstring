import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Clock,
  BookOpen,
  Code2,
  Download,
  Gauge,
  ExternalLink,
  GitMerge,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Stamp,
  Snowflake,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import { generateSampleCsv, parseTransactionCsv } from './csvImport';
import { buildEvidenceCardSvg } from './evidenceCard';
import { GraphCanvas } from './GraphCanvas';
import {
  AUTO_RISK_LENS_ID,
  ICIJ_LENSES,
  MULE_LENSES,
  RedStringEngine,
  computeNameCandidates,
  type AccountRiskRow,
  type Benchmark,
  type CaseKind,
  type DuplicateCandidate,
  type EvasionResult,
  type FeedbackStatus,
  type FreezeBlast,
  type GraphEdge,
  type GraphNode,
  type Keystone,
  type MergeUnlock,
  type QueryRun,
  type TxRow,
} from './relateEngine';

type SideTab = 'lenses' | 'evasion' | 'merge' | 'watchdog';

interface EvasionState {
  smurfed: boolean;
  extraHop: boolean;
  delayed: boolean;
  burnerDevice: boolean;
}

export function App() {
  const engineRef = useRef<RedStringEngine | null>(null);
  const [caseKind, setCaseKind] = useState<CaseKind>('mule');
  const [sideTab, setSideTab] = useState<SideTab>('lenses');
  const [loadingMsg, setLoadingMsg] = useState<string>('Booting @relate/relate-wasm v1.6.0…');
  const [caseMeta, setCaseMeta] = useState<any>(null);
  const [loadStats, setLoadStats] = useState<{ loadMs: number; nodes: number; edges: number } | null>(null);

  const [activeLens, setActiveLens] = useState<string>('passthrough');
  const [lensCounts, setLensCounts] = useState<Record<string, number>>({});
  const [graphNodes, setGraphNodes] = useState<GraphNode[]>([]);
  const [graphEdges, setGraphEdges] = useState<GraphEdge[]>([]);
  const [selectedNode, setSelectedNode] = useState<GraphNode | null>(null);
  const [frozenId, setFrozenId] = useState<string | null>(null);
  const [freezeMetrics, setFreezeMetrics] = useState<FreezeBlast | null>(null);
  const [keystones, setKeystones] = useState<Keystone[]>([]);
  const [benchmark, setBenchmark] = useState<Benchmark | null>(null);
  const [riskRows, setRiskRows] = useState<AccountRiskRow[]>([]);
  const [feedbackNote, setFeedbackNote] = useState<string | null>(null);
  const [csvName, setCsvName] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Focus set of the current canvas, so freeze toggles re-render the same view.
  const focusRef = useRef<Set<string>>(new Set());

  const [candidates, setCandidates] = useState<DuplicateCandidate[]>([]);
  const [evasion, setEvasion] = useState<EvasionState>({
    smurfed: false,
    extraHop: false,
    delayed: false,
    burnerDevice: false,
  });
  const [evasionMatrix, setEvasionMatrix] = useState<EvasionResult[]>([]);
  const [tightened, setTightened] = useState<boolean>(false);

  const [xrayOpen, setXrayOpen] = useState<boolean>(true);
  const [customCypher, setCustomCypher] = useState<string>('');
  const [lastRun, setLastRun] = useState<QueryRun | null>(null);
  const [guideOpen, setGuideOpen] = useState<boolean>(() => !localStorage.getItem('redstring-guide-seen'));

  function closeGuide() {
    localStorage.setItem('redstring-guide-seen', '1');
    setGuideOpen(false);
  }

  useEffect(() => {
    if (!guideOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeGuide();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [guideOpen]);

  async function bootCase(kind: CaseKind, csv?: { name: string; rows: TxRow[] }) {
    setLoadingMsg(
      csv
        ? `Loading ${csv.name} into RelateDB WASM (0 network bytes)…`
        : `Loading ${kind === 'mule' ? 'IBM AMLworld Daily Slice' : 'Real ICIJ Offshore Leaks'} into RelateDB WASM…`,
    );
    setSelectedNode(null);
    setFrozenId(null);
    setFreezeMetrics(null);
    setEvasion({ smurfed: false, extraHop: false, delayed: false, burnerDevice: false });
    setTightened(false);
    setFeedbackNote(null);
    setCsvName(csv?.name ?? null);

    if (!engineRef.current) {
      engineRef.current = new RedStringEngine();
    }
    const engine = engineRef.current;
    await engine.initFresh();

    if (csv) {
      const stats = engine.loadTransactionRows(csv.rows);
      setLoadStats(stats);
      setCaseMeta({ title: `Uploaded CSV: ${csv.name} (${csv.rows.length} transactions, ${stats.flagged} flagged)` });
      const holders = new Map<string, string>();
      for (const r of csv.rows) {
        holders.set(r.from_id, r.holder_from || r.from_id);
        holders.set(r.to_id, r.holder_to || r.to_id);
      }
      setCandidates(computeNameCandidates(Array.from(holders, ([id, name]) => ({ id, name }))));
    } else {
      const resp = await fetch(`data/${kind === 'mule' ? 'mule_case.json' : 'icij_case.json'}`);
      const bundle = await resp.json();
      setCaseMeta(bundle.meta);
      setLoadStats(kind === 'mule' ? engine.loadMuleBundle(bundle) : engine.loadIcijBundle(bundle));
      // Synthetic KYC names collide by chance, so identical twins are only candidates in real ICIJ data.
      setCandidates(
        kind === 'mule'
          ? computeNameCandidates((bundle.accounts as any[]).map((a) => ({ id: a.id, name: a.holder_name })), false)
          : computeNameCandidates(
              (bundle.nodes as any[])
                .filter((n) => n.label === 'Officer' || n.label === 'Entity')
                .map((n) => ({ id: n.id, name: n.name })),
            ),
      );
    }

    // Scores must exist before the lens pre-count reads a.risk_score.
    setRiskRows(kind === 'mule' ? engine.computeAutoRiskScores().rows : []);
    setBenchmark(kind === 'mule' ? engine.benchmark() : null);
    setKeystones(kind === 'mule' ? engine.keystones().rows : []);
    setEvasionMatrix(kind === 'mule' && !csv ? engine.evaluateEvasion(false) : []);

    // Pre-count all lenses
    const lenses = kind === 'mule' ? MULE_LENSES : ICIJ_LENSES;
    const counts: Record<string, number> = {};
    for (const l of lenses) {
      const r = engine.run(l.title, l.cypher);
      counts[l.id] = r.rows.length;
    }
    setLensCounts(counts);

    const firstLens = lenses[0].id;
    setActiveLens(firstLens);
    runLens(kind, firstLens, null);
    setLoadingMsg('');
  }

  useEffect(() => {
    bootCase(caseKind);
  }, [caseKind]);

  function runLens(kind: CaseKind, lensId: string, freezeTarget: string | null) {
    const engine = engineRef.current;
    if (!engine) return;
    const lenses = kind === 'mule' ? MULE_LENSES : ICIJ_LENSES;
    const lens = lenses.find((l) => l.id === lensId) || lenses[0];
    const run = engine.run(lens.title, lens.cypher);
    setLastRun(run);
    setCustomCypher(run.cypher);

    // Collect highlighted node IDs from the Cypher result
    const focusIds = new Set<string>();
    for (const row of run.rows) {
      for (const [k, v] of Object.entries(row)) {
        if (typeof v === 'string' && (k.includes('id') || k.includes('victim') || k.includes('mule') || k.includes('collector') || k.includes('acc') || k.match(/^n\d$/))) {
          focusIds.add(v);
        } else if (Array.isArray(v)) {
          v.forEach((item) => {
            if (typeof item === 'string') focusIds.add(item);
          });
        }
      }
    }

    buildSubgraph(kind, focusIds, freezeTarget);
  }

  function buildSubgraph(kind: CaseKind, focusIds: Set<string>, freezeTarget: string | null) {
    const engine = engineRef.current;
    if (!engine) return;
    focusRef.current = focusIds;
    const ids = Array.from(focusIds).slice(0, 45);

    const nodeMap = new Map<string, GraphNode>();
    const edgeList: GraphEdge[] = [];
    const seenEdge = new Set<string>();

    if (ids.length === 0) {
      setGraphNodes([]);
      setGraphEdges([]);
      return;
    }

    // Fetch 1-hop neighborhood of focus nodes directly from RelateDB WASM
    const res = engine.run(
      'Subgraph Projection',
      `UNWIND $ids AS nid
       MATCH (a {id: nid})-[r]-(b)
       RETURN a.id AS a_id, labels(a)[0] AS a_type, coalesce(a.holder_name, a.name, a.id) AS a_label,
              coalesce(a.is_laundering_gt, false) AS a_gt,
              b.id AS b_id, labels(b)[0] AS b_type, coalesce(b.holder_name, b.name, b.id) AS b_label,
              coalesce(b.is_laundering_gt, false) AS b_gt,
              type(r) AS r_type, r.amount AS amt, r.ts AS ts, r.ts_str AS ts_str,
              startNode(r).id AS s_id, endNode(r).id AS e_id
       LIMIT 160`,
      { ids },
    );

    for (const row of res.rows) {
      const aId = String(row.a_id);
      const bId = String(row.b_id);
      const aType = String(row.a_type || 'Node');
      const bType = String(row.b_type || 'Node');
      const rType = String(row.r_type || 'LINK');

      if (!nodeMap.has(aId)) {
        nodeMap.set(aId, {
          id: aId,
          label: String(row.a_label).slice(0, 22),
          fullLabel: String(row.a_label),
          type: aType,
          flagged: focusIds.has(aId) && aType !== 'Device' && aType !== 'IPSubnet',
          frozen: freezeTarget === aId,
          groundTruth: Boolean(row.a_gt),
        });
      }
      if (!nodeMap.has(bId)) {
        nodeMap.set(bId, {
          id: bId,
          label: String(row.b_label).slice(0, 22),
          fullLabel: String(row.b_label),
          type: bType,
          flagged: focusIds.has(bId) && bType !== 'Device' && bType !== 'IPSubnet',
          frozen: freezeTarget === bId,
          groundTruth: Boolean(row.b_gt),
        });
      }

      const sId = String(row.s_id);
      const eId = String(row.e_id);
      const eKey = `${sId}|${rType}|${eId}|${row.amt ?? ''}`;
      if (!seenEdge.has(eKey)) {
        seenEdge.add(eKey);
        const isRed = rType === 'USED_DEVICE' || rType === 'LOGGED_IN_FROM' || rType === 'SAME_AS';
        edgeList.push({
          id: eKey,
          source: sId,
          target: eId,
          type: rType,
          label:
            rType === 'SENT' && row.amt
              ? `$${Number(row.amt).toLocaleString()}`
              : rType,
          isRedString: isRed,
          highlighted: focusIds.has(sId) && focusIds.has(eId),
          severed: freezeTarget !== null && (sId === freezeTarget || eId === freezeTarget),
          ts: row.ts == null ? undefined : Number(row.ts),
          tsStr: row.ts_str == null ? undefined : String(row.ts_str),
          amount: row.amt == null ? undefined : Number(row.amt),
        });
      }
    }

    setGraphNodes(Array.from(nodeMap.values()));
    setGraphEdges(edgeList);
  }

  function handleSelectNode(node: GraphNode) {
    setSelectedNode(node);
    setFeedbackNote(null);
    const engine = engineRef.current;
    if (!engine) return;

    if (caseKind === 'mule' && node.type === 'Account') {
      const { run, blast } = engine.freezeBlast(node.id);
      setLastRun(run);
      setCustomCypher(run.cypher);
      setFreezeMetrics(blast);
    } else {
      setFreezeMetrics(null);
    }
  }

  function handleToggleFreeze() {
    if (!selectedNode) return;
    const next = frozenId === selectedNode.id ? null : selectedNode.id;
    setFrozenId(next);
    buildSubgraph(caseKind, focusRef.current, next);
  }

  function inspectAccount(id: string, holder: string, groundTruth: boolean) {
    buildSubgraph(caseKind, new Set([id]), frozenId);
    handleSelectNode({ id, label: holder.slice(0, 22), fullLabel: holder, type: 'Account', flagged: true, groundTruth });
  }

  /** Stamp or clear analyst feedback, re-score, and report how many other accounts gained risk. */
  function handleFeedback(accountId: string, status: FeedbackStatus | null) {
    const engine = engineRef.current;
    if (!engine) return;
    const before = new Map(riskRows.map((r) => [r.id, r.score]));
    const run = engine.setAccountFeedback(accountId, status);
    const { rows } = engine.computeAutoRiskScores();
    setRiskRows(rows);
    setKeystones(engine.keystones().rows);
    setLensCounts((c) => ({ ...c, [AUTO_RISK_LENS_ID]: rows.filter((r) => r.score > 0).slice(0, 10).length }));
    setLastRun(run);
    setCustomCypher(run.cypher);

    const raised = rows.filter((r) => r.id !== accountId && r.score > (before.get(r.id) ?? 0));
    setFeedbackNote(
      status === 'CONFIRMED_MULE'
        ? `Confirmed mule. Score is now 100 (HIGH). ${raised.length} neighbor account${raised.length === 1 ? '' : 's'} got a higher risk score${raised.length ? `: ${raised.slice(0, 4).map((r) => r.id).join(', ')}${raised.length > 4 ? '…' : ''}` : '.'}`
        : status === 'WHITELISTED_BENIGN'
          ? 'Whitelisted. Score is now 0 (BENIGN). The account is removed from alerts and keystones.'
          : 'Feedback cleared. The account has its automatic score again.',
    );
  }

  function handleToggleMerge(cand: DuplicateCandidate) {
    const engine = engineRef.current;
    if (!engine) return;
    let unlock = cand.unlock;
    if (!cand.merged) {
      const res = engine.merge(cand);
      unlock = res.unlock;
      setLastRun(res.run);
      setCustomCypher(res.run.cypher);
    } else {
      const r = engine.unmerge(cand);
      unlock = undefined;
      setLastRun(r);
      setCustomCypher(r.cypher);
    }

    setCandidates((prev) =>
      prev.map((c) => (c.id === cand.id ? { ...c, merged: !c.merged, unlock } : c)),
    );

    // Focus graph on the merged pair so user immediately watches islands snap together!
    buildSubgraph(caseKind, new Set([cand.aId, cand.bId]), frozenId);
  }

  function applyEvasionMutation(key: keyof EvasionState) {
    const engine = engineRef.current;
    if (!engine || caseKind !== 'mule') return;

    const next = { ...evasion, [key]: true };
    setEvasion(next);

    if (key === 'smurfed') {
      // Split $9,400 transfer into 4 sub-threshold $2,350 smurf transfers
      const r = engine.run(
        'Evasion Mutation: Split Into Smurfs',
        `MATCH (h:Account {id: 'MULE-HUB1'})-[t:SENT {tx_id: 'TX-RING-005'}]->(m:Account {id: 'MULE-L2A'})
         DELETE t
         WITH h, m
         UNWIND [1, 2, 3, 4] AS i
         CREATE (h)-[:SENT {tx_id: 'SMURF-' + toString(i), amount: 2350.0, currency: 'USD', payment_format: 'IMPS', ts: 1662020100 + i * 60, ts_str: '2022/09/01 08:16', is_laundering: true}]->(m)
         RETURN count(*) AS smurf_txs_created`,
      );
      setLastRun(r);
      setCustomCypher(r.cypher);
    } else if (key === 'extraHop') {
      // Insert a fresh intermediate mule account between MULE-L2A and MULE-L3
      const r = engine.run(
        'Evasion Mutation: Add Extra Mule Hop',
        `MATCH (a:Account {id: 'MULE-L2A'})-[t:SENT]->(b:Account {id: 'MULE-L3'})
         DELETE t
         CREATE (m:Account {id: 'MULE-GHOST', bank_id: 77, holder_name: 'R. K. Sharma', account_age_days: 6, is_laundering_gt: true, total_in: 9120.0, total_out: 8950.0})
         CREATE (a)-[:SENT {tx_id: 'GHOST-1', amount: 9120.0, currency: 'USD', payment_format: 'UPI', ts: 1662020580, ts_str: '2022/09/01 08:23', is_laundering: true}]->(m)
         CREATE (m)-[:SENT {tx_id: 'GHOST-2', amount: 8950.0, currency: 'USD', payment_format: 'IMPS', ts: 1662020820, ts_str: '2022/09/01 08:27', is_laundering: true}]->(b)
         RETURN m.id AS inserted_mule`,
      );
      setLastRun(r);
      setCustomCypher(r.cypher);
    } else if (key === 'delayed') {
      // Mules sit on the hub deposit for 45 min (2700s): shift every downstream ring hop
      const r = engine.run(
        'Evasion Mutation: Add 45-Min Delay',
        `MATCH (a:Account)-[t:SENT]->(:Account)
         WHERE a.id STARTS WITH 'MULE-' AND t.ts >= 1662020500
         SET t.ts = t.ts + 2700
         RETURN count(t) AS delayed_hops`,
      );
      setLastRun(r);
      setCustomCypher(r.cypher);
    } else if (key === 'burnerDevice') {
      // Detach MULE-L2B from DEV-HERDER-01 onto a fresh burner device
      const r = engine.run(
        'Evasion Mutation: Swap to Burner Device',
        `MATCH (a:Account {id: 'MULE-L2B'})-[r:USED_DEVICE]->(:Device {id: 'DEV-HERDER-01'})
         DELETE r
         CREATE (d:Device {id: 'DEV-BURNER-99', os: 'Android 14', model: 'Burner X', synthetic: true})
         CREATE (a)-[:USED_DEVICE {synthetic: true}]->(d)
         RETURN d.id AS burner_device`,
      );
      setLastRun(r);
      setCustomCypher(r.cypher);
    }

    setEvasionMatrix(engine.evaluateEvasion(tightened));

    buildSubgraph(
      'mule',
      new Set(['MULE-V01', 'MULE-V02', 'MULE-HUB1', 'MULE-L2A', 'MULE-L2B', 'MULE-GHOST', 'MULE-L3', 'MULE-CASH']),
      frozenId,
    );
  }

  function handleTighten() {
    const engine = engineRef.current;
    if (!engine) return;
    setTightened(true);
    setEvasionMatrix(engine.evaluateEvasion(true));
  }

  async function importCsvText(name: string, text: string) {
    const { rows, errors } = parseTransactionCsv(text);
    if (errors.length > 0 || rows.length === 0) {
      setImportError(errors.length > 0 ? errors.join(' ') : 'No transaction rows found.');
      return;
    }
    setImportError(null);
    try {
      await bootCase('mule', { name, rows });
    } catch (err) {
      setImportError(`RelateDB load failed: ${err instanceof Error ? err.message : String(err)}`);
      setLoadingMsg('');
    }
  }

  async function handleCsvFile(file: File | undefined) {
    if (!file) return;
    await importCsvText(file.name, await file.text());
  }

  function handleDownloadSample() {
    const url = URL.createObjectURL(new Blob([generateSampleCsv()], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'redstring-sample-transactions.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleRunCustomCypher() {
    const engine = engineRef.current;
    if (!engine || !customCypher.trim()) return;
    const r = engine.run('Custom Cypher Query', customCypher);
    setLastRun(r);
  }

  function handleExportSar() {
    const md = [
      `# RedString Investigation SAR Dossier`,
      ``,
      `- **Case:** ${caseMeta?.title || caseKind}`,
      `- **Exported At:** ${new Date().toISOString()}`,
      `- **Engine:** RelateDB WASM v1.6.0 (100% client-side, zero cloud PII upload)`,
      `- **Active Lens:** ${activeLens}`,
      `- **Frozen Node Simulation:** ${frozenId || 'None'}`,
      freezeMetrics
        ? `- **Freeze Blast Radius:** ${freezeMetrics.downstreamAccounts} downstream accounts (1-3 hops), ${freezeMetrics.directTransfersCut} direct transfers cut, $${freezeMetrics.volumeHalted.toLocaleString()} volume halted`
        : '',
      `- **Entity-Resolution Merges Applied:** ${candidates.filter((c) => c.merged).length}`,
      ``,
      `## Last Verified Cypher Query`,
      '```cypher',
      lastRun?.cypher || '',
      '```',
      `- **Execution Time:** ${lastRun?.elapsedMs ?? 0} ms | **Rows:** ${lastRun?.rows.length ?? 0}`,
      ``,
      `## Escalation Checklist`,
      `- [ ] Attach single-file RelateDB store (\`data/cases/${caseKind === 'mule' ? 'mule_daily_case.rl' : 'icij_offshore_case.rl'}\`)`,
      `- [ ] Escalate confirmed mule ring to MHA (I4C / CFCFRMS), RBI, or Cyber Police`,
    ]
      .filter(Boolean)
      .join('\n');

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `redstring-sar-${caseKind}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleSealCard() {
    const svg = buildEvidenceCardSvg({
      caseTitle: caseMeta?.title || caseKind,
      activeLens: lenses.find((l) => l.id === activeLens)?.title || activeLens,
      nodeCount: graphNodes.length,
      edgeCount: graphEdges.length,
      cypher: lastRun?.cypher || '',
      elapsedMs: lastRun?.elapsedMs ?? 0,
      frozenId: frozenId ?? selectedNode?.id ?? null,
      freeze: freezeMetrics,
      mergesApplied: candidates.filter((c) => c.merged).length,
    });
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `redstring-evidence-card-${caseKind}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const lenses = useMemo(() => (caseKind === 'mule' ? MULE_LENSES : ICIJ_LENSES), [caseKind]);
  const riskAlerts = riskRows.filter((r) => r.score > 0).slice(0, 10);
  const whitelisted = riskRows.filter((r) => r.feedback === 'WHITELISTED_BENIGN');
  const selectedRisk =
    caseKind === 'mule' && selectedNode?.type === 'Account' ? riskRows.find((r) => r.id === selectedNode.id) : undefined;
  const highHits = riskRows.filter((r) => r.tier === 'HIGH');

  return (
    <div className="app-shell">
      {/* TOP BAR */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">RS</div>
          <div>
            <div className="brand-title">RedString</div>
            <div className="brand-sub">RelateDB WASM v1.6.0 · Local-First Graph Investigator</div>
          </div>
        </div>

        <div className="case-switcher">
          <button
            className={`case-tab ${caseKind === 'mule' ? 'active' : ''}`}
            onClick={() => setCaseKind('mule')}
          >
            <ShieldAlert size={14} /> Case 1: Fintech Mule Watchdog (IBM AML)
          </button>
          <button
            className={`case-tab ${caseKind === 'icij' ? 'active' : ''}`}
            onClick={() => setCaseKind('icij')}
          >
            <Layers size={14} /> Case 2: Real ICIJ Offshore Leaks
          </button>
        </div>

        <div className="topbar-actions">
          <span className="pill-badge">
            {loadStats ? `${loadStats.nodes} nodes · ${loadStats.edges} edges · ${loadStats.loadMs}ms` : 'Booting…'}
          </span>
          <button className="btn btn-dark" onClick={() => (guideOpen ? closeGuide() : setGuideOpen(true))}>
            <BookOpen size={13} /> Quick Guide
          </button>
          <a className="btn btn-dark" href="./how-it-works.html" target="_blank" rel="noopener">
            <ExternalLink size={13} /> How It Works
          </a>
          <button className="btn btn-dark" onClick={handleExportSar}>
            <Download size={13} /> Export SAR (.md)
          </button>
          <button className="btn btn-dark" onClick={handleSealCard}>
            <Stamp size={13} /> Seal Case Card (.svg)
          </button>
        </div>
      </header>

      {/* MAIN 3-COLUMN WORKSPACE */}
      <div className="workspace">
        {/* LEFT SIDEBAR */}
        <aside className="sidebar">
          <div className="sidebar-tabs">
            <button
              className={`sidebar-tab ${sideTab === 'lenses' ? 'active' : ''}`}
              onClick={() => setSideTab('lenses')}
            >
              <Activity size={15} /> Lenses
            </button>
            <button
              className={`sidebar-tab ${sideTab === 'evasion' ? 'active' : ''}`}
              onClick={() => setSideTab('evasion')}
            >
              <AlertTriangle size={15} /> Evasion Lab
            </button>
            <button
              className={`sidebar-tab ${sideTab === 'merge' ? 'active' : ''}`}
              onClick={() => setSideTab('merge')}
            >
              <GitMerge size={15} /> Merger
            </button>
            <button
              className={`sidebar-tab ${sideTab === 'watchdog' ? 'active' : ''}`}
              onClick={() => setSideTab('watchdog')}
            >
              <Clock size={15} /> Daily Cron
            </button>
          </div>

          <div className="sidebar-body">
            {sideTab === 'lenses' && (
              <>
                <div className="provenance-banner">
                  {csvName ? (
                    <>
                      <strong>Your Local CSV:</strong> <span className="mono">{csvName}</span> parsed and loaded into RelateDB WASM in{' '}
                      <span className="mono">{loadStats?.loadMs}ms</span>. Zero network bytes, nothing left this tab.
                    </>
                  ) : caseKind === 'mule' ? (
                    <>
                      <strong>Data Provenance:</strong> 4.15M-row IBM AMLworld HI-Small Parquet sliced by DuckDB in{' '}
                      <span className="mono">{caseMeta?.duckdb_scan_ms}ms</span>. Device/IP & fuzzy-KYC links are{' '}
                      <strong>explicitly synthetic</strong> for red-string testing.
                    </>
                  ) : (
                    <>
                      <strong>100% Real Public Data:</strong> Sliced directly from the official{' '}
                      <strong>ICIJ Offshore Leaks Database</strong> (Dec 2026 release — Panama/Pandora Papers).
                    </>
                  )}
                </div>

                {caseKind === 'mule' && (
                  <>
                    <div className="section-label">Auto Risk Scorer (0–100, Unlabeled)</div>
                    <div className="card risk-card">
                      <div className="risk-card-lede">
                        <Gauge size={13} /> Uses 0 ground-truth labels. Click an account to open its dossier.
                      </div>
                      {riskAlerts.length === 0 && whitelisted.length === 0 ? (
                        <div className="risk-empty">No account shows mule behavior.</div>
                      ) : (
                        [...riskAlerts, ...whitelisted].map((r) => (
                          <button
                            key={r.id}
                            className={`risk-row ${selectedNode?.id === r.id ? 'active' : ''}`}
                            onClick={() => inspectAccount(r.id, r.holder, r.groundTruth)}
                          >
                            <span className={`risk-pill risk-${r.tier.toLowerCase()}`}>{r.score}</span>
                            <span className="risk-main">
                              <span className="risk-name">
                                {r.holder} <span className="mono risk-id">{r.id}</span>
                              </span>
                              <span className="risk-chips">
                                {r.reasons.map((why) => (
                                  <span key={why} className="reason-chip">{why}</span>
                                ))}
                              </span>
                            </span>
                            <span className={`risk-tier risk-tier-${r.tier.toLowerCase()}`}>{r.tier}</span>
                          </button>
                        ))
                      )}
                      {benchmark && benchmark.totalGt > 0 && highHits.length > 0 && (
                        <div className="table-foot" style={{ padding: '6px 2px 0' }}>
                          Check against IBM labels (not used for scoring): {highHits.filter((r) => r.groundTruth).length} of {highHits.length} HIGH accounts are real launderers.
                        </div>
                      )}
                    </div>
                  </>
                )}

                <div className="section-label">Live Cypher 25 Detective Lenses</div>
                {lenses.map((l) => (
                  <button
                    key={l.id}
                    className={`lens-btn ${activeLens === l.id ? 'active' : ''}`}
                    onClick={() => {
                      setActiveLens(l.id);
                      runLens(caseKind, l.id, frozenId);
                    }}
                  >
                    <div className="lens-head">
                      <span>{l.title}</span>
                      <span className="count-chip">{lensCounts[l.id] ?? 0}</span>
                    </div>
                    <div className="lens-desc">{l.desc}</div>
                  </button>
                ))}

                {caseKind === 'mule' && benchmark && (
                  <>
                    <div className="section-label" style={{ marginTop: 4 }}>
                      Ground-Truth Benchmark (IBM HI-Small Slice)
                    </div>
                    {benchmark.totalGt === 0 ? (
                      <div className="card" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        This dataset has no <span className="mono">is_laundering_gt</span> labels, so precision and recall cannot be measured.
                      </div>
                    ) : (
                      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                        <table className="mini-table">
                          <thead>
                            <tr>
                              <th>Detector</th>
                              <th>Hits</th>
                              <th>TP</th>
                              <th>FP</th>
                              <th>Precision</th>
                              <th>Recall</th>
                            </tr>
                          </thead>
                          <tbody>
                            {benchmark.rows.map((r) => (
                              <tr key={r.id}>
                                <td>{r.title}</td>
                                <td className="mono">{r.hits}</td>
                                <td className="mono">{r.tp}</td>
                                <td className="mono">{r.fp}</td>
                                <td className="mono">{fmtPct(r.precision)}</td>
                                <td className="mono">{fmtPct(r.recall)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="table-foot">
                          Account-level vs <span className="mono">a.is_laundering_gt</span>. Recall = TP / {benchmark.totalGt} labelled launderers in slice. Each detector targets one typology, so low recall per detector is expected.
                        </div>
                      </div>
                    )}
                  </>
                )}

                {caseKind === 'mule' && (
                  <>
                    <div className="section-label" style={{ marginTop: 4 }}>Bring Your Own Transactions</div>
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
                      <div style={{ fontSize: 11.5, lineHeight: 1.4 }}>
                        Drop a CSV with <span className="mono">from_id,to_id,amount,ts</span> (optional{' '}
                        <span className="mono">holder_from,holder_to,currency,payment_format</span>). Parsed in-browser, all 4 detectors run instantly.
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                          <Upload size={12} /> Upload CSV
                        </button>
                        <button className="btn" onClick={() => void importCsvText('sample-mule-ring.csv', generateSampleCsv())}>
                          <Play size={12} /> Sample CSV
                        </button>
                        <button className="btn" onClick={handleDownloadSample} title="Download the sample CSV">
                          <Download size={12} />
                        </button>
                        {csvName && (
                          <button className="btn" onClick={() => void bootCase('mule')}>
                            <RefreshCw size={12} /> IBM Slice
                          </button>
                        )}
                      </div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".csv,text/csv"
                        hidden
                        onChange={(e) => {
                          void handleCsvFile(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      {importError && <div className="import-error">{importError}</div>}
                    </div>
                  </>
                )}
              </>
            )}

            {sideTab === 'evasion' && (
              <>
                <div className="section-label">Flat Bank Rules vs. RelateDB Graph</div>
                {caseKind === 'mule' && csvName ? (
                  <div className="card">
                    <div style={{ fontSize: 12.5, marginBottom: 8 }}>
                      The Evasion Lab mutates the planted IBM mule ring, which is not in your uploaded CSV.
                    </div>
                    <button className="btn btn-primary" onClick={() => void bootCase('mule')}>
                      Reload IBM Slice
                    </button>
                  </div>
                ) : caseKind !== 'mule' ? (
                  <div className="card">
                    <div style={{ fontSize: 12.5, marginBottom: 8 }}>
                      Switch to <strong>Case 1 (Fintech Mule Watchdog)</strong> to stress-test launderer evasion tricks against flat bank rules.
                    </div>
                    <button className="btn btn-primary" onClick={() => setCaseKind('mule')}>
                      Switch to Fintech Mule Case
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="card" style={{ fontSize: 12, lineHeight: 1.45 }}>
                      Attack your own detection rules live. Each click executes a real <strong>Cypher write</strong> inside RelateDB WASM to mutate the flagged mule ring — watch flat rules fail while multi-hop Cypher still catches the path.
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                      <button
                        className="btn"
                        disabled={evasion.smurfed}
                        onClick={() => applyEvasionMutation('smurfed')}
                      >
                        1. Split $9,400 into 4 × $2,350 Smurfs {evasion.smurfed && '✓'}
                      </button>
                      <button
                        className="btn"
                        disabled={evasion.extraHop}
                        onClick={() => applyEvasionMutation('extraHop')}
                      >
                        2. Insert Extra Mule Hop (MULE-GHOST) {evasion.extraHop && '✓'}
                      </button>
                      <button
                        className="btn"
                        disabled={evasion.delayed}
                        onClick={() => applyEvasionMutation('delayed')}
                      >
                        3. Add 45-Min Delay Between Hops {evasion.delayed && '✓'}
                      </button>
                      <button
                        className="btn"
                        disabled={evasion.burnerDevice}
                        onClick={() => applyEvasionMutation('burnerDevice')}
                      >
                        4. Swap Mule to Burner Device {evasion.burnerDevice && '✓'}
                      </button>
                      <button className="btn btn-primary" onClick={() => bootCase('mule')}>
                        <RefreshCw size={13} /> Reset Clean Ring
                      </button>
                    </div>

                    {evasionMatrix.length > 0 && (
                      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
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
                                  <div style={{ fontWeight: 600 }}>
                                    <span className={`kind-chip kind-${r.kind}`}>{r.kind === 'flat' ? 'FLAT' : 'GRAPH'}</span>
                                    {r.title}
                                  </div>
                                  <div className="row-note">{r.note}</div>
                                </td>
                                <td className="mono">{r.hits}</td>
                                <td>
                                  <span className={`status-pill status-${r.status}`}>
                                    {r.status === 'caught' ? 'CAUGHT' : r.status === 'missed' ? 'MISSED' : 'N/A'}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {!tightened && evasionMatrix.some((r) => r.status === 'missed') && (
                      <button className="btn btn-primary" style={{ justifyContent: 'center' }} onClick={handleTighten}>
                        <ShieldCheck size={13} /> Tighten Cypher Rule
                      </button>
                    )}
                    {tightened && (
                      <div className="card" style={{ fontSize: 11.5, lineHeight: 1.45 }}>
                        <strong>Rules tightened.</strong> Velocity widened to 2h, threshold became a 24h anti-structuring sum, and pass-through became a <span className="mono">-[:SENT]-&gt;{'{2,5}'}</span> quantified path. Further mutations are scored against the patched rules.
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {sideTab === 'merge' && (
              <>
                <div className="section-label">Entity Resolution ("Same Person, 3 Spellings")</div>
                <div className="card" style={{ fontSize: 12, lineHeight: 1.45 }}>
                  Mule herders & offshore nominees split identities across spelling variants. Click <strong>Merge</strong> to write a reversible <span className="mono">[:SAME_AS]</span> edge + <span className="mono">(:Judgment)</span> audit node and watch disconnected islands snap together.
                </div>

                {candidates.length === 0 ? (
                  <div className="card" style={{ fontSize: 12 }}>No fuzzy duplicates detected in current slice.</div>
                ) : (
                  candidates.map((c) => (
                    <div key={c.id} className="candidate-row">
                      <div style={{ fontSize: 12, fontWeight: 600 }}>
                        {c.aName} <span style={{ color: '#C63D2F' }}>↔</span> {c.bName}
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: '#5C574D' }}>
                        {c.aId} · {c.bId}
                      </div>
                      <div style={{ fontSize: 11, color: '#5C574D' }}>{c.reason}</div>
                      {c.merged && c.unlock && <UnlockBadge unlock={c.unlock} />}
                      <div>
                        <button
                          className={`btn ${c.merged ? '' : 'btn-primary'}`}
                          onClick={() => handleToggleMerge(c)}
                        >
                          <GitMerge size={12} /> {c.merged ? 'Undo Merge' : 'Merge (:SAME_AS)'}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </>
            )}

            {sideTab === 'watchdog' && (
              <>
                <div className="section-label">Proactive Daily Mule Watchdog</div>
                <div className="card" style={{ fontSize: 12, lineHeight: 1.45 }}>
                  Production transactions live in <strong>GB-scale Parquet lakes</strong>. Our nightly pipeline scans Parquet out-of-core with <strong>DuckDB</strong>, materializes a portable <strong>RelateDB `.rl`</strong> case cartridge, stamps <span className="mono">(:Judgment)</span> alerts, and outputs a Markdown digest ready for MHA/I4C, RBI, or Police escalation.
                </div>

                <div className="stat-grid">
                  <div className="stat-box">
                    <div className="stat-val">4.15M</div>
                    <div className="stat-lbl">Parquet rows scanned</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-val">444ms</div>
                    <div className="stat-lbl">DuckDB scan time</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-val">14</div>
                    <div className="stat-lbl">Proactive alerts</div>
                  </div>
                  <div className="stat-box">
                    <div className="stat-val">728 KB</div>
                    <div className="stat-lbl">Portable .rl file</div>
                  </div>
                </div>

                <div className="section-label" style={{ marginTop: 4 }}>Run Locally or via GitHub Actions Cron</div>
                <pre
                  className="mono"
                  style={{
                    background: '#1A1E1C',
                    color: '#F2D28B',
                    padding: 10,
                    borderRadius: 7,
                    fontSize: 10.5,
                    overflowX: 'auto',
                    margin: 0,
                  }}
                >{`# 1. Proactive daily scan (Parquet -> .rl + SAR digest)
python3 scripts/daily_mule_scan.py \\
  --parquet data/raw/ibm_hi_small_0.parquet

# 2. Query the generated .rl file directly
relate -d data/cases/mule_daily_case.rl \\
  "MATCH (j:Judgment)-[:DECIDED]->(a) RETURN a.id, j.status"

# 3. Expose the case to Claude/Cursor over MCP
relate serve --database data/cases/mule_daily_case.rl --mcp 7475`}</pre>
              </>
            )}
          </div>
        </aside>

        {/* CENTER GRAPH CANVAS + CYPHER X-RAY */}
        <main className="center-col">
          <div className="canvas-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="tag tag-red">{caseKind === 'mule' ? 'FINTECH MULES' : 'REAL ICIJ LEAKS'}</span>
              <strong style={{ fontSize: 13 }}>
                {loadingMsg || lastRun?.label || 'Interactive Detective Corkboard'}
              </strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {lastRun && (
                <span className="tag tag-green">
                  Relate WASM: {lastRun.elapsedMs} ms · {lastRun.rows.length} rows
                </span>
              )}
              <button className="btn" onClick={() => setXrayOpen((o) => !o)}>
                <Code2 size={13} /> {xrayOpen ? 'Hide' : 'Show'} Cypher X-Ray
              </button>
            </div>
          </div>

          <GraphCanvas
            nodes={graphNodes}
            edges={graphEdges}
            selectedId={selectedNode?.id || null}
            onSelectNode={handleSelectNode}
            showTimelapse={caseKind === 'mule'}
          />

          {/* CYPHER X-RAY DRAWER */}
          <div className="xray-drawer">
            <div className="xray-bar" onClick={() => setXrayOpen((o) => !o)}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Terminal size={13} color="#F2D28B" />
                CYPHER 25 X-RAY — {lastRun?.label || 'Ready'} ({lastRun?.elapsedMs ?? 0} ms)
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {xrayOpen && (
                  <button
                    className="btn btn-primary"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRunCustomCypher();
                    }}
                  >
                    <Play size={11} /> Run Cypher
                  </button>
                )}
                <span>{xrayOpen ? '▼' : '▲'}</span>
              </span>
            </div>
            {xrayOpen && (
              <div className="xray-body">
                <textarea
                  className="cypher-editor"
                  value={customCypher}
                  onChange={(e) => setCustomCypher(e.target.value)}
                  spellCheck={false}
                />
                <div className="xray-results">
                  {lastRun?.error ? (
                    <span style={{ color: '#F87171' }}>ERROR: {lastRun.error}</span>
                  ) : (
                    <pre style={{ margin: 0 }}>
                      {JSON.stringify(lastRun?.rows.slice(0, 12) || [], null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </main>

        {/* RIGHT INSPECTOR + FREEZE SIMULATOR */}
        <aside className="inspector">
          <div className="section-label">Node Dossier & Freeze Simulator</div>
          {!selectedNode ? (
            <div className="card" style={{ fontSize: 12, lineHeight: 1.5, color: '#5C574D' }}>
              Click any <strong>Account, Device, Officer, or Shell Entity</strong> on the corkboard to inspect its dossier and simulate its <strong>Freeze Blast Radius</strong>.
            </div>
          ) : (
            <>
              <div className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span className="tag tag-blue">{selectedNode.type}</span>
                  {selectedNode.groundTruth && <span className="tag tag-red">IBM GT: LAUNDERING</span>}
                </div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{selectedNode.label}</div>
                <div className="mono" style={{ fontSize: 11, color: '#5C574D', marginTop: 2 }}>
                  ID: {selectedNode.id}
                </div>
              </div>

              {selectedRisk && (
                <div className="card">
                  <div className="section-label">Auto Risk Score & Analyst Feedback</div>
                  <div className="risk-dossier-head">
                    <span className={`risk-pill risk-pill-lg risk-${selectedRisk.tier.toLowerCase()}`}>{selectedRisk.score}</span>
                    <span className={`risk-tier risk-tier-${selectedRisk.tier.toLowerCase()}`}>{selectedRisk.tier}</span>
                  </div>
                  {selectedRisk.reasons.length > 0 && (
                    <div className="risk-chips" style={{ marginBottom: 10 }}>
                      {selectedRisk.reasons.map((why) => (
                        <span key={why} className="reason-chip">{why}</span>
                      ))}
                    </div>
                  )}
                  <div className="feedback-btns">
                    <button
                      className={`btn ${selectedRisk.feedback === 'CONFIRMED_MULE' ? '' : 'btn-primary'}`}
                      onClick={() =>
                        handleFeedback(selectedRisk.id, selectedRisk.feedback === 'CONFIRMED_MULE' ? null : 'CONFIRMED_MULE')
                      }
                    >
                      <ShieldAlert size={13} />
                      {selectedRisk.feedback === 'CONFIRMED_MULE' ? 'Undo Confirm Mule' : 'Confirm Mule (+Propagate Risk)'}
                    </button>
                    <button
                      className="btn btn-benign"
                      onClick={() =>
                        handleFeedback(selectedRisk.id, selectedRisk.feedback === 'WHITELISTED_BENIGN' ? null : 'WHITELISTED_BENIGN')
                      }
                    >
                      <ShieldCheck size={13} />
                      {selectedRisk.feedback === 'WHITELISTED_BENIGN' ? 'Undo Whitelist' : 'Whitelist Benign (Payroll/Merchant)'}
                    </button>
                  </div>
                  {feedbackNote && <div className="feedback-note">{feedbackNote}</div>}
                </div>
              )}

              {caseKind === 'mule' && selectedNode.type === 'Account' && freezeMetrics && (
                <div className="card" style={{ background: frozenId === selectedNode.id ? '#E6EFF8' : undefined }}>
                  <div className="section-label">Counterfactual Freeze Impact (1–3 Hops)</div>
                  <div className="stat-grid" style={{ marginBottom: 10 }}>
                    <div className="stat-box">
                      <div className="stat-val">{freezeMetrics.downstreamAccounts}</div>
                      <div className="stat-lbl">Downstream accounts cut off</div>
                    </div>
                    <div className="stat-box">
                      <div className="stat-val">{freezeMetrics.directTransfersCut}</div>
                      <div className="stat-lbl">Direct transfers cut</div>
                    </div>
                  </div>
                  <div style={{ fontSize: 12, marginBottom: 10 }}>
                    Volume halted at this account:{' '}
                    <strong className="mono">${freezeMetrics.volumeHalted.toLocaleString()}</strong>
                  </div>
                  <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={handleToggleFreeze}>
                    <Snowflake size={13} />
                    {frozenId === selectedNode.id ? 'Unfreeze Account' : 'Simulate Freezing Account'}
                  </button>
                </div>
              )}
            </>
          )}

          {caseKind === 'mule' && keystones.length > 0 && (
            <>
              <div className="section-label" style={{ marginTop: 4 }}>Top 5 Keystone Mules</div>
              <div className="card" style={{ padding: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {keystones.map((k, i) => (
                  <button
                    key={k.id}
                    className={`keystone-row ${selectedNode?.id === k.id ? 'active' : ''}`}
                    onClick={() => inspectAccount(k.id, k.holder, k.groundTruth)}
                  >
                    <span className="keystone-rank">{i + 1}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span className="keystone-name">{k.holder}</span>
                      <span className="mono keystone-meta">
                        {k.id} · {k.downstream} downstream · ${Math.round(k.volume).toLocaleString()}
                      </span>
                    </span>
                    {frozenId === k.id && <Snowflake size={13} color="#3B82F6" />}
                  </button>
                ))}
                <div className="table-foot" style={{ padding: '2px 4px 0' }}>
                  Flagged accounts ranked by bounded <span className="mono">-[:SENT]-&gt;{'{1,3}'}</span> downstream reach, then volume.
                </div>
              </div>
            </>
          )}

          <div className="section-label" style={{ marginTop: 4 }}>Case Overview</div>
          <div className="card" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
            <div><strong>Case:</strong> {caseMeta?.title}</div>
            <div><strong>Mode:</strong> RelateDB WASM (In-Memory) + Native `.rl` CLI</div>
            <div><strong>Privacy:</strong> 0 API keys · 100% local browser execution</div>
          </div>
        </aside>
      </div>

      {guideOpen && (
        <div className="guide-backdrop" onClick={closeGuide}>
          <div className="guide-card" role="dialog" aria-modal="true" aria-labelledby="guide-title" onClick={(e) => e.stopPropagation()}>
            <button className="guide-close" onClick={closeGuide} aria-label="Close guide">
              <X size={16} />
            </button>
            <div className="guide-eyebrow">Quick Guide</div>
            <h2 id="guide-title" className="guide-title">Start Here in 4 Clicks</h2>
            <p className="guide-lede">
              RedString finds money-mule rings by following the links between accounts. Everything runs in this browser tab.
            </p>
            <ol className="guide-steps">
              <li>
                <strong>Pick a case</strong> at the top: <em>Case 1: Fintech Mule Watchdog (IBM AML)</em> or <em>Case 2: Real ICIJ Offshore Leaks</em>.
              </li>
              <li>
                <strong>Click a lens</strong> on the <em>Lenses</em> tab. The suspicious accounts turn red on the board. Press ▶ on the <em>Film Reel</em> to replay the money.
              </li>
              <li>
                <strong>Click a red account</strong> on the board (or one of the <em>Top 5 Keystone Mules</em>), then <em>Simulate Freezing Account</em> to see how much money stops.
              </li>
              <li>
                <strong>Open Evasion Lab</strong> and click the 4 tricks. Flat bank rules turn <span className="guide-missed">MISSED</span> while graph checks stay <span className="guide-caught">CAUGHT</span>.
              </li>
            </ol>
            <div className="guide-more">
              Then try <em>Merger</em> on Case 2, and save your work with <em>Export SAR (.md)</em> or <em>Seal Case Card (.svg)</em>. The <em>Cypher X-Ray</em> drawer below the board shows the exact query behind every view.
            </div>
            <div className="guide-actions">
              <a className="btn" href="./how-it-works.html" target="_blank" rel="noopener">
                <ExternalLink size={13} /> Playable 2-min explainer
              </a>
              <button className="btn btn-primary" onClick={closeGuide}>
                Got it, start investigating
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function fmtPct(v: number | null): string {
  if (v === null) return '–';
  const pct = v * 100;
  return `${pct > 0 && pct < 1 ? pct.toFixed(1) : pct.toFixed(0)}%`;
}

function UnlockBadge({ unlock }: { unlock: MergeUnlock }) {
  const gained = unlock.reachAAfter - unlock.reachABefore + (unlock.reachBAfter - unlock.reachBBefore);
  return (
    <div className={`unlock-badge ${gained > 0 ? '' : 'unlock-none'}`}>
      <strong>{gained > 0 ? `+${gained} newly bridged nodes` : 'No new reach: already linked within 3 hops'}</strong>
      <span className="mono">
        3-hop reach A {unlock.reachABefore}→{unlock.reachAAfter} · B {unlock.reachBBefore}→{unlock.reachBAfter}
      </span>
    </div>
  );
}

export default App;
