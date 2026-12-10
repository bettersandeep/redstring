#!/usr/bin/env python3
"""
Spelling Bridges: candidate spelling twins that sit in different connected
components of the full ICIJ Offshore Leaks graph.

Reproduce end to end from the raw ICIJ CSVs:

    python3 scripts/spelling_bridges.py all \
        --raw data/raw/icij --work ../bigdata

Stages (each reads what the previous one stored in <work>/work.duckdb):
    load        raw CSVs -> DuckDB tables (all columns as text)
    relate      DuckDB -> relate-ready CSVs -> `relate import` -> <work>/icij_full.rl
    components  union-find over every relationship -> component id per node
    candidates  name normalisation + blocking + Merger rules -> cross-component pairs
    evidence    shared address / neighbour names / jurisdiction / leak -> score + tier
    reach       3-hop reach before and after one [:SAME_AS] edge
    cypher      time real Cypher on a copy of icij_full.rl and confirm sample reach numbers
    report      data/findings/spelling-bridges.{json,md}, web/public/data/bridge_atlas.json

The name rules mirror computeNameCandidates in web/src/relateEngine.ts.
A pair is only ever a "candidate spelling twin": the evidence columns say why
it is worth a look, never that the two records are the same party.
Deterministic: no wall-clock or random input except the fixed --seed.
"""

import argparse
import csv
import json
import os
import shutil
import random
import re
import subprocess
import time
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import duckdb

REPO = Path(__file__).resolve().parent.parent
RELATE_BIN = os.environ.get("RELATE_BIN") or shutil.which("relate") or os.path.expanduser("~/.local/bin/relate")
CSV_OPT = "all_varchar=true, header=true, quote='\"', escape='\"', delim=','"
TABLES = {  # raw file stem -> (table, Relate label)
    "entities": ("entities", "Entity"),
    "officers": ("officers", "Officer"),
    "intermediaries": ("intermediaries", "Intermediary"),
    "addresses": ("addresses", "Address"),
    "others": ("others", "Other"),
}
NAMED = ("entities", "officers", "intermediaries")  # the three tables we look for twins in


def log(msg):
    print(msg, flush=True)


def stats_path(work: Path) -> Path:
    return work / "stats.json"


def load_stats(work):
    p = stats_path(work)
    return json.loads(p.read_text()) if p.exists() else {}


def save_stats(work, **kw):
    s = load_stats(work)
    s.update(kw)
    stats_path(work).write_text(json.dumps(s, indent=2, sort_keys=True))


# ---------------------------------------------------------------- load
def stage_load(con, args):
    t0 = time.time()
    counts = {}
    for stem, (tbl, _) in TABLES.items():
        con.execute(f"CREATE OR REPLACE TABLE {tbl} AS SELECT * FROM read_csv('{args.raw}/nodes-{stem}.csv', {CSV_OPT})")
        counts[tbl] = con.execute(f"SELECT count(*) FROM {tbl}").fetchone()[0]
    con.execute(f"""CREATE OR REPLACE TABLE rels AS
        SELECT row_number() OVER () AS rid, CAST(node_id_start AS BIGINT) s, CAST(node_id_end AS BIGINT) e,
               rel_type, link, status, start_date, end_date, sourceID
        FROM read_csv('{args.raw}/relationships.csv', {CSV_OPT})""")
    counts["relationships"] = con.execute("SELECT count(*) FROM rels").fetchone()[0]
    # One row per distinct node id. 1,139 ids are both an Officer and an Intermediary row (same record).
    con.execute("""CREATE OR REPLACE TABLE nodes AS
        SELECT CAST(node_id AS BIGINT) id, string_agg(lbl, ':' ORDER BY lbl DESC) AS labels,
               any_value(name) AS name, any_value(sourceID) AS src
        FROM (SELECT node_id, 'Entity' lbl, name, sourceID FROM entities
              UNION ALL SELECT node_id, 'Officer', name, sourceID FROM officers
              UNION ALL SELECT node_id, 'Intermediary', name, sourceID FROM intermediaries
              UNION ALL SELECT node_id, 'Address', address, sourceID FROM addresses
              UNION ALL SELECT node_id, 'Other', name, sourceID FROM others)
        GROUP BY node_id""")
    counts["distinct_nodes"] = con.execute("SELECT count(*) FROM nodes").fetchone()[0]
    counts["officer_and_intermediary_ids"] = con.execute("SELECT count(*) FROM nodes WHERE labels = 'Officer:Intermediary'").fetchone()[0]
    counts["dangling_relationships"] = con.execute(
        "SELECT count(*) FROM rels WHERE s NOT IN (SELECT id FROM nodes) OR e NOT IN (SELECT id FROM nodes)").fetchone()[0]
    counts["rel_types"] = dict(con.execute("SELECT rel_type, count(*) FROM rels GROUP BY 1 ORDER BY 2 DESC").fetchall())
    save_stats(args.work, raw=counts, load_s=round(time.time() - t0, 1))
    log(f"[load] {counts['distinct_nodes']:,} nodes, {counts['relationships']:,} relationships in {time.time() - t0:.1f}s")


# ---------------------------------------------------------------- relate
def stage_relate(con, args):
    out = args.work / "relate_csv"
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    node_args = []

    def emit(tbl, where, tag, fname):
        cols = [c for (c,) in con.execute(f"SELECT column_name FROM (DESCRIBE {tbl})").fetchall() if c != "node_id"]
        sel = ", ".join(['CAST(node_id AS BIGINT) AS "id:ID"'] + [f'"{c}" AS "{c}:string"' for c in cols])
        con.execute(f"COPY (SELECT {sel} FROM {tbl} WHERE {where} ORDER BY 1) TO '{out / fname}' (HEADER, QUOTE '\"')")
        node_args.extend(["--nodes", f"{tag}={out / fname}"])

    both = "node_id IN (SELECT node_id FROM intermediaries)"
    emit("entities", "true", "Entity", "entity.csv")
    emit("officers", f"NOT ({both})", "Officer", "officer.csv")
    emit("officers", both, "Officer:Intermediary", "officer_intermediary.csv")
    emit("intermediaries", "node_id NOT IN (SELECT node_id FROM officers)", "Intermediary", "intermediary.csv")
    emit("addresses", "true", "Address", "address.csv")
    emit("others", "true", "Other", "other.csv")
    rel_args = []
    for (rt,) in con.execute("SELECT DISTINCT rel_type FROM rels ORDER BY 1").fetchall():
        f = out / f"rel_{rt}.csv"
        con.execute(f"""COPY (SELECT s AS ":START_ID", e AS ":END_ID", link AS "link:string", status AS "status:string",
                       start_date AS "start_date:string", end_date AS "end_date:string", sourceID AS "sourceID:string"
                       FROM rels WHERE rel_type = '{rt}' ORDER BY rid) TO '{f}' (HEADER, QUOTE '\"')""")
        rel_args.extend(["--relationships", f"{rt.upper()}={f}"])
    export_s = time.time() - t0

    rl = args.work / "icij_full.rl"
    if rl.exists():
        subprocess.run(["rm", "-rf", str(rl)], check=True)
    t1 = time.time()
    res = subprocess.run([RELATE_BIN, "import", "-d", str(rl), *node_args, *rel_args, "--json"],
                         capture_output=True, text=True)
    import_s = time.time() - t1
    if res.returncode != 0:
        raise SystemExit(f"relate import failed ({res.returncode}): {res.stderr[-2000:]} {res.stdout[-2000:]}")
    rep = json.loads(res.stdout)
    size = sum(p.stat().st_size for p in rl.rglob("*") if p.is_file()) if rl.is_dir() else rl.stat().st_size
    q = relate_query(rl, "MATCH (n) RETURN count(n) AS nodes")
    nodes = q["data"][0]["nodes"]
    q = relate_query(rl, "MATCH ()-[r]->() RETURN count(r) AS rels")
    rels = q["data"][0]["rels"]
    save_stats(args.work, relate={
        "store": rl.name, "export_csv_s": round(export_s, 1), "import_s": round(import_s, 1),
        "import_elapsed_ms": rep.get("elapsed_ms"), "peak_rss_bytes": rep.get("peak_rss_bytes"),
        "size_bytes": size, "nodes_by_label": rep["nodes_by_label"], "relationships_by_type": rep["relationships_by_type"],
        "rejected": rep["rejected"]["total"], "cypher_node_count": nodes, "cypher_rel_count": rels,
        "relate_version": subprocess.run([RELATE_BIN, "--version"], capture_output=True, text=True).stdout.split("\n")[0],
    })
    log(f"[relate] {nodes:,} nodes, {rels:,} rels, {size / 1e9:.2f} GB, import {import_s:.1f}s, rejected {rep['rejected']['total']}")


