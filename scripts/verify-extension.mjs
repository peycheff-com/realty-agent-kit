#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(REPO_ROOT, 'extension');

const PLAYWRIGHT_DIR = process.env.PLAYWRIGHT_DIR || '/Users/ivan/Code/Iron-Wrap/iron-wrap-exteriors';
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || '';

const requireFromPw = createRequire(path.join(PLAYWRIGHT_DIR, 'package.json'));
const { chromium } = requireFromPw('playwright');

const FIXTURES = [
  {
    id: 'imot-bg',
    portal: 'imot.bg',
    mode: 'initial_then_teardown',
    url: 'https://www.imot.bg/pcgi/imot.cgi?act=5&adv=1a1728394051',
    teardownUrl: 'https://www.imot.bg/pcgi/imot.cgi?act=3&slink=search-results',
    expectCue: 'Act 16',
    screenshotName: 'xray-imot-bg.png',
    mintBrief: true,
    html: `<!doctype html>
<html lang="bg">
<head>
  <meta charset="utf-8">
  <title>Продава 3-СТАЕН, град София, Лозенец — 361 828 лв. | imot.bg</title>
</head>
<body>
  <main id="app">
    <h1>Продава 3-СТАЕН апартамент, град София, Лозенец</h1>
    <div class="price-box">361 828 лв.</div>
    <div class="area-size">82 кв.м</div>
    <p>Сградата е въведена в експлоатация с Акт 16 (2021) и поддържани общи части.</p>
  </main>
</body>
</html>`
  },
  {
    id: 'spitogatos-gr',
    portal: 'spitogatos.gr',
    mode: 'spa_search_to_listing_to_listing2',
    searchUrl: 'https://www.spitogatos.gr/en/for_sale-homes/athens',
    url: 'https://www.spitogatos.gr/en/property/112948573',
    secondUrl: 'https://www.spitogatos.gr/en/property/112999999',
    expectCue: 'HTK',
    secondExpectCue: 'Αυθαίρετα',
    screenshotName: 'xray-spitogatos-gr.png',
    mintBrief: true,
    searchHtml: `<!doctype html><html lang="el"><head><meta charset="utf-8"><title>Spitogatos Search Results — Athens</title></head><body><main id="app"><h1>Browse properties in Athens</h1><p>Select a listing card to inspect details.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Apartment, 88 τ.μ. in Kolonaki, Athens</h1>
      <div class="price">245.000 €</div>
      <div class="specs">Area: 88 τ.μ. | Registry: ΗΤΚ ready (Electronic Building ID)</div>
      <p>Renovated bright residence in Athens Kolonaki with completed ΗΤΚ ready for notary transfer.</p>
    `,
    secondListingInnerHtml: `
      <h1>Apartment, 95 τ.μ. in Glyfada, Athens</h1>
      <div class="price">310.000 €</div>
      <div class="specs">Area: 95 τ.μ.</div>
      <p>Spacious apartment in Glyfada with αυθαίρετα semi-open balcony enclosure requiring legalization.</p>
    `
  },
  {
    id: 'idealista-com',
    portal: 'idealista.com',
    mode: 'spa_search_to_listing',
    searchUrl: 'https://www.idealista.com/venta-viviendas/madrid-madrid/',
    url: 'https://www.idealista.com/inmueble/104829311/',
    expectCue: 'Okupas',
    mintBrief: false,
    searchHtml: `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Idealista — Viviendas en Madrid</title></head><body><main id="app"><h1>Resultados en Madrid</h1><p>Selecciona un anuncio.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Piso en venta en Salamanca, Madrid</h1>
      <div class="price">420.000 €</div>
      <div class="specs">92 m² · Planta 3ª</div>
      <p>Nota Simple disponible. Atención: vivienda ocupada sin posesión (okupas), sin visitas interiores.</p>
    `
  },
  {
    id: 'seloger-com',
    portal: 'seloger.com',
    mode: 'spa_search_to_listing',
    searchUrl: 'https://www.seloger.com/list.htm?projects=2&places=AD08FR31096',
    url: 'https://www.seloger.com/annonces/achat/appartement/paris-11eme-75/219481023.htm',
    expectCue: 'DPE F/G',
    mintBrief: false,
    searchHtml: `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>SeLoger — Achat Paris</title></head><body><main id="app"><h1>Recherche Paris</h1><p>Choisissez une annonce.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Appartement 3 pièces 64 m² — Paris 11ème</h1>
      <div class="price">590 000 €</div>
      <div class="specs">Surface : 64 m² | DPE : F (Passoire thermique)</div>
      <p>Bel appartement haussmannien proche Marais. Classe énergie : F, travaux d'isolation à prévoir.</p>
    `
  },
  {
    id: 'rightmove-co-uk',
    portal: 'rightmove.co.uk',
    mode: 'spa_search_to_listing',
    searchUrl: 'https://www.rightmove.co.uk/property-for-sale/London.html',
    url: 'https://www.rightmove.co.uk/properties/148293011',
    expectCue: 'Leasehold',
    mintBrief: false,
    searchHtml: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rightmove — Properties in London</title></head><body><main id="app"><h1>Properties for sale in London</h1><p>Pick a property to view details.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>2 bedroom flat for sale in Canary Wharf, London E14</h1>
      <div class="price">£485,000</div>
      <div class="specs">820 sq ft · Leasehold (82 years remaining)</div>
      <p>Modern riverside flat in London E14. Tenure: Leasehold with annual service charge and ground rent.</p>
    `
  },
  {
    id: '4zida-rs',
    portal: '4zida.rs',
    mode: 'spa_search_to_listing_then_teardown',
    searchUrl: 'https://www.4zida.rs/prodaja-stanova/beograd',
    url: 'https://www.4zida.rs/prodaja-stanova/beograd/vracar/65a1b2c3d4e5',
    expectCue: 'Neuknjizeno',
    mintBrief: false,
    searchHtml: `<!doctype html><html lang="sr"><head><meta charset="utf-8"><title>4zida — Prodaja stanova Beograd</title></head><body><main id="app"><h1>Pretraga stanova Beograd</h1><p>Izaberite oglas.</p></main></body></html>`,
    listingInnerHtml: `
      <h1>Trosoban stan, Beograd, Vračar, 76 m²</h1>
      <div class="price">24.591.000 RSD</div>
      <p>Stan na Vračaru, Beograd, površina 76 m². Napomena: neuknjiženo, predato za ozakonjenje.</p>
    `
  }
];

function resolveChromiumExecutable() {
  if (process.env.CHROMIUM_EXECUTABLE_PATH && fs.existsSync(process.env.CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.CHROMIUM_EXECUTABLE_PATH;
  }
  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) return defaultPath;
  } catch (_) {}

  const cacheRoots = [
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright')
  ];
  for (const root of cacheRoots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const d of dirs) {
      const candidates = [
        path.join(root, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(root, d, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(root, d, 'chrome-linux', 'chrome')
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return undefined;
}

async function waitForXrayReady(page, expectedUrl) {
  await page.waitForFunction((targetUrl) => {
    const hosts = document.querySelectorAll('#peycheff-xray-host');
    if (hosts.length !== 1) return false;
    const host = hosts[0];
    if (!host || !host.shadowRoot) return false;
    if (targetUrl && host.getAttribute('data-listing-url') !== targetUrl) return false;
    const pill = host.shadowRoot.querySelector('.pill');
    const text = pill ? pill.textContent || '' : '';
    return text.includes('/m²') && text.includes('vs deed');
  }, expectedUrl, { timeout: 15000 });
}

async function waitForHostRemoved(page) {
  await page.waitForFunction(() => {
    return document.querySelectorAll('#peycheff-xray-host').length === 0;
  }, null, { timeout: 8000 });
}

async function expandAndReadCard(page) {
  await page.evaluate(() => {
    const host = document.getElementById('peycheff-xray-host');
    const btn = host.shadowRoot.querySelector('[data-action="toggle-xray"]');
    if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
  });

  await page.waitForFunction(() => {
    const host = document.getElementById('peycheff-xray-host');
    return Boolean(host && host.shadowRoot && host.shadowRoot.querySelector('.card'));
  }, null, { timeout: 5000 });

  return page.evaluate(() => {
    const hostsCount = document.querySelectorAll('#peycheff-xray-host').length;
    const host = document.getElementById('peycheff-xray-host');
    const sr = host.shadowRoot;
    const pillText = (sr.querySelector('.pill')?.textContent || '').replace(/\s+/g, ' ').trim();
    const cardText = (sr.querySelector('.card')?.textContent || '').replace(/\s+/g, ' ').trim();
    return { hostsCount, pillText, cardText };
  });
}

async function run() {
  if (!fs.existsSync(path.join(EXT_DIR, 'manifest.json'))) {
    throw new Error(`Extension manifest not found at ${EXT_DIR}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'balkan-xray-ext-'));
  let context;
  const results = [];

  try {
    const executablePath = resolveChromiumExecutable();
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      executablePath,
      viewport: { width: 1440, height: 900 },
      args: [
        '--headless=new',
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        '--no-sandbox'
      ]
    });

    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
    }
    console.log(`[verify-extension] Service worker loaded: ${sw.url()}`);

    for (const fixture of FIXTURES) {
      const page = await context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });

      const initialUrl = fixture.mode === 'initial_then_teardown' ? fixture.url : fixture.searchUrl;
      const initialHtml = fixture.mode === 'initial_then_teardown' ? fixture.html : fixture.searchHtml;

      await page.route(initialUrl, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: initialHtml
        })
      );

      await page.goto(initialUrl, { waitUntil: 'load' });

      if (fixture.mode !== 'initial_then_teardown') {
        // Confirm search page has 0 X-Ray hosts before SPA navigation
        await page.waitForTimeout(350);
        const preHostCount = await page.evaluate(() => document.querySelectorAll('#peycheff-xray-host').length);
        if (preHostCount !== 0) {
          throw new Error(`[${fixture.id}] Expected 0 hosts on search page, found ${preHostCount}`);
        }

        // Simulate SPA history.pushState navigation + dynamic React/Next DOM hydration
        await page.evaluate(({ nextUrl, nextInnerHtml }) => {
          window.history.pushState({ view: 'listing' }, '', nextUrl);
          const app = document.getElementById('app');
          if (app) app.innerHTML = nextInnerHtml;
        }, { nextUrl: fixture.url, nextInnerHtml: fixture.listingInnerHtml });
      }

      await waitForXrayReady(page, fixture.url);
      const summary = await expandAndReadCard(page);

      if (summary.hostsCount !== 1) {
        throw new Error(`[${fixture.id}] Expected strictly 1 host, found ${summary.hostsCount}`);
      }
      if (!summary.cardText.includes(fixture.expectCue)) {
        throw new Error(`[${fixture.id}] Expected legal cue "${fixture.expectCue}" not found in card: ${summary.cardText}`);
      }
      if (!summary.cardText.includes('Statutory closing subtotal')) {
        throw new Error(`[${fixture.id}] Missing statutory closing breakdown in card.`);
      }

      let briefId = null;
      if (fixture.mintBrief) {
        await page.evaluate(() => {
          const host = document.getElementById('peycheff-xray-host');
          const btn = host.shadowRoot.querySelector('[data-action="mint-brief"]');
          if (btn) btn.click();
        });

        await page.waitForFunction(() => {
          const host = document.getElementById('peycheff-xray-host');
          const box = host && host.shadowRoot && host.shadowRoot.querySelector('.brief-box');
          return Boolean(box && box.getAttribute('data-brief-id'));
        }, null, { timeout: 15000 });

        briefId = await page.evaluate(() => {
          const host = document.getElementById('peycheff-xray-host');
          const box = host.shadowRoot.querySelector('.brief-box');
          return box ? box.getAttribute('data-brief-id') : null;
        });
      }

      let screenshotPath = null;
      if (SCREENSHOT_DIR && fixture.screenshotName) {
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
        screenshotPath = path.join(SCREENSHOT_DIR, fixture.screenshotName);
        await page.screenshot({ path: screenshotPath, fullPage: false });
      }

      // Test listing -> listing2 SPA transition (spitogatos.gr)
      let spaSecondTransition = false;
      if (fixture.mode === 'spa_search_to_listing_to_listing2') {
        await page.evaluate(({ nextUrl, nextInnerHtml }) => {
          window.history.pushState({ view: 'listing2' }, '', nextUrl);
          const app = document.getElementById('app');
          if (app) app.innerHTML = nextInnerHtml;
        }, { nextUrl: fixture.secondUrl, nextInnerHtml: fixture.secondListingInnerHtml });

        await waitForXrayReady(page, fixture.secondUrl);
        const secondSummary = await expandAndReadCard(page);
        if (secondSummary.hostsCount !== 1) {
          throw new Error(`[${fixture.id}] Duplicate host on listing2 transition: ${secondSummary.hostsCount}`);
        }
        if (!secondSummary.cardText.includes(fixture.secondExpectCue)) {
          throw new Error(`[${fixture.id}] Expected second cue "${fixture.secondExpectCue}" not found: ${secondSummary.cardText}`);
        }
        spaSecondTransition = true;
      }

      // Test listing -> search teardown (imot.bg & 4zida.rs)
      let spaTeardownVerified = false;
      if (fixture.mode === 'initial_then_teardown' || fixture.mode === 'spa_search_to_listing_then_teardown') {
        const backUrl = fixture.teardownUrl || fixture.searchUrl;
        await page.evaluate((nextUrl) => {
          window.history.pushState({ view: 'search' }, '', nextUrl);
          const app = document.getElementById('app');
          if (app) app.innerHTML = '<h1>Search Results</h1><p>No active listing selected.</p>';
        }, backUrl);
        await waitForHostRemoved(page);
        spaTeardownVerified = true;
      }

      results.push({
        portal: fixture.portal,
        mode: fixture.mode,
        pillText: summary.pillText,
        briefId,
        spaSecondTransition,
        spaTeardownVerified,
        screenshotPath
      });
      console.log(
        `[PASS] ${fixture.portal} (${fixture.mode}) -> ${summary.pillText}` +
        `${briefId ? ` | brief=${briefId}` : ''}` +
        `${spaSecondTransition ? ' | SPA listing1->listing2 OK' : ''}` +
        `${spaTeardownVerified ? ' | SPA teardown OK' : ''}`
      );
      await page.close();
    }

    // Verify popup page renders cleanly
    const extId = new URL(sw.url()).host;
    const popupPage = await context.newPage();
    await popupPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
    const popupTitle = await popupPage.textContent('.title');
    if (!popupTitle || !popupTitle.includes('Peycheff Realty X-Ray')) {
      throw new Error(`Popup failed to render expected title: ${popupTitle}`);
    }
    console.log(`[PASS] popup.html rendered (${popupTitle.trim()})`);
    await popupPage.close();

    console.log(`\nVerified ${results.length}/6 global portal fixtures (initial load + SPA pushState + teardown) + popup against live https://realty.peycheff.com/api/xray.`);
  } finally {
    if (context) await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('[verify-extension] FAILED:', err);
  process.exit(1);
});
