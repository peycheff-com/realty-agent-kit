# Official Balkan Residential Deed & House Price Index

> Generated automatically by `etl/refresh_deed_index.mjs` from live Eurostat Dissemination API (`prc_hpi_q`), national registry reachability probes, and Peycheff Realty corridor deed benchmarks (`https://realty.peycheff.com/api/benchmarks`).

- **Provenance SHA-256 (core data):** `d344ce6006bfe9b818d7d2a200da0e8974973780b34da64f1e68642a1dbd5824`
- **Eurostat `prc_hpi_q` updated:** `2026-10-01T11:00:00+0200`
- **Markets covered:** BG, GR, SI, RS, MK
- **Corridor rows:** 18

## Live Eurostat House Price Index (`prc_hpi_q`, 2015=100)

| Country | Status | Latest Quarter | Index (2015=100) | YoY Change (%) |
| --- | --- | --- | ---: | ---: |
| BG (Bulgaria) | Live Eurostat API | 2026-Q2 | 284.8 | +15.5% |
| GR (Greece) | National registry / Crawl4AI (not in Eurostat prc_hpi_q) | n/a | n/a | n/a |
| SI (Slovenia) | Live Eurostat API | 2026-Q2 | 234.23 | +9.1% |
| RS (Serbia) | National registry / Crawl4AI (not in Eurostat prc_hpi_q) | n/a | n/a | n/a |
| MK (North Macedonia) | National registry / Crawl4AI (not in Eurostat prc_hpi_q) | n/a | n/a | n/a |

## Corridor Deed Benchmarks (EUR/m²)

| Country | Corridor | Deed P25 | Deed Median | Deed P75 | Ask Markup | Gross Yield | Transfer Tax |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BG | Sofia metro | €1620 | €1980 | €2590 | +19% | 4.3% | 3% |
| BG | Sandanski spa town | €760 | €940 | €1180 | +16% | 5.1% | 3% |
| BG | Plovdiv center | €990 | €1240 | €1620 | +17% | 4.8% | 3% |
| BG | Varna sea garden | €1180 | €1460 | €1920 | +21% | 4.6% | 3% |
| BG | Burgas Lazur | €1030 | €1290 | €1680 | +16% | 4.7% | 3% |
| BG | Bansko mountain | €690 | €890 | €1190 | +22% | 5.4% | 3% |
| GR | Thessaloniki metro | €1680 | €2180 | €2850 | +18% | 4.9% | 3.09% |
| GR | Kavala coast | €1160 | €1520 | €1980 | +17% | 5.2% | 3.09% |
| GR | Halkidiki towns | €1790 | €2340 | €3150 | +24% | 5.6% | 3.09% |
| GR | Athens metro | €1860 | €2420 | €3380 | +20% | 4.8% | 3.09% |
| SI | Ljubljana ring | €3680 | €4350 | €5240 | +11% | 3.7% | 0% |
| SI | Koper & Obala | €3160 | €3820 | €4650 | +14% | 3.9% | 0% |
| SI | Maribor center | €1940 | €2380 | €2860 | +12% | 4.5% | 0% |
| RS | Belgrade core | €1880 | €2480 | €3450 | +18% | 4.7% | 2.5% |
| RS | Novi Sad | €1560 | €1960 | €2480 | +15% | 4.6% | 2.5% |
| RS | Nis center | €1090 | €1390 | €1780 | +14% | 5% | 2.5% |
| MK | Skopje Karpos & Centar | €1310 | €1680 | €2220 | +16% | 4.8% | 3% |
| MK | Ohrid lakefront | €1160 | €1490 | €1980 | +19% | 5.3% | 3% |

## National Registry Direct HTTP Probe

| Country | Registry / Portal | HTTP Status | Note |
| --- | --- | ---: | --- |
| BG | [NSI Housing Price Index](https://www.nsi.bg/en/content/3170/housing-price-statistics) | 429 | `bot_or_rate_limited_use_crawl4ai` |
| BG | [AGKK Cadastre (KAIS)](https://kais.cadastre.bg/) | 200 | `direct_ok` |
| GR | [Bank of Greece Residential Index](https://www.bankofgreece.gr/en/statistics/real-estate-market/residential-and-commercial-property-price-indices-and-other-short-term-indices) | 403 | `bot_or_rate_limited_use_crawl4ai` |
| SI | [GURS ETN / e-Prostor](https://www.e-prostor.gov.si/) | 200 | `direct_ok` |
| RS | [RGZ Republic Geodetic Authority](https://www.rgz.gov.rs/) | 200 | `direct_ok` |
| MK | [AKN Cadastre OSSP](https://ossp.katastar.gov.mk/) | timeout | `timeout_use_crawl4ai` |