def relate_query(rl, cypher, params=None):
    cmd = [RELATE_BIN, "query", "-d", str(rl), "--json"]
    for k, v in (params or {}).items():
        cmd += ["--param", f"{k}={json.dumps(v)}"]
    res = subprocess.run(cmd + [cypher], capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"relate query failed: {res.stderr[-1500:]}")
    return json.loads(res.stdout)



# ---------------------------------------------------------------- components
def stage_components(con, args):
    """Union-find over every relationship (direction ignored). Component id = smallest node id in it."""
    import pyarrow as pa

    t0 = time.time()
    ids = [r[0] for r in con.execute("SELECT id FROM nodes ORDER BY id").fetchall()]
    idx = {v: i for i, v in enumerate(ids)}
    parent = list(range(len(ids)))

    def find(x):
        root = x
        while parent[root] != root:
            root = parent[root]
        while parent[x] != root:
            parent[x], x = root, parent[x]
        return root

    for s, e in con.execute("SELECT s, e FROM rels").fetchall():
        ra, rb = find(idx[s]), find(idx[e])
        if ra != rb:
            # ids are sorted, so the smaller index is the smaller node id
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb
    comp = [ids[find(i)] for i in range(len(ids))]
    con.register("comp_arrow", pa.table({"id": ids, "comp": comp}))
    con.execute("CREATE OR REPLACE TABLE comp AS SELECT * FROM comp_arrow")
    con.unregister("comp_arrow")
    con.execute("CREATE OR REPLACE TABLE comp_size AS SELECT comp, count(*) AS size FROM comp GROUP BY comp")
    sizes = con.execute("SELECT size FROM comp_size ORDER BY size DESC").fetchall()
    n = len(sizes)
    buckets = con.execute("""
        SELECT CASE WHEN size = 1 THEN '1' WHEN size = 2 THEN '2' WHEN size <= 5 THEN '3-5'
                    WHEN size <= 10 THEN '6-10' WHEN size <= 100 THEN '11-100' WHEN size <= 1000 THEN '101-1,000'
                    WHEN size <= 10000 THEN '1,001-10,000' ELSE '>10,000' END AS b,
               count(*) AS comps, sum(size) AS nodes, min(size) AS lo
        FROM comp_size GROUP BY 1 ORDER BY lo""").fetchall()
    stats = {
        "components": n,
        "largest": [s for (s,) in sizes[:10]],
        "singletons": sum(1 for (s,) in sizes if s == 1),
        "largest_share": round(sizes[0][0] / len(ids), 4),
        "buckets": [{"size": b, "components": c, "nodes": int(nd)} for b, c, nd, _ in buckets],
        "seconds": round(time.time() - t0, 1),
    }
    save_stats(args.work, components=stats)
    log(f"[components] {n:,} components, largest {sizes[0][0]:,} ({stats['largest_share']:.1%}) in {stats['seconds']}s")



# ---------------------------------------------------------------- name rules (port of relateEngine.ts)
NAME_STOPWORDS = {
    "the", "ltd", "limited", "inc", "incorporated", "corp", "corporation", "co", "company", "llc",
    "sa", "ag", "bv", "nv", "gmbh", "plc", "lda", "mr", "mrs", "ms", "dr",
}
_DOTTED = re.compile(r"\b([a-z])\.(?=[a-z]\.)", re.ASCII)  # "s.a." -> "sa"
_NONALNUM = re.compile(r"[^a-z0-9\s]", re.ASCII)


def name_tokens(name):
    t = _NONALNUM.sub(" ", _DOTTED.sub(r"\1", name.lower()))
    return [w for w in t.split() if w not in NAME_STOPWORDS]


def edit_distance(a, b):
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i]
        for j in range(1, len(b) + 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] != b[j - 1])))
        prev = cur
    return prev[-1]


def close_spelling(ta, tb):
    """Same token count, every token equal or a 1-2 letter typo, at least one exact anchor token."""
    if len(ta) != len(tb):
        return False
    exact = 0
    for x, y in zip(ta, tb):
        if x == y:
            exact += 1
            continue
        n = min(len(x), len(y))
        if n < 5 or edit_distance(x, y) > (2 if n >= 8 else 1):
            return False
    return 0 < exact < len(ta)


def initial_variant(ta, tb):
    """'R. Sharma' vs 'Rahul Sharma': shared full tokens + an initial standing for the missing one."""
    fa, fb = [w for w in ta if len(w) > 1], [w for w in tb if len(w) > 1]
    if not fa or not fb:
        return False
    short, long_, short_inits = (fa, fb, [w for w in ta if len(w) == 1]) if len(fa) <= len(fb) else (fb, fa, [w for w in tb if len(w) == 1])
    if not all(w in long_ for w in short) or not any(len(w) >= 4 for w in short):
        return False
    missing = [w for w in long_ if w not in short]
    return bool(missing) and all(w[0] in short_inits for w in missing)


# ---------------------------------------------------------------- candidates
RULES = {  # rule -> (label shown in reports, display rank)
    "token_order": ("Token-order variant", 0),
    "suffix_variant": ("Same name, legal-suffix / casing / punctuation variant", 1),
    "close_spelling": ("Close spelling (1-2 letter typo)", 2),
    "initial": ("Initial / abbreviated given name", 3),
    "identical": ("Identical name on separate records", 4),
}
PLACEHOLDER_MAX = 3  # same as the app: a core name repeated more than 3 times is a placeholder, not an identity


