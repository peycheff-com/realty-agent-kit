# Peycheff Realty data use

The [website](https://realty.peycheff.com/en/) and the plugin's [MCP tools](https://realty.peycheff.com/mcp/server-card) use the same public service. Ivan Peycheff operates it. To reach the operator, use the contact options on [peycheff.com](https://peycheff.com/). Leave addresses, financial records and private links out of public issues.

## Price questions

A connected assistant sends the arguments of the tool it calls. Its own chat storage and sharing rules apply. Send just the market, floor area, price and other public facts required for the comparison. The service processes a budget supplied for ranking or an offer limit. A comparison alone creates no invitation. The assistant does not get access to your browser's shortlist.

A link check can fetch a public listing. An apartment search can fetch a results page. The publisher sees the service request. The service records completed, supported listing observations in Cloudflare D1 in the EU to look for comparable offers across portals. Each record contains hashes, market, site domain, measurements, asking price, title stage, counts and times. The observation expires 168 hours after its last match. A match does not establish that two homes are identical.

## Private requests and questions

The server has nine tools. Besides price checks and broker invitations, `submit_principal_brief` stores a private buyer or seller request for 30 days, and `ask_ari_europe` and `ask_ari_autonomous` answer a question in words. Leave names, contact details and addresses out of a question.

## Private replies

When you ask for a broker invitation the service stores the terms supplied for that invitation, any choices about financing or inspection, status and separate hashes of the invitation and receipt keys. Never put a private negotiation ceiling in an invitation. The broker receives the invitation only if you choose to forward it. The broker can send their status, contact information and an optional note. A reply by email uses the sending address as the contact and extracts the structured reply. The service does not store the original email body in D1.

The receipt is private by possession. Anyone with the receipt link can see the reply. A connected assistant that makes the invitation receives both links, so use a private conversation. Both links stop working after 168 hours. Expired invitation and observation records are deleted on a later invitation write. There is no guarantee of instant physical deletion.

## Service and device

Cloudflare handles network requests and inbound mail. Request limits in the application use hashed identifiers and counters. Chat providers, the hosting provider, the original publisher and mail providers may process information under their own policies.

The website keeps an optional shortlist in that browser for up to 30 days. Saving a receipt link requires a separate choice. Remove entries in the saved list or clear the site's storage. Copies you have already made in messages, exports or other systems remain there. Optional self-hosted tools run under their operator's own data practices.
