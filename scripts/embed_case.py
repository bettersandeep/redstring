#!/usr/bin/env python3
"""Embed a RedString case bundle for hybrid (vector + full-text + graph) search.

For each node with real text, build an honest description from real fields only,
embed it with all-MiniLM-L6-v2 (the same quantized ONNX file the browser loads from
web/public/models/), and write the result into:
  - the bundle JSON, under "semantic" (int8, base64; cosine does not depend on scale),
  - the matching .rl store, as n.emb + n.search_text with a VECTOR and a FULLTEXT index.

Usage:
  pip install onnxruntime tokenizers numpy
  python3 scripts/embed_case.py icij   # web/public/data/icij_case.json + data/cases/icij_offshore_case.rl
  python3 scripts/embed_case.py mule   # web/public/data/mule_case.json + data/cases/mule_daily_case.rl
  python3 scripts/embed_case.py bridge # web/public/data/bridge_atlas.json (no .rl)
  python3 scripts/embed_case.py icij --raw-dir ../data/raw/icij  # add entity dates / status / service provider

Re-run "mule" after scripts/daily_mule_scan.py, because that script rebuilds the .rl and the vault.
"""

from __future__ import annotations

import argparse
import base64
import csv
import json
import os
import shutil
import re
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RELATE_BIN = os.environ.get("RELATE_BIN") or shutil.which("relate") or os.path.expanduser("~/.local/bin/relate")
MODEL_ID = "Xenova/all-MiniLM-L6-v2"
MODEL_DIR = ROOT / "web/public/models" / MODEL_ID
DIMS = 384
MAX_TOKENS = 128  # tokenizer.json truncation; descriptions must fit so Python and transformers.js see the same tokens
VEC_INDEX = "rs_vec"
TEXT_INDEX = "rs_text"
CASES = {
    "icij": (ROOT / "web/public/data/icij_case.json", ROOT / "data/cases/icij_offshore_case.rl"),
    "mule": (ROOT / "web/public/data/mule_case.json", ROOT / "data/cases/mule_daily_case.rl"),
    "bridge": (ROOT / "web/public/data/bridge_atlas.json", None),
}


class Embedder:
    """Mean pooling over the attention mask, then L2 normalisation: same as transformers.js
    pipeline('feature-extraction', ..., {pooling: 'mean', normalize: true})."""

    def __init__(self):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.tok = Tokenizer.from_file(str(MODEL_DIR / "tokenizer.json"))
        self.tok.no_padding()
        self.tok.no_truncation()
        # Extended/all-level fusions swap in different int8 kernels; at BASIC, Python ORT matches
        # ORT Web (the browser) to 1e-6 on most strings. See data/findings/hybrid-search-eval.md.
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        self.sess = ort.InferenceSession(str(MODEL_DIR / "onnx/model_quantized.onnx"), so, providers=["CPUExecutionProvider"])

    def __call__(self, text: str) -> np.ndarray:
        enc = self.tok.encode(text)
        if len(enc.ids) > MAX_TOKENS:
            raise ValueError(f"{len(enc.ids)} tokens > {MAX_TOKENS}: {text[:80]}")
        feed = {
            "input_ids": np.array([enc.ids], dtype=np.int64),
            "attention_mask": np.array([enc.attention_mask], dtype=np.int64),
            "token_type_ids": np.array([enc.type_ids], dtype=np.int64),
        }
        hidden = self.sess.run(None, feed)[0][0]
        mask = np.array(enc.attention_mask, dtype=np.float32)[:, None]
        v = (hidden * mask).sum(0) / mask.sum()
        return (v / np.linalg.norm(v)).astype(np.float32)


def quantize(v: np.ndarray) -> np.ndarray:
    """int8 with per-vector max-abs scale. Cosine ignores the scale, so it is not stored."""
    return np.round(v / np.abs(v).max() * 127).astype(np.int8)


def dequantize(q: np.ndarray) -> list:
    return [float(x) / 127 for x in q]  # same as decodeEmb() in web/src/semantic.ts


MANY = {"entity": "entities", "intermediary": "intermediaries", "address": "addresses"}
PHRASE = {"OFFICER_OF": "officer of", "INTERMEDIARY_OF": "intermediary of", "REGISTERED_ADDRESS": "registered at",
          "SIMILAR": "similar to", "UNDERLYING": "underlying"}


def plural(n: int, word: str, many: str = "") -> str:
    return f"{n} {word if n == 1 else many or MANY.get(word, word + 's')}"


def top(counter: Counter, n: int = 3) -> str:
    return ", ".join(k for k, _ in counter.most_common(n))


def known(v) -> str:
    v = str(v or "").strip()
    return "" if v in ("", "Unknown", "None") else v


def load_raw_entities(raw_dir: Path, ids: set) -> dict:
    path = raw_dir / "nodes-entities.csv"
    if not path.exists():
        return {}
    out = {}
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["node_id"] in ids:
                out[row["node_id"]] = row
    return out