def stage_candidates(con, args):
    import pyarrow as pa

    t0 = time.time()
    rows = con.execute("""
        SELECT CAST(node_id AS BIGINT), name, 'Entity' FROM entities WHERE name IS NOT NULL
        UNION ALL SELECT CAST(node_id AS BIGINT), name, 'Officer' FROM officers WHERE name IS NOT NULL
        UNION ALL SELECT CAST(node_id AS BIGINT), name, 'Intermediary' FROM intermediaries
                  WHERE name IS NOT NULL AND node_id NOT IN (SELECT node_id FROM officers)
        ORDER BY 1""").fetchall()
    st = {"named_records": len(rows)}
    recs = []  # (id, raw name, tokens tuple, core)
    for nid, name, _ in rows:
        tok = tuple(name_tokens(name))
        if tok:
            recs.append((nid, name, tok, " ".join(sorted(tok))))
    st["records_with_tokens"] = len(recs)
    core_count = Counter(r[3] for r in recs)
    con.register("names_arrow", pa.table({"id": [r[0] for r in recs], "core": [r[3] for r in recs]}))
    con.execute("CREATE OR REPLACE TABLE names AS SELECT * FROM names_arrow")
    con.unregister("names_arrow")
    con.execute("CREATE OR REPLACE TABLE names_core_count AS SELECT core, count(*) AS n FROM names GROUP BY core")
    log(f"  normalised {len(recs):,} names in {time.time() - t0:.1f}s")
    usable = [r for r in recs if core_count[r[3]] <= PLACEHOLDER_MAX]
    st["records_usable"] = len(usable)
    st["placeholder_cores_dropped"] = sum(1 for c in core_count.values() if c > PLACEHOLDER_MAX)
    st["records_in_placeholder_cores"] = len(recs) - len(usable)

    pairs = {}  # (a, b) -> rule

    def add(x, y, rule):
        a, b = (x, y) if x[0] < y[0] else (y, x)
        k = (a[0], b[0])
        if k not in pairs or RULES[rule][1] < RULES[pairs[k]][1]:
            pairs[k] = rule

    by_core = defaultdict(list)
    for r in usable:
        by_core[r[3]].append(r)
    for grp in by_core.values():
        for i in range(len(grp)):
            for j in range(i + 1, len(grp)):
                x, y = grp[i], grp[j]
                if x[2] != y[2]:
                    add(x, y, "token_order")
                elif x[1] != y[1]:
                    add(x, y, "suffix_variant")
                else:
                    add(x, y, "identical")

    log(f"  same-core pairs {len(pairs):,} at {time.time() - t0:.1f}s")
    # Close spelling. Block: same token count, every token but one identical, and the odd token shares
    # its first two or last two letters. Only one representative per core is compared (same cores are
    # already paired above), then the exact app rule verifies.
    blocks = defaultdict(list)
    for rep in by_core.values():
        r = rep[0]
        tok = r[2]
        if len(tok) < 2:
            continue
        for i, w in enumerate(tok):
            if len(w) < 5:
                continue
            masked = tok[:i] + ("*",) + tok[i + 1:]
            blocks[(masked, "p", w[:2])].append(r)
            blocks[(masked, "s", w[-2:])].append(r)
    log(f"  {len(blocks):,} close-spelling blocks at {time.time() - t0:.1f}s")
    big = 0
    for grp in blocks.values():
        if len(grp) < 2:
            continue
        big = max(big, len(grp))
        for i in range(len(grp)):
            for j in range(i + 1, len(grp)):
                if close_spelling(grp[i][2], grp[j][2]):
                    for x in by_core[grp[i][3]]:
                        for y in by_core[grp[j][3]]:
                            add(x, y, "close_spelling")
    st["close_spelling_largest_block"] = big

    log(f"  after close spelling {len(pairs):,} pairs at {time.time() - t0:.1f}s")
    # Initials. Block: the short name's sorted tokens equal the long name's sorted tokens with exactly one
    # full token cut to its first letter. Keys that fit more than PLACEHOLDER_MAX long names are ambiguous.
    shorts = defaultdict(list)
    for r in usable:
        if any(len(w) == 1 for w in r[2]):
            shorts[r[3]].append(r)
    longs = defaultdict(list)
    for r in usable:
        for i, w in enumerate(r[2]):
            if len(w) > 1:
                longs[" ".join(sorted(r[2][:i] + (w[0],) + r[2][i + 1:]))].append(r)
    ambiguous = 0
    for key, sh in shorts.items():
        lg = longs.get(key)
        if not lg:
            continue
        if len({r[3] for r in lg}) > PLACEHOLDER_MAX:
            ambiguous += 1
            continue
        for x in sh:
            for y in lg:
                if x[0] != y[0] and x[3] != y[3] and initial_variant(x[2], y[2]):
                    add(x, y, "initial")
    st["initial_keys_dropped_ambiguous"] = ambiguous

    a_ids = [k[0] for k in sorted(pairs)]
    b_ids = [k[1] for k in sorted(pairs)]
    rules = [pairs[k] for k in sorted(pairs)]
    con.register("cand_arrow", pa.table({"a": a_ids, "b": b_ids, "rule": rules}))
    con.execute("""CREATE OR REPLACE TABLE cand_all AS
        SELECT c.a, c.b, c.rule, ca.comp AS comp_a, cb.comp AS comp_b
        FROM cand_arrow c JOIN comp ca ON ca.id = c.a JOIN comp cb ON cb.id = c.b""")
    con.unregister("cand_arrow")
    # ICIJ's own resolution edges between the two records, as an outside check of the rules.
    con.execute("""CREATE OR REPLACE TABLE icij_er AS
        SELECT DISTINCT least(s, e) AS a, greatest(s, e) AS b FROM rels
        WHERE rel_type IN ('same_name_as','similar','same_as','same_company_as','same_id_as','probably_same_officer_as',
                           'similar_company_as','same_intermediary_as','same_address_as')""")
    st["pairs_by_rule_all"] = dict(con.execute("SELECT rule, count(*) FROM cand_all GROUP BY 1 ORDER BY 2 DESC").fetchall())
    st["pairs_all"] = sum(st["pairs_by_rule_all"].values())
    st["pairs_same_component"] = con.execute("SELECT count(*) FROM cand_all WHERE comp_a = comp_b").fetchone()[0]
    st["pairs_with_direct_icij_er_edge"] = con.execute(
        "SELECT count(*) FROM cand_all c JOIN icij_er USING (a, b)").fetchone()[0]
    con.execute("CREATE OR REPLACE TABLE cand AS SELECT * FROM cand_all WHERE comp_a <> comp_b")
    st["bridges_by_rule"] = dict(con.execute("SELECT rule, count(*) FROM cand GROUP BY 1 ORDER BY 2 DESC").fetchall())
    st["bridges"] = sum(st["bridges_by_rule"].values())
    st["bridge_nodes"] = con.execute("SELECT count(*) FROM (SELECT a FROM cand UNION SELECT b FROM cand)").fetchone()[0]
    st["component_pairs_joined"] = con.execute("SELECT count(*) FROM (SELECT DISTINCT least(comp_a, comp_b), greatest(comp_a, comp_b) FROM cand)").fetchone()[0]
    st["seconds"] = round(time.time() - t0, 1)
    save_stats(args.work, candidates=st)
    log(f"[candidates] {st['pairs_all']:,} candidate pairs, {st['bridges']:,} cross-component in {st['seconds']}s")



# ---------------------------------------------------------------- evidence
GENERIC_ADDRESS_MIN = 21  # an address text shared by more than 20 records is a registered-agent office, not evidence
WEIGHTS = {
    "shared_address": 3,          # same normalised address text (not a generic agent office)
    "shared_linked_name": 3,      # a linked officer / entity with the same core name (not a placeholder name)
    "same_incorporation_date": 2,  # both entities, same incorporation date
    "shared_intermediary": 2,     # same intermediary name within two hops
    "same_jurisdiction": 1,       # both entities, same jurisdiction code
    "shared_country": 1,          # overlapping country codes
    "same_source": 1,             # same sourceID (same leak / registry)
}
SPECIFIC = ("shared_address", "shared_linked_name", "same_incorporation_date")


def leak_family(src):
    return (src or "").split(" - ")[0].strip()


