# Hybrid Search: Is Semantic Search Worth It on This Data?

RedString now runs one Cypher query on RelateDB that joins a VECTOR index, a FULLTEXT index and the graph.
This page tests it on the ICIJ case (`web/public/data/icij_case.json`, 640 real Panama Papers nodes) with 10 investigator queries.

## Short answer

Vector search alone is a little better than full-text alone: 18 vs 14 relevant results in the top 5 over 10 queries.
The fusion of both (RRF) is clearly better than either: 23 of 50 (mean P@5 0.46, mean Recall@5 0.55).
A graph boost on top (rank higher when other results sit within 2 hops) does not help on balance: 22 of 50.
It wins 3 queries (Q4, Q9, Q10) and loses 2 (Q2, Q8), because it lifts linked context (entities under a matching intermediary) above direct matches.
So the default ranks by vector + full-text only, and the graph is returned as context: the "linked" count and the 1-hop neighbourhood of each result, for the board.
`wg` (graph weight) stays a parameter of the same query.

The gain is real, but the data is thin.
ICIJ records carry few words per node, so every description is built from the same fields (label, name, jurisdiction, countries, leak, entity dates and status, link counts).
Semantic search helps most where the words differ: "Swiss" vs "Switzerland", "Turkish" vs "Turkey", "shipping" vs "MARITIME", "nominee" vs "NOMINEES" (full-text has no stemming).
It does not help on Q5 ("foundations acting as company officers"): every mode finds 0 or 1 of 6, because "company" and "officers" match too much.
On the IBM mule case only 33 nodes have text (SAR vault notes, Judgments, devices, IP subnets); the other 811 accounts have no text and are not embedded.

## Method

- Model: `Xenova/all-MiniLM-L6-v2` (int8 ONNX of `sentence-transformers/all-MiniLM-L6-v2`, Apache-2.0, 384 dims, 23 MB), mean pooling, L2 normalisation.
- Node text: `scripts/embed_case.py`, from real fields only. Example: `Officer BIGLAND ENTERPRISES INC., based in Panama, officer of 3 entities in British Virgin Islands, Panama Papers`. Entity type, dates, status and service provider come from ICIJ `nodes-entities.csv` when `--raw-dir` is given.
- Storage: int8 base64 in the bundle (`semantic.items`), and `n.emb` + `n.search_text` with `rs_vec` (VECTOR, cosine) and `rs_text` (FULLTEXT) in the `.rl`.
- Query (`HYBRID_CYPHER` in `web/src/semantic.ts`): vector top 100 UNION full-text top 100; reciprocal-rank fusion `1/(61+rank0)` per list; nodes with an identical description fold into one result (`+63 identical` for THE BEARER); each result gets the other results within 2 hops and its 1-hop neighbourhood.
- Modes are the same query with weights `(wv, wf, wg)`: fulltext `(0,1,0)`, vector `(1,0,0)`, hybrid `(1,1,0)` (default), hybrid+graph `(1,1,0.5)`.
- Relevance: each query has a written rule over real record fields, written after reading the records and before scoring (see `scripts/eval_hybrid_search.py`). Y = relevant, n = not.
- Full-text terms drop the Lucene English stop words. The Relate analyzer keeps them, and "the" otherwise matches every "THE BEARER".

Reproduce: `python3 scripts/eval_hybrid_search.py` (needs `pip install onnxruntime tokenizers numpy`).

## Results (top 5 per mode)

### Q1. nominee directors in the British Virgin Islands

Relevant if: a nominee officer (name has NOMINEE or MOSSACK FONSECA) of a BVI entity, or a BVI entity with such an officer. Relevant records in the slice: 6.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | n RACUZA S.A. (+1) | Y MOSSFON NOMINEES LIMITED | Y MOSSFON NOMINEES LIMITED | Y MOSSFON NOMINEES LIMITED |
| 2 | Y MOSSFON NOMINEES LIMITED | Y MOSSFON NOMINEES | n THE BEARER (+63) | Y MOSSFON NOMINEES |
| 3 | n THE BEARER (+63) | n THE BEARER (+63) | Y MOSSFON NOMINEES | n RACUZA S.A. (+1) |
| 4 | Y MOSSFON NOMINEES | n RACUZA S.A. (+1) | n RACUZA S.A. (+1) | n THE BEARER (+63) |
| 5 | n THE GIORGIAN II TRUST | n THE GIORGIAN II TRUST | n THE GIORGIAN II TRUST | n BROTHERHOOD FOUNDATION (+1) |
| P@5 | **2/5** | **2/5** | **2/5** | **2/5** |

