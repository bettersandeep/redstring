import { useEffect, useRef, useState, type FormEvent } from 'react';
import { loadModel, semanticSearch, type CypherRunner, type SemanticBundle, type SemanticHit } from './semantic';

export interface SemanticSearchProps {
  /** The loaded RedStringEngine (or anything with its run() method). */
  engine: CypherRunner | null;
  /** The case bundle loaded into that engine. Embeddings come from bundle.semantic. */
  bundle: SemanticBundle | null;
  /** Called with a result; draw hit.id, hit.neighbours and hit.twinIds on the board. */
  onShowOnBoard?: (hit: SemanticHit) => void;
  /** Results to show (default 10). */
  limit?: number;
}

type Phase = { kind: 'idle' } | { kind: 'loading'; pct: number } | { kind: 'searching' } | { kind: 'error'; message: string };

/** "0.645 #1", or "no hit" when the node was not in that index's candidates. */
const signal = (score: number | null, rank: number | null) =>
  score === null || rank === null ? (
    'no hit'
  ) : (
    <>
      <strong>{score.toFixed(3)}</strong> #{rank}
    </>
  );
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Self-contained Semantic Search panel: vector + full-text + graph in one RelateDB query. */
export default function SemanticSearch({ engine, bundle, onShowOnBoard, limit = 10 }: SemanticSearchProps) {
  const [query, setQuery] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [hits, setHits] = useState<SemanticHit[] | null>(null);
  const [took, setTook] = useState<number | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setHits(null);
    setActive(null);
    setTook(null);
    setPhase({ kind: 'idle' });
  }, [bundle, engine]);

  const ready = Boolean(engine && bundle?.semantic?.items.length);
  const busy = phase.kind === 'loading' || phase.kind === 'searching';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!engine || !bundle || !query.trim() || busy) return;
    try {
      setPhase({ kind: 'loading', pct: 0 });
      await loadModel((pct) => setPhase({ kind: 'loading', pct }));
      setPhase({ kind: 'searching' });
      const r = await semanticSearch(engine, bundle, query, { limit });
      setHits(r.hits);
      setTook(r.elapsedMs);
      setPhase({ kind: 'idle' });
      // Never leave the board empty after a search: draw the top hit, and bring the list into view.
      const top = r.hits[0];
      setActive(top ? top.id : null);
      if (top && onShowOnBoard) onShowOnBoard(top);
      requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (err) {
      setPhase({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <section className="section" ref={sectionRef}>
      <div className="section-label">
        04 Semantic Search <span className="aside">meaning + words + links</span>
      </div>
      <form onSubmit={submit} style={{ display: 'flex', gap: 8 }}>
        <input
          className="field-input"
          type="search"
          placeholder="Describe what you look for…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Semantic search"
          disabled={!ready}
          style={{ flex: 1 }}
        />
        <button className="btn btn-primary" type="submit" disabled={!ready || busy || !query.trim()}>
          Search
        </button>
      </form>

      {!ready && <p className="note">This case has no embeddings. Run scripts/embed_case.py for it.</p>}

      {phase.kind === 'loading' && (
        <div role="status" aria-live="polite">
          <p className="note">Loading the search model (23 MB, once, from this site)… {Math.round(phase.pct)}%</p>
          <div style={{ height: 2, background: 'var(--rule)', marginTop: 6 }}>
            <div style={{ height: 2, width: `${phase.pct}%`, background: 'var(--crimson)', transition: 'width 0.2s' }} />
          </div>
        </div>
      )}
      {phase.kind === 'searching' && (
        <p className="note" role="status">
          Running the hybrid query in RelateDB…
        </p>
      )}
      {phase.kind === 'error' && <p className="note t-crimson">{phase.message}</p>}

      {hits && hits.length === 0 && <p className="note">No node matches “{query.trim()}”.</p>}
      {hits && hits.length > 0 && (
        <>
          <p className="note">
            {plural(hits.length, 'result')} in {took} ms. Vector and full-text ranks are fused (RRF). “Linked” counts other results within 2 hops.
          </p>
          <div className="list" role="list">
            {hits.map((h, i) => (
              <div key={h.id} role="listitem" className={`list-row${active === h.id ? ' active' : ''}`} style={{ cursor: 'default' }}>
                <span className="row-rank">{String(i + 1).padStart(2, '0')}</span>
                <div className="row-main">
                  <span className="row-title" title={h.name}>
                    {h.name}
                  </span>
                  <span className="row-sub">
                    {h.label} · {h.id}
                    {h.twins > 0 ? ` · +${h.twins} identical` : ''} · {plural(h.degree, 'link')}
                  </span>
                  <span className="row-reasons">{h.text}</span>
                  <span className="meta" style={{ flexWrap: 'wrap', whiteSpace: 'normal', columnGap: 12, rowGap: 2 }}>
                    <span>
                      vector {signal(h.vectorScore, h.vectorRank)}
                    </span>
                    <span>
                      text {signal(h.fulltextScore, h.fulltextRank)}
                    </span>
                    <span>
                      graph <strong>{h.graphSupport}</strong> linked{h.graphBoost > 0 ? ` +${h.graphBoost.toFixed(4)}` : ''}
                    </span>
                    <span>
                      fused <strong>{h.score.toFixed(4)}</strong>
                    </span>
                  </span>
                  {h.neighbours.length > 0 && (
                    <span className="row-sub" title={h.neighbours.map((n) => `${n.rel} ${n.name}`).join('\n')}>
                      {h.neighbours.map((n) => `${n.rel} ${n.name}`).join(' · ')}
                    </span>
                  )}
                  {onShowOnBoard && (
                    <span>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => {
                          setActive(h.id);
                          onShowOnBoard(h);
                        }}
                      >
                        Show on board
                      </button>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
