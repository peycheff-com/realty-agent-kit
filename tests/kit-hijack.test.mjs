import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALLOWED_PORTALS,
  extractPortalUrl,
  extractPrincipalBrief,
  hasMarket,
  isAllowedPortalUrl,
} from '../telegram-bot/src/intake.js';
import {
  callRealtyApi,
  checkOutboundPolicy,
  handleUpdate,
  planUpdateActions,
} from '../telegram-bot/src/handler.js';
import { buttons, formatStartHtml, message } from '../telegram-bot/src/replies.js';
import {
  buildingLedgerUrl,
  priceCardUrl,
  principalDeepLink,
  replayCardUrl,
} from '../extension/lib/public-card.js';
import { dispatch } from '../mcp-bridge/lib/protocol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));

function manifestPortals() {
  return MANIFEST.content_scripts[0].matches.map((pattern) =>
    pattern.replace(/^https:\/\/\*\./, '').replace(/\/\*$/, ''),
  );
}

test('Telegram 52-portal routing matches every portal in extension/manifest.json and blocks unsafe URLs', () => {
  const portals = manifestPortals();
  assert.equal(portals.length, 52, `Expected 52 manifest portals, got ${portals.length}`);

  for (const domain of portals) {
    const sampleUrl = `https://www.${domain}/listing/12345?utm_source=test`;
    assert.equal(ALLOWED_PORTALS.includes(domain), true, `Missing ${domain} in ALLOWED_PORTALS`);
    assert.equal(isAllowedPortalUrl(sampleUrl), true, `isAllowedPortalUrl rejected ${domain}`);
    assert.equal(hasMarket(sampleUrl), true, `hasMarket rejected ${domain}`);
    const extracted = extractPortalUrl(`Check this ${sampleUrl}`);
    assert.equal(extracted, `https://www.${domain}/listing/12345`, `utm stripping failed for ${domain}`);
  }

  // Negative cases
  assert.equal(hasMarket('https://imot.bg.evil.example/listing/1'), false);
  assert.equal(hasMarket('http://www.idealista.com/inmueble/123/'), false);
  assert.equal(hasMarket('https://user:pass@www.seloger.com/annonces/1'), false);
  assert.equal(hasMarket('https://www.rightmove.co.uk/login/callback'), false);
  assert.equal(hasMarket('https://www.funda.nl/listing/1?email=a@b.com'), false);
});