### Q2. Swiss fiduciary intermediaries

Relevant if: an Intermediary based in Switzerland. Relevant records in the slice: 24.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | Y SWISS BANCOR GROUP, SOCIETE FIDUCI | Y FIDUCIAIRE A. RICHARD S.A. | Y SWISS BANCOR GROUP, SOCIETE FIDUCI | Y SWISS BANCOR GROUP, SOCIETE FIDUCI |
| 2 |  | Y SWISS BANCOR GROUP, SOCIETE FIDUCI | Y FIDUCIAIRE A. RICHARD S.A. | n INTERFINANCE INC. |
| 3 |  | Y FUDEM S.A. | Y FUDEM S.A. | n NEWSPACE LTD. |
| 4 |  | Y P & P MANAGEMENT SERVICES | Y P & P MANAGEMENT SERVICES | n KRIEF CONSULTANTS INC. |
| 5 |  | n INTERFINANCE INC. | n INTERFINANCE INC. | n BUISLY OVERSEAS CORP. |
| P@5 | **1/5** | **4/5** | **4/5** | **1/5** |

### Q3. entities registered in Panama tied to Mossack Fonseca nominees

Relevant if: an Entity registered in Panama (every entity here lists Mossack Fonseca as service provider; no Panama entity has a Mossfon nominee officer in this slice), or a Mossack Fonseca nominee officer. Relevant records in the slice: 119.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | Y MOSSFON NOMINEES | n Invicta Nominees Group Limited | n Invicta Nominees Group Limited | n Invicta Nominees Group Limited |
| 2 | Y MOSSFON NOMINEES LIMITED | Y BUISLY OVERSEAS CORP. | Y BUISLY OVERSEAS CORP. | Y BUISLY OVERSEAS CORP. |
| 3 | n Invicta Nominees Group Limited | Y GENERAL AVIATION SERVICES S.A. | Y MOSSFON NOMINEES | Y VESTMARK GLOBAL INC. |
| 4 | n GNIDIN, MIHHAIL | Y SAFARI BOOKINGS AND MANAGEMENT INC | Y VESTMARK GLOBAL INC. | Y TAVE BUSINESS CORP. |
| 5 | n BIGLAND ENTERPRISES INC. | n CHEMISTRY AND TECHNOLOGY FIN LTD. | Y HAPIMATA FOUNDATION | Y SARLES OVERSEAS CORP. |
| P@5 | **2/5** | **3/5** | **4/5** | **4/5** |

### Q4. bearer share companies in Panama

Relevant if: a Panama Entity with a THE BEARER officer, or a THE BEARER officer of a Panama entity. Relevant records in the slice: 10.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | Y THE BEARER (+5) | Y THE BEARER (+5) | Y THE BEARER (+5) | Y THE BEARER (+5) |
| 2 | n THE BEARER (+12) | n BUISLY OVERSEAS CORP. | n THE BEARER (+63) | n BROTHERHOOD FOUNDATION (+1) |
| 3 | n THE BEARER (+63) | n VESTMARK GLOBAL INC. | n THE BEARER (+12) | n THE BEARER (+63) |
| 4 | n NUSRET ALTINBAS | n MERAPI OVERSEAS GROUP INC. | n BUISLY OVERSEAS CORP. | Y CAHAR HOLDING CORP. |
| 5 | n ALI ALTINBAS | n SUNPORT TRADING INC. | n VESTMARK GLOBAL INC. | n BUISLY OVERSEAS CORP. |
| P@5 | **1/5** | **1/5** | **1/5** | **2/5** |

### Q5. foundations acting as company officers

Relevant if: an Officer whose name is a foundation, trust or establishment. Relevant records in the slice: 6.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | n SUNLEY COMPANY S.A. | n UF Holding AG | n FORVEST ASSETS MANAGEMENT LIMITED | n FORVEST ASSETS MANAGEMENT LIMITED |
| 2 | n PORVELL COVERAGE COMPANY | n BIGLAND ENTERPRISES INC. | n CHEMISTRY AND TECHNOLOGY FIN LTD. | n DIVERSIFIED INVESTMENT ADVISORS IN |
| 3 | n SPRENGER COMPANY INC. | n UF Holding SA | n DIVERSIFIED INVESTMENT ADVISORS IN | n NOVODEX INVESTMENTS LTD. |
| 4 | n BURLINGTON COMPANY LTD. | n BIGLAND ENTERPRISES INC. | n NOVODEX INVESTMENTS LTD. | n BANWELL FINANCE LTD. |
| 5 | n SANTACRUZ INTERNATIONAL COMPANY IN | Y BROTHERHOOD FOUNDATION (+1) | n PERMINCO FINANCE LIMITED | n UF Holding AG |
| P@5 | **0/5** | **1/5** | **0/5** | **0/5** |