def describe_icij(bundle: dict, raw_dir: Path | None) -> dict:
    nodes = {n["id"]: n for n in bundle["nodes"]}
    out_rels, in_rels = defaultdict(list), defaultdict(list)
    for r in bundle["relationships"]:
        out_rels[r["from_id"]].append(r)
        in_rels[r["to_id"]].append(r)
    raw = load_raw_entities(raw_dir, set(nodes)) if raw_dir else {}

    texts = {}
    for nid, n in nodes.items():
        label, name = n["label"], n["name"]
        jur, ctry, src = known(n.get("jurisdiction")), known(n.get("countries")), n.get("source", "")
        parts = [f"{label} {name}"]
        if label == "Entity":
            if jur:
                parts.append(f"registered in {jur}")
            if ctry:
                parts.append(f"linked to {ctry.replace(';', ', ')}")
            r = raw.get(nid)
            if r:
                if r.get("company_type"):
                    parts.append(r["company_type"].lower())
                if r.get("incorporation_date"):
                    parts.append(f"incorporated {r['incorporation_date']}")
                if r.get("inactivation_date"):
                    parts.append(f"inactivated {r['inactivation_date']}")
                if r.get("status"):
                    parts.append(f"status {r['status']}")
                if r.get("service_provider"):
                    parts.append(f"service provider {r['service_provider']}")
            rel_counts = Counter(x["type"] for x in in_rels[nid])
            if rel_counts.get("OFFICER_OF"):
                parts.append(f"has {plural(rel_counts['OFFICER_OF'], 'officer')}")
            if rel_counts.get("INTERMEDIARY_OF"):
                parts.append(f"has {plural(rel_counts['INTERMEDIARY_OF'], 'intermediary', 'intermediaries')}")
        elif label == "Address":
            users = Counter(nodes[x["from_id"]]["label"].lower() for x in in_rels[nid] if x["from_id"] in nodes)
            if users:
                parts.append("registered address of " + ", ".join(plural(c, w) for w, c in users.most_common()))
        elif ctry:
            parts.append(f"based in {ctry.replace(';', ', ')}")
        # Outgoing links, grouped by type and target label: "officer of 3 entities in Panama".
        groups = defaultdict(list)
        for x in out_rels[nid]:
            if x["to_id"] in nodes:
                groups[(x["type"], nodes[x["to_id"]]["label"])].append(nodes[x["to_id"]])
        for (rtype, tlabel), targets in groups.items():
            phrase = PHRASE.get(rtype, rtype.lower().replace("_", " "))
            if rtype == "REGISTERED_ADDRESS":
                parts.append(f"{phrase} {targets[0]['name']}")
                continue
            jurs = Counter(known(t.get("jurisdiction")) for t in targets if known(t.get("jurisdiction")))
            where = f" in {top(jurs)}" if jurs and tlabel == "Entity" else ""
            parts.append(f"{phrase} {plural(len(targets), tlabel.lower())}{where}")
        if src:
            parts.append(src)
        texts[nid] = ", ".join(parts)
    return texts


def strip_links(s: str) -> str:
    return re.sub(r"\[\[(?:[^\]/]+/)?([^\]]+)\]\]", r"\1", s)


def vault_body(path: Path) -> str:
    text = path.read_text(encoding="utf-8")
    body = text.split("---", 2)[2] if text.startswith("---") else text
    return " ".join(strip_links(body).split())


def describe_mule(bundle: dict, vault: Path) -> dict:
    """IBM accounts carry no text of their own, so only nodes with written notes are embedded:
    SAR vault Account and Judgment notes, plus the synthetic device and IP subnet records."""
    texts = {}
    for p in sorted((vault / "Account").glob("*.md")):
        texts[p.stem] = vault_body(p)
    for p in sorted((vault / "Judgment").glob("*.md")):
        texts[p.stem] = vault_body(p)
    users = Counter(t for _, _, t in bundle.get("infra_links", []))
    for d in bundle.get("devices", []):
        texts[d["id"]] = (f"Device {d['id']}, {d['os']}, {d['model']}, synthetic, "
                          f"used by {plural(users[d['id']], 'account')}")
    for ip in bundle.get("ips", []):
        vpn = "VPN or proxy" if ip.get("vpn_proxy") else "not a VPN"
        texts[ip["cidr"]] = (f"IP subnet {ip['cidr']}, country {ip['country']}, {vpn}, synthetic, "
                             f"used by {plural(users[ip['cidr']], 'account')}")
    return texts


def node_labels(bundle: dict, ids) -> dict:
    """Label of each embedded node as the browser loader creates it."""
    if "nodes" in bundle:
        lab = {n["id"]: n["label"] for n in bundle["nodes"]}
        return {i: lab[i] for i in ids}
    acc = {a["id"] for a in bundle.get("accounts", [])}
    dev = {d["id"] for d in bundle.get("devices", [])}
    ips = {i["cidr"] for i in bundle.get("ips", [])}
    out = {}
    for i in ids:
        out[i] = "Account" if i in acc else "Device" if i in dev else "IPSubnet" if i in ips else "Judgment" if i.startswith("JDG-") else None
        if out[i] is None:
            raise ValueError(f"no node for {i}")
    return out


