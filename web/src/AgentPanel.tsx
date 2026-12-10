import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_LOCAL_ENDPOINT,
  DEFAULT_LOCAL_MODEL,
  isLocalOrPrivateEndpoint,
  probeLocalModels,
  runAgent,
  type AgentEngine,
  type AgentEvent,
  type ChatMessage,
} from './agent';

export interface AgentPanelProps {
  /** Null while no case is loaded. */
  engine: AgentEngine | null;
  /** Changes when another case loads: the conversation starts over. */
  caseKey: string;
  /** One-click questions for this case. */
  suggestions: string[];
  /** Ids the agent's latest query returned that are nodes in the case. */
  onTouch: (ids: string[]) => void;
  /** Called after an answer, so the app can reload judgments the agent stamped. */
  onDone: () => void;
  /** Opens the recorded Claude Code session (no local server needed). */
  onReplay: () => void;
  /** Shell commands that open this same case in the Relate CLI and MCP server. */
  commands: string;
}

type Line = AgentEvent | { kind: 'question'; text: string };

export default function AgentPanel({ engine, caseKey, suggestions, onTouch, onDone, onReplay, commands }: AgentPanelProps) {
  const [endpoint, setEndpoint] = useState(DEFAULT_LOCAL_ENDPOINT);
  const [model, setModel] = useState(DEFAULT_LOCAL_MODEL);
  const [models, setModels] = useState<string[]>([]);
  const [probeState, setProbeState] = useState<'idle' | 'checking' | 'ok' | 'err'>('idle');
  const [probeMsg, setProbeMsg] = useState<string>('');
  const [question, setQuestion] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const messages = useRef<ChatMessage[]>([]);
  const abort = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const localSafe = isLocalOrPrivateEndpoint(endpoint);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://redstring-liart.vercel.app';

  useEffect(() => {
    abort.current?.abort();
    messages.current = [];
    setLines([]);
  }, [caseKey]);

  useEffect(() => {
    logRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [lines]);

  const checkServer = async () => {
    setProbeState('checking');
    setProbeMsg('');
    const res = await probeLocalModels(endpoint);
    if (res.ok) {
      setProbeState('ok');
      setModels(res.models);
      if (res.models.length > 0 && !res.models.includes(model)) setModel(res.models[0]);
      setProbeMsg(res.models.length > 0 ? `Connected · ${res.models.length} local model${res.models.length === 1 ? '' : 's'} ready.` : 'Connected.');
    } else {
      setProbeState('err');
      setModels([]);
      setProbeMsg(res.error ?? 'Not reachable.');
    }
  };

  const ask = async (q: string) => {
    if (!engine || !endpoint.trim() || !model.trim() || !q.trim() || busy) return;
    setBusy(true);
    setQuestion('');
    setLines((l) => [...l, { kind: 'question', text: q.trim() }]);
    const ctrl = new AbortController();
    abort.current = ctrl;
    await runAgent({
      endpoint: endpoint.trim(),
      model: model.trim(),
      engine,
      messages: messages.current,
      question: q.trim(),
      signal: ctrl.signal,
      onEvent: (e) => {
        if (ctrl.signal.aborted && e.kind !== 'error') return;
        setLines((l) => [...l, e]);
        if (e.kind === 'tool' && e.ids.length) onTouch(e.ids);
      },
    });
    setBusy(false);
    onDone();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <>
      <section className="section">
        <div className="section-label">
          Local Agent <span className="aside">{localSafe ? 'Zero cloud · PII local' : 'Self-hosted'}</span>
        </div>
        <p className="note">
          Financial-crime cases carry PII and SAR data that cannot be sent to cloud LLMs. Connect any local or self-hosted OpenAI-compatible server
          (Ollama, LM Studio, or internal vLLM). The model gets the same three tools as Relate MCP (<span className="mono">get_schema</span>,{' '}
          <span className="mono">read_cypher</span>, <span className="mono">write_cypher</span>) and the <span className="mono">redstring-investigator</span>{' '}
          skill.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="field-input mono"
              type="url"
              spellCheck={false}
              placeholder={DEFAULT_LOCAL_ENDPOINT}
              aria-label="Local or self-hosted model endpoint"
              value={endpoint}
              onChange={(e) => {
                setEndpoint(e.target.value);
                setProbeState('idle');
              }}
              style={{ flex: 1 }}
            />
            <button type="button" className="btn btn-quiet" disabled={probeState === 'checking'} onClick={() => void checkServer()}>
              {probeState === 'checking' ? 'Checking…' : 'Connect'}
            </button>
          </div>

          {models.length > 0 ? (
            <select className="field-input mono" aria-label="Local model" value={model} onChange={(e) => setModel(e.target.value)}>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="field-input mono"
              spellCheck={false}
              placeholder={DEFAULT_LOCAL_MODEL}
              aria-label="Model name"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          )}
        </div>

        {probeMsg && <p className={`note ${probeState === 'err' ? 't-crimson' : ''}`}>{probeMsg}</p>}
        {!localSafe && endpoint.trim() && (
          <p className="note t-crimson">Non-private hostname: verify this endpoint is your own self-hosted server before loading real PII.</p>
        )}

        <details style={{ marginTop: 6 }}>
          <summary className="note" style={{ cursor: 'pointer' }}>
            Start a local Ollama server (2 commands)
          </summary>
          <p className="note">Quit the Ollama app first, so this server can use port 11434.</p>
          <pre className="mono agent-cmds">{`ollama pull ${DEFAULT_LOCAL_MODEL}\nOLLAMA_ORIGINS="${origin}" ollama serve`}</pre>
        </details>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              className="btn btn-quiet"
              style={{ textAlign: 'left', whiteSpace: 'normal' }}
              disabled={!engine || !endpoint.trim() || !model.trim() || busy}
              onClick={() => void ask(s)}
            >
              {s}
            </button>
          ))}
        </div>

        <form onSubmit={submit} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input
            className="field-input"
            placeholder={messages.current.length ? 'Ask a follow-up…' : 'Ask the local agent about this case…'}
            aria-label="Question for the agent"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={!engine || busy}
            style={{ flex: 1 }}
          />
          {busy ? (
            <button className="btn" type="button" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          ) : (
            <button className="btn btn-primary" type="submit" disabled={!engine || !endpoint.trim() || !model.trim() || !question.trim()}>
              Ask
            </button>
          )}
        </form>

        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn btn-block" onClick={onReplay}>
            No local model running? Open Recorded MCP Agent Session
          </button>
        </div>

        {lines.length > 0 && (
          <div className="agent-log" ref={logRef} aria-live="polite">
            {lines.map((l, i) => {
              if (l.kind === 'question') return <div key={i} className="agent-q">{l.text}</div>;
              if (l.kind === 'note') return <div key={i} className="agent-note">{l.text}</div>;
              if (l.kind === 'error') return <div key={i} className="agent-note t-crimson">{l.text}</div>;
              if (l.kind === 'answer') return <div key={i} className="agent-answer">{l.text}</div>;
              return (
                <details key={i} className="agent-tool">
                  <summary>
                    <span className="mono">{l.tool}</span>{' '}
                    {l.error ? <span className="t-crimson">error</span> : `${l.rows} row${l.rows === 1 ? '' : 's'} · ${l.elapsedMs} ms`}
                    {l.ids.length > 0 && ` · ${l.ids.length} on board`}
                  </summary>
                  <pre className="mono">{l.statement}</pre>
                  {l.error && <pre className="mono t-crimson">{l.error}</pre>}
                </details>
              );
            })}
            {busy && <div className="agent-note">Working…</div>}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-label">
          Other Surfaces <span className="aside">CLI · MCP</span>
        </div>
        <p className="note">
          <em>Export Case</em> writes this case with every judgment. These commands turn it into one Relate file and open it in the CLI, the RedString
          extension and the MCP server:
        </p>
        <pre className="mono agent-cmds">{commands}</pre>
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => {
            void navigator.clipboard.writeText(commands).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy commands'}
        </button>
      </section>
    </>
  );
}
