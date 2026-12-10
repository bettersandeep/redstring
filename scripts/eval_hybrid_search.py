#!/usr/bin/env python3
"""Score full-text only, vector only, text+vector and hybrid search on the ICIJ case.

Each query has a written relevance rule over the real record fields (label, name, jurisdiction,
countries, entity status, and the officers linked to it). The rules were written by reading the
records, before the scores were computed, and are printed with the results.
Prints Markdown: per-query top-5 for each mode with a relevance mark, then P@5 / Recall@5 per mode.

  python3 scripts/eval_hybrid_search.py > /tmp/eval.md
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from embed_case import ROOT, Embedder  # noqa: E402
from semantic_query import MODES, search  # noqa: E402

RL = ROOT / "data/cases/icij_offshore_case.rl"
bundle = json.loads((ROOT / "web/public/data/icij_case.json").read_text(encoding="utf-8"))
NODE = {n["id"]: n for n in bundle["nodes"]}
TEXT = {i["id"]: i["text"] for i in bundle["semantic"]["items"]}
OFFICERS = {}  # entity id -> officer nodes
for r in bundle["relationships"]:
    if r["type"] == "OFFICER_OF":
        OFFICERS.setdefault(r["to_id"], []).append(NODE[r["from_id"]])
OFFICER_OF = {}  # officer id -> entity nodes
for r in bundle["relationships"]:
    if r["type"] == "OFFICER_OF":
        OFFICER_OF.setdefault(r["from_id"], []).append(NODE[r["to_id"]])


def is_(n, label):
    return n["label"] == label


def nominee(o):
    return any(w in o["name"].upper() for w in ("NOMINEE", "MOSSACK FONSECA"))


def bvi_nominee(n):
    if is_(n, "Officer"):
        return nominee(n) and any(e["jurisdiction"] == "British Virgin Islands" for e in OFFICER_OF.get(n["id"], []))
    return is_(n, "Entity") and n["jurisdiction"] == "British Virgin Islands" and any(map(nominee, OFFICERS.get(n["id"], [])))


def bearer_panama(n):
    if is_(n, "Officer"):
        return n["name"] == "THE BEARER" and any(e["jurisdiction"] == "Panama" for e in OFFICER_OF.get(n["id"], []))
    return is_(n, "Entity") and n["jurisdiction"] == "Panama" and any(o["name"] == "THE BEARER" for o in OFFICERS.get(n["id"], []))


CARLSBURG = next(n["id"] for n in bundle["nodes"] if n["name"] == "CARLSBURG MARITIME INC.")


def carlsburg(n):
    return n["id"] == CARLSBURG or any(e["id"] == CARLSBURG for e in OFFICER_OF.get(n["id"], []))


QUERIES = [
    ("nominee directors in the British Virgin Islands",
     "a nominee officer (name has NOMINEE or MOSSACK FONSECA) of a BVI entity, or a BVI entity with such an officer", bvi_nominee),
    ("Swiss fiduciary intermediaries",
     "an Intermediary based in Switzerland", lambda n: is_(n, "Intermediary") and "Switzerland" in n["countries"]),
    ("entities registered in Panama tied to Mossack Fonseca nominees",
     "an Entity registered in Panama (every entity here lists Mossack Fonseca as service provider; no Panama entity has a Mossfon nominee officer in this slice), or a Mossack Fonseca nominee officer",
     lambda n: (is_(n, "Entity") and n["jurisdiction"] == "Panama") or (is_(n, "Officer") and nominee(n))),
    ("bearer share companies in Panama",
     "a Panama Entity with a THE BEARER officer, or a THE BEARER officer of a Panama entity", bearer_panama),
    ("foundations acting as company officers",
     "an Officer whose name is a foundation, trust or establishment", lambda n: is_(n, "Officer") and any(
         w in n["name"].upper() for w in ("FOUNDATION", "FONDATION", "TRUST", "STIFTUNG", "ETABLISSEMENT"))),
    ("Jersey trust company intermediaries",
     "an Intermediary with Jersey in its countries", lambda n: is_(n, "Intermediary") and "Jersey" in n["countries"]),
    ("dissolved shell companies in Niue",
     "an Entity registered in Niue with status Dissolved", lambda n: is_(n, "Entity") and n["jurisdiction"] == "Niue" and "status Dissolved" in TEXT[n["id"]]),
    ("Liechtenstein establishment acting as a director",
     "an Officer based in Liechtenstein", lambda n: is_(n, "Officer") and "Liechtenstein" in n["countries"]),
    ("Turkish family behind a Panama shipping company",
     "CARLSBURG MARITIME INC. (Panama) or one of its officers (ALTINBAS family, Turkey; CITY MARINE S.A.)", carlsburg),
    ("Lebanese intermediary",
     "an Intermediary based in Lebanon", lambda n: is_(n, "Intermediary") and "Lebanon" in n["countries"]),
]
ORDER = ["fulltext", "vector", "hybrid", "hybrid+graph"]


def main():
    embed = Embedder()
    totals = {m: [0, 0.0] for m in ORDER}  # relevant hits, recall sum
    out = []
    for qi, (q, rule, rel) in enumerate(QUERIES, 1):
        qvec = [float(x) for x in embed(q)]
        available = sum(1 for n in NODE.values() if rel(n))
        out.append(f"### Q{qi}. {q}\n\nRelevant if: {rule}. Relevant records in the slice: {available}.\n")
        out.append("| Rank | " + " | ".join(ORDER) + " |")
        out.append("|---|" + "---|" * len(ORDER))
        cols = {}
        for m in ORDER:
            rows = search(RL, q, qvec, m, limit=5)
            marks = [rel(NODE[r["id"]]) for r in rows]
            totals[m][0] += sum(marks)
            totals[m][1] += sum(marks) / min(5, available) if available else 0
            cols[m] = []
            for r, ok in zip(rows, marks):
                twins = f" (+{r['twins']})" if r["twins"] else ""
                cols[m].append(f"{'Y' if ok else 'n'} {r['name'][:34]}{twins}")
            cols[m] += [""] * (5 - len(cols[m]))
            cols[m].append(f"**{sum(marks)}/5**")
        for i in range(6):
            out.append(f"| {i + 1 if i < 5 else 'P@5'} | " + " | ".join(cols[m][i].replace("|", "/") for m in ORDER) + " |")
        out.append("")
    n = len(QUERIES)
    out.append("### Summary over 10 queries\n")
    out.append("| Mode | Relevant in top 5 (of 50) | Mean P@5 | Mean Recall@5 |")
    out.append("|---|---|---|---|")
    for m in ORDER:
        out.append(f"| {m} | {totals[m][0]} | {totals[m][0] / (5 * n):.2f} | {totals[m][1] / n:.2f} |")
    print("\n".join(out))
    print(f"\nWeights (wv, wf, wg): {', '.join(f'{m}={MODES[m]}' for m in ORDER)}")


if __name__ == "__main__":
    main()