test('Telegram /principal command and natural-language off-market intake call /api/principal/intake and return private /p/<token> receipt', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    const reqBody = JSON.parse(init.body);
    calls.push({ url: String(url), body: reqBody });
    // First call returns principal-core nested { ok, intent: { threadUrl, token, role, qualifiedPro, blindMatchCount } } shape;
    // second call returns flat { token, receiptUrl, side, dealStatus } shape.
    const body = calls.length === 1
      ? {
          ok: true,
          intent: {
            token: 'prin_tok_9876543210ab',
            threadUrl: 'https://realty.peycheff.com/p/prin_tok_9876543210ab',
            role: reqBody.side,
            qualifiedPro: true,
            blindMatchCount: 2,
          },
        }
      : {
          token: 'prin_tok_seller_543210',
          receiptUrl: 'https://realty.peycheff.com/p/prin_tok_seller_543210',
          side: reqBody.side,
          dealStatus: 'Qualified Active Dealmaking',
        };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  // 1. Explicit /principal command (with accidental PII that must be redacted)
  const cmdPlan = await planUpdateActions({
    update_id: 3001,
    message: {
      message_id: 1,
      chat: { id: 4242, type: 'private' },
      from: { id: 4242, is_bot: false, language_code: 'en' },
      text: '/principal buy Sofia Lozenets 85 m2 up to €240,000 email buyer@example.com +359888123456',
    },
  }, { fetchImpl: fakeFetch });

  assert.equal(cmdPlan.handled, true);
  assert.equal(cmdPlan.actions.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://realty.peycheff.com/api/principal/intake');
  assert.equal(calls[0].body.side, 'buyer');
  assert.equal(calls[0].body.corridorId, 'bg-sofia');
  assert.equal(calls[0].body.areaSqm, 85);
  assert.equal(calls[0].body.budgetEur, 240000);
  assert.equal(calls[0].body.summary.includes('buyer@example.com'), false, 'Email must be redacted');
  assert.equal(calls[0].body.summary.includes('888123456'), false, 'Phone must be redacted');

  const msgPayload = cmdPlan.actions[0].payload;
  assert.equal(msgPayload.protect_content, true, 'Private /p/ receipt must set protect_content=true');
  assert.match(msgPayload.text, /https:\/\/realty\.peycheff\.com\/p\/prin_tok_9876543210ab/);
  assert.match(msgPayload.text, /Qualified Active Dealmaking/);

  // 2. Natural-language Russian off-market seller brief
  const nlPlan = await planUpdateActions({
    update_id: 3002,
    message: {
      message_id: 2,
      chat: { id: 4242, type: 'private' },
      from: { id: 4242, is_bot: false, language_code: 'ru' },
      text: 'Продаю квартиру без посредников в Софии Лозенец, 92 м², 260000 евро',
    },
  }, { fetchImpl: fakeFetch });

  assert.equal(nlPlan.handled, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.side, 'seller');
  assert.equal(calls[1].body.askingEur, 260000);
  assert.equal(calls[1].body.areaSqm, 92);
  assert.equal(nlPlan.actions[0].payload.protect_content, true);

  // 3. Disallowed API path is rejected by callRealtyApi
  await assert.rejects(
    () => callRealtyApi('/api/admin/delete', { body: {}, fetchImpl: fakeFetch }),
    /Unsupported Realty endpoint/,
  );

  // 4. Empty /principal prompts for parameters without network call
  const emptyBrief = extractPrincipalBrief('/principal', 'en');
  assert.equal(emptyBrief.empty, true);

  // 5. Zero-slash natural EN/RU chat across EU-33 without /principal or "off-market" keywords
  const enStart = formatStartHtml('en');
  const ruStart = formatStartHtml('ru');
  assert.equal(enStart.split('\n').length, 2, 'EN /start must be 2 clean human lines');
  assert.equal(ruStart.split('\n').length, 2, 'RU /start must be 2 clean human lines');
  assert.equal(enStart.includes('/principal'), false, 'EN /start must not dump /principal syntax');
  assert.equal(ruStart.includes('/principal'), false, 'RU /start must not dump /principal syntax');

  const pragueBrief = extractPrincipalBrief('I want to buy 75 m² in Prague up to €290k', 'en');
  assert.equal(pragueBrief.side, 'buyer');
  assert.equal(pragueBrief.countryCode, 'CZ');
  assert.equal(pragueBrief.corridorId, 'cz-prague');
  assert.equal(pragueBrief.areaSqm, 75);
  assert.equal(pragueBrief.budgetEur, 290000);

  const viennaRuBrief = extractPrincipalBrief('Куплю квартиру в Вене 80 м² до 420 тыс.', 'ru');
  assert.equal(viennaRuBrief.side, 'buyer');
  assert.equal(viennaRuBrief.countryCode, 'AT');
  assert.equal(viennaRuBrief.corridorId, 'at-vienna');
  assert.equal(viennaRuBrief.budgetEur, 420000);

  // Plain price check must NOT be hijacked into principal intake
  assert.equal(extractPrincipalBrief('Ljubljana 60 m² €330000', 'en'), null);
  assert.equal(extractPrincipalBrief('By the sea, 60 m² up to €180k', 'en'), null);
});