### Q6. Jersey trust company intermediaries

Relevant if: an Intermediary with Jersey in its countries. Relevant records in the slice: 2.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | n THE GIORGIAN II TRUST | n FORVEST TRUST S.A. | n FORVEST TRUST S.A. | Y MOORE STEPHENS (JERSEY) |
| 2 | n FORVEST TRUST S.A. | n PEACH STATE INVESTMENTS INC. | Y MOORE STEPHENS (JERSEY) | n PEACH STATE INVESTMENTS INC. |
| 3 | n SUNLEY COMPANY S.A. | n TRUSTCO LABUAN SDN BHD | n PEACH STATE INVESTMENTS INC. | n PREVAIL DEVELOPMENT LIMITED |
| 4 | Y MOORE STEPHENS (JERSEY) | n JUBILEE FINANCIAL & INVESTMENT CO. | n PREVAIL DEVELOPMENT LIMITED | Y MOURANT & CO. SECRETARIES LIMITED |
| 5 | n PORVELL COVERAGE COMPANY | n PREVAIL DEVELOPMENT LIMITED | Y MOURANT & CO. SECRETARIES LIMITED | n CHASEBORNE CORPORATION |
| P@5 | **1/5** | **0/5** | **2/5** | **2/5** |

### Q7. dissolved shell companies in Niue

Relevant if: an Entity registered in Niue with status Dissolved. Relevant records in the slice: 8.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | Y ANGOBERFIRM LIMITED | Y INTEGRATED MANAGEMENT CORP. | Y MHB INVESTMENT LIMITED | Y MHB INVESTMENT LIMITED |
| 2 | Y MAGICLICK LIMITED | n SEAL HOLDING LTD. | Y INTEGRATED MANAGEMENT CORP. | Y OTC LIMITED |
| 3 | Y LORECREST LIMITED | Y MHB INVESTMENT LIMITED | Y MOR CODFISH LTD. | Y MEC-SAROGLIA LTD. |
| 4 | Y MHB INVESTMENT LIMITED | n CAPITAL ASIA DEVELOPMENT LTD. | Y OTC LIMITED | Y ANGOBERFIRM LIMITED |
| 5 | Y MOR CODFISH LTD. | n YAMAZAKI MAZAK LTD. | Y MEC-SAROGLIA LTD. | Y INTEGRATED MANAGEMENT CORP. |
| P@5 | **5/5** | **2/5** | **5/5** | **5/5** |

### Q8. Liechtenstein establishment acting as a director

Relevant if: an Officer based in Liechtenstein. Relevant records in the slice: 3.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | Y ZOGABA INTERNATIONAL ETABLISSEMENT (+1) | n COTTEN TREE INVESTMENTS LIMITED | Y ZOGABA INTERNATIONAL ETABLISSEMENT (+1) | n COTTEN TREE INVESTMENTS LIMITED |
| 2 | Y Zogaba International Etablissement | Y ZOGABA INTERNATIONAL ETABLISSEMENT (+1) | Y Zogaba International Etablissement | n CORFIDUCIA ANSTALT |
| 3 | n CORFIDUCIA ANSTALT | Y Zogaba International Etablissement | n COTTEN TREE INVESTMENTS LIMITED | n GASELEE INVESTMENTS CORP. |
| 4 | n GASELEE INVESTMENTS CORP. | n GASELEE INVESTMENTS CORP. | n CORFIDUCIA ANSTALT | n IDECO INTERNATIONAL LTD. |
| 5 | n IDECO INTERNATIONAL LTD. | n CORFIDUCIA ANSTALT | n GASELEE INVESTMENTS CORP. | Y ZOGABA INTERNATIONAL ETABLISSEMENT (+1) |
| P@5 | **2/5** | **2/5** | **2/5** | **1/5** |

### Q9. Turkish family behind a Panama shipping company

