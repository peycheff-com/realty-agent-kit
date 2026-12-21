import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebMcpTools,registerRealtyWebMcp } from '../mcp-app/webmcp-bridge.js';
import { replaySource,scenario } from '../verification/replay.mjs';
import { ids } from '../mcp-app/local-market.js';
import dataset from '../datasets/balkan-deed-benchmarks.json' with { type:'json' };

const list = createWebMcpTools();
const use = Object.fromEntries(list.map(t=>[t.name,t.execute]));
const price = use.xray_balkan_listing;
const compare = use.compare_balkan_corridors;
const offer = { corridorId:'si-ljubljana',askingEur:330000,areaSqm:60 };

test('browser tools are additive. Partial registration revokes this set only', async ()=>{
  assert.equal((await registerRealtyWebMcp({globalObj:{}})).registered,false);
  const loaded = new Map();
  let started;
  const modelContext = {
    waitForToolsUntil(promise) { started=promise; },
    registerTool(tool,{signal}) {
      assert.equal(tool.annotations.readOnlyHint,true);
      loaded.set(tool.name,signal);
    },
  };
  const result = registerRealtyWebMcp({globalObj:{document:{modelContext}}});
  assert.equal(started,result);
  const tools = await result;
  assert.equal(tools.registered,true);
  assert.deepEqual(tools.tools.sort(),['compare_balkan_corridors','compare_balkan_homes','xray_balkan_listing']);
  tools.dispose();
  assert.ok([...loaded.values()].every(s=>s.aborted));
  loaded.clear();
  const failed = await registerRealtyWebMcp({modelContext:{ ...modelContext,async registerTool(...args) {
    modelContext.registerTool(...args);
    if (args[0].name === tools.tools[0]) throw new Error('conflicting tool');
  } }});
  assert.equal(failed.reason,'registration_failed');
  assert.equal(loaded.size,3);
  assert.ok([...loaded.values()].every(s=>s.aborted));
});

test('one offline policy per public market and a reproducible one-euro boundary', ()=>{
  assert.equal(ids.length,18);
  for (const p of dataset.corridorRows) for (const askingEur of [15000,20500,117001,330000,12000000]) {
    const quote = price({ ...offer,corridorId:p.corridor_id,askingEur,budgetEur:askingEur });
    assert.equal(quote.reference.kind,p.reference_kind);
    assert.equal(quote.titleVerified,false);
    assert.equal(quote.reference.url,p.primary_source_url);
    const fee = pct=>Number((BigInt(askingEur)*BigInt(Math.round(pct*100))+5000n)/10000n);
    assert.equal(quote.closing.allInEur,askingEur+fee(p.transfer_tax_pct)+fee(p.notary_registry_pct)+p.legal_tech_eur);
    if (askingEur === 15000) assert.equal(quote.ceiling.maxOfferEur,null);
    else {
      assert.ok(quote.ceiling.closing.allInEur <= askingEur);
      assert.ok(quote.ceiling.nextTotalEur > askingEur);
    }
  }
  assert.equal(price({...offer,budgetEur:330000}).ceiling.maxOfferEur,327427);
  assert.equal(compare({...scenario,coastOnly:true}).corridors.length,5);
  assert.equal(compare({...scenario,countries:['SI'],fitsOnly:false}).corridors.length,3);
});

test('the offline shortlist ranks all-in amounts and keeps the required price cut separate', ()=>{
  const homes = [offer,{corridorId:'gr-athens',askingEur:159000,areaSqm:80}];
  const result = use.compare_balkan_homes({budgetEur:161000,homes});
  const first = result.rows[0];
  assert.equal(first.index,1);
  assert.equal(result.withinBudget,0);
  assert.equal(first.allInEur,167619);
  assert.equal(first.balanceEur,-6619);
  assert.equal(first.reductionEur,6331);
  for (const patch of [{receipt:'secret'}, {url:'https://example.invalid'}, {areaSqm:Infinity},
    {contact:'a@example.invalid'}, {corridorId:'at-linz'},{askingEur:'210000'},{askingEur:NaN}]) {
    assert.equal(price({...offer,...patch}).error,'invalid_public_facts');
    assert.equal(use.compare_balkan_homes({budgetEur:190000,homes:[{...offer,...patch}]}).error,'invalid_public_facts');
  }
  for (const patch of [{budgetEur:195001.5},{countries:['ZZ']},{budgetEur:null},{coastOnly:1}]) {
    assert.equal(compare({...scenario,...patch}).error,'invalid_public_facts');
  }
});

test('Rattle replay receives numeric literals only and requires a complete compatible market snapshot', ()=>{
  const publicData = compare({...scenario,fitsOnly:false});
  const code = replaySource(publicData);
  assert.equal(code.match(/fn public_quote_/g).length,18);
  assert.equal(code.match(/\n    assert_eq!\(within\(180000/g).length,36);
  const tampered = structuredClone(publicData);
  tampered.corridors[0].name='untrusted-endpoint-text';
  assert.equal(replaySource(tampered),code);
  for (const patch of [{targetAllInEur:'100); injected('}, {maxOfferEur:-1}, {referencePerSqm:0}, {countryCode:'AE'},
    {corridorId:publicData.corridors[1].corridorId}, {affordableSqm:Number.NaN}]) {
    const reply = structuredClone(publicData);
    Object.assign(reply.corridors[0],patch);
    assert.throws(()=>replaySource(reply));
  }
});