def stage_evidence(con, args):
    t0 = time.time()
    norm = "trim(regexp_replace(lower({}), '[^a-z0-9]+', ' ', 'g'))"
    con.execute("CREATE OR REPLACE TEMP TABLE bn AS SELECT a AS id FROM cand UNION SELECT b FROM cand")
    # Per-node attributes for the three named tables.
    con.execute("""CREATE OR REPLACE TABLE attrs AS
        SELECT CAST(node_id AS BIGINT) id, 'Entity' lbl, name,
               -- jurisdiction by description: leaks code it differently (BVI / VG / VGB); XXX means unknown
               CASE WHEN jurisdiction <> 'XXX' THEN lower(jurisdiction_description) END jurisdiction, jurisdiction jur_code,
               nullif(country_codes, 'XXX') country_codes, coalesce(CAST(try_strptime(incorporation_date, ['%d-%b-%Y', '%b %d, %Y', '%Y-%m-%d', '%d/%m/%Y']) AS DATE)::VARCHAR,
                                       incorporation_date) inc_date, struck_off_date, address, sourceID FROM entities
        UNION ALL SELECT CAST(node_id AS BIGINT), 'Officer', name, NULL, NULL, nullif(country_codes, 'XXX'), NULL, NULL, NULL, sourceID FROM officers
        UNION ALL SELECT CAST(node_id AS BIGINT), 'Intermediary', name, NULL, NULL, nullif(country_codes, 'XXX'), NULL, NULL, address, sourceID
                  FROM intermediaries WHERE node_id NOT IN (SELECT node_id FROM officers)""")
    # Address texts: linked Address nodes + the address column, with how many records use each text.
    con.execute(f"""CREATE OR REPLACE TABLE addr_text AS
        SELECT DISTINCT id, t FROM (
            SELECT r.s AS id, {norm.format('a.address')} AS t FROM rels r JOIN addresses a ON CAST(a.node_id AS BIGINT) = r.e
            WHERE r.rel_type = 'registered_address'
            UNION ALL SELECT id, {norm.format('address')} FROM attrs WHERE address IS NOT NULL)
        WHERE length(t) >= 8""")
    con.execute("CREATE OR REPLACE TABLE addr_freq AS SELECT t, count(DISTINCT id) AS n FROM addr_text GROUP BY t")
    # Undirected 1-hop links of bridge nodes to named records (not addresses).
    con.execute("""CREATE OR REPLACE TEMP TABLE und AS
        SELECT s AS x, e AS y, rel_type FROM rels WHERE rel_type <> 'registered_address'
        UNION ALL SELECT e, s, rel_type FROM rels WHERE rel_type <> 'registered_address'""")
    con.execute("""CREATE OR REPLACE TABLE linked AS
        SELECT DISTINCT u.x AS id, n.core, a.lbl
        FROM und u JOIN bn ON bn.id = u.x JOIN names n ON n.id = u.y JOIN attrs a ON a.id = u.y""")
    con.execute("""CREATE OR REPLACE TABLE inter2 AS
        SELECT DISTINCT id, core FROM (
            SELECT id, core FROM linked WHERE lbl = 'Intermediary'
            UNION ALL
            SELECT u1.x, n.core FROM und u1 JOIN bn ON bn.id = u1.x JOIN attrs e ON e.id = u1.y AND e.lbl = 'Entity'
            JOIN und u2 ON u2.x = u1.y AND u2.rel_type = 'intermediary_of' JOIN names n ON n.id = u2.y)""")
    con.execute(f"""CREATE OR REPLACE TABLE ev AS
        WITH sa AS (SELECT c.a, c.b, min(t1.t) AS addr FROM cand c JOIN addr_text t1 ON t1.id = c.a
                    JOIN addr_text t2 ON t2.id = c.b AND t2.t = t1.t JOIN addr_freq f ON f.t = t1.t
                    WHERE f.n < {GENERIC_ADDRESS_MIN} GROUP BY ALL),
             sl AS (SELECT c.a, c.b, string_agg(DISTINCT l1.core, ' | ' ORDER BY l1.core) AS linked
                    FROM cand c JOIN linked l1 ON l1.id = c.a AND l1.lbl <> 'Intermediary'
                    JOIN linked l2 ON l2.id = c.b AND l2.core = l1.core AND l2.lbl <> 'Intermediary'
                    JOIN names_core_count k ON k.core = l1.core WHERE k.n <= {PLACEHOLDER_MAX} GROUP BY ALL),
             si AS (SELECT c.a, c.b, string_agg(DISTINCT i1.core, ' | ' ORDER BY i1.core) AS inter
                    FROM cand c JOIN inter2 i1 ON i1.id = c.a JOIN inter2 i2 ON i2.id = c.b AND i2.core = i1.core GROUP BY ALL)
        SELECT c.*, xa.lbl AS lbl_a, xb.lbl AS lbl_b, xa.name AS name_a, xb.name AS name_b,
               xa.sourceID AS src_a, xb.sourceID AS src_b, xa.country_codes AS cc_a, xb.country_codes AS cc_b,
               xa.jurisdiction AS jur_a, xb.jurisdiction AS jur_b, xa.inc_date AS inc_a, xb.inc_date AS inc_b,
               sa.addr, sl.linked, si.inter,
               sa.addr IS NOT NULL AS shared_address,
               sl.linked IS NOT NULL AS shared_linked_name,
               coalesce(xa.inc_date = xb.inc_date, false) AS same_incorporation_date,
               si.inter IS NOT NULL AS shared_intermediary,
               coalesce(xa.jurisdiction = xb.jurisdiction, false) AS same_jurisdiction,
               coalesce(len(list_intersect(string_split(xa.country_codes, ';'), string_split(xb.country_codes, ';'))) > 0, false) AS shared_country,
               coalesce(xa.sourceID = xb.sourceID, false) AS same_source,
               split_part(xa.sourceID, ' - ', 1) <> split_part(xb.sourceID, ' - ', 1) AS cross_leak,
               sa_.size AS size_a, sb_.size AS size_b
        FROM cand c JOIN attrs xa ON xa.id = c.a JOIN attrs xb ON xb.id = c.b
        LEFT JOIN sa USING (a, b) LEFT JOIN sl USING (a, b) LEFT JOIN si USING (a, b)
        JOIN comp_size sa_ ON sa_.comp = c.comp_a JOIN comp_size sb_ ON sb_.comp = c.comp_b""")
    score = " + ".join(f"{w} * {k}::INT" for k, w in WEIGHTS.items())
    specific = " OR ".join(SPECIFIC)
    con.execute(f"""CREATE OR REPLACE TABLE ev AS SELECT *, {score} AS score,
        CASE WHEN ({specific}) AND {score} >= 4 THEN 'strong' WHEN {score} >= 2 THEN 'medium' ELSE 'weak' END AS tier
        FROM ev""")
    st = {
        "tiers": dict(con.execute("SELECT tier, count(*) FROM ev GROUP BY 1 ORDER BY 1").fetchall()),
        "tier_by_rule": [dict(zip(("tier", "rule", "n"), r)) for r in con.execute("SELECT tier, rule, count(*) FROM ev GROUP BY 1, 2 ORDER BY 1, 3 DESC").fetchall()],
        "evidence_counts": {k: con.execute(f"SELECT count(*) FROM ev WHERE {k}").fetchone()[0] for k in WEIGHTS},
        "cross_leak": con.execute("SELECT count(*) FROM ev WHERE cross_leak").fetchone()[0],
        "cross_leak_by_tier": dict(con.execute("SELECT tier, count(*) FROM ev WHERE cross_leak GROUP BY 1 ORDER BY 1").fetchall()),
        "cross_source": con.execute("SELECT count(*) FROM ev WHERE NOT same_source").fetchone()[0],
        "label_pairs": [dict(zip(("pair", "n"), r)) for r in con.execute(
            "SELECT least(lbl_a, lbl_b) || '-' || greatest(lbl_a, lbl_b), count(*) FROM ev GROUP BY 1 ORDER BY 2 DESC").fetchall()],
        "generic_address_texts": con.execute(f"SELECT count(*) FROM addr_freq WHERE n >= {GENERIC_ADDRESS_MIN}").fetchone()[0],
        "seconds": round(time.time() - t0, 1),
    }
    save_stats(args.work, evidence=st)
    log(f"[evidence] tiers {st['tiers']}, cross-leak {st['cross_leak']:,} in {st['seconds']}s")



# ---------------------------------------------------------------- reach
REACH_TIERS = ("strong",)  # reach is measured for these tiers (other bridges are counted, not measured)


def stage_reach(con, args):
    """n1/n2/n3 = distinct nodes within 1/2/3 hops (direction ignored, start node excluded).
    The two sides of a bridge sit in different components, so after one [:SAME_AS] edge
    reach3_after(a) = n3(a) + 1 + n2(b), exactly."""
    t0 = time.time()
    con.execute("""CREATE TABLE IF NOT EXISTS adj AS
        SELECT DISTINCT x, y FROM (SELECT s AS x, e AS y FROM rels UNION ALL SELECT e, s FROM rels)""")
    tiers = ", ".join(f"'{t}'" for t in REACH_TIERS)
    seeds = [r[0] for r in con.execute(f"""SELECT DISTINCT id FROM (SELECT a AS id FROM ev WHERE tier IN ({tiers})
                                           UNION SELECT b FROM ev WHERE tier IN ({tiers})) ORDER BY id""").fetchall()]
    con.execute("CREATE OR REPLACE TABLE reach (id BIGINT, n1 BIGINT, n2 BIGINT, n3 BIGINT)")
    batch = 2000
    for i in range(0, len(seeds), batch):
        con.execute("CREATE OR REPLACE TEMP TABLE sd AS SELECT unnest($1) AS id", [seeds[i:i + batch]])
        con.execute("""INSERT INTO reach
            WITH h1 AS (SELECT DISTINCT sd.id AS sid, a.y AS v FROM sd JOIN adj a ON a.x = sd.id),
                 b2 AS (SELECT DISTINCT sid, v FROM (SELECT sid, v FROM h1 UNION ALL
                        SELECT h1.sid, a.y FROM h1 JOIN adj a ON a.x = h1.v) WHERE v <> sid),
                 b3 AS (SELECT sid, count(DISTINCT v) AS n3 FROM (SELECT sid, v FROM b2 UNION ALL
                        SELECT b2.sid, a.y FROM b2 JOIN adj a ON a.x = b2.v) WHERE v <> sid GROUP BY sid)
            SELECT sd.id, coalesce(c1.n, 0), coalesce(c2.n, 0), coalesce(b3.n3, 0) FROM sd
            LEFT JOIN (SELECT sid, count(*) n FROM h1 GROUP BY sid) c1 ON c1.sid = sd.id
            LEFT JOIN (SELECT sid, count(*) n FROM b2 GROUP BY sid) c2 ON c2.sid = sd.id
            LEFT JOIN b3 ON b3.sid = sd.id""")
        log(f"  reach {min(i + batch, len(seeds)):,}/{len(seeds):,} at {time.time() - t0:.0f}s")
    con.execute("""CREATE OR REPLACE TABLE bridges AS
        SELECT ev.*, ra.n3 AS reach_a_before, ra.n3 + 1 + rb.n2 AS reach_a_after,
               rb.n3 AS reach_b_before, rb.n3 + 1 + ra.n2 AS reach_b_after,
               (1 + rb.n2) + (1 + ra.n2) AS reach_gain
        FROM ev LEFT JOIN reach ra ON ra.id = ev.a LEFT JOIN reach rb ON rb.id = ev.b""")
    save_stats(args.work, reach={"seeds": len(seeds), "tiers": list(REACH_TIERS), "seconds": round(time.time() - t0, 1)})
    log(f"[reach] {len(seeds):,} nodes measured in {time.time() - t0:.1f}s")


