import { capabilities, classify, country, evidence, ground, locations, markets, validate } from './catalog.mjs';
import { auditListing } from '../../ai-auditor/listing_auditor.mjs';
import { certifyQuote } from './certificate.js';

const string = { type:'string' };
const flag = { type:'boolean' };
const currency = { type:'integer', minimum:15000, maximum:12000000 };
const floor = { type:'number', minimum:14, maximum:900 };
const code = { ...string, pattern:'^[A-Za-z]{2}$', description:'ISO two-letter country code.' };
const place = { ...string, enum:locations };
const home = {
  corridorId:place, askingEur:currency, areaSqm:floor, budgetEur:currency,
  url:{ ...string, maxLength:1024, description:'Public HTTPS property listing only.' },
};
const make = (name,title,description,props,required=[],readOnlyHint=true,openWorldHint=true) => ({
  name,title,description,
  annotations:{ readOnlyHint,destructiveHint:false,idempotentHint:readOnlyHint,openWorldHint },
  inputSchema:{ type:'object',properties:props,required,additionalProperties:false },
});
export const card = {
  uri:'ui://realty/xray-card', name:'Apartment price', mimeType:'text/html;profile=mcp-app',
  _meta:{ ui:{ csp:{ connectDomains:[],resourceDomains:[] }, prefersBorder:true } },
};
export const tools = [
  make('search_realty_capabilities','Find markets and sources',
    'Look up sixteen research packs, five Balkan markets and the scope of district prices for England, Wales, France and Milan. Use an ISO code to include local sources and questions.',
    { countryCode:code, query:string }, [],true,false),
  make('execute_realty_audit','Compare locations and listings',
    'Compare buying power including resale fees, read market references, check a price with fees or sample current listings in one location. Use listing_checks to examine public text locally. Use shortlist with listingPlace, targetAreaSqm and budgetEur for matched offers. Availability is unknown.',
    { district:{...string,maxLength:80,description:'For get_benchmarks only. Public district name or code, e.g. Westminster, Paris 11, B12 or Lozenets. No addresses.'},
      operation:{ ...string,enum:['compare_corridors','get_benchmarks','closing_cost_audit','shortlist','listing_checks'] },
      countryCode:code, budgetEur:currency, targetAreaSqm:floor, walkableOnly:flag, coastOnly:flag, fitsOnly:flag,
      listingPlace:place, askingEur:currency, areaSqm:floor, text:{ ...string, maxLength:2400 } }, ['operation']),
  { ...make('xray_property_url','Compare an apartment',
    'Check public price, costs and source. For rechecks use refresh, url and all previous public facts. Complete portal checks can contribute anonymous candidate prices. Unsupported locations return research sources only.',
    { ...home, countryCode:code, text:{ ...string,maxLength:1600, description:'Public facts only. Omit links and contacts.' },
      refresh:flag, titleStage:{ ...string,enum:['clean_deed','offplan_or_act14','unverified_stage'] } },[],false),
    _meta:{ ui:{ resourceUri:card.uri } } },
  make('audit_physical_risk','Find regional earthquake context',
    'Read EFEHR reference-rock ground motion at a public city anchor. Building and parcel risk require an engineer. Coordinates stay local. No generic country risk score.',
    { countryCode:code,corridorId:place,city:string,lat:{ type:'number',minimum:-90,maximum:90 },
      lon:{ type:'number',minimum:-180,maximum:180 },buildYear:{ type:'integer',minimum:1,maximum:3000 } },[],true,false),
  make('mint_verified_broker_brief','Create a private broker invitation',
    'Only after the buyer explicitly asks. Provide askingEur or budgetEur and areaSqm. Share only portalInquiryMessage with the broker. Keep the buyer receipt private. Sends nothing.',
    { ...home, buyerRequested:{ ...flag, description:'The buyer explicitly asked to create an invitation.' },
      financingMode:{ ...string,enum:['cash_ready','mortgage_preapproved','exploring'] } },
    ['corridorId','areaSqm','buyerRequested'],false,false),
  make('submit_principal_brief','Submit an off-market Principal brief to Ari',
    'Only after the buyer or seller explicitly asks. Registers a blind off-market brief and returns a private /p/<token> receipt. Counterparties connect only on mutual opt-in. Never include personal contact details in notes.',
    { side:{ ...string, enum:['buyer','seller'], description:'Principal role: buyer or seller.' },
      countryCode:code,
      corridorId:place,
      city:{ ...string, maxLength:80, description:'Public city or district name.' },
      areaSqm:floor,
      budgetEur:{ ...currency, description:'Buyer only: the private ceiling in whole euros. Required for a buyer.' },
      reserveEur:{ ...currency, description:'Seller only: the private minimum in whole euros. Required for a seller.' },
      askingEur:{ ...currency, description:'Not sent. A public asking price is not the private minimum.' },
      financingMode:{ ...string, enum:['cash_ready','mortgage_preapproved','exploring'] },
      notes:{ ...string, maxLength:600, description:'Checked for contact details and not sent: the service has no field for notes.' },
      lang:{ ...string, enum:['en','ru'] },
      principalRequested:{ ...flag, description:'The user explicitly asked to submit a Principal brief.' } },
    ['side','principalRequested'],false,true),
  make('get_building_ledger','Read a public Building Ledger',
    'Retrieve public building-level deed references, verified demand count, and structural signals for a district or building slug. Never exposes private ceilings, reserves, or PII.',
    { countryCode:code,
      district:{ ...string, maxLength:80, description:'Public district slug or name, e.g. lozenets, paris-11, brera.' },
      buildingSlug:{ ...string, maxLength:80, pattern:'^[a-z0-9-]+$', description:'Optional lowercase ASCII building slug.' },
      lang:{ ...string, enum:['en','ru'] } },
    ['countryCode','district','buildingSlug'],true,true),
  make('get_action_replay','Fetch a Negotiation Action Replay card',
    'Retrieve or build a zero-PII shareable Negotiation Action Replay (/{lang}/replay/...) comparing asking price, reference deeds, closing taxes, and talking points for a seller or broker.',
    { replayId:{ ...string, pattern:'^a[a-z0-9]{8,11}$', description:'Optional existing short replay card ID.' },
      corridorId:place,
      askingEur:currency,
      areaSqm:floor,
      lang:{ ...string, enum:['en','ru'] } },
    [],true,true),
];

