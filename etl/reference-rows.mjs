// Field names with "deed" remain for old readers. Only published medians
// of registered transfers may populate them. Missing observations stay null.
import { EUROSTAT_GLOBAL_URL } from './sources.mjs';

export const tiers = {
  offers:'Median of asking prices on a portal.',
  agency:'Average sale price reported by an agency.',
  transfer:'Median of registered transfers from a secondary index.',
  resale:'Published median of resale transactions.',
  registered_sales:'Reconciled median of official government-registered property sales.',
  quotation_midpoint:'Midpoint of official government quotation interval (EUR/gross m²).',
  mean:'Reported mean of registered sales.',
  index_only:'A price index. The index has no area or currency.',
  bank_valuation:'Bank appraisals from the named statistical series.',
  release_inventory:'Availability of a dataset release.',
  source_link:'Research source only. No observation.',
};

export function flatRow(m,c) {
  const ref = c.reference;
  if (!['offers','agency','transfer','resale','mean'].includes(ref?.kind) ||
      !Number.isSafeInteger(ref.value) || ref.value <= 0 || !ref.method?.en ||
      !ref.scope?.en || !ref.publisher || !ref.url?.startsWith('https://')) {
    throw new Error('Missing evidence for '+c.id);
  }
  const eligible = ref.kind === 'transfer' || ref.kind === 'resale';
  return {
    country:m.code, corridor_id:c.id,corridor:c.name.en,walkable:c.walkable,
    deed_p25_eur_sqm:eligible ? ref.p25 ?? null : null,
    deed_median_eur_sqm:eligible ? ref.value : null,
    deed_p75_eur_sqm:eligible ? ref.p75 ?? null : null,
    portal_typical_markup_pct:null,gross_yield_pct:null,
    transfer_tax_pct:m.closing.transferTaxPct,notary_registry_pct:m.closing.notaryAndRegistryPct,
    legal_tech_eur:m.closing.legalAndTechnicalEur,
    eurostat_latest_period:m.eurostat?.latestPeriod ?? null,eurostat_index_2015:m.eurostat?.latestIndex2015 ?? null,
    eurostat_yoy_pct:m.eurostat?.latestYoyPct ?? null,authority:ref.publisher,
    reference_kind:ref.kind,reference_eur_sqm:ref.value,reference_method:ref.method.en,reference_scope:ref.scope.en,
    sample_size:ref.sample ?? null,primary_source_url:ref.url,individual_title_verified:false,
    transfer_payer:m.closing.payer,fee_source_url:m.closing.taxUrl,
  };
}

function countryRow(pm,feeds) {
  const source = pm.officialDeedSources[0];
  const row = {
    record_type:'priority_market',iso2:pm.iso2,eurostat_geo:pm.eurostatGeo,market_name:pm.name,
    corridor_id:null,corridor:null,currency:pm.currency,
    deed_p25_eur_sqm:null,deed_median_eur_sqm:null,deed_p75_eur_sqm:null,
    portal_typical_markup_pct:null,gross_yield_pct:null,
    transfer_tax_pct:pm.closingCosts.transferTaxPct,notary_registry_pct:pm.closingCosts.notaryRegistryPct,
    legal_tech_eur:pm.closingCosts.legalTechEur,buyer_broker_typical_pct:null,
    eurostat_latest_period:pm.eurostat?.latestPeriod ?? null,eurostat_index_2015:pm.eurostat?.latestIndex2015 ?? null,
    eurostat_yoy_pct:pm.eurostat?.latestYoyPct ?? null,national_metric_label:null,national_metric_value:null,
    confidence_tier:'source_link',primary_source_url:source.url,authority:source.name,
    reference_kind:null,reference_eur_sqm:null,reference_method:null,reference_scope:null,sample_size:null,
    individual_title_verified:false,transfer_payer:pm.closingCosts.payer ?? null,fee_source_url:pm.closingCosts.sourceUrl ?? null,
    series_period:null,
  };
  const metric = (name,value,confidence_tier,feed,series_period)=>Object.assign(row,{
    national_metric_label:name,national_metric_value:String(value),confidence_tier,series_period,
    primary_source_url:feed.url,authority:feed.name,
  });
  const { franceDvf:f,spainIne:s,portugalIne:p,usFhfa:u } = feeds;
  if (pm.iso2 === 'FR' && f.latestYear) {
    metric('dvf_latest_release_year',f.latestYear,'release_inventory',f,String(f.latestYear));
  } else if (pm.iso2 === 'ES' && Number.isFinite(s.nationalIndex)) {
    metric('ine_ipv_national_index',s.nationalIndex,'index_only',s,s.latestYear+' period '+s.latestPeriodCode);
  } else if (pm.iso2 === 'PT' && Number.isFinite(p.portugalMedianEurSqm)) {
    metric('ine_bank_eval_median_eur_sqm',p.portugalMedianEurSqm,'bank_valuation',p,p.latestPeriod);
  } else if (pm.iso2 === 'US' && Number.isFinite(u?.nationalIndexNsa)) {
    metric('fhfa_purchase_only_hpi',u.nationalIndexNsa,'index_only',u,u.latestPeriod);
  } else if (row.eurostat_index_2015 != null) {
    metric('eurostat_hpi_2015',row.eurostat_index_2015,'index_only',
      { name:'Eurostat, prc_hpi_q',url:EUROSTAT_GLOBAL_URL },row.eurostat_latest_period);
  }
  return row;
}

