import { readFileSync } from 'node:fs';
import { object } from './remote.mjs';

const read = file => JSON.parse(readFileSync(new URL('../../'+file,import.meta.url), 'utf8'));
export const markets = ['BG','GR','SI','RS','MK'];
const publicHosts = new Map([
  // Balkans
  ['imot.bg','BG'], ['alo.bg','BG'], ['homes.bg','BG'],
  ['xe.gr','GR'], ['spitogatos.gr','GR'],
  ['nepremicnine.net','SI'],
  ['4zida.rs','RS'], ['halooglasi.com','RS'],
  ['pazar3.mk','MK'], ['reklama5.mk','MK'],
  ['njuskalo.hr','HR'], ['realitica.com','ME'],
  ['imobiliare.ro','RO'], ['storia.ro','RO'],
  // Southern, Western & Central Europe
  ['idealista.com','ES'], ['fotocasa.es','ES'],
  ['idealista.pt','PT'],
  ['idealista.it','IT'], ['immobiliare.it','IT'], ['casa.it','IT'],
  ['seloger.com','FR'], ['leboncoin.fr','FR'], ['bienici.com','FR'],
  ['immobilienscout24.de','DE'],
  ['immobilienscout24.at','AT'], ['willhaben.at','AT'],
  ['homegate.ch','CH'],
  ['funda.nl','NL'], ['otodom.pl','PL'],
  // UK, UAE, US
  ['rightmove.co.uk','GB'], ['zoopla.co.uk','GB'],
  ['propertyfinder.ae','AE'], ['bayut.com','AE'],
  ['zillow.com','US'], ['redfin.com','US'],
]);
const packs = new Map(read('packs/index.json').priorityMarkets.map(({ iso2 })=>[iso2,read('packs/'+iso2+'.json')]));
const hazard = read('datasets/ground-motion.json');
const places = hazard.records;
export const locations = places.map(p=>p.id);
export const codes = [...packs.keys()];
export function country(raw) {
  const code = raw?.toUpperCase();
  return code === 'UK' ? 'GB' : code;
}

export function evidence(code) {
  const p = packs.get(code);
  if (!p) throw new Error('unknown_market');
  return {
    countryCode:code, name:p.name, currency:p.currency, portals:p.portals,
    pricing:markets.includes(code) ? 'scoped_references' :
      code==='IT' ? 'milan_omi_quotations' : ['GB','FR'].includes(code)?'district_sales':'research_only',
    ...(['GB','FR','IT','BG'].includes(code)&&{districtReports:'https://realty.peycheff.com/en/prices/#'+code.toLowerCase()}),
    listingHosts:[...publicHosts].filter(([,market])=>market === code).map(([domain])=>domain),
    locations:places.filter(p=>p.id.startsWith(code.toLowerCase()+'-')).map(({ id,name })=>({ id,name })),
    sources:p.officialDeedSources.map(({ name,url,confidenceTier })=>({ name,url,kind:confidenceTier })),
    costs:p.closingCosts,
    checks:p.mandatoryTitleChecks,
  };
}

export function capabilities({ countryCode,query }) {
  const needle = (query || '').trim().toLowerCase();
  const matches = [...packs.values()].filter(p=>(!countryCode || p.iso2 === country(countryCode)) &&
    (!needle || [p.name,p.iso2,p.currency,...p.portals,...p.mandatoryTitleChecks,
      ...p.officialDeedSources.map(s=>s.name),...places.filter(s=>s.id.startsWith(p.iso2.toLowerCase()+'-'))
        .flatMap(s=>[s.id,s.nativeName,...Object.values(s.name)])].join(' ').toLowerCase().includes(needle)));
  return { matches:matches.map(p=>{
    const { checks,sources,...summary } = evidence(p.iso2);
    return countryCode ? { ...summary,sources,checks } : summary;
  }), limitations:'A source link is a research lead. Check each observation for scope, unit and method.' };
}

export function classify({ countryCode, corridorId, url }) {
  const corridor = corridorId?.split('-')[0].toUpperCase();
  const code = country(countryCode);
  let host,fromHost;
  if (url) {
    const link = new URL(url);
    if (link.protocol !== 'https:' || link.username || link.password || link.port || /[\u0000-\u001f\\]/.test(url)) {
      throw new Error('url');
    }
    host = link.hostname.toLowerCase().replace(/^www\./,'');
    const owners = [...packs.values()].filter(p=>p.portals.includes(host));
    fromHost = publicHosts.get(host) || (owners.length === 1 ? owners[0].iso2 : undefined);
    if (fromHost == null && !code) throw new Error('unsupported_host');
  }
  const supplied = new Set([code,corridor,fromHost].filter(Boolean));
  if (supplied.size > 1) throw new Error('place_conflict');
  return { code:code || corridor || fromHost, supported:!url || publicHosts.has(host) };
}

const refer = 'https://www.efehr.org/earthquake-hazard/hazard-map/';
export function ground({ corridorId,countryCode,city,lat,lon,buildYear }) {
  if ((lat == null) !== (lon == null)) throw new Error('coordinates');
  const code = country(countryCode);
  const title = city?.trim().toLowerCase();
  const cityMatches = p => [p.nativeName,...Object.values(p.name)].some(n=>n.toLowerCase() === title);
  const point = places.find(p=>corridorId ? p.id === corridorId : title ? cityMatches(p) :
    lat != null && Math.abs(p.lat-lat) < 0.00001 && Math.abs(p.lon-lon) < 0.00001);
  if (point && ((code && !point.id.startsWith(code.toLowerCase()+'-')) || (title && !cityMatches(point)))) {
    throw new Error('place_conflict');
  }
  const assessment = {
    scope:'city_anchor', siteAssessed:false, buildingAssessed:false, floodAssessed:false,
    note:'Ground motion on reference rock. No inference about the safety, vulnerability or insurance of a home.',
    next:['Ask a qualified engineer for the site and building assessment.',
      'Check local flood maps and insurance exclusions for the parcel.'],
    map:refer,
  };
  if (buildYear) assessment.next.push('Confirm the approval year and obtain any retrofit records.');
  if (!point) return { ...assessment,status:'no_local_measurement', available:locations.filter(id=>!code || id.startsWith(code.toLowerCase()+'-')) };
  const { id,name,grid,pgaG,source,sourceSha256 } = point;
  return { ...assessment, status:'area_context', corridorId:id, name, model:hazard.model,
    query:{ lat:point.lat,lon:point.lon }, grid, pgaG, annualExceedance:hazard.annualExceedance,
    source,sourceSha256, license:hazard.license, attribution:hazard.source };
}

const member = (v,s) => {
  if (s.type === 'integer' ? !Number.isSafeInteger(v) : typeof v !== s.type) return false;
  if (s.enum && !s.enum.includes(v)) return false;
  if (s.type === 'string') return v.trim().length > 0 && v.length <= (s.maxLength || 256) && (!s.pattern || new RegExp(s.pattern).test(v));
  if (typeof v === 'number') return Number.isFinite(v) && v >= s.minimum && v <= s.maximum;
  return true;
};

export function validate(tool,args) {
  const schema = tool.inputSchema;
  if (!object(args) || schema.required.some(k=>!Object.hasOwn(args,k)) ||
      Object.entries(args).some(([k,v])=>!Object.hasOwn(schema.properties,k) || !member(v,schema.properties[k]))) {
    throw new Error('invalid_arguments');
  }
  if (args.countryCode && !packs.has(country(args.countryCode))) throw new Error('unknown_market');
}