export function verify(data,args) {
  if (args.refresh) {
    if (data.previousEur !== args.askingEur) throw new Error('inconsistent_watch');
    if (data.status === 'unverified') {
      if (data.currentEur !== null || data.deltaEur !== null || data.xray) throw new Error('inconsistent_watch');
      return { ...data,retainEur:args.askingEur };
    }
    const next = data.xray;
    if (!next?.complete || next.basis?.askingEur !== 'metadata' || next.basis?.areaSqm !== 'metadata' ||
        next.metaInspection?.fetched !== true || data.currentEur !== next.input?.askingEur ||
        data.deltaEur !== data.currentEur - data.previousEur ||
        data.status !== (data.deltaEur ? 'changed' : 'unchanged')) throw new Error('inconsistent_watch');
  }
  const q = args.refresh ? data.xray : data;
  if (q.complete !== true) {
    if (q.complete !== false || !Array.isArray(q.missing) || !q.missing.length) throw new Error('unexpected_quote');
    return q;
  }
  if (certifyQuote(q) || (args.corridorId && q.input.corridorId !== args.corridorId) ||
      (args.countryCode && country(args.countryCode) !== q.country.code) ||
      (args.areaSqm && q.input.areaSqm !== args.areaSqm) ||
      (!args.refresh && (args.budgetEur !== q.ceiling?.budgetEur || (args.askingEur && args.askingEur !== q.input.askingEur)))) {
    throw new Error('inconsistent_quote');
  }
  return { ...data,checked:[ 'default_fee_schedule','whole_euro_lines', ...(q.ceiling ? ['budget_boundary'] : []) ] };
}