export function records(markets,places,eurostat,feeds) {
  const rows = markets.map(m=>countryRow(m,feeds));
  const owned = new Set(markets.map(m=>m.eurostatGeo));
  for (const g of Object.values(eurostat.geos)) {
    if (owned.has(g.eurostatGeo)) continue;
    const series = countryRow({ iso2:g.iso2,eurostatGeo:g.eurostatGeo,name:g.label,currency:null,eurostat:g,
      closingCosts:{transferTaxPct:null,notaryRegistryPct:null,legalTechEur:null},
      officialDeedSources:[{ name:'Eurostat, prc_hpi_q',url:EUROSTAT_GLOBAL_URL }] },feeds);
    rows.push({ ...series,record_type:'eurostat_fallback' });
  }
  const pt = rows.find(row=>row.iso2==='PT');
  const p = feeds.portugalIne;
  for (const [town,value] of [['Lisboa',p.lisboaMedianEurSqm],['Porto',p.portoMedianEurSqm]]) {
    if (!Number.isFinite(value)) continue;
    rows.push({ ...pt,record_type:'corridor_benchmark',corridor_id:'pt-'+town.toLowerCase(),corridor:town,
      reference_kind:'bank_valuation',reference_eur_sqm:value,reference_scope:town,reference_method:'Median bank appraisal',
      confidence_tier:'bank_valuation',authority:p.name,primary_source_url:p.url,series_period:p.latestPeriod,
      national_metric_label:null,national_metric_value:null });
  }
  const rh = feeds.regionalHighlights || { fr: [], gb: [], it: [] };
  const frBase = rows.find((row) => row.iso2 === 'FR' && row.record_type === 'priority_market');
  if (frBase) {
    for (const item of rh.fr || []) {
      rows.push({
        ...frBase,
        record_type: 'corridor_benchmark',
        corridor_id: `fr-${item.code}`,
        corridor: item.name,
        deed_p25_eur_sqm: Math.round(item.p25),
        deed_median_eur_sqm: Math.round(item.median),
        deed_p75_eur_sqm: Math.round(item.p75),
        reference_kind: 'registered_sales',
        reference_eur_sqm: Math.round(item.median),
        reference_method: 'Median registered single-lot apartment sale (EUR/built m²)',
        reference_scope: item.name,
        sample_size: item.observations,
        confidence_tier: 'registered_sales',
        authority: 'DGFiP DVF / Etalab',
        primary_source_url: 'https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees',
        series_period: item.period,
        national_metric_label: null,
        national_metric_value: null,
      });
    }
  }
  const itBase = rows.find((row) => row.iso2 === 'IT' && row.record_type === 'priority_market');
  if (itBase) {
    for (const item of rh.it || []) {
      rows.push({
        ...itBase,
        record_type: 'corridor_benchmark',
        corridor_id: `it-milan-${item.code.toLowerCase()}`,
        corridor: `Milan ${item.code} (${item.name.slice(0, 42)})`,
        deed_p25_eur_sqm: null,
        deed_median_eur_sqm: null,
        deed_p75_eur_sqm: null,
        reference_kind: 'quotation_midpoint',
        reference_eur_sqm: Math.round(item.midpoint),
        reference_method: 'OMI civil dwelling quotation interval midpoint (EUR/gross m²)',
        reference_scope: `Milan OMI ${item.code}`,
        sample_size: null,
        confidence_tier: 'quotation_midpoint',
        authority: 'Agenzia delle Entrate OMI / Comune di Milano',
        primary_source_url: 'https://dati.comune.milano.it/dataset/ds1996-quotazioni-immobiliari-omi-compravendita',
        series_period: item.period,
        national_metric_label: null,
        national_metric_value: null,
      });
    }
  }
  const gbBase = rows.find((row) => row.iso2 === 'GB' && row.record_type === 'priority_market');
  if (gbBase) {
    for (const item of rh.gb || []) {
      rows.push({
        ...gbBase,
        record_type: 'corridor_benchmark',
        corridor_id: `gb-${item.code}`,
        corridor: item.name,
        currency: 'GBP',
        deed_p25_eur_sqm: null,
        deed_median_eur_sqm: null,
        deed_p75_eur_sqm: null,
        reference_kind: 'registered_sales',
        reference_eur_sqm: null,
        reference_method: 'Median registered flat resale price (whole property GBP)',
        reference_scope: `${item.name} (whole property GBP)`,
        sample_size: item.observations,
        confidence_tier: 'registered_sales',
        authority: 'HM Land Registry PPD',
        primary_source_url: 'https://www.gov.uk/government/statistical-data-sets/price-paid-data-yearly-file',
        series_period: item.period,
        national_metric_label: 'hmlr_flat_median_gbp',
        national_metric_value: String(Math.round(item.median)),
      });
    }
  }
  const esBase = rows.find((row) => row.iso2 === 'ES' && row.record_type === 'priority_market');
  const esMivau = feeds.spainMivau;
  if (esBase && esMivau?.provinces?.length) {
    for (const item of esMivau.provinces) {
      rows.push({
        ...esBase,
        record_type: 'corridor_benchmark',
        corridor_id: item.id,
        corridor: item.name,
        deed_p25_eur_sqm: null,
        deed_median_eur_sqm: null,
        deed_p75_eur_sqm: null,
        reference_kind: 'bank_valuation',
        reference_eur_sqm: item.eurSqm,
        reference_method: 'Official appraised free-market housing value (Valor Tasado Libre, EUR/m²)',
        reference_scope: `${item.name} province`,
        sample_size: null,
        confidence_tier: 'bank_valuation',
        authority: esMivau.name,
        primary_source_url: esMivau.url,
        series_period: esMivau.latestPeriod,
        national_metric_label: null,
        national_metric_value: null,
      });
    }
  }
  const nlBase = rows.find((row) => row.iso2 === 'NL' && row.record_type === 'priority_market');
  const nlCbs = feeds.netherlandsCbs;
  if (nlBase && nlCbs?.regions?.length) {
    for (const item of nlCbs.regions) {
      if (item.code === 'NL01') continue;
      rows.push({
        ...nlBase,
        record_type: 'corridor_benchmark',
        corridor_id: item.id,
        corridor: item.name,
        currency: 'EUR',
        deed_p25_eur_sqm: null,
        deed_median_eur_sqm: null,
        deed_p75_eur_sqm: null,
        reference_kind: 'registered_sales',
        reference_eur_sqm: null,
        reference_method: 'Official mean purchase price of existing own homes (whole home EUR)',
        reference_scope: `${item.name} (whole home mean EUR, not per m²)`,
        sample_size: null,
        confidence_tier: 'registered_sales',
        authority: nlCbs.name,
        primary_source_url: nlCbs.url,
        series_period: nlCbs.latestPeriod,
        national_metric_label: 'cbs_avg_purchase_price_eur',
        national_metric_value: String(item.meanHomeEur),
      });
    }
  }
  for (const place of places) {
    const row = rows.find(q=>q.iso2===place.country && q.record_type==='priority_market');
    const { country,walkable,...facts } = place;
    rows.push({ ...row,...facts,record_type:'corridor_benchmark',national_metric_label:null,national_metric_value:null,
      series_period:null,confidence_tier:facts.reference_kind });
  }
  return rows;
}
