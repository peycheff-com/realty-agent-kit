import './lib/parser.js';
import './lib/area-names.js';
import './lib/areas.js';
import { buildingLedgerUrl, priceCardUrl, principalDeepLink, replayCardUrl } from './lib/public-card.js';

const origin = 'https://realty.peycheff.com';
const version = '2026-07-28';
const parser = globalThis.BalkanRealtyParser;
const markets = new Set(['BG', 'GR', 'SI', 'RS', 'MK']);

// Keep the input boundary deliberately small. A portal can only supply
// three public observations. This extension never creates an invitation.
export function draft(message, sender) {
  if (!message || sender.id !== chrome.runtime.id || sender.frameId > 0) return null;
  const popup = sender.url === chrome.runtime.getURL('popup.html');
  const portal = parser.detectPortal(sender.url);
  if (!popup && (!portal || !markets.has(portal.countryCode))) return null;
  const { corridorId, areaSqm, askingEur } = message;
  const city = parser.CORRIDOR_PATTERNS.find((c) => c.id === corridorId && markets.has(c.country));
  if (city && portal && city.country !== portal.countryCode) return null;
  return {
    ...(city && { corridorId: city.id }),
    ...(Number.isSafeInteger(askingEur) && askingEur >= 15000 && askingEur <= 12000000 && { askingEur }),
    ...(Number.isFinite(areaSqm) && areaSqm >= 14 && areaSqm <= 900 && { areaSqm: Number(areaSqm.toFixed(2)) }),
  };
}

async function compare(args, lang) {
  if (!args.corridorId || !args.askingEur || !args.areaSqm) return null;
  const name = 'xray_balkan_listing';
  const method = 'tools/call';
  const response = await fetch(origin + '/mcp', {
    method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(6000),
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version, 'Mcp-Method': method, 'Mcp-Name': name,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name, arguments: args,
      _meta: { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} },
    } }),
  });
  if (!response.ok) return null;
  const packet = await response.json();
  const result = packet.result?.structuredContent;
  if (packet.id !== 1 || packet.result.isError || !result?.complete ||
      Object.keys(args).some(key => result.input?.[key] !== args[key])) return null;
  const { reference, metrics, closing } = result;
  const duplicateSpread = result.duplicateSpread && Number.isFinite(result.duplicateSpread.spreadEur)
    ? {
        spreadEur: Math.round(result.duplicateSpread.spreadEur),
        portalCount: Number(result.duplicateSpread.portalCount || 2),
      }
    : null;
  return {
    shareUrl: priceCardUrl(args, lang),
    replayUrl: replayCardUrl(args, lang),
    delta: metrics.deltaPct,
    rate: reference.value,
    method: reference.method,
    publisher: reference.publisher,
    allInEur: closing.allInEur,
    ...(duplicateSpread ? { duplicateSpread } : {}),
  };
}

export async function run(message, sender) {
  if (!message || sender.id !== chrome.runtime.id || sender.frameId > 0) return null;
  const popup = sender.url === chrome.runtime.getURL('popup.html');
  const portal = parser.detectPortal(sender.url);
  if (message.action === 'district') {
    const cc = message.countryCode;
    if (!['GB','FR','IT'].includes(cc)) return null;
    if (!popup && portal?.countryCode !== cc) return null;
    const district = globalThis.RealtyAreas.select(cc,message.code);
    if (message.code && !district) return null;
    const lang = message.lang === 'ru' ? 'ru' : 'en';
    const target = district ? district.country+'/'+district.code+'/' : '#'+cc.toLowerCase();
    await chrome.tabs.create({url:`${origin}/${lang}/prices/${target}`});
    return {opened:true};
  }
  if (message.action === 'building') {
    if (!popup && !portal) return null;
    const cc = message.countryCode || portal?.countryCode;
    if (!cc || (portal && cc !== portal.countryCode)) return null;
    const lang = message.lang === 'ru' ? 'ru' : 'en';
    const target = buildingLedgerUrl({
      countryCode: cc,
      corridorId: typeof message.corridorId === 'string' ? message.corridorId : undefined,
      city: typeof message.city === 'string' ? message.city : undefined,
    }, lang);
    if (!target) return null;
    await chrome.tabs.create({ url: target });
    return { opened: true, url: target };
  }
  if (message.action === 'principal') {
    if (!popup && !portal) return null;
    const cc = message.countryCode || portal?.countryCode;
    if (cc && portal && cc !== portal.countryCode) return null;
    const lang = message.lang === 'ru' ? 'ru' : 'en';
    const target = principalDeepLink({
      countryCode: cc,
      corridorId: typeof message.corridorId === 'string' ? message.corridorId : undefined,
      askingEur: Number.isSafeInteger(message.askingEur) ? message.askingEur : undefined,
      areaSqm: Number.isFinite(message.areaSqm) ? message.areaSqm : undefined,
    }, lang);
    await chrome.tabs.create({ url: target });
    return { opened: true, url: target };
  }
  const args = draft(message, sender);
  if (!args) return null;
  if (message.action === 'compare') return compare(args, message.lang);
  if (message.action !== 'review') return null;
  const fields = new URLSearchParams({ review: args.corridorId || '' });
  if (args.areaSqm) fields.set('area', String(args.areaSqm));
  if (args.askingEur) fields.set('eur', String(args.askingEur));
  const lang = message.lang === 'ru' ? 'ru' : 'en';
  await chrome.tabs.create({ url: `${origin}/${lang}/#${fields}` });
  return { opened: true };
}

if (globalThis.chrome?.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    run(message, sender).then(respond, () => respond(null));
    return true;
  });
}
