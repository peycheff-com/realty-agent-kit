(function () {
  'use strict';

  const HOST_ID = 'peycheff-xray-host';
  const CONTROLLER_FLAG = '__peycheffXrayControllerLoaded';
  if (globalThis[CONTROLLER_FLAG]) return;
  globalThis[CONTROLLER_FLAG] = true;

  const parser = globalThis.BalkanRealtyParser;
  if (!parser) return;

  const SHADOW_CSS = `
    :host {
      all: initial;
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483647;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #f3f5f8;
      -webkit-font-smoothing: antialiased;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    .shell {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 10px;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      padding: 8px 14px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(11, 13, 18, 0.92);
      backdrop-filter: blur(18px) saturate(140%);
      -webkit-backdrop-filter: blur(18px) saturate(140%);
      color: #f3f5f8;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.25;
      cursor: pointer;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.08);
      transition: transform 140ms ease, border-color 140ms ease, background-color 140ms ease;
    }

    .pill:hover {
      border-color: rgba(255, 255, 255, 0.26);
      background: rgba(16, 20, 28, 0.96);
    }

    .pill:focus-visible,
    .btn:focus-visible,
    .icon-btn:focus-visible,
    .link:focus-visible {
      outline: 2px solid #93c5fd;
      outline-offset: 2px;
    }

    .brand-mark {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 6px;
      background: #1a2130;
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #f3f5f8;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: -0.02em;
      flex-shrink: 0;
    }

    .num {
      font-variant-numeric: tabular-nums;
      font-feature-settings: "tnum" 1;
    }

    .pill-metric {
      font-weight: 600;
      color: #f3f5f8;
    }

    .pill-muted {
      color: #b0b9c8;
      font-weight: 400;
    }

    .delta {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      line-height: 1.3;
    }

    .delta-good {
      background: rgba(52, 211, 153, 0.16);
      color: #6ee7b7;
      border: 1px solid rgba(52, 211, 153, 0.32);
    }

    .delta-warn {
      background: rgba(251, 191, 36, 0.16);
      color: #fde68a;
      border: 1px solid rgba(251, 191, 36, 0.32);
    }

    .delta-risk {
      background: rgba(248, 113, 113, 0.16);
      color: #fca5a5;
      border: 1px solid rgba(248, 113, 113, 0.34);
    }

    .card {
      width: 376px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 96px);
      overflow-y: auto;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.13);
      background: rgba(11, 13, 18, 0.95);
      backdrop-filter: blur(22px) saturate(145%);
      -webkit-backdrop-filter: blur(22px) saturate(145%);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.08);
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .card-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.09);
      padding-bottom: 12px;
    }

    .title-group {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }

    .card-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: #f3f5f8;
      line-height: 1.25;
    }

    .card-sub {
      margin: 0;
      font-size: 12px;
      color: #b0b9c8;
      line-height: 1.35;
    }

    .icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.04);
      color: #d1d8e4;
      font-family: inherit;
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 120ms ease, border-color 120ms ease;
    }

    .icon-btn:hover {
      background: rgba(255, 255, 255, 0.1);
      border-color: rgba(255, 255, 255, 0.22);
    }

    .metrics-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }

    .metric-box {
      padding: 10px 12px;
      border-radius: 10px;
      background: #131722;
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .metric-label {
      font-size: 11px;
      color: #b0b9c8;
      line-height: 1.2;
    }

    .metric-value {
      font-size: 16px;
      font-weight: 650;
      color: #f3f5f8;
      line-height: 1.2;
    }

    .metric-note {
      font-size: 11px;
      color: #9ba6b8;
      line-height: 1.25;
    }

    .section {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .section-heading {
      margin: 0;
      font-size: 12px;
      font-weight: 600;
      color: #d1d8e4;
      line-height: 1.3;
    }

    .receipt-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }

    .receipt-table td {
      padding: 4px 0;
      color: #c2cad8;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }

    .receipt-table td:last-child {
      text-align: right;
      color: #f3f5f8;
      font-weight: 500;
    }

    .receipt-table tr.total td {
      padding-top: 7px;
      border-bottom: none;
      color: #f3f5f8;
      font-weight: 650;
    }

    .receipt-table tr.savings td:last-child {
      color: #6ee7b7;
      font-weight: 600;
    }

    .cue-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .cue-item {
      padding: 8px 10px;
      border-radius: 8px;
      font-size: 12px;
      line-height: 1.35;
      border: 1px solid rgba(255, 255, 255, 0.09);
      background: #131722;
      color: #d8dee9;
    }

    .cue-verified {
      border-color: rgba(52, 211, 153, 0.3);
      background: rgba(52, 211, 153, 0.09);
      color: #d1fae5;
    }

    .cue-warning {
      border-color: rgba(248, 113, 113, 0.35);
      background: rgba(248, 113, 113, 0.11);
      color: #fee2e2;
    }

    .actions {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      width: 100%;
      min-height: 38px;
      padding: 8px 14px;
      border-radius: 10px;
      border: 1px solid transparent;
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease;
    }

    .btn-primary {
      background: #f3f5f8;
      color: #0b0d12;
    }

    .btn-primary:hover:not(:disabled) {
      background: #ffffff;
    }

    .btn-secondary {
      background: #181e2a;
      color: #f3f5f8;
      border-color: rgba(255, 255, 255, 0.14);
    }

    .btn-secondary:hover:not(:disabled) {
      background: #202838;
      border-color: rgba(255, 255, 255, 0.24);
    }

    .btn:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .brief-box {
      padding: 10px 12px;
      border-radius: 10px;
      background: #131722;
      border: 1px solid rgba(52, 211, 153, 0.3);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .brief-msg {
      margin: 0;
      font-size: 12px;
      line-height: 1.4;
      color: #e2e8f0;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .brief-links {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .link {
      color: #93c5fd;
      text-decoration: none;
      font-size: 12px;
      font-weight: 500;
    }

    .link:hover {
      text-decoration: underline;
    }

    .footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11px;
      color: #9ba6b8;
    }

    .error-box {
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(248, 113, 113, 0.12);
      border: 1px solid rgba(248, 113, 113, 0.35);
      color: #fee2e2;
      font-size: 12px;
      line-height: 1.4;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition: none !important;
        animation: none !important;
      }
    }
  `;

  let host = null;
  let shadow = null;
  let shell = null;
  let currentParsed = null;
  let currentSignature = null;
  let lastObservedUrl = window.location.href;
  let requestSeq = 0;
  let debounceTimer = null;

  const state = {
    expanded: false,
    loading: true,
    error: null,
    xray: null,
    briefLoading: false,
    briefError: null,
    brief: null,
    copied: false
  };

  function safeHttpsUrl(url) {
    if (typeof url === 'string' && url.startsWith('https://')) {
      return url;
    }
    return 'https://realty.peycheff.com';
  }

  function fmtEur(value) {
    if (!Number.isFinite(value)) return '—';
    return '€' + Math.round(value).toLocaleString('en-US');
  }

  function fmtDelta(deltaPct) {
    if (!Number.isFinite(deltaPct)) return '—';
    const rounded = Math.round(deltaPct);
    return (rounded > 0 ? '+' : '') + rounded + '% vs deed';
  }

  function deltaToneClass(xray) {
    if (!xray || !xray.metrics) return 'delta-warn';
    if (Array.isArray(xray.riskFlags) && xray.riskFlags.some((f) => f.severity === 'high')) {
      return 'delta-risk';
    }
    const d = xray.metrics.deltaPct;
    if (d <= 5) return 'delta-good';
    if (d <= 18) return 'delta-warn';
    return 'delta-risk';
  }

  function verdictLabel(verdict) {
    const map = {
      near_deed: 'Near notary deed',
      fair_value: 'Near notary deed',
      portal_markup: 'Above notary deed',
      high_markup: 'High portal markup',
      bait_price: 'Below-deed bait risk'
    };
    return map[verdict] || 'Deed audit ready';
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof text === 'string') node.textContent = text;
    return node;
  }

  function buildReceiptRow(label, value, rowClass) {
    const tr = document.createElement('tr');
    if (rowClass) tr.className = rowClass;
    const tdLabel = document.createElement('td');
    tdLabel.textContent = label;
    const tdVal = document.createElement('td');
    tdVal.className = 'num';
    tdVal.textContent = value;
    tr.appendChild(tdLabel);
    tr.appendChild(tdVal);
    return tr;
  }

  function ensureHostMounted(parsed) {
    // Guard against any stale or duplicate host nodes
    const existing = document.querySelectorAll(`#${HOST_ID}`);
    for (let i = 0; i < existing.length; i += 1) {
      if (existing[i] !== host) {
        existing[i].remove();
      }
    }

    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      shadow = host.attachShadow({ mode: 'open' });

      const styleEl = document.createElement('style');
      styleEl.textContent = SHADOW_CSS;

      shell = document.createElement('div');
      shell.className = 'shell';
      shadow.appendChild(styleEl);
      shadow.appendChild(shell);

      shadow.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && state.expanded) {
          state.expanded = false;
          render();
          const pill = shadow.querySelector('.pill');
          if (pill) pill.focus();
        }
      });
    }

    host.setAttribute('data-portal', parsed.portalDomain || '');
    host.setAttribute('data-listing-url', parsed.url || '');

    if (!host.isConnected && document.documentElement) {
      document.documentElement.appendChild(host);
    }
  }

  function teardownHost() {
    requestSeq += 1;
    currentParsed = null;
    currentSignature = null;
    state.expanded = false;
    state.loading = false;
    state.error = null;
    state.xray = null;
    state.briefLoading = false;
    state.briefError = null;
    state.brief = null;
    state.copied = false;

    if (host && host.isConnected) {
      host.remove();
    }
    const stragglers = document.querySelectorAll(`#${HOST_ID}`);
    for (const node of stragglers) {
      node.remove();
    }
  }

  function runXray(seqToken) {
    const activeSeq = typeof seqToken === 'number' ? seqToken : ++requestSeq;
    const parsed = currentParsed;
    if (!parsed) return;

    state.loading = true;
    state.error = null;
    render();

    chrome.runtime.sendMessage(
      {
        type: 'XRAY_LISTING',
        payload: {
          url: parsed.url,
          corridorId: parsed.corridorId,
          askingEur: parsed.askingEur,
          areaSqm: parsed.areaSqm,
          titleStage: parsed.titleStage,
          text: parsed.snippet
        }
      },
      (response) => {
        if (activeSeq !== requestSeq || !currentParsed) return;
        if (chrome.runtime.lastError) {
          state.loading = false;
          state.error = chrome.runtime.lastError.message || 'Extension worker unavailable';
          render();
          return;
        }
        if (!response || !response.ok || !response.data || !response.data.xray) {
          state.loading = false;
          state.error = (response && response.error) || 'Could not retrieve deed benchmark';
          render();
          return;
        }
        state.loading = false;
        state.xray = response.data.xray;
        render();
      }
    );
  }

  function mintBrief() {
    if (state.briefLoading || !currentParsed) return;
    const activeSeq = requestSeq;
    const parsed = currentParsed;

    state.briefLoading = true;
    state.briefError = null;
    state.copied = false;
    render();

    const corridorId = (state.xray && state.xray.corridor && state.xray.corridor.id) || parsed.corridorId;
    chrome.runtime.sendMessage(
      {
        type: 'MINT_BRIEF',
        payload: {
          corridorId,
          url: parsed.url,
          askingEur: parsed.askingEur,
          areaSqm: parsed.areaSqm,
          budgetEur: parsed.askingEur
        }
      },
      (response) => {
        if (activeSeq !== requestSeq || !currentParsed) return;
        state.briefLoading = false;
        if (chrome.runtime.lastError) {
          state.briefError = chrome.runtime.lastError.message || 'Extension worker unavailable';
          render();
          return;
        }
        if (!response || !response.ok || !response.data || !response.data.brief) {
          state.briefError = (response && response.error) || 'Could not mint broker brief';
          render();
          return;
        }
        state.brief = response.data.brief;
        render();
      }
    );
  }

  function renderCard() {
    const parsed = currentParsed;
    const card = el('section', 'card');
    card.setAttribute('aria-label', 'Peycheff Realty X-Ray Receipt');

    const header = el('div', 'card-header');
    const titleGroup = el('div', 'title-group');

    const corridorName = (state.xray && state.xray.corridor && state.xray.corridor.name && state.xray.corridor.name.en)
      || `${parsed.city} (${parsed.countryCode})`;
    const title = el('h2', 'card-title', corridorName);
    const fxNote = parsed.rawCurrency && parsed.rawCurrency !== 'EUR'
      ? ` (converted from ${parsed.rawPriceAmount.toLocaleString('en-US')} ${parsed.rawCurrency})`
      : '';
    const subText = `${parsed.portalDomain || 'Portal'} — ${fmtEur(parsed.askingEur)}, ${parsed.areaSqm} m²${fxNote}`;
    const sub = el('p', 'card-sub num', subText);

    titleGroup.appendChild(title);
    titleGroup.appendChild(sub);

    const closeBtn = el('button', 'icon-btn', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Collapse X-Ray receipt');
    closeBtn.addEventListener('click', () => {
      state.expanded = false;
      render();
      const pill = shadow.querySelector('.pill');
      if (pill) pill.focus();
    });

    header.appendChild(titleGroup);
    header.appendChild(closeBtn);
    card.appendChild(header);

    if (state.loading) {
      card.appendChild(el('p', 'card-sub', 'Querying official deed benchmarks from realty.peycheff.com…'));
      return card;
    }

    if (state.error || !state.xray) {
      const errBox = el('div', 'error-box');
      errBox.appendChild(el('span', '', state.error || 'Unable to load deed receipt.'));
      const retryBtn = el('button', 'btn btn-secondary', 'Retry X-Ray');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', () => runXray(requestSeq));
      errBox.appendChild(retryBtn);
      card.appendChild(errBox);
      return card;
    }

    const { metrics, closing, country, corridor, riskFlags } = state.xray;

    // Metrics strip
    const grid = el('div', 'metrics-grid');
    const askBox = el('div', 'metric-box');
    askBox.appendChild(el('span', 'metric-label', 'Listing ask / m²'));
    askBox.appendChild(el('span', 'metric-value num', `${fmtEur(metrics.askingPerSqm)}/m²`));
    askBox.appendChild(el('span', 'metric-note', verdictLabel(metrics.verdict)));

    const deedBox = el('div', 'metric-box');
    deedBox.appendChild(el('span', 'metric-label', 'Notary deed median'));
    deedBox.appendChild(el('span', 'metric-value num', `${fmtEur(metrics.deedMedianPerSqm)}/m²`));
    deedBox.appendChild(
      el(
        'span',
        'metric-note num',
        `P25–P75: ${fmtEur(corridor.deedP25)}–${fmtEur(corridor.deedP75)}`
      )
    );

    grid.appendChild(askBox);
    grid.appendChild(deedBox);
    card.appendChild(grid);

    // Landed closing cost receipt
    const costSec = el('div', 'section');
    costSec.appendChild(el('h3', 'section-heading', 'Landed closing cost receipt'));
    const table = el('table', 'receipt-table');
    const tbody = document.createElement('tbody');
    tbody.appendChild(
      buildReceiptRow(
        `Transfer tax (${closing.transferTaxPct}%)`,
        fmtEur(closing.transferTaxEur)
      )
    );
    tbody.appendChild(
      buildReceiptRow(
        `Notary & registry (${closing.notaryAndRegistryPct}%)`,
        fmtEur(closing.notaryAndRegistryEur)
      )
    );
    tbody.appendChild(
      buildReceiptRow('Independent legal & tech', fmtEur(closing.legalAndTechnicalEur))
    );
    tbody.appendChild(
      buildReceiptRow('Statutory closing subtotal', fmtEur(closing.statutoryClosingEur), 'total')
    );
    tbody.appendChild(
      buildReceiptRow('All-in (flat buyer mandate)', fmtEur(closing.allInWithFlatMandateEur))
    );
    tbody.appendChild(
      buildReceiptRow(
        `vs typical portal fee (${closing.typicalPortalBuyerFeePct}%)`,
        `Save ${fmtEur(closing.commissionSavedEur)}`,
        'savings'
      )
    );
    table.appendChild(tbody);
    costSec.appendChild(table);
    card.appendChild(costSec);

    // Legal cues & risk flags
    const legalSec = el('div', 'section');
    legalSec.appendChild(el('h3', 'section-heading', 'Registry & title signals'));
    const ul = el('ul', 'cue-list');

    if (parsed.legalCues.length > 0) {
      for (const cue of parsed.legalCues) {
        const li = el(
          'li',
          `cue-item ${cue.status === 'verified' ? 'cue-verified' : 'cue-warning'}`,
          `${cue.status === 'verified' ? 'Detected: ' : 'Risk cue: '}${cue.label}`
        );
        ul.appendChild(li);
      }
    } else {
      ul.appendChild(
        el(
          'li',
          'cue-item',
          'No occupancy or cadastre document stated in listing text. Request proof before deposit.'
        )
      );
    }

    if (Array.isArray(riskFlags)) {
      for (const flag of riskFlags) {
        ul.appendChild(el('li', 'cue-item cue-warning', flag.en || flag.code));
      }
    }

    legalSec.appendChild(ul);
    card.appendChild(legalSec);

    // 1-tap 168h broker brief action
    const actions = el('div', 'actions');
    const briefBtn = el(
      'button',
      'btn btn-primary',
      state.briefLoading
        ? 'Minting 168h broker brief…'
        : state.brief
          ? 'Re-mint 168h broker brief'
          : '1-Tap 168h Broker Brief (Zero-PII)'
    );
    briefBtn.type = 'button';
    briefBtn.setAttribute('data-action', 'mint-brief');
    briefBtn.disabled = state.briefLoading;
    briefBtn.addEventListener('click', mintBrief);
    actions.appendChild(briefBtn);

    if (state.briefError) {
      actions.appendChild(el('div', 'error-box', state.briefError));
    }

    if (state.brief) {
      const box = el('div', 'brief-box');
      box.setAttribute('data-brief-id', state.brief.briefId || '');
      box.appendChild(
        el(
          'span',
          'metric-label',
          `168h brief ready (${state.brief.nativeLangLabel || country.code}) — broker keeps 100% seller commission`
        )
      );
      box.appendChild(el('p', 'brief-msg', state.brief.portalInquiryMessage || ''));

      const links = el('div', 'brief-links');
      const brokerLink = el('a', 'link', 'Open broker link');
      brokerLink.href = safeHttpsUrl(state.brief.brokerUrl);
      brokerLink.target = '_blank';
      brokerLink.rel = 'noopener noreferrer';

      const receiptLink = el('a', 'link', 'Buyer receipt');
      receiptLink.href = safeHttpsUrl(state.brief.buyerReceiptUrl);
      receiptLink.target = '_blank';
      receiptLink.rel = 'noopener noreferrer';

      links.appendChild(brokerLink);
      links.appendChild(receiptLink);
      box.appendChild(links);

      const copyBtn = el(
        'button',
        'btn btn-secondary',
        state.copied ? 'Inquiry copied to clipboard' : 'Copy localized broker inquiry'
      );
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        if (navigator.clipboard && state.brief && state.brief.portalInquiryMessage) {
          navigator.clipboard.writeText(state.brief.portalInquiryMessage).then(() => {
            state.copied = true;
            render();
          }).catch(() => {});
        }
      });
      box.appendChild(copyBtn);
      actions.appendChild(box);
    }

    card.appendChild(actions);

    // Footer with authority link
    const footer = el('div', 'footer');
    const authName = (country && country.authority && country.authority.cadastre && country.authority.cadastre.en)
      || 'Official Cadastre';
    footer.appendChild(el('span', '', authName));

    const homeLink = el('a', 'link', 'realty.peycheff.com');
    homeLink.href = 'https://realty.peycheff.com';
    homeLink.target = '_blank';
    homeLink.rel = 'noopener noreferrer';
    footer.appendChild(homeLink);
    card.appendChild(footer);

    return card;
  }

  function renderPill() {
    const pill = el('button', 'pill');
    pill.type = 'button';
    pill.setAttribute('aria-expanded', state.expanded ? 'true' : 'false');
    pill.setAttribute('data-action', 'toggle-xray');

    pill.appendChild(el('span', 'brand-mark', 'PR'));

    if (state.loading) {
      pill.appendChild(el('span', 'pill-metric', 'X-Ray'));
      pill.appendChild(el('span', 'pill-muted', 'Auditing deed…'));
    } else if (state.error || !state.xray) {
      pill.appendChild(el('span', 'pill-metric', 'X-Ray'));
      pill.appendChild(el('span', 'delta delta-risk', 'Audit offline'));
    } else {
      const m = state.xray.metrics;
      pill.appendChild(el('span', 'pill-metric num', `${fmtEur(m.askingPerSqm)}/m²`));
      pill.appendChild(el('span', 'pill-muted num', `deed ${fmtEur(m.deedMedianPerSqm)}`));
      pill.appendChild(el('span', `delta num ${deltaToneClass(state.xray)}`, fmtDelta(m.deltaPct)));
    }

    pill.addEventListener('click', () => {
      state.expanded = !state.expanded;
      render();
    });

    return pill;
  }

  function render() {
    if (!shell || !currentParsed) return;
    while (shell.firstChild) {
      shell.removeChild(shell.firstChild);
    }
    if (state.expanded) {
      shell.appendChild(renderCard());
    }
    shell.appendChild(renderPill());
  }

  function computeSignature(parsed) {
    if (!parsed || !parsed.askingEur || !parsed.areaSqm) return null;
    const cueIds = (parsed.legalCues || []).map((c) => c.id).join(',');
    return [
      parsed.url,
      parsed.askingEur,
      parsed.areaSqm,
      parsed.corridorId,
      parsed.titleStage,
      cueIds
    ].join('|');
  }

  function reconcileListing() {
    const url = window.location.href;
    lastObservedUrl = url;

    const parsed = parser.parseListing(document, url);
    const sig = computeSignature(parsed);

    if (!sig) {
      if (currentSignature !== null || (host && host.isConnected)) {
        teardownHost();
      }
      return;
    }

    if (sig === currentSignature && host && host.isConnected) {
      return;
    }

    currentParsed = parsed;
    currentSignature = sig;
    state.expanded = false;
    state.loading = true;
    state.error = null;
    state.xray = null;
    state.briefLoading = false;
    state.briefError = null;
    state.brief = null;
    state.copied = false;

    ensureHostMounted(parsed);
    const nextSeq = ++requestSeq;
    runXray(nextSeq);
  }

  function scheduleReconcile(delayMs) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      reconcileListing();
    }, delayMs);
  }

  // 1. Wrap history.pushState and history.replaceState
  function wrapHistoryMethod(methodName) {
    const original = history[methodName];
    if (typeof original !== 'function') return;
    history[methodName] = function wrappedHistoryMethod() {
      const ret = original.apply(this, arguments);
      scheduleReconcile(60);
      return ret;
    };
  }

  try {
    wrapHistoryMethod('pushState');
    wrapHistoryMethod('replaceState');
  } catch (_) {
    // Ignore read-only history edge cases
  }

  // 2. Listen to browser navigation events (popstate, hashchange, Navigation API)
  window.addEventListener('popstate', () => scheduleReconcile(60));
  window.addEventListener('hashchange', () => scheduleReconcile(60));
  if (globalThis.navigation && typeof globalThis.navigation.addEventListener === 'function') {
    try {
      globalThis.navigation.addEventListener('navigatesuccess', () => scheduleReconcile(60));
    } catch (_) {
      // Ignore if Navigation API is restricted
    }
  }

  // 3. Debounced MutationObserver for SPA dynamic hydration (React/Next/Vue)
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (host && (m.target === host || host.contains(m.target))) {
        continue;
      }
      scheduleReconcile(180);
      return;
    }
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  // 4. Lightweight cross-world URL change detector (catches MAIN-world pushState before DOM settles)
  const urlWatcher = setInterval(() => {
    if (window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      scheduleReconcile(60);
    }
  }, 300);

  window.addEventListener('pagehide', () => {
    clearInterval(urlWatcher);
    observer.disconnect();
    if (debounceTimer) clearTimeout(debounceTimer);
  });

  // Initial pass
  reconcileListing();
})();
