// Read public city anchors only. A map cell describes a ground-motion model.
// No property coordinates, user locations or building attributes enter the API.
import { readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildEfehrHazardCurveUrl } from './enrich_physical_risk.mjs';

export function pointUrl({ lat,lon }) {
  const url = new URL(buildEfehrHazardCurveUrl({ lat,lon }));
  url.pathname = '/hazard/api/v1/maps';
  url.searchParams.set('poe','0.002103');
  url.searchParams.set('timespan','1');
  return url.href;
}

export function parsePoint(place,body) {
  const { points,metadata:m } = JSON.parse(body);
  const p = points?.[0];
  if (m?.model_id !== 81 || m.imt.trim() !== 'PGA' || m.poe !== 0.002103 ||
      m.timespan !== 1 || m.soil_type !== 'rock_vs30_800ms-1' || m.aggregation_type !== 'arithmetic' ||
      points?.length !== 1 || ![p.lat,p.lon,p.value].every(Number.isFinite) || p.value <= 0 ||
      p.value >= 3 || Math.abs(place.lat - p.lat) > 0.12 || Math.abs(place.lon - p.lon) > 0.18) {
    throw new Error('Unexpected EFEHR grid at ' + place.id);
  }
  return { ...place, grid:{ lat:p.lat, lon:p.lon }, pgaG:p.value, source:pointUrl(place),
    sourceSha256:createHash('sha256').update(body).digest('hex') };
}

async function ingest() {
  const places = JSON.parse(await readFile(new URL('locations.json',import.meta.url)));
  const records = [];
  for (const place of places) {
    const response = await fetch(pointUrl(place), {
      redirect:'error', signal:AbortSignal.timeout(25000), headers:{ Accept:'application/json' },
    });
    if (!response.ok) throw new Error('EFEHR '+place.id+' HTTP '+response.status);
    const point = parsePoint(place,await response.text());
    records.push(point);
    console.log(place.id,point.pgaG);
  }
  const doc = {
    model:'EFEHR, European Seismic Hazard Model (ESHM20), arithmetic mean PGA on reference rock',
    unit:'g', annualExceedance:0.002103, vs30MetresPerSecond:800,
    source:'https://doi.org/10.12686/a15', license:'https://creativecommons.org/licenses/by/4.0/',
    method:'https://www.hazard.efehr.org/en/web-services/hazard-map-data/',
    transformation:'Nearest grid point at each public city anchor. Original map values retained.',
    records,
  };
  const path = new URL('../datasets/ground-motion.json',import.meta.url);
  const tmp = new URL(path.href+'.tmp');
  await writeFile(tmp,JSON.stringify(doc,null,2)+'\n');
  await rename(tmp,path);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await ingest();
