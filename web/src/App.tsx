import React, { useEffect, useMemo, useRef, useState } from 'react';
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

  const [xrayOpen, setXrayOpen] = useState<boolean>(false);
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
      <header className="topbar">
        <div className="brand">
          <span className="brand-title">RedString</span>
          <span className="brand-sub">RELATE 1.6</span>
        </div>

        <nav className="case-switcher" aria-label="Case">
          <button className={`case-tab ${caseKind === 'mule' ? 'active' : ''}`} onClick={() => setCaseKind('mule')}>
            <span className="case-num">01</span> Fintech Mules
          </button>
          <button className={`case-tab ${caseKind === 'icij' ? 'active' : ''}`} onClick={() => setCaseKind('icij')}>
            <span className="case-num">02</span> ICIJ Offshore
          </button>
        </nav>

        <div className="topbar-actions">
          <span className="load-stat">
            <span className={`status-dot ${loadStats ? 'dot-forest' : 'dot-muted'}`} />
            {loadStats ? `${loadStats.nodes} nodes · ${loadStats.edges} edges · ${loadStats.loadMs} ms` : 'Booting'}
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
                ['lenses', 'Lenses'],
                ['evasion', 'Evasion'],
                ['merge', 'Merger'],
                ['watchdog', 'Cron'],
              ] as const
            ).map(([id, label]) => (
              <button key={id} className={`sidebar-tab ${sideTab === id ? 'active' : ''}`} onClick={() => setSideTab(id)}>
                {label}
              </button>
            ))}
          </nav>

          <div className="sidebar-body">
            {sideTab === 'lenses' && (
              <>
                <section className="section">
                  <div className="section-label">Provenance</div>
                  <p className="prose">
                    {csvName ? (
                      <>
                        <strong>Your local CSV</strong> <span className="mono">{csvName}</span> loaded into RelateDB WASM in{' '}
                        <span className="mono">{loadStats?.loadMs} ms</span>. Zero network bytes. Nothing left this tab.
                      </>
                    ) : caseKind === 'mule' ? (
                      <>
                        4.15M-row IBM AMLworld HI-Small Parquet, sliced by DuckDB in{' '}
                        <span className="mono">{caseMeta?.duckdb_scan_ms} ms</span>. Device, IP, and fuzzy-KYC links are{' '}
                        <strong>explicitly synthetic</strong> for red-string testing.
                      </>
                    ) : (
                      <>
                        <strong>Real public data</strong> from the official ICIJ Offshore Leaks Database (Dec 2026 release, Panama
                        and Pandora Papers).
                      </>
                    )}
                  </p>
                </section>

                {caseKind === 'mule' && (
                  <section className="section">
                    <div className="section-label">
                      Auto Risk Scorer <span className="aside">0-100 · unlabeled</span>
                    </div>
                    <p className="note">Uses 0 ground-truth labels. Select an account to open its dossier.</p>
                    {riskAlerts.length === 0 && whitelisted.length === 0 ? (
                      <p className="note">No account shows mule behavior.</p>
                    ) : (
                      <div className="list">
                        {[...riskAlerts, ...whitelisted].map((r) => (
                          <button
                            key={r.id}
                            className={`list-row ${selectedNode?.id === r.id ? 'active' : ''}`}
                            onClick={() => inspectAccount(r.id, r.holder, r.groundTruth)}
                          >
                            <span className="row-main">
                              <span className="row-title">{r.holder}</span>
                              <span className="row-sub">{r.id}</span>
                              {r.reasons.length > 0 && <span className="row-reasons">{r.reasons.join(' · ')}</span>}
                            </span>
                            <span className="score-col">
                              <span className={`score ${TIER_TEXT[r.tier]}`}>{r.score}</span>
                              <span className="tier">
                                <span className={`status-dot ${TIER_DOT[r.tier]}`} />
                                {r.tier}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {benchmark && benchmark.totalGt > 0 && highHits.length > 0 && (
                      <p className="note">
                        Check against IBM labels (not used for scoring):{' '}
                        <span className="mono">
                          {highHits.filter((r) => r.groundTruth).length} of {highHits.length}
                        </span>{' '}
                        HIGH accounts are real launderers.
                      </p>
                    )}
                  </section>
                )}

                <section className="section">
                  <div className="section-label">
                    Detective Lenses <span className="aside">Cypher 25 · live</span>
                  </div>
                  <div className="list">
                    {lenses.map((l) => (
                      <button
                        key={l.id}
                        className={`list-row lens-row ${activeLens === l.id ? 'active' : ''}`}
                        onClick={() => {
                          setActiveLens(l.id);
                          runLens(caseKind, l.id, frozenId);
                        }}
                      >
                        <span className="row-title">{l.title}</span>
                        <span className="row-num">{lensCounts[l.id] ?? 0}</span>
                        <span className="lens-desc">{l.desc}</span>
                      </button>
                    ))}
                  </div>
                </section>

                {caseKind === 'mule' && benchmark && (
                  <section className="section">
                    <div className="section-label">
                      Ground-Truth Benchmark <span className="aside">IBM HI-Small</span>
                    </div>
                    {benchmark.totalGt === 0 ? (
                      <p className="note">
                        This dataset has no <span className="mono">is_laundering_gt</span> labels, so precision and recall cannot be
                        measured.
                      </p>
                    ) : (
                      <>
                        <table className="mini-table">
                          <thead>
                            <tr>
                              <th>Detector</th>
                              <th>Hits</th>
                              <th>TP</th>
                              <th>FP</th>
                              <th>Prec</th>
                              <th>Rec</th>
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
                        <p className="note">
                          Account-level vs <span className="mono">a.is_laundering_gt</span>. Recall = TP / {benchmark.totalGt} labelled
                          launderers in slice. Each detector targets one typology, so low recall per detector is expected.
                        </p>
                      </>
                    )}
                  </section>
                )}

                {caseKind === 'mule' && (
                  <section className="section">
                    <div className="section-label">Bring Your Own Transactions</div>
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
                      <p className="prose">
                        Drop a CSV with <span className="mono">from_id,to_id,amount,ts</span> (optional{' '}
                        <span className="mono">holder_from,holder_to,currency,payment_format</span>). Parsed in-browser. All 4
                        detectors run at once.
                      </p>
                      <div className="button-row">
                        <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                          Upload CSV
                        </button>
                        <button className="btn" onClick={() => void importCsvText('sample-mule-ring.csv', generateSampleCsv())}>
                          Load Sample
                        </button>
                        {csvName && (
                          <button className="btn" onClick={() => void bootCase('mule')}>
                            IBM Slice
                          </button>
                        )}
                        <button className="text-btn" onClick={handleDownloadSample}>
                          Download sample
                        </button>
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
                  </section>
                )}
              </>
            )}

            {sideTab === 'evasion' && (
              <section className="section">
                <div className="section-label">Flat Bank Rules vs. Graph</div>
                {caseKind === 'mule' && csvName ? (
                  <>
                    <p className="prose">The Evasion Lab mutates the planted IBM mule ring, which is not in your uploaded CSV.</p>
                    <button className="btn btn-primary" onClick={() => void bootCase('mule')}>
                      Reload IBM Slice
                    </button>
                  </>
                ) : caseKind !== 'mule' ? (
                  <>
                    <p className="prose">
                      Switch to <strong>01 Fintech Mules</strong> to stress-test launderer evasion tricks against flat bank rules.
                    </p>
                    <button className="btn btn-primary" onClick={() => setCaseKind('mule')}>
                      Switch to Fintech Mules
                    </button>
                  </>
                ) : (
                  <>
                    <p className="prose">
                      Attack your own detection rules. Each click runs a real <strong>Cypher write</strong> in RelateDB WASM to mutate
                      the flagged mule ring. Flat rules fail. Multi-hop Cypher still catches the path.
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
                        <button
                          key={key}
                          className="mutation"
                          disabled={evasion[key]}
                          onClick={() => applyEvasionMutation(key)}
                        >
                          <span className="row-rank">{String(i + 1).padStart(2, '0')}</span>
                          {label}
                          {evasion[key] && <span className="done">APPLIED</span>}
                        </button>
                      ))}
                    </div>
                    <div className="button-row">
                      <button className="btn btn-quiet" onClick={() => bootCase('mule')}>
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
                        <strong>Rules tightened.</strong> Velocity widened to 2h, threshold became a 24h anti-structuring sum, and
                        pass-through became a <span className="mono">-[:SENT]-&gt;{'{2,5}'}</span> quantified path. Further mutations
                        are scored against the patched rules.
                      </div>
                    )}
                  </>
                )}
              </section>
            )}

            {sideTab === 'merge' && (
              <section className="section">
                <div className="section-label">Entity Resolution</div>
                <p className="prose">
                  Mule herders and offshore nominees split identities across spelling variants. <strong>Merge</strong> writes a
                  reversible <span className="mono">[:SAME_AS]</span> edge and a <span className="mono">(:Judgment)</span> audit node,
                  so disconnected islands snap together.
                </p>

                {candidates.length === 0 ? (
                  <p className="note">No fuzzy duplicates detected in current slice.</p>
                ) : (
                  <div>
                    {candidates.map((c) => (
                      <div key={c.id} className="candidate">
                        <div className="candidate-names">
                          {c.aName}
                          <span className="join">=</span>
                          {c.bName}
                        </div>
                        <div className="row-sub">
                          {c.aId} · {c.bId}
                        </div>
                        <div className="note">{c.reason}</div>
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

            {sideTab === 'watchdog' && (
              <>
                <section className="section">
                  <div className="section-label">Proactive Daily Watchdog</div>
                  <p className="prose">
                    Production transactions live in <strong>GB-scale Parquet lakes</strong>. The nightly pipeline scans Parquet
                    out-of-core with <strong>DuckDB</strong>, writes a portable <strong>RelateDB .rl</strong> case file, stamps{' '}
                    <span className="mono">(:Judgment)</span> alerts, and outputs a Markdown digest for MHA/I4C, RBI, or police
                    escalation.
                  </p>
                  <div className="figures">
                    <Figure value="4.15M" label="Parquet rows scanned" />
                    <Figure value="444 ms" label="DuckDB scan time" />
                    <Figure value="14" label="Proactive alerts" />
                    <Figure value="728 KB" label="Portable .rl file" />
                  </div>
                </section>

                <section className="section">
                  <div className="section-label">Run Locally or via GitHub Actions</div>
                  <pre className="code-block">
                    <span className="c"># 01 Daily scan (Parquet to .rl + SAR digest)</span>
                    {`\npython3 scripts/daily_mule_scan.py \\\n  --parquet data/raw/ibm_hi_small_0.parquet\n\n`}
                    <span className="c"># 02 Query the generated .rl file</span>
                    {`\nrelate -d data/cases/mule_daily_case.rl \\\n  "MATCH (j:Judgment)-[:DECIDED]->(a) RETURN a.id, j.status"\n\n`}
                    <span className="c"># 03 Expose the case to Claude/Cursor over MCP</span>
                    {`\nrelate serve --database data/cases/mule_daily_case.rl --mcp 7475`}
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
              <span className="canvas-kicker">{caseKind === 'mule' ? 'FINTECH MULES' : 'ICIJ OFFSHORE'}</span>
              <span className="canvas-headline">{loadingMsg || lastRun?.label || 'Detective Corkboard'}</span>
            </div>
            {lastRun && (
              <span className="meta">
                <span className="status-dot dot-forest" />
                <strong>{lastRun.elapsedMs} ms</strong> · {lastRun.rows.length} rows
              </span>
            )}
          </div>

          <GraphCanvas
            nodes={graphNodes}
            edges={graphEdges}
            selectedId={selectedNode?.id || null}
            onSelectNode={handleSelectNode}
            showTimelapse={caseKind === 'mule'}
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
                <span className="xray-name">CYPHER X-RAY</span>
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

        {/* RIGHT INSPECTOR + FREEZE SIMULATOR */}
        <aside className="inspector">
          {!selectedNode ? (
            <section className="section">
              <div className="section-label">Dossier</div>
              <p className="prose">
                Select an <strong>Account, Device, Officer, or Shell Entity</strong> on the board to read its dossier and simulate
                its <strong>freeze blast radius</strong>.
              </p>
            </section>
          ) : (
            <>
              <section className="section">
                <div className="dossier-type">
                  <span className="section-label">{selectedNode.type}</span>
                  {selectedNode.groundTruth && (
                    <span className="meta t-crimson">
                      <span className="status-dot sq dot-crimson" />
                      IBM GT · LAUNDERING
                    </span>
                  )}
                </div>
                <div className="dossier-name">{selectedNode.fullLabel ?? selectedNode.label}</div>
                <div className="row-sub">{selectedNode.id}</div>
              </section>

              {selectedRisk && (
                <section className="section">
                  <div className="section-label">Risk Score &amp; Analyst Feedback</div>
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
                  <div className="stack">
                    <button
                      className={`btn btn-block ${selectedRisk.feedback === 'CONFIRMED_MULE' ? '' : 'btn-primary'}`}
                      onClick={() =>
                        handleFeedback(selectedRisk.id, selectedRisk.feedback === 'CONFIRMED_MULE' ? null : 'CONFIRMED_MULE')
                      }
                    >
                      {selectedRisk.feedback === 'CONFIRMED_MULE' ? 'Undo Confirm Mule' : 'Confirm Mule + Propagate Risk'}
                    </button>
                    <button
                      className="btn btn-block btn-quiet"
                      onClick={() =>
                        handleFeedback(selectedRisk.id, selectedRisk.feedback === 'WHITELISTED_BENIGN' ? null : 'WHITELISTED_BENIGN')
                      }
                    >
                      {selectedRisk.feedback === 'WHITELISTED_BENIGN' ? 'Undo Whitelist' : 'Whitelist as Benign (Payroll/Merchant)'}
                    </button>
                  </div>
                  {feedbackNote && <div className="callout">{feedbackNote}</div>}
                </section>
              )}

              {caseKind === 'mule' && selectedNode.type === 'Account' && freezeMetrics && (
                <section className={`section ${frozenId === selectedNode.id ? 'frozen-state' : ''}`}>
                  <div className="section-label">
                    Freeze Impact <span className="aside">1-3 hops</span>
                  </div>
                  <div className="figures">
                    <Figure value={freezeMetrics.downstreamAccounts} label="Downstream accounts cut off" />
                    <Figure value={freezeMetrics.directTransfersCut} label="Direct transfers cut" />
                  </div>
                  <div className="meta">
                    Volume halted <strong>${freezeMetrics.volumeHalted.toLocaleString()}</strong>
                  </div>
                  <button className={`btn btn-block ${frozenId === selectedNode.id ? '' : 'btn-primary'}`} onClick={handleToggleFreeze}>
                    {frozenId === selectedNode.id ? 'Unfreeze Account' : 'Simulate Freeze'}
                  </button>
                </section>
              )}
            </>
          )}

          {caseKind === 'mule' && keystones.length > 0 && (
            <section className="section">
              <div className="section-label">Top 5 Keystone Mules</div>
              <div className="list">
                {keystones.map((k, i) => (
                  <button
                    key={k.id}
                    className={`list-row ${selectedNode?.id === k.id ? 'active' : ''}`}
                    onClick={() => inspectAccount(k.id, k.holder, k.groundTruth)}
                  >
                    <span className="row-rank">{String(i + 1).padStart(2, '0')}</span>
                    <span className="row-main">
                      <span className="row-title">{k.holder}</span>
                      <span className="row-sub">
                        {k.id} · {k.downstream} downstream · ${Math.round(k.volume).toLocaleString()}
                      </span>
                    </span>
                    {frozenId === k.id && <span className="meta t-slate">FROZEN</span>}
                  </button>
                ))}
              </div>
              <p className="note">
                Flagged accounts ranked by bounded <span className="mono">-[:SENT]-&gt;{'{1,3}'}</span> downstream reach, then volume.
              </p>
            </section>
          )}

          <section className="section">
            <div className="section-label">Overview</div>
            <dl className="overview-list">
              <dt>Case</dt>
              <dd>{caseMeta?.title}</dd>
              <dt>Mode</dt>
              <dd>RelateDB WASM (in-memory) + native .rl CLI</dd>
              <dt>Privacy</dt>
              <dd>0 API keys · 100% local execution</dd>
            </dl>
          </section>
        </aside>
      </div>

      {guideOpen && (
        <div className="guide-backdrop" onClick={closeGuide}>
          <div className="guide-card" role="dialog" aria-modal="true" aria-labelledby="guide-title" onClick={(e) => e.stopPropagation()}>
            <button className="guide-close" onClick={closeGuide} aria-label="Close guide">
              CLOSE ×
            </button>
            <div className="guide-eyebrow">Quick Guide</div>
            <h2 id="guide-title" className="guide-title">Start Here in 4 Clicks</h2>
            <p className="guide-lede">
              RedString finds money-mule rings by following the links between accounts. Everything runs in this browser tab.
            </p>
            <ol className="guide-steps">
              <li>
                <span>
                  <strong>Pick a case</strong> at the top: <em>01 Fintech Mules</em> or <em>02 ICIJ Offshore</em>.
                </span>
              </li>
              <li>
                <span>
                  <strong>Click a lens</strong> on the <em>Lenses</em> tab. The suspicious accounts turn crimson on the board. Press{' '}
                  <em>Play</em> on the <em>Film Reel</em> to replay the money.
                </span>
              </li>
              <li>
                <span>
                  <strong>Click a crimson account</strong> on the board (or one of the <em>Top 5 Keystone Mules</em>), then{' '}
                  <em>Simulate Freeze</em> to see how much money stops.
                </span>
              </li>
              <li>
                <span>
                  <strong>Open Evasion</strong> and click the 4 tricks. Flat bank rules turn <span className="guide-missed">MISSED</span>{' '}
                  while graph checks stay <span className="guide-caught">CAUGHT</span>.
                </span>
              </li>
            </ol>
            <div className="guide-more">
              Then try <em>Merger</em> on Case 02, and save your work with <em>Export SAR</em> or <em>Seal Card</em>. The{' '}
              <em>Cypher X-Ray</em> bar below the board shows the exact query behind every view.
            </div>
            <div className="guide-actions">
              <a className="btn btn-quiet" href="./how-it-works.html" target="_blank" rel="noopener">
                Playable 2-min explainer
              </a>
              <button className="btn btn-primary" onClick={closeGuide}>
                Start investigating
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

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

function fmtPct(v: number | null): string {
  if (v === null) return '–';
  const pct = v * 100;
  return `${pct > 0 && pct < 1 ? pct.toFixed(1) : pct.toFixed(0)}%`;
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