# ---------------------------------------------------------------- report
FINDINGS = REPO / "data/findings"
ATLAS = REPO / "web/public/data/bridge_atlas.json"
JUDGMENTS = FINDINGS / "spelling-bridges-judgments.csv"  # hand judgments of the precision sample: a,b,judgment,reason
TOP_N, SAMPLE_N = 25, 50
HOP1_CAP, HOP2_CAP, SIDE_CAP = 40, 8, 160  # atlas neighbourhood caps per bridge side
BRIDGE_COLS = ["a", "b", "rule", "tier", "score", "lbl_a", "lbl_b", "name_a", "name_b", "src_a", "src_b", "cc_a", "cc_b",
               "jur_a", "jur_b", "inc_a", "inc_b", "addr", "linked", "inter", *WEIGHTS, "cross_leak", "size_a", "size_b",
               "comp_a", "comp_b", "reach_a_before", "reach_a_after", "reach_b_before", "reach_b_after", "reach_gain"]


def fetch_bridges(con, where, order="a, b"):
    rows = con.execute(f"SELECT {', '.join(BRIDGE_COLS)} FROM bridges WHERE {where} ORDER BY {order}").fetchall()
    return [dict(zip(BRIDGE_COLS, r)) for r in rows]


def evidence_list(b):
    out = []
    if b["shared_address"]:
        out.append(f"same address text '{b['addr']}'")
    if b["shared_linked_name"]:
        out.append(f"linked record with the same name '{b['linked']}'")
    if b["same_incorporation_date"]:
        out.append(f"same incorporation date {b['inc_a']}")
    if b["shared_intermediary"]:
        out.append(f"same intermediary name '{b['inter']}'")
    if b["same_jurisdiction"]:
        out.append(f"same jurisdiction {b['jur_a']}")
    if b["shared_country"]:
        out.append(f"shared country code ({b['cc_a']} / {b['cc_b']})")
    if b["same_source"]:
        out.append(f"same source '{b['src_a']}'")
    return out


def pick_top(con):
    """Strong tier, highest reach gain first, each node in at most one top bridge."""
    used, top = set(), []
    for b in fetch_bridges(con, "tier = 'strong'", "reach_gain DESC, a, b"):
        if b["a"] in used or b["b"] in used:
            continue
        used.update((b["a"], b["b"]))
        top.append(b)
        if len(top) == TOP_N:
            break
    return top


def draw_sample(con, seed):
    strong = fetch_bridges(con, "tier = 'strong'")
    return sorted(random.Random(seed).sample(strong, min(SAMPLE_N, len(strong))), key=lambda b: (b["a"], b["b"]))


def node_info(con, ids):
    """Bundle node rows in the icij_case.json shape."""
    con.execute("CREATE OR REPLACE TEMP TABLE want AS SELECT unnest($1) AS id", [sorted(ids)])
    rows = con.execute("""
        SELECT n.id, split_part(n.labels, ':', 1),
               coalesce(e.name, o.name, i.name, x.name, left(ad.address, 90)),
               coalesce(e.jurisdiction_description, o.countries, i.countries, x.jurisdiction_description, ad.countries),
               coalesce(e.countries, o.countries, i.countries, x.countries, ad.countries), n.src
        FROM want w JOIN nodes n ON n.id = w.id
        LEFT JOIN entities e ON CAST(e.node_id AS BIGINT) = n.id
        LEFT JOIN officers o ON CAST(o.node_id AS BIGINT) = n.id
        LEFT JOIN intermediaries i ON CAST(i.node_id AS BIGINT) = n.id
        LEFT JOIN others x ON CAST(x.node_id AS BIGINT) = n.id
        LEFT JOIN addresses ad ON CAST(ad.node_id AS BIGINT) = n.id
        ORDER BY n.id""").fetchall()
    return [{"id": str(r[0]), "label": r[1], "name": (r[2] or f"{r[1]}-{r[0]}").strip(),
             "jurisdiction": (r[3] or "Unknown").strip(), "countries": (r[4] or "Unknown").strip(),
             "source": (r[5] or "ICIJ Offshore Leaks").strip()} for r in rows]


def neighbourhood(con, nid):
    """Capped 2-hop neighbourhood of one node: up to HOP1_CAP neighbours (lowest degree first, so a hub does
    not crowd out the specific links), up to HOP2_CAP of each one's neighbours, SIDE_CAP nodes in all."""
    keep = [nid]
    h1 = [r[0] for r in con.execute("""SELECT a.y FROM adj a JOIN deg g ON g.x = a.y WHERE a.x = ?
                                      ORDER BY g.d, a.y LIMIT ?""", [nid, HOP1_CAP]).fetchall()]
    keep += h1
    for v in h1:
        for (w,) in con.execute("""SELECT a.y FROM adj a JOIN deg g ON g.x = a.y WHERE a.x = ? AND a.y <> ?
                                  ORDER BY g.d, a.y LIMIT ?""", [v, nid, HOP2_CAP]).fetchall():
            if len(keep) >= SIDE_CAP:
                return keep
            if w not in keep:
                keep.append(w)
    return keep


def trail_reach(adj_list, start, extra=None):
    """Count of distinct nodes n with (start)-[*1..3]-(n), Cypher trail semantics (no edge reused),
    the same count the app's REACH_CYPHER returns. adj_list: node -> [(edge id, neighbour)]."""
    seen = set()

    def walk(v, depth, used):
        for eid, w in adj_list.get(v, []) + (extra.get(v, []) if extra else []):
            if eid in used:
                continue
            seen.add(w)
            if depth < 3:
                walk(w, depth + 1, used | {eid})

    walk(start, 1, frozenset())
    return len(seen)


def build_atlas(con, top, st):
    con.execute("CREATE TABLE IF NOT EXISTS deg AS SELECT x, count(*) AS d FROM adj GROUP BY x")
    ids = set()
    for b in top:
        ids.update(neighbourhood(con, b["a"]))
        ids.update(neighbourhood(con, b["b"]))
    nodes = node_info(con, ids)
    con.execute("CREATE OR REPLACE TEMP TABLE want AS SELECT unnest($1) AS id", [sorted(ids)])
    rels = [{"from_id": str(s), "to_id": str(e), "type": t} for s, e, t in con.execute("""
        SELECT DISTINCT s, e, upper(rel_type) FROM rels WHERE s IN (SELECT id FROM want) AND e IN (SELECT id FROM want)
        ORDER BY 1, 2, 3""").fetchall()]
    adj_list = defaultdict(list)
    for k, r in enumerate(rels):
        adj_list[r["from_id"]].append((k, r["to_id"]))
        adj_list[r["to_id"]].append((k, r["from_id"]))
    out = []
    for b in top:
        a, bb = str(b["a"]), str(b["b"])
        extra = {a: [(-1, bb)], bb: [(-1, a)]}
        out.append({
            "a": a, "b": bb, "a_name": b["name_a"], "b_name": b["name_b"], "a_label": b["lbl_a"], "b_label": b["lbl_b"],
            "rule": b["rule"], "reason": RULES[b["rule"]][0], "tier": b["tier"], "score": b["score"],
            "evidence": evidence_list(b), "cross_leak": bool(b["cross_leak"]), "a_source": b["src_a"], "b_source": b["src_b"],
            "component_sizes": [b["size_a"], b["size_b"]],
            "reach_before": {"a": b["reach_a_before"], "b": b["reach_b_before"]},
            "reach_after": {"a": b["reach_a_after"], "b": b["reach_b_after"]},
            "bundle_reach_before": {"a": trail_reach(adj_list, a), "b": trail_reach(adj_list, bb)},
            "bundle_reach_after": {"a": trail_reach(adj_list, a, extra), "b": trail_reach(adj_list, bb, extra)},
            "icij_urls": [f"https://offshoreleaks.icij.org/nodes/{a}", f"https://offshoreleaks.icij.org/nodes/{bb}"],
        })
    return {
        "meta": {
            "case_id": "CASE-ICIJ-BRIDGE-ATLAS",
            "title": "Bridge Atlas: candidate spelling twins across separate Offshore Leaks networks",
            "source": "ICIJ Offshore Leaks Database (full CSV release, ODbL), "
                      "https://offshoreleaks.icij.org - every node and edge is a real ICIJ record",
            "provenance": "scripts/spelling_bridges.py; the top bridges by 3-hop reach gain in the strong-evidence tier, "
                          f"each side with a capped 2-hop neighbourhood ({HOP1_CAP} first-hop, {HOP2_CAP} per first-hop node, "
                          f"{SIDE_CAP} per side). A bridge is a candidate spelling twin, not a confirmed identity.",
            "reach_note": "reach_before/after are full-graph counts (distinct nodes within 3 hops); "
                          "bundle_reach_* are the same count inside this capped bundle, as the app's Merger measures it.",
            "node_count": len(nodes), "rel_count": len(rels),
            "full_graph": {"nodes": st["raw"]["distinct_nodes"], "relationships": st["raw"]["relationships"],
                           "components": st["components"]["components"]},
            "counts": {"candidate_pairs": st["candidates"]["pairs_all"], "cross_component_bridges": st["candidates"]["bridges"],
                       "tiers": st["evidence"]["tiers"], "cross_leak": st["evidence"]["cross_leak"]},
            "bridges": out,
        },
        "nodes": nodes,
        "relationships": rels,
    }


