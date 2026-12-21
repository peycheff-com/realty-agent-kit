// Public, reversible short links. These are submitted figures, never a
// credential or proof of a listing. Keep the order append-only for old links.
const places = [
  'bg-sofia','bg-sandanski','bg-plovdiv','bg-varna','bg-burgas','bg-bansko',
  'gr-thessaloniki','gr-kavala','gr-halkidiki','gr-athens','si-ljubljana','si-koper',
  'si-maribor','rs-belgrade','rs-novisad','rs-nis','mk-skopje','mk-ohrid',
];
const PRICE = 12000001, AREA = 90001;
const base = 'https://realty.peycheff.com/x/';

// Whitelist exactly three facts. Never use a spread, free text, an address,
// a source URL, financing, a private ceiling or the offered negotiation price.
export function priceCardId({ corridorId, areaSqm, askingEur } = {}, lang = 'en', example = false) {
  const market = places.indexOf(corridorId);
  if (market < 0 || !Number.isInteger(askingEur) || askingEur < 15000 || askingEur >= PRICE ||
      !Number.isFinite(areaSqm) || areaSqm < 14 || areaSqm > 900) return null;
  const area = Math.round(areaSqm * 100);
  if (area / 100 !== areaSqm) return null;
  const tag = 4 * market + (lang === 'ru' ? 1 : 0) + (example ? 2 : 0);
  const n = (tag * AREA + area) * PRICE + askingEur;
  const value = n.toString(36);
  // A single check character catches broken copy and paste.
  return 'a' + value + (n % 31).toString(36);
}

export function priceCardUrl(input, lang = 'en', example = false) {
  const id = priceCardId(input,lang,example);
  return id ? base + id : null;
}

export function replayCardUrl(input, lang = 'en', example = false) {
  const id = priceCardId(input, lang, example);
  const locale = lang === 'ru' ? 'ru' : 'en';
  return id ? `https://realty.peycheff.com/${locale}/replay/${id}/` : null;
}

function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function buildingLedgerUrl({ countryCode, corridorId, city, buildingSlug } = {}, lang = 'en') {
  const cc = String(countryCode || corridorId?.split('-')[0] || '').toLowerCase();
  if (!/^[a-z]{2}$/.test(cc)) return null;
  const locale = lang === 'ru' ? 'ru' : 'en';
  const district = slugify(corridorId?.split('-').slice(1).join('-') || city || 'index') || 'index';
  const building = slugify(buildingSlug);
  return building
    ? `https://realty.peycheff.com/${locale}/building/${cc}/${district}/${building}/`
    : `https://realty.peycheff.com/${locale}/building/${cc}/${district}/`;
}

export function principalDeepLink({ countryCode, corridorId, askingEur, areaSqm } = {}, lang = 'en') {
  const locale = lang === 'ru' ? 'ru' : 'en';
  const params = new URLSearchParams();
  const cc = String(countryCode || corridorId?.split('-')[0] || '').toUpperCase();
  if (/^[A-Z]{2}$/.test(cc)) params.set('market', cc);
  if (corridorId && /^[a-z]{2}-[a-z0-9-]+$/.test(corridorId)) params.set('corridor', corridorId);
  if (Number.isSafeInteger(askingEur) && askingEur >= 15000 && askingEur <= 12000000) params.set('eur', String(askingEur));
  if (Number.isFinite(areaSqm) && areaSqm >= 14 && areaSqm <= 900) params.set('area', String(Number(areaSqm.toFixed(2))));
  const hash = params.toString();
  return `https://realty.peycheff.com/${locale}/principal/${hash ? '#' + hash : ''}`;
}

export function priceCardFacts(id) {
  if (typeof id !== 'string' || !/^a[a-z0-9]{8,11}$/.test(id)) return null;
  const n = Number.parseInt(id.slice(1,-1),36);
  if (!Number.isSafeInteger(n)) return null;
  const remaining = Math.floor(n / PRICE);
  const tag = Math.floor(remaining / AREA);
  const lang = tag & 1 ? 'ru' : 'en';
  const example = Boolean(tag & 2);
  const input = {
    corridorId: places[Math.floor(tag / 4)],
    areaSqm: (remaining % AREA) / 100,
    askingEur: n % PRICE,
  };
  if (priceCardId(input,lang,example) !== id) return null;
  return {input,lang,example};
}
