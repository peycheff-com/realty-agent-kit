// Cross the runtime boundary with public observations only. Never compile
// server text, identifiers, user commands or a filename from the network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { client } from '../mcp-bridge/lib/remote.mjs';

export const scenario = { budgetEur:180000, targetAreaSqm:60 };
const { corridorRows } = JSON.parse(readFileSync(new URL('../datasets/balkan-deed-benchmarks.json',import.meta.url)));
const code = readFileSync(new URL('./rattle/amounts/src/lib.rt', import.meta.url),'utf8');

function natural(x, max=12000000) {
  assert.ok(Number.isSafeInteger(x) && x >= 0 && x <= max,'Expected a bounded nonnegative integer');
  return x;
}

export function replaySource({ targetAreaSqm, budgetEur, corridors }) {
  assert.equal(targetAreaSqm,scenario.targetAreaSqm);
  assert.equal(budgetEur,scenario.budgetEur);
  assert.ok(Array.isArray(corridors) && corridors.length === 18);
  const local = new Map(corridorRows.map(row=>[row.corridor_id,row]));
  assert.equal(local.size,corridors.length);
  const tests = corridors.map((row,index)=>{
    const policy = local.get(row.corridorId);
    assert.ok(policy,'Each published place must appear exactly once');
    local.delete(row.corridorId);
    assert.equal(row.countryCode,policy.country);
    assert.equal(row.targetAreaSqm,targetAreaSqm);
    assert.equal(row.referencePerSqm,policy.reference_eur_sqm);
    assert.equal(row.reference?.kind,policy.reference_kind);
    const rate = natural(Math.round(policy.transfer_tax_pct * 100),10000);
    const registry = natural(Math.round(policy.notary_registry_pct * 100),10000);
    const fixed = natural(policy.legal_tech_eur);
    const total = price => `total(${natural(price)}, ${rate}, ${registry}, ${fixed})`;
    const value = natural(row.referencePerSqm);
    const cap = natural(row.maxOfferEur);
    const area = natural(row.affordableSqm,10000);
    const estimate = natural(row.targetAllInEur);
    assert.equal(row.fitsTargetArea,estimate <= budgetEur);
    return `#[test]
fn public_quote_${index}() {
    assert_eq!(${total(value*targetAreaSqm)}, ${estimate});
    assert_eq!(within(${budgetEur}, ${total(cap)}, ${total(cap+1)}), 1);
    assert_eq!(within(${budgetEur}, ${total(area*value)}, ${total((area+1)*value)}), 1);
}`;
  });
  assert.equal(local.size,0);
  return [code.trimEnd(),...tests].join('\n\n')+'\n';
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if (process.argv.length!==3 || process.argv[2]!=='--live') throw new Error('Use --live for one public read.');
  const result = await client().call('compare_balkan_corridors',scenario);
  process.stdout.write(replaySource(result));
}