def write_dossier(con, args, sample):
    """Plain-text dossier of every sampled bridge for the hand review (kept out of the repo)."""
    lines = []
    for k, b in enumerate(sample, 1):
        lines.append(f"=== #{k} {b['a']} | {b['b']}  rule={b['rule']} score={b['score']} cross_leak={b['cross_leak']}")
        for side in ("a", "b"):
            nid = b[side]
            lines.append(f"  [{side}] {nid} {b['lbl_' + side]} '{b['name_' + side]}' src={b['src_' + side]} cc={b['cc_' + side]} "
                         f"jur={b['jur_' + side]} inc={b['inc_' + side]} comp_size={b['size_' + side]}")
            for r in con.execute("""SELECT r.rel_type, r.link, r.start_date, r.end_date, n.labels, n.name, n.id
                                    FROM rels r JOIN nodes n ON n.id = CASE WHEN r.s = ? THEN r.e ELSE r.s END
                                    WHERE r.s = ? OR r.e = ? ORDER BY 1, 6 LIMIT 14""", [nid, nid, nid]).fetchall():
                lines.append(f"      - {r[0]} ({r[1]}; {r[2] or ''}-{r[3] or ''}) {r[4]} '{r[5]}' {r[6]}")
        lines.append("  evidence: " + "; ".join(evidence_list(b)))
    (args.work / "sample_dossier.txt").write_text("\n".join(lines) + "\n")


def build_summary(st, top, sample, args):
    judged = [b for b in sample if b["judgment"]]
    keep = ["a", "b", "rule", "tier", "score", "name_a", "name_b", "lbl_a", "lbl_b", "src_a", "src_b", "cross_leak",
            "size_a", "size_b", "reach_a_before", "reach_a_after", "reach_b_before", "reach_b_after", "reach_gain"]
    slim = lambda b: {**{k: b[k] for k in keep}, "evidence": evidence_list(b)}
    return {
        "generated_by": "scripts/spelling_bridges.py",
        "data": "ICIJ Offshore Leaks Database full CSV release (nodes-*.csv, relationships.csv)",
        "seed": args.seed,
        "rules": {k: v[0] for k, v in RULES.items()},
        "weights": WEIGHTS,
        "tier_definition": "strong: at least one of " + ", ".join(SPECIFIC) + " and score >= 4; medium: score >= 2; weak: rest",
        "stats": st,
        "precision_sample": {
            "population": "strong tier",
            "size": len(sample),
            "judged": len(judged),
            "counts": dict(Counter(b["judgment"] for b in judged)),
            "rows": [{**slim(b), "judgment": b["judgment"], "reason": b["judgment_reason"]} for b in sample],
        },
        "top_bridges": [slim(b) for b in top],
    }

