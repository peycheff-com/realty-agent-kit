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
    url: 'https://www.imot.bg/pcgi/imot.cgi?act=5&adv=1a1728394051',
    expectCorridor: 'bg-sofia',
    expectCue: 'Act 16',
    screenshotName: 'xray-imot-bg.png',
    mintBrief: true,
    html: `<!doctype html>
<html lang="bg">
<head>
  <meta charset="utf-8">
  <title>Продава 3-СТАЕН, град София, Лозенец — 361 828 лв. | imot.bg</title>
  <style>
    body { margin: 0; font-family: Arial, sans-serif; background: #f4f5f7; color: #1f2937; }
    .topbar { background: #1e3a5f; color: #fff; padding: 14px 32px; display: flex; justify-content: space-between; align-items: center; }
    .brand { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
    .nav { font-size: 13px; opacity: 0.9; }
    .wrap { max-width: 1080px; margin: 28px auto; padding: 0 24px; display: grid; grid-template-columns: 2fr 1fr; gap: 24px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 24px; }
    .hero { height: 280px; border-radius: 8px; background: linear-gradient(135deg, #cbd5e1 0%, #94a3b8 100%); display: flex; align-items: flex-end; padding: 18px; color: #0f172a; font-weight: 600; }
    h1 { margin: 18px 0 8px; font-size: 24px; color: #0f172a; }
    .price-box { font-size: 28px; font-weight: 700; color: #b91c1c; margin: 10px 0; }
    .specs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 16px 0; padding: 14px; background: #f8fafc; border-radius: 8px; }
    .spec-k { font-size: 11px; color: #64748b; }
    .spec-v { font-size: 15px; font-weight: 600; color: #0f172a; }
    p { line-height: 1.6; color: #334155; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">imot.bg</div>
    <div class="nav">Продажби · София · Лозенец</div>
  </header>
  <main class="wrap">
    <article class="card">
      <div class="hero">София, ж.к. Лозенец — тухлена сграда до метростанция Джеймс Баучер</div>
      <h1>Продава 3-СТАЕН апартамент, град София, Лозенец</h1>
      <div class="price-box">361 828 лв.</div>
      <div class="specs">
        <div><div class="spec-k">Площ</div><div class="spec-v area-size">82 кв.м</div></div>
        <div><div class="spec-k">Етаж</div><div class="spec-v">4-ти от 6</div></div>
        <div><div class="spec-k">Строителство</div><div class="spec-v">Тухла, Акт 16 (2021)</div></div>
      </div>
      <p>Светъл тристаен апартамент в сърцето на Лозенец, на 4 минути пеша от метрото. Сградата е въведена в експлоатация с Акт 16 и поддържани общи части. Изложение юг/изток, ТЕЦ и климатици.</p>
    </article>
    <aside class="card">
      <h3>Детайли по обявата</h3>
      <p>Локация: София, Лозенец</p>
      <p>Чиста площ: 82 кв.м</p>
      <p>Статус: Акт 16 наличен</p>
    </aside>
  </main>
</body>
</html>`
  },
  {
    id: 'spitogatos-gr',
    portal: 'spitogatos.gr',
    url: 'https://www.spitogatos.gr/en/property/112948573',
    expectCorridor: 'gr-athens',
    expectCue: 'HTK',
    screenshotName: 'xray-spitogatos-gr.png',
    mintBrief: true,
    html: `<!doctype html>
<html lang="el">
<head>
  <meta charset="utf-8">
  <title>Apartment for sale in Kolonaki, Athens — 245.000 € | Spitogatos.gr</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f7f7f5; color: #1c1917; }
    .topbar { background: #ffffff; border-bottom: 1px solid #e7e5e4; padding: 14px 32px; display: flex; justify-content: space-between; align-items: center; }
    .brand { font-size: 20px; font-weight: 800; color: #e11d48; }
    .wrap { max-width: 1080px; margin: 28px auto; padding: 0 24px; display: grid; grid-template-columns: 2fr 1fr; gap: 24px; }
    .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 12px; padding: 24px; }
    .hero { height: 280px; border-radius: 8px; background: linear-gradient(135deg, #e2e8f0 0%, #cbd5e1 100%); display: flex; align-items: flex-end; padding: 18px; color: #1c1917; font-weight: 600; }
    h1 { margin: 18px 0 8px; font-size: 24px; }
    .price { font-size: 28px; font-weight: 700; color: #0f172a; margin: 10px 0; }
    .specs { display: flex; gap: 20px; margin: 14px 0; padding: 14px; background: #fafaf9; border-radius: 8px; }
    p { line-height: 1.6; color: #44403c; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">spitogatos.gr</div>
    <div>Athens · Center · Kolonaki</div>
  </header>
  <main class="wrap">
    <article class="card">
      <div class="hero">Kolonaki, Athens — Renovated 2-Bedroom Apartment near Evangelismos Metro</div>
      <h1>Apartment, 88 τ.μ. in Kolonaki, Athens</h1>
      <div class="price">245.000 €</div>
      <div class="specs">
        <div><strong>Area:</strong> 88 τ.μ.</div>
        <div><strong>Floor:</strong> 3rd</div>
        <div><strong>Registry:</strong> ΗΤΚ ready (Electronic Building ID)</div>
      </div>
      <p>Renovated bright residence in Athens Kolonaki with hardwood floors, autonomous natural gas heating, and completed ΗΤΚ (Ηλεκτρονική Ταυτότητα Κτιρίου) ready for immediate notary transfer.</p>
    </article>
    <aside class="card">
      <h3>Property Summary</h3>
      <p>Location: Kolonaki, Athens</p>
      <p>Surface: 88 τ.μ.</p>
      <p>Building ID: ΗΤΚ verified</p>
    </aside>
  </main>
</body>
</html>`
  },
  {
    id: 'nepremicnine-net',
    portal: 'nepremicnine.net',
    url: 'https://www.nepremicnine.net/oglasi-prodaja/ljubljana-siska-stanovanje_6789123/',
    expectCorridor: 'si-ljubljana',
    expectCue: 'Zemljiska knjiga',
    mintBrief: false,
    html: `<!doctype html>
<html lang="sl">
<head><meta charset="utf-8"><title>Stanovanje, Ljubljana Šiška — 315.000 € | nepremicnine.net</title></head>
<body>
  <h1>3-sobno stanovanje, Ljubljana Šiška, 74 m²</h1>
  <div class="price">315.000 €</div>
  <p>Svetlo stanovanje v Šiški, Ljubljana. Velikost 74 m². Vpisano v Zemljiško knjigo (ZK urejeno) in ima uporabno dovoljenje.</p>
</body>
</html>`
  },
  {
    id: '4zida-rs',
    portal: '4zida.rs',
    url: 'https://www.4zida.rs/prodaja-stanova/beograd/vracar/65a1b2c3d4e5',
    expectCorridor: 'rs-belgrade',
    expectCue: 'Neuknjizeno',
    mintBrief: false,
    html: `<!doctype html>
<html lang="sr">
<head><meta charset="utf-8"><title>Prodaja stana Beograd Vračar — 24.591.000 RSD | 4zida.rs</title></head>
<body>
  <h1>Trosoban stan, Beograd, Vračar, 76 m²</h1>
  <div class="price">24.591.000 RSD</div>
  <p>Stan na Vračaru, Beograd, površina 76 m². Napomena: neuknjiženo, predato za legalizaciju.</p>
</body>
</html>`
  },
  {
    id: 'pazar3-mk',
    portal: 'pazar3.mk',
    url: 'https://www.pazar3.mk/oglas/zivealista/stanovi/prodazba/skopje/karpos/4928173',
    expectCorridor: 'mk-skopje',
    expectCue: 'Imoten list',
    mintBrief: false,
    html: `<!doctype html>
<html lang="mk">
<head><meta charset="utf-8"><title>Стан во Скопје Карпош — 6.765.000 ден | pazar3.mk</title></head>
<body>
  <h1>Се продава стан, Скопје, Карпош, 68 m²</h1>
  <div class="price">6.765.000 ден</div>
  <p>Нов стан во Карпош, Скопје, 68 кв.м со чист Имотен лист од АКН.</p>
</body>
</html>`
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

    // Wait for service worker to register
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
    }
    console.log(`[verify-extension] Service worker loaded: ${sw.url()}`);

    for (const fixture of FIXTURES) {
      const page = await context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.route(fixture.url, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: fixture.html
        })
      );
      await page.goto(fixture.url, { waitUntil: 'load' });

      // Wait for Shadow DOM host and live realty.peycheff.com metric
      await page.waitForFunction(() => {
        const host = document.getElementById('peycheff-xray-host');
        if (!host || !host.shadowRoot) return false;
        const pill = host.shadowRoot.querySelector('.pill');
        const text = pill ? pill.textContent || '' : '';
        return text.includes('/m²') && text.includes('vs deed');
      }, null, { timeout: 15000 });

      // Expand receipt card
      await page.evaluate(() => {
        const host = document.getElementById('peycheff-xray-host');
        const btn = host.shadowRoot.querySelector('[data-action="toggle-xray"]');
        if (btn) btn.click();
      });

      await page.waitForFunction(() => {
        const host = document.getElementById('peycheff-xray-host');
        return Boolean(host && host.shadowRoot && host.shadowRoot.querySelector('.card'));
      }, null, { timeout: 5000 });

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

      const summary = await page.evaluate(() => {
        const host = document.getElementById('peycheff-xray-host');
        const sr = host.shadowRoot;
        const pillText = (sr.querySelector('.pill')?.textContent || '').replace(/\s+/g, ' ').trim();
        const cardText = (sr.querySelector('.card')?.textContent || '').replace(/\s+/g, ' ').trim();
        return { pillText, cardText };
      });

      if (!summary.cardText.includes(fixture.expectCue)) {
        throw new Error(`[${fixture.id}] Expected legal cue "${fixture.expectCue}" not found in card: ${summary.cardText}`);
      }
      if (!summary.cardText.includes('Statutory closing subtotal')) {
        throw new Error(`[${fixture.id}] Missing statutory closing breakdown in card.`);
      }

      let screenshotPath = null;
      if (SCREENSHOT_DIR && fixture.screenshotName) {
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
        screenshotPath = path.join(SCREENSHOT_DIR, fixture.screenshotName);
        await page.screenshot({ path: screenshotPath, fullPage: false });
      }

      results.push({
        portal: fixture.portal,
        pillText: summary.pillText,
        briefId,
        screenshotPath
      });
      console.log(`[PASS] ${fixture.portal} -> ${summary.pillText}${briefId ? ` | brief=${briefId}` : ''}`);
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

    console.log(`\nVerified ${results.length}/5 portal fixtures + popup against live https://realty.peycheff.com/api/xray.`);
  } finally {
    if (context) await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('[verify-extension] FAILED:', err);
  process.exit(1);
});