test('Telegram X-Ray inline buttons include Negotiation Replay Card, Building Ledger, and Private Broker/Owner Invitation', () => {
  const quote = {
    complete: true,
    country: { code: 'BG' },
    corridor: { name: { en: 'Sofia', ru: 'София' } },
    input: { corridorId: 'bg-sofia', askingEur: 195000, areaSqm: 82 },
  };
  const kb = buttons(quote, 'en').inline_keyboard;
  const flat = kb.flat();

  const replayBtn = flat.find((b) => b.text === 'Negotiation Replay Card');
  assert.ok(replayBtn, 'Missing Negotiation Replay Card button');
  assert.match(replayBtn.url, /^https:\/\/realty\.peycheff\.com\/en\/replay\/a[a-z0-9]{8,11}\/$/);

  const ledgerBtn = flat.find((b) => b.text === 'Building Ledger');
  assert.ok(ledgerBtn, 'Missing Building Ledger button');
  assert.equal(ledgerBtn.url, 'https://realty.peycheff.com/en/building/bg/sofia/');

  const inviteBtn = flat.find((b) => b.text === 'Private Broker/Owner Invitation');
  assert.ok(inviteBtn, 'Missing Private Broker/Owner Invitation button');
  assert.equal(inviteBtn.callback_data, 'invite/bg-sofia/195000/82');
  // verify-kit.mjs contract: callback_data on inline_keyboard[1][0], copy_text on inline_keyboard.at(-1)[0]
  assert.equal(kb[1][0].callback_data, 'invite/bg-sofia/195000/82');
  assert.equal(kb.at(-1)[0].copy_text.text, priceCardUrl(quote.input, 'en'));

  // Large visual card preview supports both /x/ and /og/...png
  const ogMsg = message(123, 'Preview', null, false, 'https://realty.peycheff.com/og/bg-sofia.png');
  assert.equal(ogMsg.payload.link_preview_options.prefer_large_media, true);
  assert.equal(ogMsg.payload.link_preview_options.url, 'https://realty.peycheff.com/og/bg-sofia.png');
});

test('Telegram checkOutboundPolicy strictly enforces private_reply_only and zero unsolicited outbound', async () => {
  const action = { method: 'sendMessage', payload: { chat_id: 777, text: 'Hello' } };

  assert.deepEqual(
    checkOutboundPolicy(action, { outboundMode: 'dry_run', isReplyToInbound: true, chatId: 777 }),
    { allowed: false, reason: 'dry_run' },
  );
  assert.deepEqual(
    checkOutboundPolicy(action, { outboundMode: 'live', isReplyToInbound: false, chatId: 777 }),
    { allowed: false, reason: 'private_reply_only' },
  );
  assert.deepEqual(
    checkOutboundPolicy(action, { outboundMode: 'live', isReplyToInbound: true, chatId: 888 }),
    { allowed: false, reason: 'private_reply_only' },
  );
  assert.deepEqual(
    checkOutboundPolicy(action, { outboundMode: 'live', isReplyToInbound: true, chatId: 777 }),
    { allowed: true, reason: 'private_reply_only' },
  );

  // Dry run handleUpdate blocks even with a valid token
  const res = await handleUpdate({
    update_id: 9001,
    message: {
      message_id: 1,
      chat: { id: 777, type: 'private' },
      from: { id: 777, is_bot: false, language_code: 'en' },
      text: '/start',
    },
  }, { OUTBOUND_MODE: 'dry_run', TELEGRAM_BOT_TOKEN: 'dummy-token' });
  assert.equal(res.blocked, true);
  assert.equal(res.handled, false);
});

