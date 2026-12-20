#!/usr/bin/env node
/**
 * Server-Side Zero-Friction Multimodal Listing AI Auditor.
 *
 * Security & Zero-Friction Contract:
 * - NEVER requests or accepts API keys from visitors/clients. Any client-supplied
 *   key field is stripped and ignored.
 * - Uses server-side Cloudflare Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN)
 *   or server-side Gemini API (GEMINI_API_KEY) when configured on the server; otherwise
 *   runs the full deterministic multi-country semantic trap extractor, CapEx estimator,
 *   and NOCA/Street-View photo-geolocation planner with zero external calls.
 * - Every finding carries a strict 3-tier confidence tag:
 *     - verified_fact
 *     - inferred_signal
 *     - unverified_claim
 */

const CONFIDENCE = Object.freeze({
  VERIFIED_FACT: 'verified_fact',
  INFERRED_SIGNAL: 'inferred_signal',
  UNVERIFIED_CLAIM: 'unverified_claim'
});

const COUNTRY_CAPEX_INDEX = Object.freeze({
  BG: 0.72,
  RS: 0.70,
  MK: 0.65,
  RO: 0.74,
  HR: 0.88,
  ME: 0.78,
  GR: 0.85,
  SI: 1.05,
  PL: 0.86,
  ES: 0.98,
  PT: 0.94,
  IT: 1.04,
  FR: 1.22,
  DE: 1.28,
  AT: 1.25,
  NL: 1.30,
  GB: 1.38,
  CH: 1.75,
  AE: 1.15,
  US: 1.45
});

