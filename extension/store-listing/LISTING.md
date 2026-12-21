# Chrome Web Store Listing — Peycheff Realty X-Ray

## Store Metadata
- **Name:** Peycheff Realty X-Ray
- **Version:** 2.2.0
- **Category:** Shopping / Productivity
- **Languages:** English, Russian (auto-detected from browser locale)
- **Homepage:** https://realty.peycheff.com/en/
- **Privacy Policy:** https://github.com/peycheff-com/realty-agent-kit/blob/main/PRIVACY.md
- **Source Code:** https://github.com/peycheff-com/realty-agent-kit

## Short Description (<= 132 chars)
Compare apartment prices against official sales across 736 European districts, estimate closing costs, and flag red-flag terms.

## Detailed Description
Peycheff Realty X-Ray reads the public apartment listing in your active tab privately on your device and compares the asking price against official government registries and local market benchmarks across 35 European and global property portals.

Key capabilities:
- Official registry benchmarks across 736 districts in England & Wales (HM Land Registry PPD), France (DGFiP DVF), Milan (Agenzia delle Entrate OMI), and 18 Balkan corridors (Bulgaria, Greece, Slovenia, Serbia, North Macedonia).
- Full all-in purchase cost estimates separating transfer tax, notary/registry fees, and agency commission.
- Local legal red-flag detection (atelier/non-residential status, missing Act 16 occupancy permit, common-area gross vs net traps, unregistered title cues).
- Shareable zero-PII price cards (`/x/<id>`) that carry only city, area, and asking price so you can forward objective figures to a broker or partner without leaking your budget.
- Zero account required, zero API keys, zero ads, and zero tracking.

## Chrome Web Store Permission Justifications
- `activeTab`: Reads structured price, floor area, and location metadata from the currently open public property listing only when the user clicks the extension icon or views a supported portal.
- `scripting`: Injects the local isolated-world parser and Shadow DOM comparison sheet into the active tab. Never sends raw page HTML, photos, cookies, or personal details off the device.
- `host_permissions` (`https://realty.peycheff.com/*`): Calls the public stateless Peycheff Realty benchmark and X-Ray endpoints with only normalized city/corridor, floor area, and asking price.

## Submission Artifact
- Built ZIP: `dist/realty-agent-kit-extension-cws.zip`
