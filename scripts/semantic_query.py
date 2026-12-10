#!/usr/bin/env python3
"""Hybrid search on a .rl case from the shell: the same model and the same Cypher as the browser.

It embeds the query with the self-hosted all-MiniLM-L6-v2 ONNX file (web/public/models/) and runs
HYBRID_CYPHER, read from web/src/semantic.ts, through the relate CLI. An AI agent with a shell tool
gets the same ranked seeds, score breakdown and neighbourhoods as the in-app Semantic Search.

Usage:
  pip install onnxruntime tokenizers numpy
  python3 scripts/semantic_query.py "nominee directors in the British Virgin Islands" --case data/cases/icij_offshore_case.rl
  python3 scripts/semantic_query.py "rooted android emulator" --case data/cases/mule_daily_case.rl --json
  --mode hybrid (default: vector + full-text, graph as context) | hybrid+graph (graph links also rank) | vector | fulltext

The .rl must have been prepared by scripts/embed_case.py (n.emb, n.search_text, rs_vec, rs_text).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from embed_case import ROOT, Embedder, relate  # noqa: E402

SEMANTIC_TS = ROOT / "web/src/semantic.ts"
MODES = {  # (wv, wf, wg); same defaults as hybridSearch() in web/src/semantic.ts
    "hybrid": (1, 1, 0),
    "hybrid+graph": (1, 1, 0.5),
    "vector": (1, 0, 0),
    "fulltext": (0, 1, 0),
}


def hybrid_cypher() -> str:
    m = re.search(r"export const HYBRID_CYPHER = `(.*?)`;", SEMANTIC_TS.read_text(encoding="utf-8"), re.S)
    if not m:
        raise RuntimeError(f"HYBRID_CYPHER not found in {SEMANTIC_TS}")
    return m.group(1)


def stop_words() -> set:
    m = re.search(r"const STOP = new Set\(\s*'([^']+)'", SEMANTIC_TS.read_text(encoding="utf-8"))
    return set(m.group(1).split())


def lucene_query(text: str) -> str:
    """Same as luceneQuery() in web/src/semantic.ts."""
    terms = re.findall(r"[^\W_]+", text.lower())
    kept = [t for t in terms if t not in stop_words()]
    return " OR ".join(kept or terms)


def search(db: Path, query: str, qvec: list, mode: str = "hybrid", limit: int = 10, k: int = 100, fanout: int = 8) -> list:
    lucene = lucene_query(query)
    if not lucene:
        raise ValueError("type a search term with letters or digits")
    wv, wf, wg = MODES[mode]
    params = {"qvec": qvec, "lucene": lucene, "k": k, "limit": limit, "fanout": fanout, "wv": wv, "wf": wf, "wg": wg}
    return relate(db, hybrid_cypher(), params, read_only=True)


FIXTURE = ROOT / "web/src/semantic.fixture.json"
FIXTURE_QUERIES = [
    ("icij", "data/cases/icij_offshore_case.rl", "nominee directors in the British Virgin Islands"),
    ("icij", "data/cases/icij_offshore_case.rl", "Swiss fiduciary intermediaries"),
    ("mule", "data/cases/mule_daily_case.rl", "rooted android emulator phone"),
]


def write_fixture():
    """Real query vectors + the CLI's top-5 ids, for web/src/semantic.check.ts (WASM must match)."""
    embed, out = Embedder(), []
    for case, rl, q in FIXTURE_QUERIES:
        qvec = [round(float(x), 7) for x in embed(q)]
        out.append({"case": case, "query": q, "qvec": qvec, "cli_top5": [r["id"] for r in search(ROOT / rl, q, qvec, limit=5)]})
    FIXTURE.write_text(json.dumps(out) + "\n", encoding="utf-8")
    print(f"wrote {FIXTURE.relative_to(ROOT)}")


def fmt(v, nd=3):
    return "-" if v is None else f"{v:.{nd}f}"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("query", nargs="?")
    ap.add_argument("--case", type=Path, help=".rl store prepared by embed_case.py")
    ap.add_argument("--mode", choices=MODES, default="hybrid")
    ap.add_argument("--limit", type=int, default=10)
    ap.add_argument("--json", action="store_true", help="print the raw rows as JSON")
    ap.add_argument("--fixture", action="store_true", help="rewrite web/src/semantic.fixture.json")
    args = ap.parse_args()
    if args.fixture:
        return write_fixture()
    if not args.query or not args.case:
        ap.error("give a query and --case")

    qvec = [float(x) for x in Embedder()(args.query)]
    rows = search(args.case, args.query, qvec, args.mode, args.limit)
    if args.json:
        print(json.dumps(rows, indent=2, ensure_ascii=False))
        return 0
    print(f'{args.mode} search: "{args.query}" (full-text terms: {lucene_query(args.query)})')
    for i, r in enumerate(rows, 1):
        twins = f" (+{r['twins']} identical)" if r["twins"] else ""
        print(f"{i:>2}. {r['score']:.4f}  {r['label']} {r['name']} [{r['id']}]{twins}")
        print(f"    vector {fmt(r['vector_score'])} (rank {r['vector_rank'] or '-'})  "
              f"full-text {fmt(r['fulltext_score'])} (rank {r['fulltext_rank'] or '-'})  "
              f"graph +{r['graph_boost']:.4f} ({r['graph_support']} linked results)")
        print(f"    {r['text']}")
        near = ", ".join(f"{n['rel']} {n['label']} {n['name']}" for n in r["neighbours"] if n.get("id"))
        if near:
            print(f"    {r['degree']} links: {near}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