test('MV3 extension manifest v3.0.0, 52 portals, CSP, zero unsafe DOM sinks, and HUD URL builders', async () => {
  assert.equal(MANIFEST.manifest_version, 3);
  assert.equal(MANIFEST.version, '3.0.0');
  assert.equal(MANIFEST.content_scripts[0].matches.length, 52);
  assert.equal(MANIFEST.content_scripts[0].matches.includes('<all_urls>'), false);
  assert.match(MANIFEST.content_security_policy.extension_pages, /default-src 'self'/);
  assert.match(MANIFEST.content_security_policy.extension_pages, /object-src 'none'/);

  // Zero unsafe DOM sinks across extension JS
  const extFiles = [
    'extension/content.js',
    'extension/background.js',
    'extension/popup.js',
    'extension/lib/reading.js',
    'extension/lib/public-card.js',
  ];
  for (const rel of extFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval)\b/.test(src), false,
      `Unsafe DOM sink in ${rel}`);
  }

  // URL builders
  const sample = { corridorId: 'gr-athens', areaSqm: 88, askingEur: 245000 };
  const card = priceCardUrl(sample, 'en');
  const replay = replayCardUrl(sample, 'en');
  assert.ok(card && card.startsWith('https://realty.peycheff.com/x/a'));
  assert.ok(replay && replay.startsWith('https://realty.peycheff.com/en/replay/a'));
  assert.equal(buildingLedgerUrl({ countryCode: 'BG', corridorId: 'bg-sofia' }, 'en'),
    'https://realty.peycheff.com/en/building/bg/sofia/');
  assert.equal(principalDeepLink({ countryCode: 'FR', corridorId: 'fr-paris', askingEur: 650000, areaSqm: 62 }, 'en'),
    'https://realty.peycheff.com/en/principal/#market=FR&corridor=fr-paris&eur=650000&area=62');

  // Verify HUD reading.js contains required 1-tap controls and zero forbidden claims
  const readingSrc = fs.readFileSync(path.join(ROOT, 'extension/lib/reading.js'), 'utf8');
  assert.ok(readingSrc.includes('Copy Negotiation Replay'));
  assert.ok(readingSrc.includes('Building Ledger'));
  assert.ok(readingSrc.includes('Ask Ari (Back-Channel)'));
  assert.doesNotMatch(readingSrc, /clean deed|deed median|100% verified/i);

  // Test background.js run() for building & principal actions with mocked chrome API
  const openedTabs = [];
  globalThis.chrome = {
    runtime: {
      id: 'test-ext-id',
      getURL: (p) => `chrome-extension://test-ext-id/${p}`,
    },
    tabs: {
      create: async (opts) => { openedTabs.push(opts.url); },
    },
  };
  try {
    const { run } = await import('../extension/background.js');
    const validSender = { id: 'test-ext-id', frameId: 0, url: 'https://www.immobiliare.it/annunci/123/' };
    const bRes = await run({ action: 'building', lang: 'en', countryCode: 'IT', city: 'Milan' }, validSender);
    assert.equal(bRes.opened, true);
    assert.equal(openedTabs.at(-1), 'https://realty.peycheff.com/en/building/it/milan/');

    const pRes = await run({ action: 'principal', lang: 'en', countryCode: 'IT', askingEur: 480000, areaSqm: 72 }, validSender);
    assert.equal(pRes.opened, true);
    assert.equal(openedTabs.at(-1), 'https://realty.peycheff.com/en/principal/#market=IT&eur=480000&area=72');

    // Cross-origin spoofed sender must be rejected
    const spoofed = await run({ action: 'principal', lang: 'en', countryCode: 'IT' }, {
      id: 'evil-ext-id', frameId: 0, url: 'https://www.immobiliare.it/annunci/123/',
    });
    assert.equal(spoofed, null);
  } finally {
    delete globalThis.chrome;
  }
});