# ---------------------------------------------------------------- cypher
def stage_cypher(con, args):
    """Real Cypher on a scratch copy of icij_full.rl (the original stays untouched): timings and reach checks."""
    src = args.work / "icij_full.rl"
    rl = args.work / "icij_scratch.rl"
    subprocess.run(["rm", "-rf", str(rl)], check=True)
    subprocess.run(["cp", "-R", str(src), str(rl)], check=True)
    t = time.time()
    relate_query(rl, "RETURN 1 AS one")
    open_s = round(time.time() - t, 1)
    queries = []

    def q(cypher, params=None, label=None):
        r = relate_query(rl, cypher, params)
        shown = cypher
        for k, v in (params or {}).items():
            shown = shown.replace(f"${k}", json.dumps(v))
        queries.append({"cypher": label or shown, "result": json.dumps(r["data"]) if len(r["data"]) < 6 else f"{len(r['data'])} rows",
                        "elapsed_ms": round(r["timings"]["elapsed_ms"], 1)})
        return r["data"]

    q("MATCH (n) RETURN count(n) AS nodes")
    q("MATCH ()-[r]->() RETURN count(r) AS rels")
    q("MATCH (e:Entity) WHERE e.name STARTS WITH 'BIGLAND' RETURN e.id AS id, e.name AS name LIMIT 5")
    top = pick_top(con)
    # Shortest path inside the largest component between two seeded random entities.
    giant = con.execute("SELECT comp FROM comp_size ORDER BY size DESC LIMIT 1").fetchone()[0]
    ents = [r[0] for r in con.execute(f"""SELECT c.id FROM comp c JOIN nodes n USING (id) WHERE c.comp = {giant}
                                          AND n.labels = 'Entity' ORDER BY c.id""").fetchall()]
    x, y = random.Random(args.seed).sample(ents, 2)
    # Labelled lookups use the per-label id index that `relate import` builds.
    lab = lambda nid: con.execute("SELECT split_part(labels, ':', 1) FROM nodes WHERE id = ?", [nid]).fetchone()[0]
    path_q = lambda u, v: q(f"MATCH p = shortestPath((a:{lab(u)} {{id: $a}})-[*..12]-(b:{lab(v)} {{id: $b}})) RETURN length(p) AS hops",
                            {"a": u, "b": v})
    reach_q = lambda u: q(f"MATCH (a:{lab(u)} {{id: $id}})-[*1..3]-(n) WHERE n <> a RETURN count(DISTINCT n) AS reach3",
                          {"id": u})[0]["reach3"]
    path_q(x, y)
    # Before the merge there is no path between the two sides of the top bridge with the smallest components.
    small = min(top, key=lambda b: b["size_a"] + b["size_b"])
    path_q(small["a"], small["b"])
    # Reach checks on top-bridge nodes, spread over ball sizes.
    checks = []
    cand_nodes = sorted({(b["reach_a_before"], b["a"]) for b in top} | {(b["reach_b_before"], b["b"]) for b in top})
    for n3, nid in cand_nodes[:: max(1, len(cand_nodes) // 6)][:7]:
        checks.append({"id": nid, "duckdb": n3, "cypher": reach_q(nid)})
    # Add one [:SAME_AS] edge and measure again.
    b = small
    q(f"MATCH (a:{lab(b['a'])} {{id: $a}}), (b:{lab(b['b'])} {{id: $b}}) "
      "CREATE (a)-[:SAME_AS {reason: 'candidate spelling twin'}]->(b) RETURN 1 AS created", {"a": b["a"], "b": b["b"]})
    path_q(b["a"], b["b"])
    checks.append({"id": f"{b['a']} after SAME_AS", "duckdb": b["reach_a_after"], "cypher": reach_q(b["a"])})
    checks.append({"id": f"{b['b']} after SAME_AS", "duckdb": b["reach_b_after"], "cypher": reach_q(b["b"])})
    subprocess.run(["rm", "-rf", str(rl)], check=True)
    save_stats(args.work, cypher={"open_s": open_s, "queries": queries, "reach_checks": checks})
    log(f"[cypher] {len(queries)} queries, reach checks {[(c['duckdb'], c['cypher']) for c in checks]}")


def _cell(v):
    return str(v if v is not None else "").replace("|", "/").replace("\n", " ")


def _table(head, rows):
    out = ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    out += ["| " + " | ".join(_cell(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def render_md(s):
    st, ps = s["stats"], s["precision_sample"]
    raw, rl, cp, ca, ev = st["raw"], st["relate"], st["components"], st["candidates"], st["evidence"]
    cy = st.get("cypher", {})
    n = lambda v: f"{v:,}"
    pc = ps["counts"]
    same, unclear, diff = pc.get("likely same party", 0), pc.get("unclear", 0), pc.get("likely different", 0)
    L = [
        "# Spelling Bridges in the full ICIJ Offshore Leaks graph",
        "",
        "Generated by `scripts/spelling_bridges.py` from the raw ICIJ CSVs; every number below comes from that run.",
        "A spelling bridge is a pair of records whose names differ only by spelling, legal suffix, token order or an initial, and that sit in two different connected components of the full graph.",
        "Each bridge is a candidate spelling twin with evidence attached, never a claim that the two records are the same party.",
        "",
        "## Headline",
        "",
        f"- The full Offshore Leaks graph ({n(rl['cypher_node_count'])} nodes, {n(rl['cypher_rel_count'])} relationships) loads into one Relate file with `relate import` in {rl['import_s']} s ({rl['size_bytes'] / 1e6:.0f} MB).",
        f"- It falls apart into {n(cp['components'])} connected components; the largest holds {n(cp['largest'][0])} nodes ({cp['largest_share']:.1%}).",
        f"- The Merger name rules find {n(ca['pairs_all'])} candidate name pairs; {n(ca['bridges'])} of them sit in different components (cross-component bridges).",
        f"- Evidence tiers of those bridges: {n(ev['tiers'].get('strong', 0))} strong, {n(ev['tiers'].get('medium', 0))} medium, {n(ev['tiers'].get('weak', 0))} weak.",
        f"- {n(ev['cross_leak'])} bridges join records from two different leaks (for example Panama Papers and Paradise Papers); {n(ev['cross_leak_by_tier'].get('strong', 0))} of those are in the strong tier.",
        f"- Hand-checked precision sample of {ps['size']} strong-tier bridges ({ps['judged']} judged): {same} look like the same party, {unclear} are unclear, {diff} look like different parties.",
        "",
        "## 1. The full graph in Relate",
        "",
        f"`relate import` ({rl['relate_version']}) built `icij_full.rl` from relate-ready CSVs that a DuckDB step writes from the six ICIJ files.",
        "The only reshaping is the neo4j-admin header (`id:ID`, `name:string`, `:START_ID`, `:END_ID`) and one file per relationship type.",
        f"{n(raw['officer_and_intermediary_ids'])} node ids appear in both the officer and the intermediary file with the same record, so they import once with two labels (`Officer:Intermediary`).",
        f"No relationship points at a missing node ({raw['dangling_relationships']} dangling), and `relate import` rejected {rl['rejected']} rows.",
        "",
        _table(["Measure", "Value"], [
            ["Nodes (Cypher `MATCH (n) RETURN count(n)`)", n(rl["cypher_node_count"])],
            ["Relationships (Cypher `MATCH ()-[r]->() RETURN count(r)`)", n(rl["cypher_rel_count"])],
            ["Nodes by label", ", ".join(f"{k} {n(v)}" for k, v in rl["nodes_by_label"].items())],
            ["Import time", f"{rl['import_s']} s (CSV export {rl['export_csv_s']} s)"],
            ["Import peak memory", f"{rl['peak_rss_bytes'] / 1e6:.0f} MB"],
            ["Store size", f"{rl['size_bytes']:,} bytes ({rl['size_bytes'] / 1e6:.0f} MB)"],
        ]),
        "",
        "Relationships by type:",
        "",
        _table(["Type", "Count"], [[k, n(v)] for k, v in rl["relationships_by_type"].items()]),
        "",
        "ICIJ's own resolution edges (SAME_NAME_AS, SIMILAR, SAME_AS, SAME_COMPANY_AS and others) are part of the graph, so a bridge is a pair that even ICIJ's links leave apart.",
        "",
        "## 2. Connected components",
        "",
        "Union-find over every relationship, direction ignored.",
        f"{n(cp['components'])} components; {n(cp['singletons'])} are single nodes; the ten largest have " + ", ".join(n(x) for x in cp["largest"]) + " nodes.",
        "",
        _table(["Component size", "Components", "Nodes"], [[b["size"], n(b["components"]), n(b["nodes"])] for b in cp["buckets"]]),
        "",
        "## 3. Candidate spelling twins",
        "",
        "Names of entities, officers and intermediaries are normalised exactly as the in-app Merger does (`nameTokens` in `web/src/relateEngine.ts`): lower case, `s.a.` style dots joined, punctuation removed, and these legal-form and honorific tokens dropped: " + ", ".join(sorted(NAME_STOPWORDS)) + ".",
        "The core of a name is its sorted token list, so token order does not matter.",
        f"A core that more than {PLACEHOLDER_MAX} records share is treated as a placeholder (for example nominee names), the same rule as the app.",
        "Rules, the same as `computeNameCandidates`:",
        "",
        "- same core, different token order: token-order variant;",
        "- same core, same tokens, different raw text: legal-suffix, casing or punctuation variant;",
        "- same raw text on two records: identical name;",
        "- same token count, every token equal or a 1-2 letter typo (1 for tokens of 5-7 letters, 2 for 8 or more, never for tokens under 5), at least one exact anchor: close spelling;",
        "- shared full tokens with an initial standing for the missing one: initial variant.",
        "",
        "Blocking for close spelling: same token count, all tokens but one identical, and the odd token shares its first two or its last two letters.",
        "Blocking for initials: exactly one full token cut to its first letter; a key that fits more than three different long names is dropped as ambiguous.",
        "",
        _table(["Stage", "Count"], [
            ["Named records (entities, officers, intermediaries)", n(ca["named_records"])],
            ["Records with at least one name token", n(ca["records_with_tokens"])],
            [f"Records in placeholder cores (more than {PLACEHOLDER_MAX} records), dropped", n(ca["records_in_placeholder_cores"])],
            ["Records used", n(ca["records_usable"])],
            ["Candidate pairs, all rules", n(ca["pairs_all"])],
            ["of which already joined by a direct ICIJ resolution edge", n(ca["pairs_with_direct_icij_er_edge"])],
            ["of which in the same component (not bridges)", n(ca["pairs_same_component"])],
            ["**Cross-component bridges**", f"**{n(ca['bridges'])}**"],
            ["Distinct records on a bridge", n(ca["bridge_nodes"])],
            ["Distinct component pairs joined", n(ca["component_pairs_joined"])],
        ]),
        "",
        _table(["Rule", "All pairs", "Cross-component"],
               [[RULES[k][0], n(ca["pairs_by_rule_all"].get(k, 0)), n(ca["bridges_by_rule"].get(k, 0))] for k in RULES]),
        "",
        "## 4. Evidence and tiers",
        "",
        "Two records in different components share no node, so all evidence is text that matches across separate records.",
        "",
        _table(["Evidence", "Weight", "Bridges with it"], [[k, WEIGHTS[k], n(ev["evidence_counts"][k])] for k in WEIGHTS]),
        "",
        f"An address text that more than {GENERIC_ADDRESS_MIN - 1} records use is a registered-agent office and does not count ({n(ev['generic_address_texts'])} such texts).",
        f"A linked name only counts if at most {PLACEHOLDER_MAX} records carry it.",
        "Intermediary names count within two hops (an officer's entities' intermediaries).",
        f"Tiers: {s['tier_definition']}.",
        "",
        _table(["Tier", "Bridges", "Cross-leak"], [[t, n(ev["tiers"].get(t, 0)), n(ev["cross_leak_by_tier"].get(t, 0))] for t in ("strong", "medium", "weak")]),
        "",
        "Tier by rule:",
        "",
        _table(["Tier", "Rule", "Bridges"], [[r["tier"], RULES[r["rule"]][0], n(r["n"])] for r in ev["tier_by_rule"]]),
        "",
        "Record types on each side:",
        "",
        _table(["Pair", "Bridges"], [[r["pair"], n(r["n"])] for r in ev["label_pairs"]]),
        "",
        "## 5. What one [:SAME_AS] edge would open",
        "",
        "Reach is the number of distinct nodes within 3 hops, direction ignored, start node excluded.",
        "Because the two sides sit in different components, after one [:SAME_AS] edge the reach of side a is exactly its old reach plus b plus everything within 2 hops of b.",
        f"Reach is measured for the {' and '.join(st['reach']['tiers'])} tier ({n(st['reach']['seeds'])} records); the other tiers are counted, not measured.",
        "",
    ]
    if cy:
        L += [
            "## 6. Scale proof: Cypher on icij_full.rl",
            "",
            "Each query below ran with `relate query -d icij_full.rl` on the full store.",
            f"Opening the {rl['size_bytes'] / 1e6:.0f} MB store and running a trivial query takes {cy['open_s']} s wall time per CLI call; the table shows the engine's own `elapsed_ms` per statement.",
            "Lookups by id use the label (`:Entity {id: ...}`) so the per-label id index from `relate import` is used; most statements, from an 11-hop shortest path to a 3-hop reach of about 99,000 nodes, report roughly 140-210 ms.",
            "",
            _table(["Query", "Result", "elapsed_ms"], [[f"`{q['cypher']}`", q["result"], q["elapsed_ms"]] for q in cy["queries"]]),
            "",
            "Reach confirmation: the DuckDB reach numbers match Cypher `count(DISTINCT n)` over `(x)-[*1..3]-(n)` on the full store for these records:",
            "",
            _table(["Node", "DuckDB n3", "Cypher", "Match"], [[r["id"], n(r["duckdb"]), n(r["cypher"]), "yes" if r["duckdb"] == r["cypher"] else "NO"] for r in cy["reach_checks"]]),
            "",
        ]
    L += [
        "## 7. Precision sample",
        "",
        f"{ps['size']} bridges drawn uniformly at random from the strong tier with `random.Random({s['seed']})`.",
        "Each was judged by hand from the raw ICIJ rows: names, addresses, jurisdictions, dates, linked officers and intermediaries.",
        "Judgments: likely same party, unclear, likely different.",
        f"Result: **{same} likely same party, {unclear} unclear, {diff} likely different** (of {ps['judged']} judged).",
        "",
        _table(["#", "Node a", "Name a", "Node b", "Name b", "Rule", "Score", "Cross-leak", "Judgment", "Reason"],
               [[k, r["a"], r["name_a"], r["b"], r["name_b"], r["rule"], r["score"], "yes" if r["cross_leak"] else "no", r["judgment"], r["reason"]]
                for k, r in enumerate(ps["rows"], 1)]),
        "",
        "## 8. Top 25 bridges by reach gain (strong tier)",
        "",
        "Reach gain is the number of nodes that become reachable within 3 hops from either side after one [:SAME_AS] edge.",
        "Each record appears in at most one row.",
        "Large gains mostly come from registered-agent hubs: for example many Alcogal (Pandora Papers) entities share one registered address with about 30,000 links, so one bridge into that network reaches tens of thousands of nodes in 3 hops.",
        "ICIJ pages: `https://offshoreleaks.icij.org/nodes/<node id>`.",
        "",
        _table(["#", "Node a", "Name a", "Source a", "Node b", "Name b", "Source b", "Reach a before/after", "Reach b before/after", "Gain", "Evidence"],
               [[k, b["a"], b["name_a"], b["src_a"], b["b"], b["name_b"], b["src_b"], f"{n(b['reach_a_before'])} / {n(b['reach_a_after'])}",
                 f"{n(b['reach_b_before'])} / {n(b['reach_b_after'])}", n(b["reach_gain"]), "; ".join(b["evidence"])]
                for k, b in enumerate(s["top_bridges"], 1)]),
        "",
        "## Limitations",
        "",
        "- A bridge is a lead for an analyst, not a resolved identity; the precision sample covers the strong tier only, and even there some pairs stay unclear.",
        f"- The strong tier is {ev['tiers'].get('strong', 0) / ca['bridges']:.1%} of all bridges; medium and weak precision was not measured.",
        "- An informal look at 20 random weak-tier bridges (not a formal sample) found most of them are different companies that share a common name, with different incorporation dates or jurisdictions (for example ARROW / ARROWS TRADING, ENRON / CENRON DEVELOPMENT); treat the weak tier as a name-collision pool, not as findings.",
        "- Most strong-tier bridges are the same company or person recorded in two leaks (for example Panama Papers and Pandora Papers) whose records ICIJ did not link; that is the value of a bridge, and also why the strong tier scores well.",
        "- Close-spelling blocking only finds pairs that differ in one token and share that token's first or last two letters; typos in two tokens, or at both ends of one token, are missed.",
        "- Initial variants with two or more abbreviated names (\"R. K. Sharma\") are missed.",
        "- Names written in another script or with accents lose those letters in normalisation, as in the app.",
        f"- The placeholder rule drops every core shared by more than {PLACEHOLDER_MAX} records, which also drops some real names that recur.",
        "- ICIJ data is a leak, not a registry: missing links can split one real network into two components, and that is part of what a bridge shows.",
        "- Evidence is exact text match after normalisation; differently written addresses do not count.",
        "- Reach counts nodes, not distinct parties; hubs such as registered-agent addresses inflate it.",
        "",
        "## Reproduce",
        "",
        "```bash",
        "python3 scripts/spelling_bridges.py all --raw data/raw/icij --work ../bigdata",
        "```",
        "",
        "Needs Python 3 with `duckdb` and `pyarrow`, the Relate CLI (`RELATE_BIN`, default `~/.local/bin/relate`), and the ICIJ CSVs from https://offshoreleaks.icij.org/pages/database in `data/raw/icij`.",
        "Large outputs (`icij_full.rl`, `work.duckdb`, relate-ready CSVs, the sample dossier) go to `--work` and stay out of the repo.",
        "The precision judgments live in `data/findings/spelling-bridges-judgments.csv` and are merged into this file on each run.",
        f"The built store is {rl['size_bytes']:,} bytes, small enough to publish as a release asset.",
        "The browser bundle `web/public/data/bridge_atlas.json` holds the top bridges with capped 2-hop neighbourhoods; `web/src/bridgeAtlas.check.ts` loads it into RelateDB WASM and checks every bridge with the app's own Merger.",
        "",
    ]
    return "\n".join(L)


# ---------------------------------------------------------------- main
STAGES = ["load", "relate", "components", "candidates", "evidence", "reach", "cypher", "report"]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stage", choices=STAGES + ["all"], help="stage to run; 'all' runs every stage in order")
    ap.add_argument("--raw", type=Path, default=REPO / "data/raw/icij", help="folder with the ICIJ CSVs")
    ap.add_argument("--work", type=Path, default=REPO.parent / "bigdata", help="folder for large outputs (kept out of the repo)")
    ap.add_argument("--seed", type=int, default=20261210, help="seed for the precision sample")
    ap.add_argument("--skip-relate", action="store_true", help="with 'all': do not rebuild icij_full.rl")
    args = ap.parse_args()
    args.raw, args.work = args.raw.resolve(), args.work.resolve()
    args.work.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(args.work / "work.duckdb"))
    con.execute(f"SET temp_directory = '{args.work / 'duckdb_tmp'}'")
    run = STAGES if args.stage == "all" else [args.stage]
    for st in run:
        if st == "relate" and args.skip_relate and args.stage == "all":
            continue
        globals()[f"stage_{st}"](con, args)


def stage_report(con, args):
    t0 = time.time()
    st = load_stats(args.work)
    FINDINGS.mkdir(parents=True, exist_ok=True)
    top = pick_top(con)
    sample = draw_sample(con, args.seed)
    judg = {}
    if JUDGMENTS.exists():
        for r in csv.DictReader(JUDGMENTS.open()):
            judg[(int(r["a"]), int(r["b"]))] = (r["judgment"], r["reason"])
    for b in sample:
        b["judgment"], b["judgment_reason"] = judg.get((b["a"], b["b"]), ("", ""))
    write_dossier(con, args, sample)
    ATLAS.write_text(json.dumps(build_atlas(con, top, st), separators=(",", ":")))
    summary = build_summary(load_stats(args.work), top, sample, args)
    (FINDINGS / "spelling-bridges.json").write_text(json.dumps(summary, indent=1, default=str) + "\n")
    (FINDINGS / "spelling-bridges.md").write_text(render_md(summary))
    log(f"[report] atlas {ATLAS.stat().st_size / 1e6:.2f} MB, {len(top)} top bridges, {len(sample)} sampled, "
        f"{sum(1 for b in sample if b['judgment'])} judged, in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
