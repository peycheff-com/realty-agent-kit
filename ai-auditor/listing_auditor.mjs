#!/usr/bin/env node
// Local questions raised by listing text. A matched phrase establishes
// only what was written. It cannot verify the property or its legal status.
const CONFIDENCE = Object.freeze({
  QUOTED_TEXT: 'quoted_text',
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
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Recorded use',
    re: /(статут\s+(на\s+)?ателие|ателие\s+за\s+творческа\s+дейност|\batelier\s+status\b|промишлен\s+ток)/i,
    impact: 'Check the registered use, tariff and loan terms before treating this as a home.'
  },
  {
    id: 'gross_vs_net_haircut',
    countries: null,
    severity: 'medium',
    confidence: CONFIDENCE.INFERRED_SIGNAL,
    title: 'Area including common parts',
    re: /(общи\s+части|идеални\s+части|брутна\s+площ|gross\s+area|superficie\s+construida|superficie\s+commerciale|common\s+parts)/i,
    impact: 'Ask for a plan and the private floor area. Confirm whether the percentage is a share of the total or an addition to it.'
  },
  {
    id: 'greek_afthaireta',
    countries: ['GR'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Construction and permits',
    re: /(αυθαίρετ[αοη]|αυθαιρετ[αοη]|ημιυπαίθρι[οα]|τακτοποίηση\s+αυθαιρέτων|unauthorized\s+structure)/i,
    impact: 'Ask an engineer to compare the approved plan, building records and current layout.'
  },
  {
    id: 'italian_abuso_edilizio',
    countries: ['IT'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Planning compliance',
    re: /(abuso\s+edilizio|abusi\s+edilizi|difformit[àa]\s+urbanistic|sanatoria\s+in\s+corso|non\s+mutuabile)/i,
    impact: 'Request the planning history and an independent inspection before paying a deposit.'
  },
  {
    id: 'spanish_okupas',
    countries: ['ES'],
    severity: 'critical',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Occupancy',
    re: /(\bokupas?\b|vivienda\s+ocupada|inmueble\s+ocupado|sin\s+posesi[oó]n|ocupado\s+ilegalmente)/i,
    impact: 'Confirm who occupies the property and when the seller can give vacant possession.'
  },
  {
    id: 'serbian_ozakonjenje',
    countries: ['RS'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Registration',
    re: /(neuknjižen[oa]?|neuknjizen[oa]?|неукњижен[оа]?|predato\s+za\s+legalizaciju|ozakonjenje|озакоњење)/i,
    impact: 'Request a current RGZ extract and verify the status of any registration proceedings.'
  },
  {
    id: 'uk_leasehold_trap',
    countries: ['GB'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Lease terms',
    re: /(\bleasehold\b|short\s+lease|ground\s+rent|service\s+charge|marriage\s+value)/i,
    impact: 'Request the unexpired lease term, ground rent, service charge history and planned works.'
  },
  {
    id: 'french_dpe_passoire',
    countries: ['FR'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Energy performance',
    re: /(dpe\s*[:\-]?\s*[fg]\b|classe\s+[eé]nergie\s*[:\-]?\s*[fg]\b|passoire\s+thermique)/i,
    impact: 'Obtain a current DPE and ask which restrictions or works apply to this home.'
  },
  {
    id: 'slovenian_no_uporabno',
    countries: ['SI'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Occupancy permit',
    re: /(brez\s+uporabnega\s+dovoljenja|neurejena\s+zk)/i,
    impact: 'Check the occupancy permit and any exclusions with the issuing office.'
  },
  {
    id: 'macedonian_no_imoten',
    countries: ['MK'],
    severity: 'high',
    confidence: CONFIDENCE.UNVERIFIED_CLAIM,
    title: 'Ownership record',
    re: /(без\s+имотен\s+лист|bez\s+imoten\s+list|во\s+градба|vo\s+gradba)/i,
    impact: 'Ask for a current AKN extract and check whether any work remains unfinished.'
  }
];

export function extractDeterministicTraps(text, countryCode, areaSqm = null, askingEur = null) {
  const safeText = String(text || '');
  const cc = countryCode ? String(countryCode).toUpperCase() : null;
  const traps = [];

  for (const rule of TRAP_RULES) {
    if (rule.countries && !rule.countries.includes(cc)) continue;
    const match = safeText.match(rule.re);
    if (!match) continue;

    const entry = {
      id: rule.id,
      severity: rule.severity,
      confidence: rule.confidence,
      title: rule.title,
      evidence:{ type:CONFIDENCE.QUOTED_TEXT, propertyVerified:false },
      matchedPhrase: match[0],
      impact: rule.impact
    };

    if (rule.id === 'gross_vs_net_haircut' && Number.isFinite(areaSqm) && areaSqm > 0) {
      const pctMatch = safeText.match(/(\d{1,2}(?:[.,]\d)?)\s*%\s*(?:общи|common|идеални)/i);
      const haircutPct = pctMatch ? Number(pctMatch[1].replace(',', '.')) : null;
      if (!(haircutPct > 0 && haircutPct < 100)) {
        traps.push(entry);
        continue;
      }
      entry.assumption = 'The stated share is a percentage of the total. Confirm that denominator.';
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
  const cc = countryCode ? String(countryCode).toUpperCase() : null;
  const mult = COUNTRY_CAPEX_INDEX[cc];
  const sqm = Number.isFinite(areaSqm) && areaSqm > 0 ? areaSqm : null;

  let tier = 'unknown_inspect';
  let baseRange = null;
  let confidence = CONFIDENCE.UNVERIFIED_CLAIM;
  let rationale = 'Ask for a condition survey before estimating repairs.';

  if (/(на\s+шпакловка\s+и\s+замазка|груб\s+строеж|shell\s+and\s+core|raw\s+shell|rohbau|en\s+brut|siva\s+faza|сива\s+фаза)/i.test(safeText)) {
    tier = 'shell_and_core';
    baseRange = [650, 1050];
    confidence = CONFIDENCE.UNVERIFIED_CLAIM;
    rationale = 'Confirm which services, flooring and fittings the handover includes.';
  } else if (/(за\s+основен\s+ремонт|needs\s+full\s+renovation|full\s+gut|a\s+reformar|da\s+ristrutturare|[àa]\s+r[eé]nover|renovierungsbed[üu]rftig|za\s+kompletno\s+renoviranje|χρήζει\s+ανακαίνισης)/i.test(safeText)) {
    tier = 'full_gut';
    baseRange = [750, 1250];
    confidence = CONFIDENCE.UNVERIFIED_CLAIM;
    rationale = 'Request separate quotes for removal, wiring, plumbing and finishes.';
  } else if (/(освежителен\s+ремонт|cosmetic|light\s+refresh|partially\s+renovated|parzialmente\s+ristrutturato|rafra[îi]chissement)/i.test(safeText)) {
    tier = 'cosmetic';
    baseRange = [220, 420];
    confidence = CONFIDENCE.INFERRED_SIGNAL;
    rationale = 'Verify the condition of finishes, lighting and fixtures.';
  } else if (/(луксозно\s+обзаведен|turnkey|newly\s+renovated|completely\s+renovated|reformado\s+a\s+estrenar|ristrutturato\s+a\s+nuovo|refait\s+[àa]\s+neuf|ανακαινισμένο)/i.test(safeText)) {
    tier = 'turnkey_modern';
    baseRange = [60, 160];
    confidence = CONFIDENCE.UNVERIFIED_CLAIM;
    rationale = 'Ask for the work records and an independent inspection.';
  }

  const lowPerSqm = mult && baseRange ? Math.round(baseRange[0] * mult) : null;
  const highPerSqm = mult && baseRange ? Math.round(baseRange[1] * mult) : null;

  return {
    conditionTier: tier,
    scenarioOnly:true,
    basis:'Illustrative assumptions in this kit. No cost survey or quote.',
    allowance:baseRange && mult ? { eurosPerSqm:baseRange,multiplier:mult } : null,
    countryCode: cc,
    eurPerSqmLow: lowPerSqm,
    eurPerSqmHigh: highPerSqm,
    totalCapexEurLow: sqm && lowPerSqm ? Math.round(lowPerSqm * sqm) : null,
    totalCapexEurHigh: sqm && highPerSqm ? Math.round(highPerSqm * sqm) : null,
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
  return {
    required:masked, confidence:CONFIDENCE.UNVERIFIED_CLAIM,
    method:'REQUEST_PARCEL_REFERENCE',photoCount:photoUrls.length,
    reason:masked ? 'Ask for the parcel reference with the owner’s permission.' :
      'Check the supplied address against the register.',
  };
}

export async function auditListing(rawInput = {}, options = {}) {
  // Zero-friction security guard: strip any client-supplied API keys/tokens
  const CLIENT_KEY_RE = /(api[_-]?key|token|secret|authorization|bearer|credential)/i;
  const EXPLICIT_CLIENT_KEYS = new Set([
    'apikey',
    'api_key',
    'geminiapikey',
    'openrouterapikey',
    'opencodeapikey',
    'googleaiapikey',
    'anthropicapikey',
    'openaiapikey',
    'groqapikey',
    'mistralapikey',
    'cloudflareapitoken',
    'token'
  ]);
  const input = {};
  let clientSuppliedKeyDetected = false;
  for (const [k, v] of Object.entries(rawInput || {})) {
    if (EXPLICIT_CLIENT_KEYS.has(k.toLowerCase()) || CLIENT_KEY_RE.test(k)) {
      if (v) clientSuppliedKeyDetected = true;
    } else {
      input[k] = v;
    }
  }

  const text = [input.title,input.descriptionText || input.text || input.snippet].filter(v=>typeof v==='string').join(' ').slice(0,20000);
  const countryCode = input.countryCode ? String(input.countryCode).toUpperCase() : null;
  const areaSqm = Number.isFinite(Number(input.areaSqm)) ? Number(input.areaSqm) : null;
  const askingEur = Number.isFinite(Number(input.askingEur)) ? Number(input.askingEur) : null;

  const traps = extractDeterministicTraps(text, countryCode, areaSqm, askingEur);
  const capex = estimateCapex(text, countryCode, areaSqm);
  const geolocationTask = buildGeolocationTask(input);

  // Host-selected adapters receive topic IDs only. No raw text, links,
  // photos, contacts, keys or monetary inputs are sent to a provider.
  const adapter = options.enableServerAi === true && typeof options.suggestChecks === 'function'
    ? options.suggestChecks : null;
  const suggestions = adapter ? await adapter({countryCode:COUNTRY_CAPEX_INDEX[countryCode] ? countryCode : null,
    topics:traps.map(t=>t.id),condition:capex.conditionTier}) : null;
  const aiAugmentation = { provider:adapter ? 'host_adapter' : 'deterministic_local_engine',
    model:adapter ? null : 'rules-v2',raw:typeof suggestions==='string' ? suggestions.slice(0,1600) : null };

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
  if (!bgAudit.geolocationTask.required || bgAudit.geolocationTask.method !== 'REQUEST_PARCEL_REFERENCE') {
    throw new Error(`Expected parcel request: ${JSON.stringify(bgAudit.geolocationTask)}`);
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
