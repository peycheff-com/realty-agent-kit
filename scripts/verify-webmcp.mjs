// Exercise a local copy with Chromium's WebMCP implementation. Only test
// fixtures are addressed. No request may leave the in-memory origin.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const require = createRequire(resolve(process.env.PLAYWRIGHT_DIR || process.cwd(),'package.json'));
const { chromium } = require('playwright');
const files = [
  'mcp-app/webmcp-bridge.js','mcp-app/local-market.js','mcp-bridge/lib/certificate.js',
  'datasets/balkan-deed-benchmarks.json',
];
const origin = 'https://kit.invalid/';
const browser = await chromium.launch({ args:[
  '--use-gl=angle','--use-angle=metal','--enable-webgl','--ignore-gpu-blocklist',
  '--enable-experimental-web-platform-features','--enable-blink-features=WebMCP',
] });
try {
  const page = await browser.newPage();
  const errors = [];
  const seen = [];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',route=>{
    const url = route.request().url();
    seen.push(url);
    if (url === origin) return route.fulfill({ contentType:'text/html',
      body:'<!doctype html><title>Local price check</title><script type=module src="/mcp-app/webmcp-bridge.js"></script>' });
    const file = files.find(v=>origin + v === url);
    if (!file || route.request().method() !== 'GET') {
      errors.push('Unexpected request');
      return route.abort();
    }
    return route.fulfill({ contentType:file.endsWith('js')?'text/javascript':'application/json',
      body:readFileSync(new URL('../'+file,import.meta.url)) });
  });
  await page.goto(origin);
  const gpu = await page.evaluate(()=>{
    const gl = document.createElement('canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  console.log(gpu);
  if (process.env.REQUIRE_METAL === '1') assert.match(gpu,/Metal Renderer: Apple M4 Max/);
  const result = await page.evaluate(async ()=>{
    const api = document.modelContext;
    const tools = await api.getTools();
    const run = async (name,obj)=>{
      const out = await api.executeTool(tools.find(t=>t.name===name), obj);
      return typeof out === 'string' ? JSON.parse(out) : out;
    };
    const home = { corridorId:'si-ljubljana',askingEur:330000,areaSqm:60 };
    const alt = { corridorId:'gr-athens',askingEur:159000,areaSqm:80 };
    const offer = await run('xray_balkan_listing',{...home,budgetEur:330000});
    const options = await run('compare_balkan_corridors',{budgetEur:180000,targetAreaSqm:60,coastOnly:true});
    const list = await run('compare_balkan_homes',{homes:[home,alt],budgetEur:180000});
    return [offer.closing.allInEur,offer.ceiling.maxOfferEur,options.corridors.length,list.withinBudget,list.rows[0].allInEur];
  });
  assert.deepEqual(result,[332585,327427,5,1,167619]);
  assert.deepEqual(errors,[]);
  assert.equal(seen.length,files.length+1);
  console.log('Three WebMCP tools passed in Chromium with local data only.');
} finally {
  await browser.close();
}
