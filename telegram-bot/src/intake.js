import '../../extension/lib/area-names.js';
import '../../extension/lib/areas.js';

export const DEFAULT_API_BASE = "https://realty.peycheff.com";
export const DEFAULT_USER_AGENT = "realty-agent-kit/2.1";
export const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";

export const ALLOWED_PORTALS = Object.freeze([
  // Balkans (12)
  "imot.bg",
  "alo.bg",
  "homes.bg",
  "spitogatos.gr",
  "xe.gr",
  "nepremicnine.net",
  "4zida.rs",
  "halooglasi.com",
  "pazar3.mk",
  "reklama5.mk",
  "njuskalo.hr",
  "imobiliare.ro",
  // Western & Southern Europe (16)
  "idealista.com",
  "idealista.pt",
  "idealista.it",
  "fotocasa.es",
  "habitaclia.com",
  "immobiliare.it",
  "casa.it",
  "seloger.com",
  "leboncoin.fr",
  "bienici.com",
  "immobilienscout24.de",
  "immowelt.de",
  "funda.nl",
  "willhaben.at",
  "immoweb.be",
  "otodom.pl",
  // United Kingdom (3)
  "rightmove.co.uk",
  "zoopla.co.uk",
  "onthemarket.com",
  // UAE (3)
  "propertyfinder.ae",
  "bayut.com",
  "dubizzle.com",
  // United States (4)
  "zillow.com",
  "redfin.com",
  "realtor.com",
  "streeteasy.com",
]);


export function extractMediaIntake(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.voice && msg.voice.file_id) {
    return {
      kind: "voice",
      route: "ai_voice_transcription_intake",
      fileId: msg.voice.file_id,
      durationSec: Number(msg.voice.duration ?? 0),
      mimeType: msg.voice.mime_type || "audio/ogg",
      caption: msg.caption || "",
    };
  }
  if (msg.audio && msg.audio.file_id) {
    return {
      kind: "audio",
      route: "ai_voice_transcription_intake",
      fileId: msg.audio.file_id,
      durationSec: Number(msg.audio.duration ?? 0),
      mimeType: msg.audio.mime_type || "audio/mpeg",
      caption: msg.caption || "",
    };
  }
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    return {
      kind: "photo",
      route: "ai_capex_photo_intake",
      fileId: largest.file_id,
      width: Number(largest.width ?? 0),
      height: Number(largest.height ?? 0),
      caption: msg.caption || "",
    };
  }
  if (msg.document && msg.document.file_id && String(msg.document.mime_type || "").startsWith("image/")) {
    return {
      kind: "photo",
      route: "ai_capex_photo_intake",
      fileId: msg.document.file_id,
      mimeType: msg.document.mime_type,
      fileName: msg.document.file_name || "image",
      caption: msg.caption || "",
    };
  }
  return null;
}
export function detectLang(from,text='') {
  return /^ru\b/i.test(from?.language_code) || /[а-яё]/i.test(text) ? 'ru' : 'en';
}

export function isSafePublicHttpUrl(raw) {
  try {
    if (typeof raw !== 'string' || raw.length > 1024 || /[\u0000-\u001f\\]/.test(raw)) return false;
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port ||
        !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname) || /\.(?:local|internal|localhost)$/i.test(u.hostname)) return false;
    if (/@|\/(?:accounts?|login|logout|users?|profiles?|messages?|saved|auth|private|inbox|unsubscribe|reset)(?:[/.;]|$)/i.test(decodeURIComponent(u.pathname))) return false;
    for (const [k,v] of u.searchParams) {
      if (!/^(?:utm_\w+|fbclid|gclid|_ga|id|ad|adid|listingid|propertyid|oid|ad_id)$/i.test(k) || /@|[\u0000-\u001f]/.test(v)) return false;
    }
    return true;
  } catch { return false; }
}

