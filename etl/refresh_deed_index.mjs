#!/usr/bin/env node
// Preserve the external file names. Rows state what was actually observed.
import { createHash } from 'node:crypto';
import { readFile,mkdir,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { collect,BENCHMARKS_URL,EUROSTAT_BALKAN_URL } from './sources.mjs';
import { flatRow,records,tiers } from './reference-rows.mjs';
export { parseEurostatCube } from './sources.mjs';

const datasets = new URL('../datasets/',import.meta.url);
const stamp = raw=>createHash('sha256').update(JSON.stringify(raw)).digest('hex');
const generatedBy='etl/refresh_deed_index.mjs';
const schemaVersion='2.1.0';

function csv(rows) {
  const keys = Object.keys(rows[0]);
  const escape = raw=>{
    const v = String(raw ?? '');
    if (/[",\n\r]/.test(v)) return '"'+v.replaceAll('"','""')+'"';
    return v;
  };
  return [keys.join(','),...rows.map(r=>keys.map(k=>escape(r[k])).join(','))].join('\n')+'\n';
}

function summary(payload,places) {
  const global = Boolean(payload.rows);
  const title = global ? 'Market sources and price indices' : 'Apartment prices in five Balkan markets';
  const lines = [
    '# '+title,'',
    'The filenames are kept for existing readers. The table covers area references. It cannot verify the sale price, title or availability of a particular home. A blank column means that measurement is unavailable.','',
    'Each row below links to its source. Use `reference_eur_sqm` with `reference_method` and `reference_scope`. Only a published median of registered sales can populate the legacy `deed_median_eur_sqm` field. Fees describe a cash resale scenario. Check the actual contract, municipality and quotes.','',
    '| Area | EUR/m² | Observation | Scope | Sample | Source |','|---|---:|---|---|---:|---|',
    ...places.map(r=>`| ${r.corridor} | ${r.reference_eur_sqm} | ${r.reference_method} | ${r.reference_scope} | ${r.sample_size ?? ''} | [${r.authority}](${r.primary_source_url}) |`),
    '',
  ];
  if (global) {
    const { eurostat,liveFeeds } = payload;
    lines.push('## Coverage','',
      `The [Eurostat series](${eurostat.sourceUrl}) returned ${eurostat.reportedGeoCount} populated geographies out of ${eurostat.geoCount}. The index measures price change. A release year describes a file, and a bank appraisal describes an appraisal. Neither is a recorded transfer.`,'',
      '| Source | Observation | Read |','|---|---|---|');
    for (const [k,v] of Object.entries(liveFeeds)) {
      if (!v || !v.url || !v.name) continue;
      const field = {
        franceDvf:'Release directory',
        portugalIne:'Bank appraisals',
        spainIne:'Price index',
        spainMivau:'Bank appraisals',
        netherlandsCbs:'Registered mean home prices',
        gursEtn:'Official resale medians (Preglednica 9)',
        rgzReport:'Official resale medians (Tabela 10 & 11)',
      }[k] || 'Availability only';
      const period = v.latestPeriod || v.latestYear || v.period;
      const status = v.reachable ? 'Received' : v.retained ? 'Previous sample retained' : 'Unavailable';
      lines.push(`| [${v.name}](${v.url}) | ${field}${period ? ', '+period : ''} | ${status} |`);
    }
    if (payload.balkanRegistryParity?.length) {
      lines.push('','## GURS ETN & RGZ Live Parity','',
        '| Corridor | Source | Live EUR/m² | Benchmark EUR/m² | Sample | Match |',
        '|---|---|---:|---:|---:|---|',
        ...payload.balkanRegistryParity.map(p=>`| ${p.corridorId} | ${p.authority} | ${p.liveMedianEurSqm} | ${p.benchmarkEurSqm} | ${p.liveSampleSize ?? ''} | ${p.exactMatch ? 'Exact' : `Delta ${p.deltaEurSqm}`} |`));
    }
    lines.push('','The French release listing contains no observations about an individual property. The Portuguese series can stop before the current observation period. Check `series_period`. In the United States the file size is transport metadata.','','## Source reachability','',
      'A response to an HTTP HEAD request only describes access to the named endpoint.','',
      '| Source | Result |','|---|---|',
      ...payload.registryProbes.map(p=>`| [${p.name}](${p.url}) | ${p.httpStatus ?? 'No response'} |`),'');
  }
  lines.push('Core SHA-256 `'+payload.provenance.dataSha256+'`. See the JSON for coverage and provenance.','');
  return lines.join('\n');
}

function retain(samples,prior) {
  const fields={
    franceDvf:['releaseYears','latestYear'],
    spainIne:['latestYear','latestPeriodCode','nationalIndex','nationalYoyPct','nationalQoqPct'],
    portugalIne:['latestPeriod','municipalityRowsWithValues','portugalMedianEurSqm','lisboaMedianEurSqm','portoMedianEurSqm'],
    gursEtn:['period','regionCount','regions','corridors','sha256','lastModified'],
    rgzReport:['period','cityCount','cities','belgradeDistrictCount','belgradeDistricts','corridors','sha256','lastModified'],
  };
  return Object.fromEntries(Object.entries(samples).map(([key,v])=>{
    const old = prior?.[key];
    if (v.reachable || !fields[key] || old?.url !== v.url || !(old?.reachable || old?.retained)) return [key,v];
    const copy = { ...v,retained:true };
    for (const k of fields[key]) copy[k]=old[k];
    return [key,copy];
  }));
}

function computeBalkanRegistryParity(liveFeeds, places) {
  const byId = new Map(places.map((r) => [r.corridor_id, r]));
  const items = [];
  for (const [authority, feed] of [['GURS / ETN', liveFeeds.gursEtn], ['RGZ', liveFeeds.rgzReport]]) {
    for (const row of feed?.corridors || []) {
      const bench = byId.get(row.corridorId);
      if (!bench) continue;
      const delta = row.medianEurSqm - bench.reference_eur_sqm;
      items.push({
        corridorId: row.corridorId,
        authority,
        period: row.period || feed.period || null,
        liveMedianEurSqm: row.medianEurSqm,
        benchmarkEurSqm: bench.reference_eur_sqm,
        deltaEurSqm: delta,
        liveSampleSize: row.sampleSize ?? null,
        benchmarkSampleSize: bench.sample_size ?? null,
        exactMatch: delta === 0 && (row.sampleSize ?? null) === (bench.sample_size ?? null),
      });
    }
  }
  return items;
}

export async function publish({ benchmarksResp,eurostatGlobal,eurostatBalkan,liveFeeds:feeds,balkanProbes,allRegistryProbes,packBundle }) {
  const path = new URL('global-deed-benchmarks.json',datasets);
  let previous;
  try { previous=JSON.parse(await readFile(path,'utf8')); }
  catch(e) { if (e.code !== 'ENOENT') throw e; }
  const liveFeeds=retain(feeds,previous?.liveFeeds);
  const markets=benchmarksResp.markets.map(m=>({
    code:m.code,name:m.name.en,authority:m.authority.name.en,authorityUrl:m.authority.url,
    cadastreUrl:m.authority.cadastreUrl,closing:m.closing,deedChecks:m.deedChecks.en,
    eurostat:eurostatBalkan.countries[m.code] || null,corridors:m.corridors,
  }));
  const places=markets.flatMap(m=>m.corridors.map(c=>flatRow(m,c)));
  const ids=new Set(places.map(p=>p.corridor_id));
  if (ids.size !== places.length || ids.size < 18 || markets.length !== 5 ||
      eurostatGlobal.reportedGeoCount < 30 || packBundle.packs.length !== 16) {
    throw new Error('Insufficient coverage. The existing dataset was left in place.');
  }
  const balkanSha256=stamp({eurostat:eurostatBalkan,markets,flatRows:places});
  const balkan={ schemaVersion,provenance:{ dataSha256:balkanSha256,benchmarksUrl:BENCHMARKS_URL,
    eurostatUrl:EUROSTAT_BALKAN_URL,generatedBy },eurostat:eurostatBalkan,registryProbes:balkanProbes,markets,corridorRows:places };
  const priorityMarkets=packBundle.packs.map(p=>({
    iso2:p.iso2,name:p.name,currency:p.currency,eurostatGeo:p.eurostatGeo,closingCosts:p.closingCosts,
    foreignBuyerRule:p.foreignBuyerRule,mandatoryTitleChecksCount:p.mandatoryTitleChecks.length,portals:p.portals,
    brokerLocale:p.brokerLocale,officialDeedSources:p.officialDeedSources,pricingCoverage:p.pricingCoverage,
    eurostat:eurostatGlobal.geos[p.eurostatGeo] || null,confidenceTier:'source_link',
  }));
  const rows=records(priorityMarkets,places,eurostatGlobal,liveFeeds);
  const { franceDvf:f,spainIne:s,portugalIne:p } = liveFeeds;
  const globalSha256=stamp({ eurostat:eurostatGlobal,priorityMarkets,liveFeeds:{
    franceDvf:{releaseYears:f.releaseYears,latestYear:f.latestYear},
    spainIne:{latestYear:s.latestYear,nationalIndex:s.nationalIndex,nationalYoyPct:s.nationalYoyPct},
    portugalIne:{latestPeriod:p.latestPeriod,portugalMedianEurSqm:p.portugalMedianEurSqm,lisboaMedianEurSqm:p.lisboaMedianEurSqm,portoMedianEurSqm:p.portoMedianEurSqm},
  },rows });
  const balkanRegistryParity = computeBalkanRegistryParity(liveFeeds, places);
  const balkanRegistrySha256 = stamp({
    gursEtn: { period: liveFeeds.gursEtn?.period, sha256: liveFeeds.gursEtn?.sha256, corridors: liveFeeds.gursEtn?.corridors },
    rgzReport: { period: liveFeeds.rgzReport?.period, sha256: liveFeeds.rgzReport?.sha256, corridors: liveFeeds.rgzReport?.corridors },
    parity: balkanRegistryParity,
  });
  const globalPayload={schemaVersion,provenance:{dataSha256:globalSha256,balkanRegistrySha256,benchmarksUrl:BENCHMARKS_URL,generatedBy,confidenceTiers:tiers},
    eurostat:eurostatGlobal,liveFeeds,balkanRegistryParity,registryProbes:allRegistryProbes,priorityMarkets,rows};
  await mkdir(datasets,{recursive:true});
  await writeFile(new URL('balkan-registry-refresh.json',datasets),JSON.stringify({
    schema:'peycheff-realty.balkan-registry-refresh.v1',
    balkanRegistrySha256,
    gursEtn:liveFeeds.gursEtn,
    rgzReport:liveFeeds.rgzReport,
    parity:balkanRegistryParity,
  },null,2)+'\n');
  for (const [scope,payload,data] of [['global',globalPayload,rows],['balkan',balkan,places]]) {
    const stem=scope+'-deed-benchmarks';
    await writeFile(new URL(stem+'.json',datasets),JSON.stringify(payload,null,2)+'\n');
    await writeFile(new URL(stem+'.csv',datasets),csv(data));
    await writeFile(new URL(scope.toUpperCase()+'_DEED_INDEX.md',datasets),summary(payload,places));
  }
  return {globalSha256,balkanSha256,balkanRegistrySha256,balkanParityMatches:balkanRegistryParity.filter(p=>p.exactMatch).length,
    eurostatGeoCount:eurostatGlobal.geoCount,eurostatReportedGeoCount:eurostatGlobal.reportedGeoCount,
    priorityMarketCount:priorityMarkets.length,globalRowCount:rows.length,balkanCorridorCount:places.length,
    retained:Object.keys(liveFeeds).filter(k=>liveFeeds[k].retained)};
}

export const runEtl = async ()=>publish(await collect());
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log(JSON.stringify(await runEtl(),null,2));
