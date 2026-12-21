#!/usr/bin/env node
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { priceCardUrl } from '../extension/lib/public-card.js';
import { fixtures } from './extension-samples.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const published = resolve(root, 'extension');
const runtime = createRequire(resolve(process.env.PLAYWRIGHT_DIR || root, 'package.json'));
const { chromium } = runtime('playwright');
const qa = join(root, '.qa');
const out = process.env.SCREENSHOT_DIR;
const site = process.env.TEST_SITE || 'https://realty.peycheff.com';
const live = site === 'https://realty.peycheff.com';
if (!live) assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/);
const metal = process.env.REQUIRE_METAL === '1';

mkdirSync(qa, { recursive: true });
if (out) mkdirSync(out, { recursive: true });
const run = mkdtempSync(join(qa, 'verify-'));
const userData = join(run, 'profile');
const extension = live ? published : join(run, 'extension');
const errors = [];
const requests = [];

async function spa(page, url, markup) {
  await page.evaluate(({ url, markup }) => {
    history.pushState({}, '', url);
    const parsed = new DOMParser().parseFromString(markup, 'text/html');
    document.querySelector('#app').replaceChildren(...parsed.body.childNodes);
  }, { url, markup });
}

// The isolated sheet has a closed shadow root. Test what a screen reader
// and real pointer can reach, without exposing a page-side test hook.
async function accessible(context, page) {
  const cdp = await context.newCDPSession(page);
  const tree = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes.filter(n => !n.ignored);
  const text = async () => (await tree()).map(n => n.name?.value || '').join(' ');
  async function find(pattern, button = false) {
    for (let i = 0; i < 80; i++) {
      const match = (await tree()).find(n => (!button || n.role.value === 'button') && pattern.test(n.name?.value || ''));
      if (match) return match;
      await page.waitForTimeout(100);
    }
    throw new Error(`Missing ${pattern} in ${(await text()).slice(-400)}`);
  }
  async function click(pattern) {
    const node = await find(pattern, true);
    const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId });
    assert.ok(model.height >= 44, `Target too small for ${pattern}`);
    const [left, top, , , right, bottom] = model.border;
    await page.mouse.click((left + right) / 2, (top + bottom) / 2);
  }
  return { find, click, text };
}

async function shot(page, name) {
  if (!out) return;
  const box = await page.locator('#peycheff-xray-host').boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= page.viewportSize().width);
  await page.screenshot({ path: join(out, name + '.png'), clip: {
    x: 0, y: box.y - 12, width: box.width + 28, height: box.height + 24,
  } });
}

