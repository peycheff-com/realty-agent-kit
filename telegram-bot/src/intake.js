import '../../extension/lib/area-names.js';
import '../../extension/lib/areas.js';

export const DEFAULT_API_BASE = "https://realty.peycheff.com";
export const DEFAULT_USER_AGENT = "realty-agent-kit/3.0";
export const DEFAULT_TELEGRAM_API_BASE = "https://api.telegram.org";

export const ALLOWED_PORTALS = Object.freeze([
  // First 10 Balkan portals (exact parity with peycheff-realty registries.js)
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
  // Rest of Balkans & SEE (4)
  "njuskalo.hr",
  "realitica.com",
  "imobiliare.ro",
  "storia.ro",
  // Western, Central, Southern, Northern & Baltic Europe (34 — 48 EU/Europe portals total)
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
  "immobilienscout24.at",
  "immowelt.de",
  "funda.nl",
  "willhaben.at",
  "homegate.ch",
  "immoweb.be",
  "otodom.pl",
  "bazaraki.com",
  "sreality.cz",
  "boligsiden.dk",
  "kv.ee",
  "etuovi.com",
  "ingatlan.com",
  "daft.ie",
  "aruodas.lt",
  "athome.lu",
  "ss.lv",
  "propertymarket.com.mt",
  "finn.no",
  "hemnet.se",
  "nehnutelnosti.sk",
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
export const hasMarket = raw=>isAllowedPortalUrl(raw);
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

export function extractPrincipalBrief(text, lang = 'en') {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  const isCommand = /^\/principal(?:\s+|$)/i.test(trimmed);
  const naturalOffMarket = /\b(?:off[- ]?market|pocket listing|principal brief|private mandate|sell off[- ]?market|buy off[- ]?market|direct owner)\b|(?:без посредников|закрыт(?:ая|ой)\s+продаж|офф[- ]?маркет|прям(?:ой|ая)\s+сделк|принципал)/i.test(trimmed);
  const naturalBuySell = /(?:^|\s)(?:(?:i\s+)?(?:want\s+to|looking\s+to)\s+(?:buy|sell)|(?:buy|buying|sell|selling)\s+(?:a\s+|an\s+|my\s+|in\s+)?)(?=\S)|(?<!\p{L})(?:куплю|продам|продаю|хочу\s+купить|хочу\s+продать)(?!\p{L})/iu.test(trimmed);
  if (!isCommand && !naturalOffMarket && !naturalBuySell) return null;

  const rawBody = isCommand ? trimmed.replace(/^\/principal\s*/i, '').trim() : trimmed;
  if (!rawBody) return { empty: true, lang };

  // Strip accidental personal contact info before leaving Telegram.
  const sanitized = rawBody
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,4}\d{2,4}/g, (m) =>
      m.replace(/\D/g, '').length >= 9 ? '[redacted-phone]' : m)
    .slice(0, 600);

  const side = /\b(?:sell|selling|seller|owner|vendor)\b|(?:прода[юём]|продать|собственник|владелец)/i.test(sanitized)
    ? 'seller' : 'buyer';

  const areaMatch = /(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:m2|m²|sqm|кв\.?\s*м|м2|м²)/i.exec(sanitized);
  const areaSqm = areaMatch ? Number(areaMatch[1].replace(',', '.')) : undefined;

  const kMatch = /(?:€|eur|евро)?\s*(\d{2,4}(?:[.,]\d{1,2})?)\s*(?:k|тыс\.?)/i.exec(sanitized);
  const fullMatch = /(?:€|eur|евро)?\s*(\d{5,8})\b/i.exec(sanitized.replace(/(\d{1,3})[ ,.](\d{3})(?!\d)/g, '$1$2'));
  let amountEur;
  if (kMatch) amountEur = Math.round(Number(kMatch[1].replace(',', '.')) * 1000);
  else if (fullMatch) amountEur = Number(fullMatch[1]);
  if (amountEur && (amountEur < 15000 || amountEur > 12000000)) amountEur = undefined;

  const cityPatterns = [
    ['at-vienna', 'AT', /\b(?:vienna|wien)\b|вен[аеуы]/i],
    ['be-brussels', 'BE', /\b(?:brussels|bruxelles|brussel|antwerp)\b|брюссел/i],
    ['bg-sofia', 'BG', /\b(?:sofia|lozenets|iztok|oborishte)\b|(?:софи[яи]|лозенец)/i],
    ['bg-varna', 'BG', /\bvarna\b|варн[аеу]/i],
    ['bg-plovdiv', 'BG', /\bplovdiv\b|пловдив/i],
    ['bg-burgas', 'BG', /\bburgas\b|бургас/i],
    ['ch-zurich', 'CH', /\b(?:zurich|zürich|geneva|genève)\b|цюрих|женев/i],
    ['cy-limassol', 'CY', /\b(?:limassol|nicosia|paphos|cyprus)\b|лимасол|никоси|пафос|кипр/i],
    ['cz-prague', 'CZ', /\b(?:prague|praha|brno)\b|праг[аеу]/i],
    ['de-berlin', 'DE', /\b(?:berlin|munich|münchen|frankfurt)\b|берлин|мюнхен/i],
    ['dk-copenhagen', 'DK', /\b(?:copenhagen|københavn|aarhus)\b|копенгаген/i],
    ['ee-tallinn', 'EE', /\b(?:tallinn|tartu)\b|таллин/i],
    ['es-madrid', 'ES', /\bmadrid\b|мадрид/i],
    ['es-barcelona', 'ES', /\bbarcelona\b|барселон/i],
    ['es-malaga', 'ES', /\b(?:malaga|málaga|marbella|valencia)\b|малаг|валенси/i],
    ['fi-helsinki', 'FI', /\b(?:helsinki|tampere)\b|хельсинк/i],
    ['fr-paris', 'FR', /\b(?:paris|lyon|nice)\b|париж|лион|ницц/i],
    ['gb-london', 'GB', /\b(?:london|manchester|edinburgh)\b|лондон|манчестер|эдинбург/i],
    ['gr-athens', 'GR', /\b(?:athens|kolonaki|glyfada)\b|афин/i],
    ['gr-thessaloniki', 'GR', /\bthessaloniki\b|салоник/i],
    ['hr-zagreb', 'HR', /\b(?:zagreb|split|dubrovnik)\b|загреб|сплит|дубровник/i],
    ['hu-budapest', 'HU', /\b(?:budapest|debrecen)\b|будапешт/i],
    ['ie-dublin', 'IE', /\b(?:dublin|cork)\b|дублин/i],
    ['it-milan', 'IT', /\b(?:milan|milano|brera|rome|roma|florence)\b|милан|рим[аеу]?/i],
    ['lt-vilnius', 'LT', /\b(?:vilnius|kaunas)\b|вильнюс/i],
    ['lu-luxembourg', 'LU', /\bluxembourg\b|люксембург/i],
    ['lv-riga', 'LV', /\b(?:riga|rīga|jurmala)\b|риг[аеу]|юрмал/i],
    ['me-podgorica', 'ME', /\b(?:podgorica|budva|kotor|tivat)\b|подгориц|будв|котор|тиват/i],
    ['mk-skopje', 'MK', /\b(?:skopje|ohrid)\b|скопье|охрид/i],
    ['mt-valletta', 'MT', /\b(?:valletta|sliema|malta)\b|валетт|мальт/i],
    ['nl-amsterdam', 'NL', /\b(?:amsterdam|rotterdam|utrecht)\b|амстердам|роттердам/i],
    ['no-oslo', 'NO', /\b(?:oslo|bergen)\b|осло|берген/i],
    ['pl-warsaw', 'PL', /\b(?:warsaw|warszawa|krakow|kraków|gdansk)\b|варшав|краков|гданьск/i],
    ['pt-lisbon', 'PT', /\b(?:lisbon|lisboa|porto|faro)\b|лиссабон|порту/i],
    ['ro-bucharest', 'RO', /\b(?:bucharest|bucurești|cluj|brasov)\b|бухарест|клуж/i],
    ['rs-belgrade', 'RS', /\b(?:belgrade|beograd|novi sad)\b|белград|нови сад/i],
    ['se-stockholm', 'SE', /\b(?:stockholm|gothenburg|malmö|malmo)\b|стокгольм/i],
    ['si-ljubljana', 'SI', /\b(?:ljubljana|koper|maribor)\b|люблян|копер|марибор/i],
    ['sk-bratislava', 'SK', /\b(?:bratislava|kosice|košice)\b|братислав/i],
    ['ae-dubai', 'AE', /\bdubai\b|дуба[йея]/i],
  ];
  const matched = cityPatterns.find(([, , re]) => re.test(sanitized));
  const corridorId = matched?.[0];
  const countryCode = matched?.[1];

  // For natural buy/sell phrasing without explicit /principal or off-market keyword,
  // require at least a recognized city/country or numeric area/budget so casual chatter is not hijacked.
  if (!isCommand && !naturalOffMarket && !corridorId && !areaSqm && !amountEur) return null;

  return {
    side,
    summary: sanitized,
    lang: lang === 'ru' ? 'ru' : 'en',
    source: 'telegram',
    ...(corridorId ? { corridorId } : {}),
    ...(countryCode ? { countryCode } : {}),
    ...(areaSqm && areaSqm >= 14 && areaSqm <= 900 ? { areaSqm } : {}),
    ...(amountEur ? (side === 'seller' ? { askingEur: amountEur } : { budgetEur: amountEur }) : {}),
  };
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
