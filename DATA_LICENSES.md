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

## Elliptic Data Set

- Source: [kaggle.com/datasets/ellipticco/elliptic-data-set](https://www.kaggle.com/datasets/ellipticco/elliptic-data-set), by Elliptic.
- License: [CC BY-NC-ND 4.0](https://creativecommons.org/licenses/by-nc-nd/4.0/) (Attribution-NonCommercial-NoDerivatives).
- Attribution (requested by Elliptic): [1] Elliptic, www.elliptic.co. [2] M. Weber, G. Domeniconi, J. Chen, D. K. I. Weidele, C. Bellei, T. Robinson, C. E. Leiserson. "Anti-Money Laundering in Bitcoin: Experimenting with Graph Convolutional Networks for Financial Forensics". KDD Workshop on Anomaly Detection in Finance, 2019.
- In this repo: `web/public/data/elliptic_case.json`, `data/cases/elliptic_case.rl`.
  Use is non-commercial.
- Terms to confirm: NoDerivatives may not allow sharing a subset with added display names and a placeholder amount.
  Confirm with Elliptic, or remove these 2 files and rebuild them locally with `scripts/slice_open_datasets.py`.

## IBM Transactions for Anti Money Laundering (AMLworld)

- Source: [kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml](https://www.kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml), by Erik Altman (IBM). RedString uses `HI-Small`.
- License: [Community Data License Agreement - Sharing - Version 1.0 (CDLA-Sharing-1.0)](https://cdla.dev/sharing-1-0/).
- Attribution (requested by the authors): E. Altman, J. Blanuša, L. von Niederhäusern, B. Egressy, A. Anghel, K. Atasu. "Realistic Synthetic Financial Transactions for Anti-Money Laundering Models". NeurIPS 2023 Datasets and Benchmarks ([arXiv:2306.16424](https://arxiv.org/abs/2306.16424)).
- In this repo: `web/public/data/mule_case.json`, `data/cases/mule_daily_case.rl`, `data/cases/mule_daily_case.cypher`, `data/cases/blind_case.json`, `data/cases/blind_scan_case.rl`, `data/cases/extracted_case.json`, `data/cases/extracted_case.rl`, `data/cases/sar-vault/`.
  These slices are shared under CDLA-Sharing-1.0.
- RedString added data that is not from IBM: holder names, devices, IP subnets, name variants, and a planted calibration ring (`MULE-*`, `CYCLE-*`, `TX-RING-*`).
  Devices, IP subnets, their links, and the ring are marked `synthetic: true` in `mule_case.json`.
  Holder names (and the name variants among them) are generated for every account, because the source has no names.