def relate(db: Path, q: str, params: dict | None = None, read_only: bool = False) -> list:
    args = [RELATE_BIN, "-d", str(db), "--json", *(["--read-only"] if read_only else [])]
    tmp = []
    for k, v in (params or {}).items():
        f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(v, f)
        f.close()
        tmp.append(f.name)
        args += ["--fetch-params", f"{k}={f.name}"]
    try:
        proc = subprocess.run([*args, q], capture_output=True, text=True)
    finally:
        for t in tmp:
            os.unlink(t)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f"relate exit {proc.returncode}")
    return json.loads(proc.stdout).get("data", [])


def index_ddl(labels) -> list:
    """Same DDL as web/src/semantic.ts ensureSemanticIndex()."""
    lab = "|".join(sorted(set(labels)))
    return [
        f"CREATE VECTOR INDEX {VEC_INDEX} IF NOT EXISTS FOR (n:{lab}) ON n.emb "
        f"OPTIONS {{indexConfig: {{`vector.dimensions`: {DIMS}, `vector.similarity_function`: 'cosine'}}}}",
        f"CREATE FULLTEXT INDEX {TEXT_INDEX} IF NOT EXISTS FOR (n:{lab}) ON EACH [n.search_text, n.holder_name]",
    ]


def write_rl(db: Path, items: list, labels: dict):
    relate(db, f"DROP INDEX {VEC_INDEX} IF EXISTS")
    relate(db, f"DROP INDEX {TEXT_INDEX} IF EXISTS")
    relate(db, "MATCH (n) WHERE n.emb IS NOT NULL REMOVE n.emb, n.search_text")
    rows = [{"id": it["id"], "text": it["text"], "emb": dequantize(np.frombuffer(base64.b64decode(it["emb"]), dtype=np.int8))}
            for it in items]
    n = relate(db, "UNWIND $rows AS r MATCH (n {id: r.id}) SET n.emb = r.emb, n.search_text = r.text RETURN count(n) AS n",
               {"rows": rows})[0]["n"]
    if n != len(rows):
        raise RuntimeError(f"{db.name}: matched {n} of {len(rows)} nodes")
    for ddl in index_ddl(labels.values()):
        relate(db, ddl)
    print(f"      {db.relative_to(ROOT)}: {n} nodes with emb + search_text, indexes {VEC_INDEX}, {TEXT_INDEX}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("case", choices=CASES)
    ap.add_argument("--raw-dir", type=Path, default=ROOT / "data/raw/icij", help="ICIJ raw CSVs (optional)")
    args = ap.parse_args()
    bundle_path, rl = CASES[args.case]
    if not bundle_path.exists():
        print(f"{bundle_path.relative_to(ROOT)} not found")
        return 1
    bundle = json.loads(bundle_path.read_text(encoding="utf-8"))

    if args.case == "mule":
        texts = describe_mule(bundle, ROOT / "data/cases/sar-vault")
        source = "SAR vault Account/Judgment notes and synthetic device/IP records; other IBM accounts have no text and are not embedded"
    else:
        raw_dir = args.raw_dir if (args.raw_dir / "nodes-entities.csv").exists() else None
        texts = describe_icij(bundle, raw_dir)
        source = "ICIJ node fields (label, name, jurisdiction, countries, source) and relationship counts" + (
            "; entity type, dates, status and service provider from ICIJ nodes-entities.csv" if raw_dir else "")
    labels = node_labels(bundle, texts)

    print(f"[1/3] Embedding {len(texts)} node descriptions with {MODEL_ID}")
    embed = Embedder()
    for i, t in texts.items():
        while len(embed.tok.encode(t).ids) > MAX_TOKENS:
            t = t.rsplit(" ", 1)[0]
        texts[i] = t
    items = [{"id": i, "text": t, "emb": base64.b64encode(quantize(embed(t)).tobytes()).decode()} for i, t in texts.items()]

    bundle["semantic"] = {
        "model": MODEL_ID,
        "dims": DIMS,
        "pooling": "mean, L2-normalised",
        "encoding": "int8 base64 (per-vector max-abs scale; cosine is scale-free)",
        "text_source": source,
        "items": items,
    }
    print(f"[2/3] Writing {bundle_path.relative_to(ROOT)}")
    bundle_path.write_text(json.dumps(bundle), encoding="utf-8")
    if rl is not None:
        print(f"[3/3] Writing {rl.relative_to(ROOT)}")
        write_rl(rl, items, labels)
    print(f"DONE: {len(items)} embeddings, bundle {bundle_path.stat().st_size // 1024} KB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
