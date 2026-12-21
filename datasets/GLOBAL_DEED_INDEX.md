# Market sources and price indices

The filenames are kept for existing readers. The table covers area references. It cannot verify the sale price, title or availability of a particular home. A blank column means that measurement is unavailable.

Each row below links to its source. Use `reference_eur_sqm` with `reference_method` and `reference_scope`. Only a published median of registered sales can populate the legacy `deed_median_eur_sqm` field. Fees describe a cash resale scenario. Check the actual contract, municipality and quotes.

| Area | EUR/m² | Observation | Scope | Sample | Source |
|---|---:|---|---|---:|---|
| Sofia | 2680 | Average sale price in one agency sample | Sofia |  | [Bulgarian Properties](https://www.bulgarianproperties.com/Newsletter_archive/sofia-housing-market-Q1-2026-market-report_711.html) |
| Sandanski | 1556 | Median asking price for two-room flats | Sandanski | 26 | [imot.bg](https://www.imot.bg/obiavi/prodazhbi/oblast-blagoevgrad/gr-sandanski/dvustaen) |
| Plovdiv | 1370 | Median asking price for two-room flats | Plovdiv |  | [imot.bg](https://www.imot.bg/obiavi/prodazhbi/grad-plovdiv/dvustaen) |
| Varna | 1969 | Median asking price for two-room flats | Varna |  | [imot.bg](https://www.imot.bg/obiavi/prodazhbi/grad-varna/dvustaen) |
| Burgas | 1851 | Median asking price for two-room flats | Burgas |  | [imot.bg](https://www.imot.bg/obiavi/prodazhbi/grad-burgas/dvustaen) |
| Bansko | 1333 | Median asking price for two-room flats | Bansko | 473 | [imot.bg](https://www.imot.bg/obiavi/prodazhbi/oblast-blagoevgrad/gr-bansko/dvustaen) |
| Thessaloniki | 1562 | Median registered apartment price, full ownership over 24 months | Municipality of Thessaloniki | 2350 | [AxiesAkiniton / AADE](https://www.axiesakiniton.gr/en/times-akiniton/thessalonikis/thessalonikis) |
| Kavala | 1239 | Median registered apartment price, full ownership over 24 months | Municipality of Kavala | 281 | [AxiesAkiniton / AADE](https://www.axiesakiniton.gr/en/times-akiniton/kavalas/kavalas) |
| Halkidiki | 1377 | Median registered apartment price, full ownership over 24 months | Chalkidiki regional unit | 566 | [AxiesAkiniton / AADE](https://www.axiesakiniton.gr/en/times-akiniton/chalkidikis) |
| Athens | 1544 | Median registered apartment price, full ownership over 24 months | Municipality of Athens | 5652 | [AxiesAkiniton / AADE](https://www.axiesakiniton.gr/en/times-akiniton/athinon/athinaion) |
| Ljubljana | 5050 | Median price of resold apartments | Ljubljana | 1365 | [GURS / ETN](https://www.e-prostor.gov.si/fileadmin/Podrocja/Trg_vrednosti_nep/Trg_nepremicnin/Porocila_o_trgu_nepremicnin/2025/Letno_porocilo_za_leto_2025.pdf#page=26) |
| Koper & coast | 4810 | Median price of resold apartments | The Obala coastal region | 365 | [GURS / ETN](https://www.e-prostor.gov.si/fileadmin/Podrocja/Trg_vrednosti_nep/Trg_nepremicnin/Porocila_o_trgu_nepremicnin/2025/Letno_porocilo_za_leto_2025.pdf#page=26) |
| Maribor | 2670 | Median price of resold apartments | Maribor | 785 | [GURS / ETN](https://www.e-prostor.gov.si/fileadmin/Podrocja/Trg_vrednosti_nep/Trg_nepremicnin/Porocila_o_trgu_nepremicnin/2025/Letno_porocilo_za_leto_2025.pdf#page=26) |
| Belgrade | 3304 | Median price of resold apartments | Ten urban cadastral areas | 1469 | [RGZ](https://www.rgz.gov.rs/content/docs/000/000/007/%D0%9A%D0%B2%D0%B0%D1%80%D1%82%D0%B0%D0%BB%D0%BD%D0%B8%20%D0%B8%D0%B7%D0%B2%D0%B5%D1%88%D1%82%D0%B0%D1%98%20III%202026.pdf#page=20) |
| Novi Sad | 2531 | Median price of resold apartments | Novi Sad | 654 | [RGZ](https://www.rgz.gov.rs/content/docs/000/000/007/%D0%9A%D0%B2%D0%B0%D1%80%D1%82%D0%B0%D0%BB%D0%BD%D0%B8%20%D0%B8%D0%B7%D0%B2%D0%B5%D1%88%D1%82%D0%B0%D1%98%20III%202026.pdf#page=20) |
| Niš | 1857 | Median price of resold apartments | Niš | 249 | [RGZ](https://www.rgz.gov.rs/content/docs/000/000/007/%D0%9A%D0%B2%D0%B0%D1%80%D1%82%D0%B0%D0%BB%D0%BD%D0%B8%20%D0%B8%D0%B7%D0%B2%D0%B5%D1%88%D1%82%D0%B0%D1%98%20III%202026.pdf#page=20) |
| Skopje | 1936 | Average apartment sale price | Centar municipality only | 93 | [Kvadrat / AKN](https://kvadrat.house/opstini/centar) |
| Ohrid | 1283 | Average apartment sale price | Ohrid | 42 | [Kvadrat / AKN](https://kvadrat.house/opstini/ohrid) |

## Coverage

The [Eurostat series](https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hpi_q?purchase=TOTAL&unit=I15_Q&unit=RCH_A&lastTimePeriod=4) returned 35 populated geographies out of 38. The index measures price change. A release year describes a file, and a bank appraisal describes an appraisal. Neither is a recorded transfer.

| Source | Observation | Read |
|---|---|---|
| [DGFiP Geo-DVF Open Deed CSV Index](https://files.data.gouv.fr/geo-dvf/latest/csv/) | Release directory, 2025 | Received |
| [HM Land Registry Price Paid Data (PPD)](https://landregistry.data.gov.uk/app/root/doc/ppd) | Availability only | Unavailable |
| [INE Spain House Price Index (IPV, table 25171)](https://servicios.ine.es/wstempus/js/EN/DATOS_TABLA/25171?nult=2) | Price index, 2025 | Received |
| [Spain MIVAU Appraised Housing Value (Valor Tasado Libre, VDP006_01)](https://cdn.mivau.gob.es/portal-web-mivau/Datos_MIVAU/CSV/VDP006_01.csv) | Bank appraisals, 2026-Q2 | Received |
| [Statistics Netherlands CBS StatLine (83625ENG, Existing Own Homes)](https://opendata.cbs.nl/ODataApi/odata/83625ENG/TypedDataSet) | Registered mean home prices, 2025 | Received |
| [INE Portugal Bank Valuation Survey (0010042)](https://www.ine.pt/ine/json_indicador/pindica.jsp?op=2&varcd=0010042&lang=EN) | Bank appraisals, November 2023 | Received |
| [FHFA House Price Index (Purchase-Only, Quarterly)](https://www.fhfa.gov/hpi/download/monthly/hpi_master.csv) | Availability only | Unavailable |
| [GURS ETN Annual Market Report (Preglednica 9)](https://www.e-prostor.gov.si/fileadmin/Podrocja/Trg_vrednosti_nep/Trg_nepremicnin/Porocila_o_trgu_nepremicnin/2025/Letno_porocilo_za_leto_2025.pdf) | Official resale medians (Preglednica 9), 2025 | Received |
| [RGZ Quarterly Real Estate Market Report (Tabela 10 & 11)](https://www.rgz.gov.rs/content/docs/000/000/007/%D0%9A%D0%B2%D0%B0%D1%80%D1%82%D0%B0%D0%BB%D0%BD%D0%B8%20%D0%B8%D0%B7%D0%B2%D0%B5%D1%88%D1%82%D0%B0%D1%98%20III%202026.pdf) | Official resale medians (Tabela 10 & 11), 2026-Q3 | Received |

## GURS ETN & RGZ Live Parity

| Corridor | Source | Live EUR/m² | Benchmark EUR/m² | Sample | Match |
|---|---|---:|---:|---:|---|
| si-ljubljana | GURS / ETN | 5050 | 5050 | 1365 | Exact |
| si-maribor | GURS / ETN | 2670 | 2670 | 785 | Exact |
| si-koper | GURS / ETN | 4810 | 4810 | 365 | Exact |
| rs-belgrade | RGZ | 3304 | 3304 | 1469 | Exact |
| rs-novisad | RGZ | 2531 | 2531 | 654 | Exact |
| rs-nis | RGZ | 1857 | 1857 | 249 | Exact |

The French release listing contains no observations about an individual property. The Portuguese series can stop before the current observation period. Check `series_period`. In the United States the file size is transport metadata.

## Source reachability

A response to an HTTP HEAD request only describes access to the named endpoint.

| Source | Result |
|---|---|
| [Agenzia delle Entrate OMI Quotazioni](https://www.agenziaentrate.gov.it/portale/schede/fabbricatiterreni/omi/banche-dati/quotazioni-immobiliari) | No response |
| [Dubai Land Department (DLD) Open Data](https://dubailand.gov.ae/en/open-data/real-estate-data/) | No response |
| [FHFA House Price Index Master CSV](https://www.fhfa.gov/hpi/download/monthly/hpi_master.csv) | No response |
| [HM Land Registry Price Paid Data (PPD)](https://landregistry.data.gov.uk/app/root/doc/ppd) | No response |
| [Croatia OSS Land Registry (Uredjena Zemlja)](https://oss.uredjenazemlja.hr/) | No response |
| [NSI Housing Price Index](https://www.nsi.bg/en/statistical-data/99) | No response |
| [AGKK Cadastre (KAIS)](https://kais.cadastre.bg/) | No response |
| [Bank of Greece Residential Index](https://www.bankofgreece.gr/en/statistics/real-estate-market/residential-and-commercial-property-price-indices-and-other-short-term-indices) | No response |
| [GURS ETN / e-Prostor](https://www.e-prostor.gov.si/) | No response |
| [RGZ Republic Geodetic Authority](https://www.rgz.gov.rs/) | No response |
| [AKN Cadastre OSSP](https://ossp.katastar.gov.mk/) | No response |

Core SHA-256 `024a6353faf1626961d7d9a69590cf1e54aaefab7886219beabcd74b4fb9404c`. See the JSON for coverage and provenance.