const host = value=>new URL(value).hostname.replace(/^www\./,'');
export const isAllowedPortalUrl = raw=>isSafePublicHttpUrl(raw) && ALLOWED_PORTALS.includes(host(raw));
export const hasMarket = raw=>isAllowedPortalUrl(raw) && ALLOWED_PORTALS.slice(0,10).includes(host(raw));
const links = (text,entities)=>[
  ...(entities || []).filter(e=>e.type === 'text_link').map(e=>e.url),
  ...((text || '').match(/https?:\/\/[^\s<>()[\]"']+/gi) || []).map(s=>s.replace(/[.,!?]+$/,'')),
];
export function extractAnyPublicUrl(text,entities) {
  return links(text,entities).find(isSafePublicHttpUrl) || null;
}
export function extractPortalUrl(text,entities) {
  const match = links(text,entities).find(isAllowedPortalUrl);
  if (!match) return null;
  const u = new URL(match);
  u.hash='';
  for (const key of [...u.searchParams.keys()]) if (/^(?:utm_|fbclid|gclid|_ga)/i.test(key)) u.searchParams.delete(key);
  return u.href;
}

const places = new Set([
  'bg-sofia','bg-plovdiv','bg-varna','bg-burgas','bg-sandanski','bg-bansko',
  'gr-athens','gr-thessaloniki','gr-kavala','gr-halkidiki','si-ljubljana','si-koper','si-maribor',
  'rs-belgrade','rs-novisad','rs-nis','mk-skopje','mk-ohrid',
]);

export function parseMintBriefCallbackData(data) {
  const match = typeof data === 'string' && /^invite\/([a-z-]+)\/(\d{5,8})\/(\d{2,3}(?:\.\d{1,2})?)$/.exec(data);
  if (!match || !places.has(match[1])) return null;
  const [,corridorId,price,size] = match;
  const askingEur = Number(price), areaSqm = Number(size);
  if (askingEur < 15000 || askingEur > 12000000 || areaSqm < 14 || areaSqm > 900) return null;
  return { corridorId,askingEur,areaSqm };
}
export function buildMintBriefCallbackData(q) {
  if (!q?.complete) return null;
  const v = q.input;
  const data = `invite/${v.corridorId}/${v.askingEur}/${v.areaSqm}`;
  return parseMintBriefCallbackData(data) ? data : null;
}

export function ask(text,lang) {
  const compare = /^\/compare\s+(\d{5,8})\s+(\d{2,3}(?:[.,]\d{1,2})?)(?:\s+(sea|море))?$/i.exec(text);
  if (compare) return { data:{ lang,action:'compare', budgetEur:Number(compare[1]),
    targetAreaSqm:Number(compare[2].replace(',','.')),coastOnly:Boolean(compare[3]),fitsOnly:true } };
  const clean = text.replace(/^\/(?:xray|compare)\s*/i,'').trim();
  if(clean.length<=100&&/^[\p{L}\p{M}\d’', -]+[?]?$/u.test(clean)) {
    const place=clean.replace(/^(?:(?:price[s]?|sold|median|in|for|реальные|цена|цены|продаж|сделок|в|районе)\s+)+/iu,'').replace(/\?$/,'');
    const choices=globalThis.RealtyAreas.lookup(place);
    if(choices.length){
      const district=choices.length===1?choices[0].code:choices[0].name;
      const markets=new Set(choices.map(c=>c.country));
      return {data:{lang,action:'district',district,...(markets.size===1&&{countryCode:choices[0].country.toUpperCase()})}};
    }
  }
  if (!clean || clean.length > 500 || !/\d/.test(clean) || /@|https?:|www\.|\/[rb]\/|\+\s*\d|(?:\d[\s().-]*){9,}/i.test(clean)) return null;
  const simple = /^([\p{L} -]+?)\s+(\d{5,8})\s+(\d{2,3}(?:[.,]\d{1,2})?)$/u.exec(clean);
  if (simple) return { text:`${simple[1]} €${simple[2]} ${simple[3]} m²` };
  return { text:clean };
}
