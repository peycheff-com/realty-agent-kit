(function () {
  'use strict';

  const form = document.getElementById('xray-form');
  const submitBtn = document.getElementById('submit-btn');
  const resultEl = document.getElementById('result');
  const parser = globalThis.BalkanRealtyParser;

  let lastPayload = null;

  function fmtEur(n) {
    if (!Number.isFinite(n)) return '—';
    return '€' + Math.round(n).toLocaleString('en-US');
  }

  function clearEl(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof text === 'string') node.textContent = text;
    return node;
  }

  function renderError(message) {
    clearEl(resultEl);
    resultEl.hidden = false;
    resultEl.appendChild(el('p', 'error-text', message));
  }

  function renderXray(xray) {
    clearEl(resultEl);
    resultEl.hidden = false;

    const grid = el('div', 'result-grid');
    const askStat = el('div', 'stat');
    askStat.appendChild(el('span', 'label', 'Asking / m²'));
    askStat.appendChild(el('span', 'stat-value num', `${fmtEur(xray.metrics.askingPerSqm)}/m²`));

    const deedStat = el('div', 'stat');
    deedStat.appendChild(el('span', 'label', 'Notary deed median'));
    deedStat.appendChild(el('span', 'stat-value num', `${fmtEur(xray.metrics.deedMedianPerSqm)}/m²`));

    grid.appendChild(askStat);
    grid.appendChild(deedStat);
    resultEl.appendChild(grid);

    const delta = Math.round(xray.metrics.deltaPct);
    const tone = delta <= 5 ? 'tone-good' : delta <= 18 ? 'tone-warn' : 'tone-risk';
    const spreadText = `${delta > 0 ? '+' : ''}${delta}% vs deed, statutory closing ${fmtEur(xray.closing.statutoryClosingEur)}`;
    const allInText = `All-in with flat buyer mandate: ${fmtEur(xray.closing.allInWithFlatMandateEur)}`;
    resultEl.appendChild(el('p', `meta-line num ${tone}`, spreadText));
    resultEl.appendChild(el('p', 'meta-line num', allInText));

    if (Array.isArray(xray.riskFlags) && xray.riskFlags.length > 0) {
      for (const flag of xray.riskFlags) {
        resultEl.appendChild(el('p', 'error-text', flag.en || flag.code));
      }
    }

    const briefBtn = el('button', 'btn btn-secondary', 'Mint 168h Broker Brief');
    briefBtn.type = 'button';
    briefBtn.addEventListener('click', () => {
      briefBtn.disabled = true;
      briefBtn.textContent = 'Minting brief…';
      chrome.runtime.sendMessage(
        { type: 'MINT_BRIEF', payload: lastPayload },
        (res) => {
          briefBtn.disabled = false;
          if (chrome.runtime.lastError || !res || !res.ok || !res.data || !res.data.brief) {
            briefBtn.textContent = 'Retry 168h Broker Brief';
            return;
          }
          const b = res.data.brief;
          briefBtn.textContent = '168h Broker Brief ready';
          const link = el('a', 'link', `Open broker link (${b.briefId})`);
          link.href = b.brokerUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          resultEl.appendChild(link);
        }
      );
    });
    resultEl.appendChild(briefBtn);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const corridorId = document.getElementById('corridor').value;
    const rawPrice = Number.parseFloat(document.getElementById('price').value);
    const currency = document.getElementById('currency').value;
    const areaSqm = Number.parseFloat(document.getElementById('area').value);
    const titleStage = document.getElementById('title-stage').value;
    const url = document.getElementById('listing-url').value.trim();

    if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isFinite(areaSqm) || areaSqm <= 0) {
      renderError('Enter a valid asking price and habitable area in m².');
      return;
    }

    const askingEur = parser ? parser.convertToEur(rawPrice, currency) : Math.round(rawPrice);
    lastPayload = {
      corridorId,
      askingEur,
      areaSqm: Math.round(areaSqm),
      budgetEur: askingEur,
      titleStage
    };
    if (url.startsWith('https://')) {
      lastPayload.url = url;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Auditing…';

    chrome.runtime.sendMessage({ type: 'XRAY_LISTING', payload: lastPayload }, (res) => {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Run X-Ray audit';
      if (chrome.runtime.lastError) {
        renderError(chrome.runtime.lastError.message || 'Extension worker unavailable.');
        return;
      }
      if (!res || !res.ok || !res.data || !res.data.xray) {
        renderError((res && res.error) || 'Could not audit listing.');
        return;
      }
      renderXray(res.data.xray);
    });
  });
})();
