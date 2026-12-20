const API_ORIGIN = 'https://realty.peycheff.com';
const REQUEST_TIMEOUT_MS = 12000;

async function fetchJsonWithTimeout(url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    const message = err && err.name === 'AbortError'
      ? 'Request timed out contacting realty.peycheff.com'
      : (err && err.message) || 'Network error contacting realty.peycheff.com';
    return { ok: false, status: 0, error: message, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function callMcpTool(toolName, args, resultKey) {
  const res = await fetchJsonWithTimeout(`${API_ORIGIN}/mcp`, {
    jsonrpc: '2.0',
    id: Date.now(),
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: args
    }
  });

  if (!res.ok || !res.data || res.data.error || !res.data.result || res.data.result.isError) {
    const errMsg = (res.data && res.data.error && res.data.error.message)
      || res.error
      || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: errMsg };
  }

  let structured = res.data.result.structuredContent;
  if (!structured && Array.isArray(res.data.result.content) && res.data.result.content[0]?.text) {
    try {
      structured = JSON.parse(res.data.result.content[0].text);
    } catch (_) {
      structured = null;
    }
  }
  if (!structured) {
    return { ok: false, status: 502, error: 'Invalid response from realty.peycheff.com' };
  }
  return { ok: true, status: 200, data: { ok: true, [resultKey]: structured } };
}

async function postRealtyApi(pathname, payload, mcpToolName, resultKey) {
  const direct = await fetchJsonWithTimeout(`${API_ORIGIN}${pathname}`, payload);
  if (direct.ok && direct.data && direct.data.ok !== false) {
    return { ok: true, status: direct.status, data: direct.data };
  }

  // Browser extensions send Origin: chrome-extension://<id>; when /api/* enforces
  // same-origin CSRF (403 forbidden_origin), fall back cleanly to the CORS-open /mcp endpoint.
  if (direct.status === 403 && direct.data && direct.data.error === 'forbidden_origin') {
    return callMcpTool(mcpToolName, payload, resultKey);
  }

  const msg = (direct.data && (direct.data.error || direct.data.message))
    || direct.error
    || `HTTP ${direct.status}`;
  return { ok: false, status: direct.status, error: msg };
}

function buildXrayPayload(input) {
  const payload = {};
  if (typeof input.url === 'string' && input.url.startsWith('https://')) {
    payload.url = input.url;
  }
  if (typeof input.corridorId === 'string' && input.corridorId.trim()) {
    payload.corridorId = input.corridorId.trim();
  }
  if (typeof input.askingEur === 'number' && Number.isFinite(input.askingEur) && input.askingEur > 0) {
    payload.askingEur = Math.round(input.askingEur);
  }
  if (typeof input.areaSqm === 'number' && Number.isFinite(input.areaSqm) && input.areaSqm > 0) {
    payload.areaSqm = Math.round(input.areaSqm);
  }
  if (
    input.titleStage === 'clean_deed' ||
    input.titleStage === 'offplan_or_act14' ||
    input.titleStage === 'unverified_stage'
  ) {
    payload.titleStage = input.titleStage;
  }
  if (typeof input.text === 'string' && input.text.trim()) {
    payload.text = input.text.trim().slice(0, 320);
  }
  return payload;
}

function buildBriefPayload(input) {
  const payload = {
    corridorId: typeof input.corridorId === 'string' && input.corridorId.trim() ? input.corridorId.trim() : 'bg-sofia',
    financingMode: 'cash_ready'
  };
  if (typeof input.url === 'string' && input.url.startsWith('https://')) {
    payload.url = input.url;
  }
  if (typeof input.askingEur === 'number' && Number.isFinite(input.askingEur) && input.askingEur > 0) {
    payload.askingEur = Math.round(input.askingEur);
    payload.budgetEur = Math.round(input.budgetEur || input.askingEur);
  }
  if (typeof input.areaSqm === 'number' && Number.isFinite(input.areaSqm) && input.areaSqm > 0) {
    payload.areaSqm = Math.round(input.areaSqm);
  }
  return payload;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === 'XRAY_LISTING') {
    const payload = buildXrayPayload(message.payload || {});
    postRealtyApi('/api/xray', payload, 'xray_balkan_listing', 'xray').then(sendResponse);
    return true;
  }

  if (message.type === 'MINT_BRIEF') {
    const payload = buildBriefPayload(message.payload || {});
    postRealtyApi('/api/briefs', payload, 'create_broker_verification_brief', 'brief').then(sendResponse);
    return true;
  }

  return false;
});
