(function (root) {
  'use strict';

  const FX_RATES = Object.freeze({
    EUR: 1,
    BGN: 1.95583,
    RSD: 117.1,
    MKD: 61.5
  });

  const PORTALS = Object.freeze([
    { domain: 'imot.bg', countryCode: 'BG', defaultCorridor: 'bg-sofia', currency: 'EUR' },
    { domain: 'alo.bg', countryCode: 'BG', defaultCorridor: 'bg-sofia', currency: 'EUR' },
    { domain: 'homes.bg', countryCode: 'BG', defaultCorridor: 'bg-sofia', currency: 'EUR' },
    { domain: 'spitogatos.gr', countryCode: 'GR', defaultCorridor: 'gr-athens', currency: 'EUR' },
    { domain: 'xe.gr', countryCode: 'GR', defaultCorridor: 'gr-athens', currency: 'EUR' },
    { domain: 'nepremicnine.net', countryCode: 'SI', defaultCorridor: 'si-ljubljana', currency: 'EUR' },
    { domain: '4zida.rs', countryCode: 'RS', defaultCorridor: 'rs-belgrade', currency: 'EUR' },
    { domain: 'halooglasi.com', countryCode: 'RS', defaultCorridor: 'rs-belgrade', currency: 'EUR' },
    { domain: 'pazar3.mk', countryCode: 'MK', defaultCorridor: 'mk-skopje', currency: 'EUR' },
    { domain: 'reklama5.mk', countryCode: 'MK', defaultCorridor: 'mk-skopje', currency: 'EUR' }
  ]);

  const CORRIDOR_PATTERNS = [
    { id: 'bg-sofia', country: 'BG', label: 'Sofia', re: /\b(sofia|lozenets|vitosha|krastova vada|mladost|iztok|oborishte)\b|(софия|лозенец|витоша|кръстова вада|младост|изток)/i },
    { id: 'bg-sandanski', country: 'BG', label: 'Sandanski', re: /\b(sandanski)\b|(сандански)/i },
    { id: 'bg-plovdiv', country: 'BG', label: 'Plovdiv', re: /\b(plovdiv|kapana|karshiaka)\b|(пловдив|капана|кършияка)/i },
    { id: 'bg-varna', country: 'BG', label: 'Varna', re: /\b(varna|briz|chayka)\b|(варна|бриз|чайка)/i },
    { id: 'bg-burgas', country: 'BG', label: 'Burgas', re: /\b(burgas|lazur|sarafovo)\b|(бургас|лазур|сарафово)/i },
    { id: 'bg-bansko', country: 'BG', label: 'Bansko', re: /\b(bansko|razlog)\b|(банско|разлог)/i },
    { id: 'gr-thessaloniki', country: 'GR', label: 'Thessaloniki', re: /\b(thessaloniki|kalamaria|toumba|ano poli)\b|(θεσσαλονίκη|θεσσαλονικη|καλαμαριά|καλαμαρια)/i },
    { id: 'gr-kavala', country: 'GR', label: 'Kavala', re: /\b(kavala|nea iraklitsa|palio)\b|(καβάλα|καβαλα)/i },
    { id: 'gr-halkidiki', country: 'GR', label: 'Halkidiki', re: /\b(halkidiki|chalkidiki|kassandra|sithonia|nikiti|neoi poroi)\b|(χαλκιδική|χαλκιδικη|κασσάνδρα|σιθωνία)/i },
    { id: 'gr-athens', country: 'GR', label: 'Athens', re: /\b(athens|glyfada|kolonaki|piraeus|kifisia|marousi|pangrati|koukaki)\b|(αθήνα|αθηνα|γλυφάδα|κολωνάκι|πειραιάς)/i },
    { id: 'si-ljubljana', country: 'SI', label: 'Ljubljana', re: /\b(ljubljana|šiška|siska|bežigrad|bezigrad|vič|vic|moste|šentvid|sentvid|trnovo)\b/i },
    { id: 'si-koper', country: 'SI', label: 'Koper & Obala', re: /\b(koper|izola|piran|portorož|portoroz|lucija|obala|ankaran)\b/i },
    { id: 'si-maribor', country: 'SI', label: 'Maribor', re: /\b(maribor|tabor|studenci|radvanje)\b/i },
    { id: 'rs-belgrade', country: 'RS', label: 'Belgrade', re: /\b(belgrade|beograd|vračar|vracar|novi beograd|zemun|dorćol|dorcol|voždovac|vozdovac|zvezdara|palilula|savski venac)\b|(београд|врачар|нови београд|земун|дорћол)/i },
    { id: 'rs-novisad', country: 'RS', label: 'Novi Sad', re: /\b(novi sad|liman|grbavica|detelinara|petrovaradin)\b|(нови сад|лиман|грбавица)/i },
    { id: 'rs-nis', country: 'RS', label: 'Nis', re: /\b(niš|nis|medijana|pantelej)\b|(ниш|медијана)/i },
    { id: 'mk-skopje', country: 'MK', label: 'Skopje', re: /\b(skopje|karpoš|karpos|centar|aerodrom|kisela voda|debar maalo|taftalidze|vodno)\b|(скопје|карпош|центар|аеродром|кисела вода|тафталиџе|водно)/i },
    { id: 'mk-ohrid', country: 'MK', label: 'Ohrid', re: /\b(ohrid|struga|pestani)\b|(охрид|струга)/i }
  ];

  const LEGAL_RULES = [
    {
      id: 'bg-act16',
      country: 'BG',
      label: 'Act 16 (Occupancy Permit)',
      status: 'verified',
      re: /(акт\s*16|act\s*16|разрешение\s+за\s+ползване|въведен\s+в\s+експлоатация)/i
    },
    {
      id: 'bg-act14-15',
      country: 'BG',
      label: 'Act 14 / Act 15 / Off-plan',
      status: 'warning',
      re: /(акт\s*14|акт\s*15|act\s*14|act\s*15|груб\s+строеж|в\s+строеж|на\s+зелено|без\s+акт\s*16)/i
    },
    {
      id: 'gr-htk',
      country: 'GR',
      label: 'HTK (Electronic Building ID)',
      status: 'verified',
      re: /(\bhtk\b|ητκ|ηλεκτρονική\s+ταυτότητα\s+κτιρίου|ηλεκτρονικη\s+ταυτοτητα\s+κτιριου|electronic\s+building\s+id)/i
    },
    {
      id: 'gr-offplan',
      country: 'GR',
      label: 'Under construction / No HTK',
      status: 'warning',
      re: /(υπό\s+κατασκευή|υπο\s+κατασκευη|χωρίς\s+ητκ|under\s+construction|off[\s-]?plan)/i
    },
    {
      id: 'si-zk',
      country: 'SI',
      label: 'Zemljiska knjiga (Land Registry)',
      status: 'verified',
      re: /(zemljišk[aeo]\s+knjig[aeo]|zemljisk[aeo]\s+knjig[aeo]|vpisano\s+v\s+zk|\bzk\s+urejeno\b|uporabno\s+dovoljenje)/i
    },
    {
      id: 'si-offplan',
      country: 'SI',
      label: 'In construction / Missing permit',
      status: 'warning',
      re: /(brez\s+uporabnega\s+dovoljenja|v\s+gradnji|neurejena\s+zk)/i
    },
    {
      id: 'rs-neuknjizeno',
      country: 'RS',
      label: 'Neuknjizeno (Unregistered title)',
      status: 'warning',
      re: /(neuknjižen[oa]?|neuknjizen[oa]?|неукњижен[оа]?|u\s+izgradnji|у\s+изградњи|predato\s+za\s+legalizaciju)/i
    },
    {
      id: 'rs-uknjizeno',
      country: 'RS',
      label: 'Uknjizeno (RGZ Registered)',
      status: 'verified',
      re: /(?<!ne)(uknjižen[oa]?|uknjizen[oa]?)|(?<!не)(укњижен[оа]?)|\brgz\b/i
    },
    {
      id: 'mk-no-imoten',
      country: 'MK',
      label: 'In construction / No Imoten list',
      status: 'warning',
      re: /(без\s+имотен\s+лист|bez\s+imoten\s+list|во\s+градба|vo\s+gradba)/i
    },
    {
      id: 'mk-imoten-list',
      country: 'MK',
      label: 'Imoten list (AKN Cadastre Deed)',
      status: 'verified',
      re: /(имотен\s+лист|imoten\s+list|чист\s+имотен\s+лист)/i
    }
  ];

  function detectPortal(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
      for (const portal of PORTALS) {
        if (host === portal.domain || host.endsWith('.' + portal.domain)) {
          return portal;
        }
      }
    } catch (_) {
      // Ignore malformed URLs
    }
    return null;
  }

  function convertToEur(amount, currency) {
    const code = String(currency || 'EUR').toUpperCase();
    const rate = FX_RATES[code] || 1;
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return Math.round(amount / rate);
  }

  function parseNumericToken(raw) {
    if (!raw) return null;
    let cleaned = String(raw).replace(/\u00a0/g, ' ').trim();
    cleaned = cleaned.replace(/[^\d.,\s]/g, '').trim();
    if (!cleaned) return null;

    // Normalize space-separated thousands: "185 000" -> "185000"
    cleaned = cleaned.replace(/\s+/g, '');

    // Decide decimal vs thousands separator
    const dotCount = (cleaned.match(/\./g) || []).length;
    const commaCount = (cleaned.match(/,/g) || []).length;

    if (dotCount > 0 && commaCount > 0) {
      const lastDot = cleaned.lastIndexOf('.');
      const lastComma = cleaned.lastIndexOf(',');
      if (lastComma > lastDot) {
        // European: 185.000,50
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        // US: 185,000.50
        cleaned = cleaned.replace(/,/g, '');
      }
    } else if (dotCount > 1) {
      cleaned = cleaned.replace(/\./g, '');
    } else if (commaCount > 1) {
      cleaned = cleaned.replace(/,/g, '');
    } else if (dotCount === 1) {
      const parts = cleaned.split('.');
      if (parts[1].length === 3) {
        cleaned = parts.join('');
      }
    } else if (commaCount === 1) {
      const parts = cleaned.split(',');
      if (parts[1].length === 3) {
        cleaned = parts.join('');
      } else {
        cleaned = parts[0] + '.' + parts[1];
      }
    }

    const value = Number.parseFloat(cleaned);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function extractPriceCandidates(text) {
    const candidates = [];
    const numPattern = '(\\d{1,3}(?:[\\s\\u00a0.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d{4,10}(?:[.,]\\d{1,2})?)';
    const patterns = [
      { currency: 'EUR', re: new RegExp(`(?:€|EUR)\\s*${numPattern}(?!\\s*(?:\\/|per)?\\s*(?:m2|m²|sq\\.?m|кв\\.?\\s*м|τ\\.?μ\\.?))`, 'gi') },
      { currency: 'EUR', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:€|EUR|евро|ευρώ|evr)(?!\\s*(?:\\/|per)\\s*(?:m2|m²|sq\\.?m|кв\\.?\\s*м|τ\\.?μ\\.?))`, 'gi') },
      { currency: 'BGN', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:лв\\.?|BGN|лева)(?!\\s*(?:\\/|per)\\s*(?:m2|m²|кв\\.?\\s*м))`, 'gi') },
      { currency: 'RSD', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:RSD|дин\\.?|din\\.?|dinara|динара)(?!\\s*(?:\\/|per)\\s*(?:m2|m²))`, 'gi') },
      { currency: 'MKD', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:MKD|ден\\.?|den\\.?|денари)(?!\\s*(?:\\/|per)\\s*(?:m2|m²))`, 'gi') }
    ];

    for (const { currency, re } of patterns) {
      let match;
      while ((match = re.exec(text)) !== null) {
        const rawNumber = match[1];
        const value = parseNumericToken(rawNumber);
        if (!value) continue;
        const eur = convertToEur(value, currency);
        if (eur && eur >= 12000 && eur <= 15000000) {
          candidates.push({
            rawAmount: Math.round(value),
            currency,
            askingEur: eur,
            index: match.index
          });
        }
      }
    }
    return candidates;
  }

  function extractAreaCandidates(text) {
    const candidates = [];
    const re = /(\d{2,4}(?:[.,]\d{1,2})?)\s*(?:m²|m2|sq\.?\s*m|sqm|кв\.?\s*м\.?|τ\.?\s*μ\.?|τμ)/gi;
    let match;
    while ((match = re.exec(text)) !== null) {
      const immediateBefore = text.slice(Math.max(0, match.index - 2), match.index);
      if (/\//.test(immediateBefore)) continue;
      const val = parseNumericToken(match[1]);
      if (val && val >= 14 && val <= 1500) {
        candidates.push({ areaSqm: Math.round(val), index: match.index });
      }
    }
    return candidates;
  }

  function detectCorridor(text, urlStr, portal) {
    const combined = `${urlStr || ''} ${text || ''}`;
    const preferredCountry = portal ? portal.countryCode : null;

    if (preferredCountry) {
      for (const item of CORRIDOR_PATTERNS) {
        if (item.country === preferredCountry && item.re.test(combined)) {
          return { corridorId: item.id, countryCode: item.country, city: item.label };
        }
      }
    }

    for (const item of CORRIDOR_PATTERNS) {
      if (item.re.test(combined)) {
        return { corridorId: item.id, countryCode: item.country, city: item.label };
      }
    }

    if (portal) {
      const fallback = CORRIDOR_PATTERNS.find((c) => c.id === portal.defaultCorridor);
      return {
        corridorId: portal.defaultCorridor,
        countryCode: portal.countryCode,
        city: fallback ? fallback.label : portal.countryCode
      };
    }

    return { corridorId: 'bg-sofia', countryCode: 'BG', city: 'Sofia' };
  }

  function detectLegalCues(text, countryCode) {
    const cues = [];
    let hasWarning = false;
    let hasVerified = false;

    for (const rule of LEGAL_RULES) {
      if (countryCode && rule.country !== countryCode) continue;
      if (rule.re.test(text)) {
        cues.push({ id: rule.id, label: rule.label, status: rule.status });
        if (rule.status === 'warning') hasWarning = true;
        if (rule.status === 'verified') hasVerified = true;
      }
    }

    let titleStage = 'unverified_stage';
    if (hasWarning) {
      titleStage = 'offplan_or_act14';
    } else if (hasVerified) {
      titleStage = 'clean_deed';
    }

    return { cues, titleStage };
  }

  function collectPriorityText(doc) {
    if (!doc) return { headline: '', fullText: '' };
    const selectors = [
      'h1',
      '[data-testid*="price" i]',
      '[class*="price" i]',
      '[id*="price" i]',
      '[class*="area" i]',
      '[class*="size" i]',
      '[class*="location" i]',
      '[class*="address" i]',
      '[class*="detail" i]',
      '[class*="spec" i]',
      '[class*="param" i]'
    ];
    const parts = [];
    if (doc.title) parts.push(doc.title);
    for (const sel of selectors) {
      try {
        const nodes = doc.querySelectorAll(sel);
        for (let i = 0; i < Math.min(nodes.length, 6); i += 1) {
          const t = (nodes[i].textContent || '').replace(/\s+/g, ' ').trim();
          if (t && t.length <= 240) parts.push(t);
        }
      } catch (_) {
        // Ignore invalid selectors
      }
    }
    const headline = parts.join(' | ');
    const bodyText = doc.body && doc.body.innerText
      ? doc.body.innerText.replace(/\s+/g, ' ').slice(0, 12000)
      : (doc.body && doc.body.textContent ? doc.body.textContent.replace(/\s+/g, ' ').slice(0, 12000) : '');
    return { headline, fullText: `${headline} | ${bodyText}` };
  }

  function parseListing(doc, urlStr) {
    const portal = detectPortal(urlStr || '');
    const { headline, fullText } = collectPriorityText(doc);

    const priorityPrices = extractPriceCandidates(headline);
    const allPrices = priorityPrices.length > 0 ? priorityPrices : extractPriceCandidates(fullText);
    const bestPrice = allPrices[0] || null;

    const priorityAreas = extractAreaCandidates(headline);
    const allAreas = priorityAreas.length > 0 ? priorityAreas : extractAreaCandidates(fullText);
    const bestArea = allAreas[0] || null;

    const location = detectCorridor(fullText, urlStr, portal);
    const legal = detectLegalCues(fullText, location.countryCode);

    return {
      url: urlStr || '',
      portalDomain: portal ? portal.domain : null,
      countryCode: location.countryCode,
      corridorId: location.corridorId,
      city: location.city,
      askingEur: bestPrice ? bestPrice.askingEur : null,
      rawPriceAmount: bestPrice ? bestPrice.rawAmount : null,
      rawCurrency: bestPrice ? bestPrice.currency : 'EUR',
      areaSqm: bestArea ? bestArea.areaSqm : null,
      titleStage: legal.titleStage,
      legalCues: legal.cues,
      snippet: headline.slice(0, 280)
    };
  }

  const api = {
    FX_RATES,
    PORTALS,
    detectPortal,
    convertToEur,
    parseNumericToken,
    extractPriceCandidates,
    extractAreaCandidates,
    detectCorridor,
    detectLegalCues,
    parseListing
  };

  root.BalkanRealtyParser = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
