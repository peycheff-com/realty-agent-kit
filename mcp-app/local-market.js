// Public, offline calculations. No DOM access, customer data or network requests.
import sample from '../datasets/balkan-deed-benchmarks.json' with { type: 'json' };
import { certifyQuote } from '../mcp-bridge/lib/certificate.js';

const places = new Map(sample.corridorRows.map(p=>[p.corridor_id,p]));
export const ids = [...places.keys()];
export const countries = [...new Set(sample.corridorRows.map(p=>p.country))];
const coast = new Set(['bg-varna','bg-burgas','gr-kavala','gr-thessaloniki','gr-halkidiki','si-koper']);
const source = p => ({
  kind:p.reference_kind, value:p.reference_eur_sqm, scope:p.reference_scope, method:p.reference_method,
  publisher:p.authority, url:p.primary_source_url, sample:p.sample_size,
});
const origin = { snapshot:sample.provenance.dataSha256, estimate:true, titleVerified:false };

function charge(price,rate) {
  return Math.floor((price*rate+5000)/10000);
}

function estimate(p,askingEur) {
  const transferBps = Math.round(p.transfer_tax_pct*100);
  const notaryBps = Math.round(p.notary_registry_pct*100);
  const transferTaxEur = charge(askingEur,transferBps);
  const notaryAndRegistryEur = charge(askingEur,notaryBps);
  const legalAndTechnicalEur = p.legal_tech_eur;
  const closingCostsEur = transferTaxEur + notaryAndRegistryEur + legalAndTechnicalEur;
  return { askingEur, taxableEur:askingEur, estimate:true, transferTaxEur, notaryAndRegistryEur, legalAndTechnicalEur,
    calculation:{ unit:'EUR', rounding:'half_up_per_item', transferBps, notaryBps },
    agencyEur:0, otherEur:0, closingCostsEur, allInEur:askingEur + closingCostsEur,
    transferPayer:p.transfer_payer, taxUrl:p.fee_source_url };
}

// The upper price may fall below the supported range for an apartment.
function boundary(p,budgetEur) {
  const total = n => estimate(p,n).allInEur;
  let low = 15000, high = budgetEur;
  if (total(low)>high) return { budgetEur, maxOfferEur:null, minimumTotalEur:total(low), reason:'below_price_range' };
  while (low < high) {
    const mid = Math.ceil((low + high)/2);
    if (total(mid) <= budgetEur) low = mid;
    else high = mid-1;
  }
  const closing = estimate(p,low);
  return { budgetEur, maxOfferEur:low, closing, remainingEur:budgetEur-closing.allInEur, nextTotalEur:total(low+1) };
}

export function preview({ corridorId, areaSqm, askingEur, budgetEur }) {
  const p = places.get(corridorId);
  const reference = source(p);
  const quote = { ...origin, complete:true, reference, input:{ corridorId, areaSqm, askingEur },
    country:{ code:p.country }, corridor:{ id:corridorId, name:p.corridor },
    metrics:{ askingPerSqm:Math.round(askingEur/areaSqm), referencePerSqm:reference.value,
      deltaPct:Number((100*(askingEur/(areaSqm*reference.value)-1)).toFixed(1)) },
    closing:estimate(p,askingEur), ...budgetEur && { ceiling:boundary(p,budgetEur) } };
  if (certifyQuote(quote)) throw new Error('inconsistent_quote');
  return quote;
}

export function shortlist({ homes,budgetEur }) {
  const rows = homes.map((input,index)=>{
    const { closing,ceiling,reference } = preview({ ...input,budgetEur });
    const { allInEur, closingCostsEur } = closing;
    const { maxOfferEur } = ceiling;
    return { index, ...input, reference, allInEur, closingCostsEur, maxOfferEur,
      allInPerSqm:Math.round(allInEur/input.areaSqm), balanceEur:budgetEur-allInEur,
      reductionEur:maxOfferEur===null ? null : Math.max(0,input.askingEur-maxOfferEur) };
  });
  rows.sort((a,b)=>a.allInEur-b.allInEur || b.areaSqm-a.areaSqm || a.index-b.index);
  return { ...origin, budgetEur, rows, withinBudget:rows.filter(r=>r.balanceEur >= 0).length };
}

export function compare({ budgetEur,targetAreaSqm,coastOnly=false,fitsOnly=true,countries=[] }) {
  const corridors = [];
  for (const [corridorId,p] of places) {
    if ((countries.length && !countries.includes(p.country)) || (coastOnly && !coast.has(corridorId))) continue;
    const reference = source(p);
    const target = Math.round(reference.value*targetAreaSqm);
    const tested = preview({ corridorId, areaSqm:targetAreaSqm, askingEur:Math.max(15000,target), budgetEur });
    const targetAllInEur = estimate(p,target).allInEur;
    const fitsTargetArea = targetAllInEur <= budgetEur;
    if (fitsOnly && !fitsTargetArea) continue;
    let affordableSqm = Math.floor(budgetEur/reference.value);
    while (affordableSqm>0 && estimate(p,affordableSqm*reference.value).allInEur > budgetEur) affordableSqm--;
    corridors.push({ corridorId, countryCode:p.country, name:p.corridor, targetAreaSqm, reference, referencePerSqm:reference.value,
      affordableSqm, maxOfferEur:tested.ceiling.maxOfferEur, fitsTargetArea, targetAllInEur });
  }
  corridors.sort((a,b)=>b.affordableSqm-a.affordableSqm || a.targetAllInEur-b.targetAllInEur);
  return { ...origin,budgetEur,targetAreaSqm,corridors };
}
