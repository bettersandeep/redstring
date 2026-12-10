# Data Licenses and Attribution

The RedString code is MIT-licensed (see [LICENSE](LICENSE)).
The MIT license does not cover the third-party data below.
Small slices of these datasets are in `web/public/data/` and `data/cases/`, and each slice keeps the license of its source.
The full raw files are not in this repository (`data/raw/` is gitignored).
Licenses were checked on 2026-12-10 on the source pages listed below.

## ICIJ Offshore Leaks Database

- Source: [offshoreleaks.icij.org/pages/database](https://offshoreleaks.icij.org/pages/database)
- License: the database is under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/), and its contents are under [Creative Commons Attribution-ShareAlike 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
- Attribution: data from the International Consortium of Investigative Journalists (ICIJ) Offshore Leaks Database. ICIJ asks users to always cite ICIJ when they use this data.
- In this repo: `web/public/data/icij_case.json`, `data/cases/icij_offshore_case.rl`, `data/cases/icij_offshore_case.cypher`.
  These slices are derived databases, so they are shared under ODbL 1.0 (contents under CC BY-SA 3.0).
- Presence in the ICIJ data does not mean that a person or company broke the law.

## PaySim (Synthetic Financial Datasets For Fraud Detection)

- Source: [kaggle.com/datasets/ealaxi/paysim1](https://www.kaggle.com/datasets/ealaxi/paysim1), by Edgar Lopez-Rojas.
- License: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- Attribution (requested by the authors): E. A. Lopez-Rojas, A. Elmir, and S. Axelsson. "PaySim: A financial mobile money simulator for fraud detection". The 28th European Modeling and Simulation Symposium (EMSS), Larnaca, Cyprus, 2016.
- In this repo: `web/public/data/paysim_case.json`, `data/cases/paysim_case.rl`.
  These slices are shared under CC BY-SA 4.0.
  RedString changed the data as follows: it selected rows, mapped each `step` to an hourly timestamp from 2024-01-01, and added display names.

## Elliptic Data Set (removed)

- RedString used a slice of the [Elliptic Data Set](https://www.kaggle.com/datasets/ellipticco/elliptic-data-set) in early versions.
- Its license, [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/), does not allow sharing modified versions, so the slice was removed from the app and the repo.

## IBM Transactions for Anti Money Laundering (AMLworld)

- Source: [kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml](https://www.kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml), by Erik Altman (IBM). RedString uses `HI-Small`.
- License: [Community Data License Agreement - Sharing - Version 1.0 (CDLA-Sharing-1.0)](https://cdla.dev/sharing-1-0/).
- Attribution (requested by the authors): E. Altman, J. Blanuša, L. von Niederhäusern, B. Egressy, A. Anghel, K. Atasu. "Realistic Synthetic Financial Transactions for Anti-Money Laundering Models". NeurIPS 2023 Datasets and Benchmarks ([arXiv:2306.16424](https://arxiv.org/abs/2306.16424)).
- In this repo: `web/public/data/mule_case.json`, `data/cases/mule_daily_case.rl`, `data/cases/mule_daily_case.cypher`, `data/cases/blind_case.json`, `data/cases/blind_scan_case.rl`, `data/cases/extracted_case.json`, `data/cases/extracted_case.rl`, `data/cases/sar-vault/`.
  These slices are shared under CDLA-Sharing-1.0.
- RedString added data that is not from IBM: holder names, devices, IP subnets, name variants, and a planted calibration ring (`MULE-*`, `CYCLE-*`, `TX-RING-*`).
  Devices, IP subnets, their links, and the ring are marked `synthetic: true` in `mule_case.json`.
  Holder names (and the name variants among them) are generated for every account, because the source has no names.

## Models

### all-MiniLM-L6-v2 (sentence embeddings for Semantic Search)

- Source: [sentence-transformers/all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), ONNX conversion [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2).
- License: [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) (both repositories).
- In this repo: `web/public/models/Xenova/all-MiniLM-L6-v2/` (`onnx/model_quantized.onnx`, int8, 23 MB, plus `config.json` and tokenizer files), unchanged from the Xenova repository.
  The browser loads these files from the same origin; it never contacts the Hugging Face hub.
- Derived data: the `semantic` embeddings in `web/public/data/icij_case.json`, `bridge_atlas.json` and `mule_case.json`, and `n.emb` in the `.rl` cases, keep the license of the data they describe (see above).

## Fonts

- Instrument Serif, Inter and JetBrains Mono, self-hosted in `web/public/fonts/` (latin and latin-ext subsets from Google Fonts).
- License: [SIL Open Font License 1.1](https://openfontlicense.org/).
