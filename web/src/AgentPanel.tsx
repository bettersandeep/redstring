import { useEffect, useRef, useState, type FormEvent } from 'react';
import type Anthropic from '@anthropic-ai/sdk';
import { AGENT_MODEL, runAgent, type AgentEngine, type AgentEvent } from './agent';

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
  /** Opens the recorded Claude Code session (no key needed). */
  onReplay: () => void;
  /** Shell commands that open this same case in the Relate CLI and MCP server. */
  commands: string;
}

type Line = AgentEvent | { kind: 'question'; text: string };

export default function AgentPanel({ engine, caseKey, suggestions, onTouch, onDone, onReplay, commands }: AgentPanelProps) {
  // The key lives only in this component's memory: never in storage, never in a URL.
  const [apiKey, setApiKey] = useState('');
  const [question, setQuestion] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const messages = useRef<Anthropic.Beta.BetaMessageParam[]>([]);
  const abort = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    abort.current?.abort();
    messages.current = [];
    setLines([]);
  }, [caseKey]);

  useEffect(() => {
    logRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [lines]);

  const ask = async (q: string) => {
    if (!engine || !apiKey.trim() || !q.trim() || busy) return;
    setBusy(true);
    setQuestion('');
    setLines((l) => [...l, { kind: 'question', text: q.trim() }]);
    const ctrl = new AbortController();
    abort.current = ctrl;
    await runAgent({
      apiKey: apiKey.trim(),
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
          Live Agent <span className="aside">Claude + Relate</span>
        </div>
        <p className="note">
          Claude gets the same three tools as the Relate MCP server (<span className="mono">get_schema</span>, <span className="mono">read_cypher</span>,{' '}
          <span className="mono">write_cypher</span>) and the <span className="mono">redstring-investigator</span> skill. Its Cypher runs on the case
          loaded in this tab. Every node it touches lights up on the board, and a judgment it stamps is saved with yours.
        </p>
        <input
          className="field-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Anthropic API key (sk-ant-…)"
          aria-label="Anthropic API key"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
        <p className="note">
          Held in this tab&rsquo;s memory only and sent only to api.anthropic.com. Never saved. Model: <span className="mono">{AGENT_MODEL}</span>.
          Without a key, everything else in RedString still works offline.
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          {suggestions.map((s) => (
            <button key={s} type="button" className="btn btn-quiet" style={{ textAlign: 'left', whiteSpace: 'normal' }} disabled={!engine || !apiKey.trim() || busy} onClick={() => void ask(s)}>
              {s}
            </button>
          ))}
        </div>
        <form onSubmit={submit} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input
            className="field-input"
            placeholder={messages.current.length ? 'Ask a follow-up…' : 'Ask about this case…'}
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
            <button className="btn btn-primary" type="submit" disabled={!engine || !apiKey.trim() || !question.trim()}>
              Ask
            </button>
          )}
        </form>
        {!apiKey.trim() && (
          <p className="note">
            No key?{' '}
            <button type="button" className="text-btn" onClick={onReplay}>
              Open the recorded Claude Code session over Relate MCP
            </button>{' '}
            to see the agent dispute the analyst&rsquo;s merge.
          </p>
        )}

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