const TRAP_RULES = [
  {
    id: 'atelier_status',
    countries: ['BG'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Atelier (non-residential) legal status',
    re: /(статут\s+(на\s+)?ателие|ателие\s+за\s+творческа\s+дейност|\batelier\s+status\b|промишлен\s+ток)/i,
    impact: 'Commercial electricity tariff risk, lower mortgage LTV, and restricted permanent address registration.'
  },
  {
    id: 'gross_vs_net_haircut',
    countries: null,
    severity: 'medium',
    confidence: CONFIDENCE.INFERRED_SIGNAL,
    title: 'Gross-vs-net area inflation (common parts included)',
    re: /(общи\s+части|идеални\s+части|брутна\s+площ|gross\s+area|superficie\s+construida|superficie\s+commerciale|common\s+parts)/i,
    impact: 'Advertised m² includes shared stairwells/walls; true net usable m² is typically 14–18% smaller.'
  },
  {
    id: 'greek_afthaireta',
    countries: ['GR'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Αυθαίρετα (unauthorized construction / semi-open enclosure)',
    re: /(αυθαίρετ[αοη]|αυθαιρετ[αοη]|ημιυπαίθρι[οα]|τακτοποίηση\s+αυθαιρέτων|unauthorized\s+structure)/i,
    impact: 'Blocks notary transfer and HTK issuance until civil engineer legalization (N.4495/2017) is paid and filed.'
  },
  {
    id: 'italian_abuso_edilizio',
    countries: ['IT'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Abuso edilizio / urban planning non-conformity',
    re: /(abuso\s+edilizio|abusi\s+edilizi|difformit[àa]\s+urbanistic|sanatoria\s+in\s+corso|non\s+mutuabile)/i,
    impact: 'Mortgage bankability blocked and notary deed voidability risk until sanatoria is completed.'
  },
  {
    id: 'spanish_okupas',
    countries: ['ES'],
    severity: 'critical',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Okupas / occupied property without vacant possession',
    re: /(\bokupas?\b|vivienda\s+ocupada|inmueble\s+ocupado|sin\s+posesi[oó]n|ocupado\s+ilegalmente)/i,
    impact: 'Buyer cannot inspect interior or take possession; eviction litigation typically takes 12–24 months.'
  },
  {
    id: 'serbian_ozakonjenje',
    countries: ['RS'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Neuknjiženo / Ozakonjenje (unregistered title)',
    re: /(neuknjižen[oa]?|neuknjizen[oa]?|неукњижен[оа]?|predato\s+za\s+legalizaciju|ozakonjenje|озакоњење)/i,
    impact: 'No clean RGZ cadastre registration; bank mortgage ineligible and title transfer carries legal risk.'
  },
  {
    id: 'uk_leasehold_trap',
    countries: ['GB'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Leasehold tenure / service charge & ground rent exposure',
    re: /(\bleasehold\b|short\s+lease|ground\s+rent|service\s+charge|marriage\s+value)/i,
    impact: 'Verify remaining lease years (>85y), annual service charge escalation, and Section 20 major works.'
  },
  {
    id: 'french_dpe_passoire',
    countries: ['FR'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'DPE F/G (Passoire thermique rental ban)',
    re: /(dpe\s*[:\-]?\s*[fg]\b|classe\s+[eé]nergie\s*[:\-]?\s*[fg]\b|passoire\s+thermique)/i,
    impact: 'Statutory rental freeze/ban under Loi Climat & Résilience; mandatory thermal retrofit CapEx required.'
  },
  {
    id: 'slovenian_no_uporabno',
    countries: ['SI'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Missing uporabno dovoljenje (occupancy permit)',
    re: /(brez\s+uporabnega\s+dovoljenja|neurejena\s+zk)/i,
    impact: 'Financing and lawful residential occupancy restricted until occupancy permit is obtained.'
  },
  {
    id: 'macedonian_no_imoten',
    countries: ['MK'],
    severity: 'high',
    confidence: CONFIDENCE.VERIFIED_FACT,
    title: 'Missing Imoten list (AKN Cadastre Deed)',
    re: /(без\s+имотен\s+лист|bez\s+imoten\s+list|во\s+градба|vo\s+gradba)/i,
    impact: 'Unit not yet registered in AKN cadastre; verify developer pre-contract and completion guarantees.'
  }
];

export function extractDeterministicTraps(text, countryCode, areaSqm = null, askingEur = null) {
  const safeText = String(text || '');
  const cc = countryCode ? String(countryCode).toUpperCase() : null;
  const traps = [];

  for (const rule of TRAP_RULES) {
    if (rule.countries && cc && !rule.countries.includes(cc)) continue;
    const match = safeText.match(rule.re);
    if (!match) continue;

    const entry = {
      id: rule.id,
      severity: rule.severity,
      confidence: rule.confidence,
      title: rule.title,
      matchedPhrase: match[0],
      impact: rule.impact
    };

    if (rule.id === 'gross_vs_net_haircut' && Number.isFinite(areaSqm) && areaSqm > 0) {
      const pctMatch = safeText.match(/(\d{1,2}(?:[.,]\d)?)\s*%\s*(?:общи|common|идеални)/i);
      const haircutPct = pctMatch ? Math.min(30, Math.max(8, Number.parseFloat(pctMatch[1].replace(',', '.')))) : 16;
      const estimatedNetSqm = Math.round(areaSqm * (1 - haircutPct / 100));
      entry.haircutPct = haircutPct;
      entry.estimatedNetSqm = estimatedNetSqm;
      if (Number.isFinite(askingEur) && askingEur > 0 && estimatedNetSqm > 0) {
        entry.effectiveNetEurPerSqm = Math.round(askingEur / estimatedNetSqm);
      }
    }

    traps.push(entry);
  }

  return traps;
}

export function estimateCapex(text, countryCode, areaSqm) {
  const safeText = String(text || '');
  const cc = String(countryCode || 'BG').toUpperCase();
  const mult = COUNTRY_CAPEX_INDEX[cc] || 1.0;
  const sqm = Number.isFinite(areaSqm) && areaSqm > 0 ? areaSqm : null;

  let tier = 'unknown_inspect';
  let baseRange = [280, 550];
  let confidence = CONFIDENCE.UNVERIFIED_CLAIM;
  let rationale = 'Condition not explicitly verified in listing text; budget mid-tier contingency pending physical inspection.';

  if (/(на\s+шпакловка\s+и\s+замазка|груб\s+строеж|shell\s+and\s+core|raw\s+shell|rohbau|en\s+brut|siva\s+faza|сива\s+фаза)/i.test(safeText)) {
    tier = 'shell_and_core';
    baseRange = [650, 1050];
    confidence = CONFIDENCE.VERIFIED_FACT;
    rationale = 'Shell-and-core / plaster-and-screed handover requires full MEP, flooring, kitchen, and bath fit-out.';
  } else if (/(за\s+основен\s+ремонт|needs\s+full\s+renovation|full\s+gut|a\s+reformar|da\s+ristrutturare|[àa]\s+r[eé]nover|renovierungsbed[üu]rftig|za\s+kompletno\s+renoviranje|χρήζει\s+ανακαίνισης)/i.test(safeText)) {
    tier = 'full_gut';
    baseRange = [750, 1250];
    confidence = CONFIDENCE.VERIFIED_FACT;
    rationale = 'Full gut renovation stated: strip-out, rewiring, plumbing risers, windows, and finishes.';
  } else if (/(освежителен\s+ремонт|cosmetic|light\s+refresh|partially\s+renovated|parzialmente\s+ristrutturato|rafra[îi]chissement)/i.test(safeText)) {
    tier = 'cosmetic';
    baseRange = [220, 420];
    confidence = CONFIDENCE.INFERRED_SIGNAL;
    rationale = 'Cosmetic refresh indicated: paint, flooring polish, lighting, and minor fixtures.';
  } else if (/(луксозно\s+обзаведен|turnkey|newly\s+renovated|completely\s+renovated|reformado\s+a\s+estrenar|ristrutturato\s+a\s+nuovo|refait\s+[àa]\s+neuf|ανακαινισμένο)/i.test(safeText)) {
    tier = 'turnkey_modern';
    baseRange = [60, 160];
    confidence = CONFIDENCE.UNVERIFIED_CLAIM;
    rationale = 'Seller claims turnkey/renovated condition; reserve snagging & hidden-defect buffer until technical survey.';
  }

  const lowPerSqm = Math.round(baseRange[0] * mult);
  const highPerSqm = Math.round(baseRange[1] * mult);

  return {
    conditionTier: tier,
    countryCode: cc,
    eurPerSqmLow: lowPerSqm,
    eurPerSqmHigh: highPerSqm,
    totalCapexEurLow: sqm ? lowPerSqm * sqm : null,
    totalCapexEurHigh: sqm ? highPerSqm * sqm : null,
    confidence,
    rationale
  };
}

export function buildGeolocationTask(input) {
  const address = String(input.address || '').trim();
  const text = String(input.descriptionText || input.text || '');
  const photoUrls = Array.isArray(input.photoUrls) ? input.photoUrls.filter((u) => typeof u === 'string' && u.startsWith('http')) : [];

  const hasExactStreetNumber = /\b\d{1,4}[A-Za-z]?\b/.test(address) && address.length >= 8;
  const explicitlyMasked = /(approximate\s+location|address\s+upon\s+request|exact\s+address\s+hidden|приблизителен\s+адрес|на\s+запитване|ubicaci[oó]n\s+aproximada|adresse\s+sur\s+demande)/i.test(
    `${address} ${text}`
  );

  const masked = !hasExactStreetNumber || explicitlyMasked;
  if (!masked) {
    return {
      required: false,
      confidence: CONFIDENCE.VERIFIED_FACT,
      reason: 'Street-level address appears disclosed in listing metadata.'
    };
  }

  return {
    required: true,
    confidence: CONFIDENCE.INFERRED_SIGNAL,
    method: 'NOCA_STREET_VIEW_PHOTO_GEOLOCATION',
    corridorId: input.corridorId || null,
    city: input.city || null,
    photoCount: photoUrls.length,
    targetPhotoUrls: photoUrls.slice(0, 6),
    visualCuesToInspect: [
      'Exterior facade material, window mullion grid, and balcony railing geometry',
      'Opposite-street rooflines, church domes, transit poles, or shopfront signage visible from balcony',
      'Solar shadow azimuth vs stated exposure (south/east/west) to constrain street orientation',
      'Floor-level horizon height against neighboring building storey count'
    ],
    workflowSteps: [
      'Filter candidate blocks within stated neighborhood/corridor polygon',
      'Match exterior/balcony photo features against Google Street View & satellite oblique imagery',
      'Cross-check resolved parcel against official cadastre / notary deed corridor'
    ]
  };
}

async function runServerSideLlmAugmentation(input, deterministicSummary) {
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfToken = process.env.CLOUDFLARE_API_TOKEN;
  const geminiKey = process.env.GEMINI_API_KEY;

  if (cfAccount && cfToken) {
    const model = process.env.CLOUDFLARE_AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/ai/run/${model}`;
    const prompt = [
      'Return strict JSON with key "additionalSignals" (array of {title, severity, confidence, rationale}).',
      'Confidence MUST be one of: verified_fact, inferred_signal, unverified_claim.',
      `Listing summary: ${JSON.stringify(deterministicSummary).slice(0, 1800)}`
    ].join('\n');

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: 'You are a European real estate legal & technical due-diligence auditor.' },
          { role: 'user', content: prompt }
        ],
        max_tokens: 450
      })
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      return { provider: 'cloudflare_workers_ai', model, raw: json?.result?.response || null };
    }
  }

  if (geminiKey) {
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Audit this property listing for hidden legal/CapEx traps. Use 3-tier confidence tags (verified_fact, inferred_signal, unverified_claim): ${JSON.stringify(deterministicSummary).slice(0, 1800)}`
              }
            ]
          }
        ]
      })
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || null;
      return { provider: 'gemini_server_api', model, raw: text };
    }
  }

  return { provider: 'deterministic_local_engine', model: 'rules-v1', raw: null };
}