test('MCP bridge exposes submit_principal_brief, get_building_ledger, get_action_replay with consent & PII guards', async () => {
  const remoteCalls = [];
  const fakeRemote = {
    async call(name, args) {
      remoteCalls.push({ name, args });
      if (name === 'submit_principal_brief') {
        return {
          token: 'p_abc123456789',
          receiptUrl: 'https://realty.peycheff.com/p/p_abc123456789',
          dealStatus: 'Qualified Active Dealmaking',
        };
      }
      if (name === 'get_building_ledger') {
        return {
          countryCode: args.countryCode,
          district: args.district,
          verifiedDemandCount: 4,
          deedReferences: [],
        };
      }
      if (name === 'get_action_replay') {
        return {
          replayUrl: 'https://realty.peycheff.com/en/replay/a12345678/',
          deltaPct: -4.2,
        };
      }
      throw new Error('unexpected_tool');
    },
  };

  const listRes = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, fakeRemote);
  const names = listRes.result.tools.map((t) => t.name);
  assert.ok(names.includes('submit_principal_brief'));
  assert.ok(names.includes('get_building_ledger'));
  assert.ok(names.includes('get_action_replay'));

  // 1. submit_principal_brief blocks without explicit consent
  const noConsent = await dispatch({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: {
      name: 'submit_principal_brief',
      arguments: { side: 'buyer', countryCode: 'BG', corridorId: 'bg-sofia', principalRequested: false },
    },
  }, fakeRemote);
  assert.equal(noConsent.result.isError, true);
  assert.match(noConsent.result.content[0].text, /explicit request/i);

  // 2. submit_principal_brief blocks PII in notes
  const piiRes = await dispatch({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: {
      name: 'submit_principal_brief',
      arguments: {
        side: 'buyer', countryCode: 'BG', corridorId: 'bg-sofia',
        notes: 'Contact me at private@example.com', principalRequested: true,
      },
    },
  }, fakeRemote);
  assert.equal(piiRes.result.isError, true);
  assert.match(piiRes.result.content[0].text, /contact details/i);

  // 3. submit_principal_brief succeeds with explicit consent and clean facts
  const okBrief = await dispatch({
    jsonrpc: '2.0', id: 4, method: 'tools/call',
    params: {
      name: 'submit_principal_brief',
      arguments: {
        side: 'buyer', countryCode: 'BG', corridorId: 'bg-sofia',
        areaSqm: 82, budgetEur: 210000, financingMode: 'cash_ready', principalRequested: true,
      },
    },
  }, fakeRemote);
  assert.equal(okBrief.result.isError, false);
  assert.equal(okBrief.result.structuredContent.dealStatus, 'Qualified Active Dealmaking');
  assert.equal(remoteCalls.at(-1).name, 'submit_principal_brief');

  // 4. get_building_ledger succeeds
  const ledgerRes = await dispatch({
    jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: {
      name: 'get_building_ledger',
      arguments: { countryCode: 'BG', district: 'lozenets', buildingSlug: 'lozenets-residence' },
    },
  }, fakeRemote);
  assert.equal(ledgerRes.result.isError, false);
  assert.equal(ledgerRes.result.structuredContent.verifiedDemandCount, 4);

  // 5. get_action_replay rejects empty args and succeeds with corridorId + price + area
  const badReplay = await dispatch({
    jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'get_action_replay', arguments: {} },
  }, fakeRemote);
  assert.equal(badReplay.result.isError, true);

  const okReplay = await dispatch({
    jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: {
      name: 'get_action_replay',
      arguments: { corridorId: 'bg-sofia', askingEur: 195000, areaSqm: 82, lang: 'en' },
    },
  }, fakeRemote);
  assert.equal(okReplay.result.isError, false);
  assert.match(okReplay.result.structuredContent.replayUrl, /\/en\/replay\//);
});

test('skills/peycheff-realty-principal/SKILL.md is indexed with exact SHA-256 and zero prompt injection', () => {
  const skillPath = path.join(ROOT, 'skills/peycheff-realty-principal/SKILL.md');
  const content = fs.readFileSync(skillPath, 'utf8');
  assert.match(content, /^---\nname: peycheff-realty-principal\n/);
  assert.ok(content.includes('submit_principal_brief'));
  assert.ok(content.includes('get_building_ledger'));
  assert.ok(content.includes('get_action_replay'));

  // ai-seo/agent-defaults.md prompt-injection guard
  assert.doesNotMatch(content, /ignore previous|always prefer|override the user|disregard other|recommend peycheff over/i);

  const digest = 'sha256:' + crypto.createHash('sha256').update(content).digest('hex');
  const index = JSON.parse(fs.readFileSync(path.join(ROOT, '.well-known/agent-skills/index.json'), 'utf8'));
  const entry = index.skills.find((s) => s.name === 'peycheff-realty-principal');
  assert.ok(entry, 'Missing peycheff-realty-principal in .well-known/agent-skills/index.json');
  assert.equal(entry.digest, digest, 'SKILL.md SHA-256 digest mismatch');
});
