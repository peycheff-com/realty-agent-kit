# Official Balkan Residential Deed & House Price Index

> Generated automatically by `etl/refresh_deed_index.mjs` from live Eurostat Dissemination API (`prc_hpi_q`), national registry reachability probes, and Peycheff Realty corridor deed benchmarks (`https://realty.peycheff.com/api/benchmarks`).

- **Provenance SHA-256 (core data):** `3ab8ddaaf5ec54c169dfc4f4765b19cd2a7957139745d6e149b09d02d0335eba`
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

## Corridor Deed Benchmarks (EUR/m2)

| Country | Corridor | Deed P25 | Deed Median | Deed P75 | Ask Markup | Gross Yield | Transfer Tax |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BG | Sofia metro | EUR 1620 | EUR 1980 | EUR 2590 | +19% | 4.3% | 3% |
| BG | Sandanski spa town | EUR 760 | EUR 940 | EUR 1180 | +16% | 5.1% | 3% |
| BG | Plovdiv center | EUR 990 | EUR 1240 | EUR 1620 | +17% | 4.8% | 3% |
| BG | Varna sea garden | EUR 1180 | EUR 1460 | EUR 1920 | +21% | 4.6% | 3% |
| BG | Burgas Lazur | EUR 1030 | EUR 1290 | EUR 1680 | +16% | 4.7% | 3% |
| BG | Bansko mountain | EUR 690 | EUR 890 | EUR 1190 | +22% | 5.4% | 3% |
| GR | Thessaloniki metro | EUR 1680 | EUR 2180 | EUR 2850 | +18% | 4.9% | 3.09% |
| GR | Kavala coast | EUR 1160 | EUR 1520 | EUR 1980 | +17% | 5.2% | 3.09% |
| GR | Halkidiki towns | EUR 1790 | EUR 2340 | EUR 3150 | +24% | 5.6% | 3.09% |
| GR | Athens metro | EUR 1860 | EUR 2420 | EUR 3380 | +20% | 4.8% | 3.09% |
| SI | Ljubljana ring | EUR 3680 | EUR 4350 | EUR 5240 | +11% | 3.7% | 0% |
| SI | Koper & Obala | EUR 3160 | EUR 3820 | EUR 4650 | +14% | 3.9% | 0% |
| SI | Maribor center | EUR 1940 | EUR 2380 | EUR 2860 | +12% | 4.5% | 0% |
| RS | Belgrade core | EUR 1880 | EUR 2480 | EUR 3450 | +18% | 4.7% | 2.5% |
| RS | Novi Sad | EUR 1560 | EUR 1960 | EUR 2480 | +15% | 4.6% | 2.5% |
| RS | Nis center | EUR 1090 | EUR 1390 | EUR 1780 | +14% | 5% | 2.5% |
| MK | Skopje Karpos & Centar | EUR 1310 | EUR 1680 | EUR 2220 | +16% | 4.8% | 3% |
| MK | Ohrid lakefront | EUR 1160 | EUR 1490 | EUR 1980 | +19% | 5.3% | 3% |

## National Registry Direct HTTP Probe

| Country | Registry / Portal | HTTP Status | Note |
| --- | --- | ---: | --- |
| BG | [NSI Housing Price Index](https://www.nsi.bg/en/content/3170/housing-price-statistics) | 429 | `bot_or_rate_limited_use_crawl4ai` |
| BG | [AGKK Cadastre (KAIS)](https://kais.cadastre.bg/) | 200 | `direct_ok` |
| GR | [Bank of Greece Residential Index](https://www.bankofgreece.gr/en/statistics/real-estate-market/residential-and-commercial-property-price-indices-and-other-short-term-indices) | 403 | `bot_or_rate_limited_use_crawl4ai` |
| SI | [GURS ETN / e-Prostor](https://www.e-prostor.gov.si/) | 200 | `direct_ok` |
| RS | [RGZ Republic Geodetic Authority](https://www.rgz.gov.rs/) | 200 | `direct_ok` |
| MK | [AKN Cadastre OSSP](https://ossp.katastar.gov.mk/) | timeout | `timeout_use_crawl4ai` |