Relevant if: CARLSBURG MARITIME INC. (Panama) or one of its officers (ALTINBAS family, Turkey; CITY MARINE S.A.). Relevant records in the slice: 8.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | n SUNLEY COMPANY S.A. | Y NUSRET ALTINBAS | n CRAYSON SHIPPING S.A. | n CRAYSON SHIPPING S.A. |
| 2 | n ENERGY SHIPPING LTD. | Y SOFU ALTINBAS | Y NUSRET ALTINBAS | Y NUSRET ALTINBAS |
| 3 | n PORVELL COVERAGE COMPANY | n HAY, LIC. FRANK-OLIVIER | Y SOFU ALTINBAS | Y SOFU ALTINBAS |
| 4 | n SPRENGER COMPANY INC. | n CRAYSON SHIPPING S.A. | n SKYLINE SHIPPING INC. | Y ALI ALTINBAS |
| 5 | n SKYLINE SHIPPING INC. | Y INAN ALTINBAS | Y ALI ALTINBAS | Y INAN ALTINBAS |
| P@5 | **0/5** | **3/5** | **3/5** | **4/5** |

### Q10. Lebanese intermediary

Relevant if: an Intermediary based in Lebanon. Relevant records in the slice: 1.

| Rank | fulltext | vector | hybrid | hybrid+graph |
|---|---|---|---|---|
| 1 | n LAFEVER, RONALD L. | n HALABY, HASSAN J. | n LAFEVER, RONALD L. | n HALABY, HASSAN J. |
| 2 | n GNIDIN, MIHHAIL | n PAULETTE TSOI | n GNIDIN, MIHHAIL | Y MED ENERGY S.A.L. |
| 3 | n TRUSTCO LABUAN SDN BHD | n ANVRIL CONSULTORES ASOCIADOS, S.L. | n FIDUCIAIRE A. RICHARD S.A. | n ANVRIL CONSULTORES ASOCIADOS, S.L. |
| 4 | n HAY, LIC. FRANK-OLIVIER | n FIDUCIAIRE A. RICHARD S.A. | n HALABY, HASSAN J. | n HORIZON INVESTMENT SA |
| 5 | n P & P MANAGEMENT SERVICES | n LAFEVER, RONALD L. | n HAY, LIC. FRANK-OLIVIER | n LAFEVER, RONALD L. |
| P@5 | **0/5** | **0/5** | **0/5** | **1/5** |

### Summary over 10 queries

| Mode | Relevant in top 5 (of 50) | Mean P@5 | Mean Recall@5 |
|---|---|---|---|
| fulltext | 14 | 0.28 | 0.34 |
| vector | 18 | 0.36 | 0.39 |
| hybrid | 23 | 0.46 | 0.55 |
| hybrid+graph | 22 | 0.44 | 0.59 |

Weights (wv, wf, wg): fulltext=(0, 1, 0), vector=(1, 0, 0), hybrid=(1, 1, 0), hybrid+graph=(1, 1, 0.5)

## Browser and CLI parity

The browser (transformers.js, ONNX Runtime Web) and `scripts/semantic_query.py` (ONNX Runtime for Python) load the same `model_quantized.onnx`, tokenizer, pooling and normalisation.
With the fp32 model the two runtimes agree to 1e-6, so the pipeline is the same.
With the int8 model, Python at its default optimisation level differs (cosine 0.992 to 0.996 against the browser), because its fused int8 kernels round differently.
`embed_case.py` therefore runs ONNX Runtime at `ORT_ENABLE_BASIC`.
Then 10 of 13 test strings match the browser to 1e-6, and 3 match at cosine 0.996 to 0.998.
On the 10 queries above, the browser and the CLI return the same top 5 in the same order for 8 queries; in the other 2, two near-tied results swap or the 5th result differs.
For the same query vector, WASM and CLI return identical rankings (`web/src/semantic.check.ts` asserts this against `web/src/semantic.fixture.json`).
The fp32 model (90 MB) would give exact parity, but its first load in headless Chrome took more than 40 s against 0.5 s for int8, so the app uses int8.

## Use it

Browser: mount `web/src/SemanticSearch.tsx` with `engine` (a loaded `RedStringEngine`), `bundle` (the case bundle loaded into it) and `onShowOnBoard(hit)` (`hit.id`, `hit.neighbours`, `hit.twinIds`).
The model loads on the first search only, from `web/public/models/`, with zero requests to other origins.

Shell or agent:

```bash
pip install onnxruntime tokenizers numpy
python3 scripts/semantic_query.py "nominee directors in the British Virgin Islands" --case data/cases/icij_offshore_case.rl
python3 scripts/semantic_query.py "rooted android emulator phone" --case data/cases/mule_daily_case.rl --json
```

Rebuild embeddings after a case changes: `python3 scripts/embed_case.py icij|mule|bridge`.
Re-run `mule` after `scripts/daily_mule_scan.py`, because that script rebuilds the `.rl`.
The Bridge Atlas bundle (`web/public/data/bridge_atlas.json`, 768 nodes) is embedded too.
It has no `.rl`, and its link counts are counts inside the capped bundle.