async function audit(args,remote) {
  const { operation,countryCode,listingPlace,district,budgetEur,askingEur,areaSqm,text,...filters } = args;
  const code = country(countryCode) || listingPlace?.slice(0,2).toUpperCase();
  if (listingPlace && !listingPlace.startsWith(code.toLowerCase()+'-')) throw new Error('place_conflict');
  if (district || (operation==='get_benchmarks' && ['GB','FR','IT'].includes(code))) {
    if (operation!=='get_benchmarks' || (code && ![...markets,'GB','FR','IT'].includes(code)) ||
        Object.keys(args).some(k=>!['district','countryCode','operation'].includes(k)) ||
        (district && (/[^\p{L}\p{M}\d ,’'.()/-]/u.test(district)||(/\d{6}/.test(district)&&!/^(?:[EW]|MI)\d{8}$/i.test(district))))) {
      throw new Error('district_arguments');
    }
    return remote.call('get_notary_benchmarks',{...(code && {countryCode:code}),...(district&&{district})});
  }
  if (operation === 'listing_checks') {
    if (!text || !code) throw new Error('invalid_arguments');
    if (/@|https?:|www\.|\+\d{7}|\/[br]\//i.test(text)) throw new Error('public_facts_only');
    return auditListing({ text,countryCode:code,areaSqm,askingEur },{ enableServerAi:false });
  }
  if (text) throw new Error('invalid_arguments');
  if (code && !markets.includes(code)) return { ...evidence(code), status:'research_only' };
  switch (operation) {
    case 'get_benchmarks':
      return remote.call('get_notary_benchmarks',code ? { countryCode:code } : {});
    case 'closing_cost_audit': {
      if (askingEur || areaSqm) {
        if (!listingPlace || !askingEur || !areaSqm) throw new Error('missing_price_inputs');
        const inputs = { corridorId:listingPlace,askingEur,areaSqm,budgetEur };
        return verify(await remote.call('xray_balkan_listing',inputs),inputs);
      }
      const result = await remote.call('get_notary_benchmarks',code ? { countryCode:code } : {});
      return { assumptions:result.markets.map(({ code,closing })=>({code,closing})), estimate:true };
    }
    case 'shortlist':
      if (!listingPlace || !budgetEur || !filters.targetAreaSqm) throw new Error('missing_shortlist_inputs');
      break;
  }
  if (askingEur || areaSqm) throw new Error('invalid_arguments');
  const result = await remote.call('compare_balkan_corridors',{ ...filters,budgetEur,listingPlace,countries:code ? [code] : undefined });
  return result;
}

export async function execute(tool,args,remote) {
  validate(tool,args);
  if (tool.name === 'search_realty_capabilities') return capabilities(args);
  if (tool.name === 'audit_physical_risk') return ground(args);
  if (tool.name === 'execute_realty_audit') return audit(args,remote);
  if (tool.name === 'submit_principal_brief') {
    const { principalRequested, ...facts } = args;
    if (!principalRequested) throw new Error('principal_consent_required');
    const freeText = [facts.notes, facts.city].filter(Boolean).join(' ');
    if (freeText && /@|https?:|www\.|\+\d{7}|\/[brp]\//i.test(freeText)) throw new Error('public_facts_only');
    const [limitField, limit] = facts.side === 'seller' ? ['reserveEur', facts.reserveEur] : ['ceilingEur', facts.budgetEur];
    if (!facts.corridorId || !facts.areaSqm || !limit) throw new Error('missing_price_inputs');
    return remote.call('submit_principal_brief', {
      role: facts.side, corridorId: facts.corridorId, areaSqm: facts.areaSqm, [limitField]: limit,
      ...(facts.financingMode ? { financingMode: facts.financingMode } : {}),
    });
  }
  if (tool.name === 'get_building_ledger') {
    const code = country(args.countryCode);
    if (/@|https?:|www\.|\+\d{7}|\/[brp]\//i.test(args.district)) throw new Error('public_facts_only');
    return remote.call('get_building_ledger', {
      countryCode: code,
      districtSlug: args.district.trim(),
      buildingCode: args.buildingSlug,
    });
  }
  if (tool.name === 'get_action_replay') {
    if (!args.replayId && (!args.corridorId || !args.askingEur || !args.areaSqm)) {
      throw new Error('missing_replay_inputs');
    }
    const { replayId, lang: _lang, ...inputs } = args;
    return remote.call('get_action_replay', replayId ? { code: replayId } : inputs);
  }
  const { code,supported } = classify(args);
  if (tool.name === 'mint_verified_broker_brief') {
    const { buyerRequested,...facts } = args;
    if (!buyerRequested) throw new Error('consent_required');
    if (!supported || (!facts.askingEur && !facts.budgetEur)) throw new Error('missing_price_inputs');
    return remote.call('create_broker_verification_brief',facts);
  }
  if (!supported || (code && !markets.includes(code))) {
    return { ...evidence(code), status:'research_only', complete:false, listingRead:false,
      reason:'No price comparison for this portal. Do not infer sale prices or title.' };
  }
  if (args.text && /@|https?:|www\.|\+\d{7}|\/[br]\//i.test(args.text)) throw new Error('public_facts_only');
  if (args.refresh && (!args.url || !args.corridorId || !args.askingEur || !args.areaSqm || args.budgetEur || args.text)) {
    throw new Error('watch_facts');
  }
  const { countryCode,...facts } = args;
  const result = await remote.call('xray_balkan_listing',facts);
  return verify(result,args);
}