export async function auditListing(rawInput = {}, options = {}) {
  // Zero-friction security guard: strip any client-supplied API keys/tokens
  const clientSuppliedKeyDetected = Boolean(
    rawInput.apiKey || rawInput.geminiApiKey || rawInput.cloudflareApiToken || rawInput.token
  );
  const input = { ...rawInput };
  delete input.apiKey;
  delete input.geminiApiKey;
  delete input.cloudflareApiToken;
  delete input.token;

  const text = String(input.descriptionText || input.text || input.snippet || '');
  const countryCode = String(input.countryCode || 'BG').toUpperCase();
  const areaSqm = Number.isFinite(Number(input.areaSqm)) ? Number(input.areaSqm) : null;
  const askingEur = Number.isFinite(Number(input.askingEur)) ? Number(input.askingEur) : null;

  const traps = extractDeterministicTraps(text, countryCode, areaSqm, askingEur);
  const capex = estimateCapex(text, countryCode, areaSqm);
  const geolocationTask = buildGeolocationTask(input);

  const deterministicSummary = {
    url: input.url || null,
    countryCode,
    corridorId: input.corridorId || null,
    askingEur,
    areaSqm,
    traps,
    capex,
    geolocationTask
  };

  let aiAugmentation = { provider: 'deterministic_local_engine', model: 'rules-v1', raw: null };
  if (options.enableServerAi !== false) {
    try {
      aiAugmentation = await runServerSideLlmAugmentation(input, deterministicSummary);
    } catch (_) {
      aiAugmentation = { provider: 'deterministic_local_engine', model: 'rules-v1', raw: null };
    }
  }

  return {
    ok: true,
    zeroFrictionServerManaged: true,
    clientKeyRejected: clientSuppliedKeyDetected,
    aiProvider: aiAugmentation.provider,
    aiModel: aiAugmentation.model,
    countryCode,
    corridorId: input.corridorId || null,
    askingEur,
    areaSqm,
    traps,
    capex,
    geolocationTask,
    confidenceTiersUsed: Array.from(
      new Set([
        ...traps.map((t) => t.confidence),
        capex.confidence,
        geolocationTask.confidence
      ])
    ),
    aiNotes: aiAugmentation.raw
  };
}