let context;
try {
  // chrome.tabs.create starts the top-level request before Playwright can
  // intercept it. In local runs redirect just this target in a disposable
  // copy. Release runs load the unmodified extension against production.
  if (!live) {
    cpSync(published, extension, { recursive: true });
    const path = join(extension, 'background.js');
    const source = readFileSync(path, 'utf8');
    const target = '${origin}/${lang}/#';
    assert.ok(source.includes(target));
    writeFileSync(path, source.replace(target, site + '/${lang}/#')
      .replace('${origin}/${lang}/prices/', site+'/${lang}/prices/'));
  }
  context = await chromium.launchPersistentContext(userData, {
    executablePath: process.env.CHROMIUM_PATH || undefined,
    channel: 'chromium', headless: true, viewport: { width: 1280, height: 900 }, locale: 'en-US',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      ...(metal ? ['--use-gl=angle','--use-angle=metal','--enable-webgl','--ignore-gpu-blocklist'] : [])],
  });
  const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  assert.equal(new URL(sw.url()).pathname, '/background.js');
  const extId = new URL(sw.url()).host;
  const listingPages = new Map(fixtures.map((f) => [f.searchUrl || f.url, f.searchHtml || f.html]));
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (process.env.EXT_QA_DEBUG) {
      const via = req.serviceWorker() ? 'worker' : req.frame()?.url().split('#')[0];
      console.log(req.resourceType(), url.hostname, url.pathname.slice(0,32), via?.slice(0,60));
    }
    if (url.protocol === 'chrome-extension:' && url.host === extId) return route.continue();
    if (listingPages.has(url.href)) {
      return route.fulfill({ contentType: 'text/html;charset=utf-8', body: listingPages.get(url.href) });
    }
    if (!live && url.origin === site && req.method() === 'GET') return route.continue();
    if (url.origin !== 'https://realty.peycheff.com') {
      errors.push('Unexpected ' + req.resourceType() + ' at ' + url.origin + url.pathname.slice(0, 100));
      return route.abort();
    }
    if (req.method() === 'POST') {
      if (!req.serviceWorker() && url.pathname === '/api/ai-audit') return route.continue();
      requests.push(req);
      if (url.pathname !== '/mcp') { errors.push('Unexpected write'); return route.abort(); }
    }
    if (live) return route.continue();
    const response = await route.fetch({ url: site + url.pathname + url.search, maxRedirects: 0 });
    if (req.resourceType() === 'document') {
      assert.equal(new URL(response.url()).origin, site);
      assert.match(response.headers()['cache-control'], /no-transform/);
    }
    return route.fulfill({ response });
  });

  for (const f of fixtures) {
    const page = await context.newPage();
    page.on('pageerror', err => errors.push(err.message));
    const host = page.locator('#peycheff-xray-host');
    const before = requests.length;
    await page.goto(f.searchUrl || f.url);
    if (f === fixtures[0] && metal) {
      const renderer = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
      });
      console.log(renderer);
      assert.match(renderer, /Metal Renderer: Apple M4 Max/);
    }
    if (f.searchUrl) {
      assert.equal(await host.count(), 0);
      await spa(page, f.url, f.listingInnerHtml);
    }
    const a11y = await accessible(context, page);
    await host.waitFor({ timeout: 8000 });
    assert.equal(await host.evaluate(el => el.shadowRoot === null && el.textContent === ''), true);
    if (f === fixtures[0]) await shot(page, 'rate');
    await a11y.click(/^Peycheff Realty,/);
    await a11y.find(/^Close$/);
    assert.equal(requests.length, before, 'No remote pricing on page load or panel open');
    const currentText = await a11y.text();
    assert.doesNotMatch(currentText, /clean deed|deed median|\/r\/|100% verified/i);
    if (f.id === 'imot-bg') assert.match(currentText, /illustrative rate/);
    if (f.id === 'rightmove-co-uk') assert.match(currentText, /annual charges/);
    if (f.id === 'spitogatos-gr') {
      await a11y.click(/^Compare price$/);
      await a11y.find(/^Est\. total/);
      assert.equal(requests.length, before + 1);
      const request = requests.at(-1);
      const msg = request.postDataJSON();
      assert.equal(msg.params.name, 'xray_balkan_listing');
      assert.deepEqual(msg.params.arguments, { corridorId: 'gr-athens', areaSqm: 88, askingEur: 245000 });
      assert.equal(request.headers()['mcp-name'], msg.params.name);
      assert.equal(request.headers()['mcp-protocol-version'], msg.params._meta['io.modelcontextprotocol/protocolVersion']);
      assert.equal(request.headers().cookie, undefined);
      assert.equal(request.headers().referer, undefined);
      await shot(page, 'estimate');
      await context.grantPermissions(['clipboard-write','clipboard-read'],{ origin:new URL(page.url()).origin });
      await a11y.click(/^Copy public card link$/);
      await a11y.find(/^Link copied$/);
      const card = await page.evaluate(()=>navigator.clipboard.readText());
      assert.equal(card, priceCardUrl(msg.params.arguments, 'en'));
      assert.equal(requests.length, before + 1);
      await context.clearPermissions();
      const opened = context.waitForEvent('page', { timeout: 8000 });
      await a11y.click(/^Check costs on Realty$/);
      const review = await opened;
      await review.locator('[data-view="details"]').waitFor({ timeout: 12000 });
      assert.equal(await review.locator('#price').inputValue(), '245000');
      assert.equal(await review.locator('#area').inputValue(), '88');
      assert.equal(review.url(), site + '/en/');
      await review.locator('.room-input button[type="submit"]').click();
      await review.locator('[data-view="result"]').waitFor();
      assert.equal(requests.length, before + 1, 'Manual confirmation is local');
      await review.close();
      await spa(page, f.secondUrl, f.secondListingInnerHtml);
      await a11y.find(/^Peycheff Realty,/);
      await a11y.click(/^Peycheff Realty,/);
      await a11y.find(/310,000/);
      await a11y.find(/αυθαίρετα/);
      assert.doesNotMatch(await a11y.text(), /Est\. total/);
    } else {
      assert.doesNotMatch(currentText, /Compare price/);
    }
    const prices = {
      'immobiliare-it': [/^Check Duomo$/, 'it/b12/', '9800'],
      'seloger-com': [/^Check Paris 11/, 'fr/75111/', '9614'],
      'rightmove-co-uk': [/^Choose a district$/, '#gb', null],
    }[f.id];
    if (prices) {
      const [label,slug,amount]=prices;
      const opened = context.waitForEvent('page', {timeout:8000});
      await a11y.click(label);
      const review = await opened;
      await review.locator('main h1').waitFor({timeout:12000});
      await review.waitForLoadState('load');
      assert.equal(review.url(), site+'/en/prices/'+slug);
      assert.equal(await review.evaluate(()=>document.referrer), '');
      if (amount) {
        const rate=await review.locator('.district-rate:visible').textContent();
        assert.equal(rate.replace(/\D/g,''),amount);
      }
      assert.equal(requests.length, before, 'Do not upload a listing for a local area choice');
      await review.close();
      await a11y.find(label);
    }
    await shot(page, f.id);
    await page.keyboard.press('Escape');
    await a11y.find(/^Peycheff Realty,/);
    await spa(page, f.teardownUrl || f.searchUrl, '<h1>Browse properties</h1>');
    await host.waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForTimeout(480);
    assert.equal(await host.count(), 0);
    await page.close();
    console.log('PASS', f.portal);
  }
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.getByRole('link', { name: 'Peycheff Realty' }).waitFor({ timeout: 5000 });
  assert.equal(requests.length, 1);
  assert.deepEqual(errors, []);
  console.log('PASS local portal reads, private review, popup, one explicit price check');
} finally {
  await context?.close();
  rmSync(run, { recursive: true, force: true });
}