async function runSelfTest() {
  // Test 1: BG listing with atelier status + gross-vs-net common parts + shell-and-core + masked address + forbidden client key
  const bgAudit = await auditListing(
    {
      url: 'https://www.imot.bg/pcgi/imot.cgi?act=5&adv=999111',
      countryCode: 'BG',
      corridorId: 'bg-sofia',
      city: 'Sofia',
      askingEur: 195000,
      areaSqm: 90,
      address: 'Lozenets (приблизителен адрес)',
      descriptionText: 'Продава имот със статут на ателие, 90 кв.м с 16% общи части, на шпакловка и замазка.',
      photoUrls: ['https://cdn.imot.bg/photos/facade-1.jpg', 'https://cdn.imot.bg/photos/balcony-2.jpg'],
      apiKey: 'sk-should-never-be-accepted'
    },
    { enableServerAi: false }
  );

  const bgTrapIds = bgAudit.traps.map((t) => t.id);
  if (!bgTrapIds.includes('atelier_status') || !bgTrapIds.includes('gross_vs_net_haircut')) {
    throw new Error(`BG traps missing: ${JSON.stringify(bgTrapIds)}`);
  }
  if (!bgAudit.clientKeyRejected) {
    throw new Error('Expected clientSuppliedKeyDetected=true when apiKey passed');
  }
  if (bgAudit.capex.conditionTier !== 'shell_and_core' || !bgAudit.capex.totalCapexEurLow) {
    throw new Error(`Unexpected BG CapEx: ${JSON.stringify(bgAudit.capex)}`);
  }
  if (!bgAudit.geolocationTask.required || bgAudit.geolocationTask.method !== 'NOCA_STREET_VIEW_PHOTO_GEOLOCATION') {
    throw new Error(`Expected NOCA geolocation task: ${JSON.stringify(bgAudit.geolocationTask)}`);
  }

  // Test 2: ES okupas + GR afthaireta + IT abuso + UK leasehold + RS ozakonjenje
  const multiCases = [
    { cc: 'ES', text: 'Piso en Madrid, vivienda ocupada sin posesión por okupas, a reformar.', expectTrap: 'spanish_okupas' },
    { cc: 'GR', text: 'Apartment in Athens with αυθαίρετα ημιυπαίθριοι needing legalization.', expectTrap: 'greek_afthaireta' },
    { cc: 'IT', text: 'Appartamento Milano con abuso edilizio non mutuabile, da ristrutturare.', expectTrap: 'italian_abuso_edilizio' },
    { cc: 'GB', text: 'London 2-bed flat, Leasehold 68 years remaining, high service charge.', expectTrap: 'uk_leasehold_trap' },
    { cc: 'RS', text: 'Stan Beograd Vračar, neuknjiženo, predato za ozakonjenje.', expectTrap: 'serbian_ozakonjenje' }
  ];

  const multiResults = [];
  for (const c of multiCases) {
    const res = await auditListing(
      { countryCode: c.cc, askingEur: 250000, areaSqm: 80, descriptionText: c.text },
      { enableServerAi: false }
    );
    const ids = res.traps.map((t) => t.id);
    if (!ids.includes(c.expectTrap)) {
      throw new Error(`[${c.cc}] Expected trap ${c.expectTrap}, got ${JSON.stringify(ids)}`);
    }
    for (const t of res.traps) {
      if (!Object.values(CONFIDENCE).includes(t.confidence)) {
        throw new Error(`Invalid confidence tag: ${t.confidence}`);
      }
    }
    multiResults.push({ country: c.cc, traps: ids, capexTier: res.capex.conditionTier });
  }

  console.log(JSON.stringify({ ok: true, bgAudit, multiResults }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes('--self-test')) {
  runSelfTest().catch((err) => {
    console.error('[listing_auditor] SELF-TEST FAILED:', err);
    process.exit(1);
  });
}
