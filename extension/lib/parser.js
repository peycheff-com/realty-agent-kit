(function (root) {
  'use strict';

  // Units of foreign currency per 1 EUR (illustrative offline estimates only).
  const FX_RATES = Object.freeze({
    EUR: 1,
    GBP: 0.855,
    USD: 1.085,
    CHF: 0.96,
    AED: 3.985,
    PLN: 4.30,
    BGN: 1.95583,
    RSD: 117.1,
    MKD: 61.5,
    RON: 4.97,
    CZK: 25.2,
    DKK: 7.46,
    HUF: 398.0,
    NOK: 11.6,
    SEK: 11.4
  });

  const SQFT_TO_SQM = 0.09290304;

  // 52 global & pan-European property portals across all 33 European countries + UAE/US
  const PORTALS = Object.freeze([
    // 10 Balkan portals
    { domain: 'imot.bg', countryCode: 'BG', currency: 'EUR' },
    { domain: 'alo.bg', countryCode: 'BG', currency: 'EUR' },
    { domain: 'homes.bg', countryCode: 'BG', currency: 'EUR' },
    { domain: 'spitogatos.gr', countryCode: 'GR', currency: 'EUR' },
    { domain: 'xe.gr', countryCode: 'GR', currency: 'EUR' },
    { domain: 'nepremicnine.net', countryCode: 'SI', currency: 'EUR' },
    { domain: '4zida.rs', countryCode: 'RS', currency: 'EUR' },
    { domain: 'halooglasi.com', countryCode: 'RS', currency: 'EUR' },
    { domain: 'pazar3.mk', countryCode: 'MK', currency: 'EUR' },
    { domain: 'reklama5.mk', countryCode: 'MK', currency: 'EUR' },
    // Southern Europe (ES / PT / IT / CY / MT)
    { domain: 'idealista.com', countryCode: 'ES', currency: 'EUR' },
    { domain: 'fotocasa.es', countryCode: 'ES', currency: 'EUR' },
    { domain: 'idealista.pt', countryCode: 'PT', currency: 'EUR' },
    { domain: 'idealista.it', countryCode: 'IT', currency: 'EUR' },
    { domain: 'immobiliare.it', countryCode: 'IT', currency: 'EUR' },
    { domain: 'casa.it', countryCode: 'IT', currency: 'EUR' },
    { domain: 'bazaraki.com', countryCode: 'CY', currency: 'EUR' },
    { domain: 'propertymarket.com.mt', countryCode: 'MT', currency: 'EUR' },
    // France
    { domain: 'seloger.com', countryCode: 'FR', currency: 'EUR' },
    { domain: 'leboncoin.fr', countryCode: 'FR', currency: 'EUR' },
    { domain: 'bienici.com', countryCode: 'FR', currency: 'EUR' },
    // DACH (DE / AT / CH)
    { domain: 'immobilienscout24.de', countryCode: 'DE', currency: 'EUR' },
    { domain: 'immowelt.de', countryCode: 'DE', currency: 'EUR' },
    { domain: 'immobilienscout24.at', countryCode: 'AT', currency: 'EUR' },
    { domain: 'willhaben.at', countryCode: 'AT', currency: 'EUR' },
    { domain: 'homegate.ch', countryCode: 'CH', currency: 'CHF' },
    // UK & Ireland
    { domain: 'rightmove.co.uk', countryCode: 'GB', currency: 'GBP' },
    { domain: 'zoopla.co.uk', countryCode: 'GB', currency: 'GBP' },
    { domain: 'onthemarket.com', countryCode: 'GB', currency: 'GBP' },
    { domain: 'daft.ie', countryCode: 'IE', currency: 'EUR' },
    // Benelux (NL / BE / LU)
    { domain: 'funda.nl', countryCode: 'NL', currency: 'EUR' },
    { domain: 'immoweb.be', countryCode: 'BE', currency: 'EUR' },
    { domain: 'athome.lu', countryCode: 'LU', currency: 'EUR' },
    // Central, Eastern & Adriatic Europe (PL / CZ / SK / HU / HR / ME / RO)
    { domain: 'otodom.pl', countryCode: 'PL', currency: 'PLN' },
    { domain: 'sreality.cz', countryCode: 'CZ', currency: 'CZK' },
    { domain: 'nehnutelnosti.sk', countryCode: 'SK', currency: 'EUR' },
    { domain: 'ingatlan.com', countryCode: 'HU', currency: 'HUF' },
    { domain: 'njuskalo.hr', countryCode: 'HR', currency: 'EUR' },
    { domain: 'realitica.com', countryCode: 'ME', currency: 'EUR' },
    { domain: 'imobiliare.ro', countryCode: 'RO', currency: 'EUR' },
    { domain: 'storia.ro', countryCode: 'RO', currency: 'EUR' },
    // Nordics & Baltics (DK / SE / NO / FI / EE / LV / LT)
    { domain: 'boligsiden.dk', countryCode: 'DK', currency: 'DKK' },
    { domain: 'hemnet.se', countryCode: 'SE', currency: 'SEK' },
    { domain: 'finn.no', countryCode: 'NO', currency: 'NOK' },
    { domain: 'etuovi.com', countryCode: 'FI', currency: 'EUR' },
    { domain: 'kv.ee', countryCode: 'EE', currency: 'EUR' },
    { domain: 'ss.lv', countryCode: 'LV', currency: 'EUR' },
    { domain: 'aruodas.lt', countryCode: 'LT', currency: 'EUR' },
    // UAE
    { domain: 'propertyfinder.ae', countryCode: 'AE', currency: 'AED' },
    { domain: 'bayut.com', countryCode: 'AE', currency: 'AED' },
    // US
    { domain: 'zillow.com', countryCode: 'US', currency: 'USD' },
    { domain: 'redfin.com', countryCode: 'US', currency: 'USD' }
  ]);

  const CORRIDOR_PATTERNS = [
    // Balkans
    { id: 'bg-sofia', country: 'BG', label: 'Sofia', re: /(?<!\p{L})(?:sofia|sofiya|софия)(?!\p{L})/iu },
    { id: 'bg-sandanski', country: 'BG', label: 'Sandanski', re: /(?<!\p{L})(?:sandanski|сандански)(?!\p{L})/iu },
    { id: 'bg-plovdiv', country: 'BG', label: 'Plovdiv', re: /(?<!\p{L})(?:plovdiv|пловдив)(?!\p{L})/iu },
    { id: 'bg-varna', country: 'BG', label: 'Varna', re: /(?<!\p{L})(?:varna|варна)(?!\p{L})/iu },
    { id: 'bg-burgas', country: 'BG', label: 'Burgas', re: /(?<!\p{L})(?:burgas|bourgas|бургас)(?!\p{L})/iu },
    { id: 'bg-bansko', country: 'BG', label: 'Bansko', re: /(?<!\p{L})(?:bansko|банско)(?!\p{L})/iu },
    { id: 'gr-thessaloniki', country: 'GR', label: 'Thessaloniki', re: /(?<!\p{L})(?:thessaloniki|θεσσαλονίκη|θεσσαλονικη|θεσσαλονίκης|θεσσαλονικης|салоники)(?!\p{L})/iu },
    { id: 'gr-kavala', country: 'GR', label: 'Kavala', re: /(?<!\p{L})(?:kavala|καβάλα|καβαλα|кавала)(?!\p{L})/iu },
    { id: 'gr-halkidiki', country: 'GR', label: 'Halkidiki', re: /(?<!\p{L})(?:halkidiki|chalkidiki|χαλκιδική|χαλκιδικη|χαλκιδικής|халкидики)(?!\p{L})/iu },
    { id: 'gr-athens', country: 'GR', label: 'Athens', re: /(?<!\p{L})(?:athens|athina|αθήνα|αθηνα|афины)(?!\p{L})/iu },
    { id: 'si-ljubljana', country: 'SI', label: 'Ljubljana', re: /(?<!\p{L})(?:ljubljana|любляна)(?!\p{L})/iu },
    { id: 'si-koper', country: 'SI', label: 'Koper & Obala', re: /(?<!\p{L})(?:koper|izola|piran|portorož|portoroz|obala|копер)(?!\p{L})/iu },
    { id: 'si-maribor', country: 'SI', label: 'Maribor', re: /(?<!\p{L})(?:maribor|марибор)(?!\p{L})/iu },
    { id: 'rs-belgrade', country: 'RS', label: 'Belgrade', re: /(?<!\p{L})(?:belgrade|beograd|београд|белград)(?!\p{L})/iu },
    { id: 'rs-novisad', country: 'RS', label: 'Novi Sad', re: /(?<!\p{L})(?:novi sad|нови сад)(?!\p{L})/iu },
    { id: 'rs-nis', country: 'RS', label: 'Nis', re: /(?<!\p{L})(?:niš|nis|ниш)(?!\p{L})/iu },
    { id: 'mk-skopje', country: 'MK', label: 'Skopje', re: /(?<!\p{L})(?:skopje|скопје|скопье)(?!\p{L})/iu },
    { id: 'mk-ohrid', country: 'MK', label: 'Ohrid', re: /(?<!\p{L})(?:ohrid|охрид)(?!\p{L})/iu },
    // Western / Southern / Central Europe
    { id: 'es-madrid', country: 'ES', label: 'Madrid', re: /\b(madrid|salamanca|chamberí|chamberi|retiro|chamartín|chamartin|malasaña|malasana)\b/i },
    { id: 'es-barcelona', country: 'ES', label: 'Barcelona', re: /\b(barcelona|eixample|gràcia|gracia|sarrià|sarria|poblenou|born)\b/i },
    { id: 'es-malaga', country: 'ES', label: 'Malaga & Costa del Sol', re: /\b(málaga|malaga|marbella|estepona|fuengirola|costa del sol)\b/i },
    { id: 'pt-lisbon', country: 'PT', label: 'Lisbon', re: /\b(lisbon|lisboa|chiado|príncipe real|principe real|cascais|oeiras|alfama)\b/i },
    { id: 'pt-porto', country: 'PT', label: 'Porto', re: /\b(porto|matosinhos|foz do douro|boavista)\b/i },
    { id: 'it-milan', country: 'IT', label: 'Milan', re: /\b(milan|milano|brera|navigli|porta nuova|isola|citylife)\b/i },
    { id: 'it-rome', country: 'IT', label: 'Rome', re: /\b(rome|roma|prati|trastevere|parioli|testaccio|monti)\b/i },
    { id: 'fr-paris', country: 'FR', label: 'Paris', re: /\b(paris|marais|neuilly|boulogne-billancourt|levallois|montmartre|batignolles)\b/i },
    { id: 'fr-lyon', country: 'FR', label: 'Lyon', re: /\b(lyon|villeurbanne|croix-rousse|confluence)\b/i },
    { id: 'fr-nice', country: 'FR', label: 'Nice & Cote dAzur', re: /\b(nice|cannes|antibes|menton|monaco)\b/i },
    { id: 'de-berlin', country: 'DE', label: 'Berlin', re: /\b(berlin|mitte|prenzlauer berg|kreuzberg|charlottenburg|neukölln|neukolln)\b/i },
    { id: 'de-munich', country: 'DE', label: 'Munich', re: /\b(munich|münchen|munchen|schwabing|bogenhausen|glockenbach)\b/i },
    { id: 'at-vienna', country: 'AT', label: 'Vienna', re: /\b(vienna|wien|döbling|dobling|neubau|leopoldstadt|landstraße)\b/i },
    { id: 'ch-zurich', country: 'CH', label: 'Zurich', re: /\b(zurich|zürich|zuerich|seefeld|enge|wiedikon)\b/i },
    { id: 'gb-london', country: 'GB', label: 'London', re: /\b(london|kensington|chelsea|canary wharf|shoreditch|islington|clapham|battersea|hackney|sw1|e14|nw1)\b/i },
    { id: 'gb-manchester', country: 'GB', label: 'Manchester', re: /\b(manchester|salford|ancoats|deansgate)\b/i },
    { id: 'nl-amsterdam', country: 'NL', label: 'Amsterdam', re: /\b(amsterdam|jordaan|de pijp|oud-zuid|zuidas|amstelveen)\b/i },
    { id: 'pl-warsaw', country: 'PL', label: 'Warsaw', re: /\b(warsaw|warszawa|mokotów|mokotow|śródmieście|srodmiescie|wilanów|wilanow|wola)\b/i },
    { id: 'hr-zagreb', country: 'HR', label: 'Zagreb', re: /\b(zagreb|maksimir|trešnjevka|tresnjevka|jarun|donji grad)\b/i },
    { id: 'hr-split', country: 'HR', label: 'Split & Dalmatia', re: /\b(split|dubrovnik|zadar|šibenik|sibenik|trogir)\b/i },
    { id: 'me-podgorica', country: 'ME', label: 'Podgorica & Coast', re: /\b(podgorica|budva|kotor|tivat|herceg novi|bar)\b/i },
    { id: 'ro-bucharest', country: 'RO', label: 'Bucharest', re: /\b(bucharest|bucurești|bucuresti|floreasca|herăstrău|herastrau|pipera|aviatorilor|sector\s*[1-6])\b/i },
    // Additional EU-33 capitals & hubs
    { id: 'be-brussels', country: 'BE', label: 'Brussels', re: /\b(brussels|bruxelles|brussel|ixelles|uccle|antwerp)\b/i },
    { id: 'cy-limassol', country: 'CY', label: 'Limassol', re: /\b(limassol|nicosia|paphos|larnaca)\b/i },
    { id: 'cz-prague', country: 'CZ', label: 'Prague', re: /\b(prague|praha|vinohrady|karlín|karlin|smíchov|brno)\b/i },
    { id: 'dk-copenhagen', country: 'DK', label: 'Copenhagen', re: /\b(copenhagen|københavn|kobenhavn|frederiksberg|østerbro|vesterbro|aarhus)\b/i },
    { id: 'ee-tallinn', country: 'EE', label: 'Tallinn', re: /\b(tallinn|kalamaja|kadriorg|kesklinn|tartu)\b/i },
    { id: 'fi-helsinki', country: 'FI', label: 'Helsinki', re: /\b(helsinki|kallio|punavuori|kamppi|espoo|tampere)\b/i },
    { id: 'hu-budapest', country: 'HU', label: 'Budapest', re: /\b(budapest|belváros|újlipótváros|buda|pest|debrecen)\b/i },
    { id: 'ie-dublin', country: 'IE', label: 'Dublin', re: /\b(dublin|ballsbridge|ranelagh|rathmines|cork)\b/i },
    { id: 'lt-vilnius', country: 'LT', label: 'Vilnius', re: /\b(vilnius|senamiestis|žvėrynas|naujamiestis|kaunas)\b/i },
    { id: 'lu-luxembourg', country: 'LU', label: 'Luxembourg', re: /\b(luxembourg|kirchberg|belair|limpertsberg|gasperich)\b/i },
    { id: 'lv-riga', country: 'LV', label: 'Riga', re: /\b(riga|rīga|kluss centrs|centrs|āgenskalns|jurmala|jūrmala)\b/i },
    { id: 'mt-valletta', country: 'MT', label: 'Valletta & Sliema', re: /\b(valletta|sliema|st\.?\s*julian'?s|gzira|swieqi)\b/i },
    { id: 'no-oslo', country: 'NO', label: 'Oslo', re: /\b(oslo|frogner|grünerløkka|grunerlokka|majorstuen|bergen)\b/i },
    { id: 'se-stockholm', country: 'SE', label: 'Stockholm', re: /\b(stockholm|östermalm|södermalm|vasastan|kungsholmen|gothenburg|göteborg|malmö)\b/i },
    { id: 'sk-bratislava', country: 'SK', label: 'Bratislava', re: /\b(bratislava|staré mesto|ružinov|petržalka|košice)\b/i },
    // UAE & US
    { id: 'ae-dubai', country: 'AE', label: 'Dubai', re: /\b(dubai|downtown dubai|dubai marina|palm jumeirah|business bay|jvc|jlt|difc|creek harbour)\b/i },
    { id: 'ae-abudhabi', country: 'AE', label: 'Abu Dhabi', re: /\b(abu dhabi|saadiyat|yas island|al reem)\b/i },
    { id: 'us-nyc', country: 'US', label: 'New York', re: /\b(new york|manhattan|brooklyn|queens|tribeca|soho|williamsburg|upper east side)\b/i },
    { id: 'us-miami', country: 'US', label: 'Miami', re: /\b(miami|brickell|wynwood|coral gables|miami beach)\b/i },
    { id: 'us-sf', country: 'US', label: 'San Francisco', re: /\b(san francisco|soma|mission district|pacific heights|palo alto)\b/i }
  ];

  // Multi-language legal & structural trap rules (country: null applies globally)
  const LEGAL_RULES = [
    // Bulgaria
    {
      id: 'bg-act16',
      country: 'BG',
      label: 'Act 16 (Occupancy Permit)',
      status: 'mentioned',
      re: /(акт\s*16|act\s*16|разрешение\s+за\s+ползване|въведен\s+в\s+експлоатация)/i
    },
    {
      id: 'bg-act14-15',
      country: 'BG',
      label: 'Which construction and occupancy documents can I see?',
      ru: 'Какие документы о строительстве и вводе в эксплуатацию можно посмотреть?',
      status: 'warning',
      re: /(акт\s*14|акт\s*15|act\s*14|act\s*15|груб\s+строеж|в\s+строеж|на\s+зелено|без\s+акт\s*16)/i
    },
    {
      id: 'bg-atelier-status',
      country: 'BG',
      label: 'Is the unit registered as a home or as an atelier?',
      ru: 'Как зарегистрировано помещение, как жильё или как ателье?',
      status: 'warning',
      re: /(статут\s+(на\s+)?ателие|ателие\s+за\s+творческа\s+дейност|\batelier\s+status\b|промишлен\s+ток)/i
    },
    {
      id: 'gross-vs-net-common-parts',
      country: null,
      label: 'How many square metres are inside the apartment?',
      ru: 'Сколько квадратных метров внутри самой квартиры?',
      status: 'warning',
      re: /(общи\s+части|идеални\s+части|брутна\s+площ|gross\s+area|superficie\s+construida|superficie\s+commerciale|common\s+parts)/i
    },
    // Greece
    {
      id: 'gr-htk',
      country: 'GR',
      label: 'HTK (Electronic Building ID)',
      status: 'mentioned',
      re: /(\bhtk\b|ητκ|ηλεκτρονική\s+ταυτότητα\s+κτιρίου|ηλεκτρονικη\s+ταυτοτητα\s+κτιριου|electronic\s+building\s+id)/i
    },
    {
      id: 'gr-afthaireta',
      country: 'GR',
      label: 'The ad mentions αυθαίρετα. Do the approved plans match the apartment?',
      ru: 'В объявлении есть слово «αυθαίρετα». Совпадает ли планировка с утверждённым планом?',
      status: 'warning',
      re: /(αυθαίρετ[αοη]|αυθαιρετ[αοη]|ημιυπαίθρι[οα]|τακτοποίηση\s+αυθαιρέτων|unauthorized\s+structure)/i
    },
    {
      id: 'gr-offplan',
      country: 'GR',
      label: 'Can I see the approved plans and the building ID?',
      ru: 'Можно посмотреть утверждённый план и электронный паспорт здания?',
      status: 'warning',
      re: /(υπό\s+κατασκευή|υπο\s+κατασκευη|χωρίς\s+ητκ|under\s+construction|off[\s-]?plan)/i
    },
    // Spain
    {
      id: 'es-nota-simple',
      country: 'ES',
      label: 'Nota Simple (Land Registry extract)',
      status: 'mentioned',
      re: /(nota\s+simple|registro\s+de\s+la\s+propiedad)/i
    },
    {
      id: 'es-cedula',
      country: 'ES',
      label: 'Cédula de habitabilidad',
      status: 'mentioned',
      re: /(?<!sin\s)(c[eé]dula\s+de\s+habitabilidad|licencia\s+de\s+primera\s+ocupaci[oó]n)/i
    },
    {
      id: 'es-no-cedula',
      country: 'ES',
      label: 'Is there a current occupancy certificate?',
      ru: 'Есть ли действующее разрешение на проживание?',
      status: 'warning',
      re: /(sin\s+c[eé]dula\s+de\s+habitabilidad|no\s+dispone\s+de\s+c[eé]dula)/i
    },
    {
      id: 'es-okupas',
      country: 'ES',
      label: 'Who lives there and when will the home be vacant?',
      ru: 'Кто сейчас живёт в квартире и когда она освободится?',
      status: 'warning',
      re: /(\bokupas?\b|vivienda\s+ocupada|inmueble\s+ocupado|sin\s+posesi[oó]n|ocupado\s+ilegalmente)/i
    },
    // Italy
    {
      id: 'it-abuso-edilizio',
      country: 'IT',
      label: 'Do the plans on file match the apartment?',
      ru: 'Квартира соответствует зарегистрированному плану?',
      status: 'warning',
      re: /(abuso\s+edilizio|abusi\s+edilizi|difformit[àa]\s+urbanistic|sanatoria\s+in\s+corso|non\s+mutuabile)/i
    },
    {
      id: 'it-conformita',
      country: 'IT',
      label: 'Conformità urbanistica e catastale',
      status: 'mentioned',
      re: /(conformit[àa]\s+urbanistic|conformit[àa]\s+catastale|agibilit[àa]\s+presente)/i
    },
    // France
    {
      id: 'fr-dpe-passoire',
      country: 'FR',
      label: 'Can I see the full DPE report and estimates for the work?',
      ru: 'Можно посмотреть полный отчёт DPE и смету работ?',
      status: 'warning',
      re: /(dpe\s*[:\-]?\s*[fg]\b|classe\s+[eé]nergie\s*[:\-]?\s*[fg]\b|passoire\s+thermique|logement\s+[àa]\s+consommation\s+[eé]nerg[eé]tique\s+excessive)/i
    },
    {
      id: 'fr-dpe-ok',
      country: 'FR',
      label: 'DPE rating from A to D',
      status: 'mentioned',
      re: /(dpe\s*[:\-]?\s*[a-d]\b|classe\s+[eé]nergie\s*[:\-]?\s*[a-d]\b)/i
    },
    // UK
    {
      id: 'gb-leasehold',
      country: 'GB',
      label: 'How long is left on the lease and what are the annual charges?',
      ru: 'Сколько лет осталось до конца аренды земли и каковы ежегодные расходы?',
      status: 'warning',
      re: /(\bleasehold\b|short\s+lease|ground\s+rent|service\s+charge)/i
    },
    {
      id: 'gb-freehold',
      country: 'GB',
      label: 'Freehold / Share of Freehold',
      status: 'mentioned',
      re: /(\bfreehold\b|share\s+of\s+freehold)/i
    },
    // Slovenia
    {
      id: 'si-zk',
      country: 'SI',
      label: 'Zemljiska knjiga / Uporabno dovoljenje',
      status: 'mentioned',
      re: /(zemljišk[aeo]\s+knjig[aeo]|zemljisk[aeo]\s+knjig[aeo]|vpisano\s+v\s+zk|\bzk\s+urejeno\b|(?<!brez\s)uporabno\s+dovoljenje)/i
    },
    {
      id: 'si-offplan',
      country: 'SI',
      label: 'Can I see the land register entry and the occupancy permit?',
      ru: 'Можно посмотреть запись в земельной книге и разрешение на проживание?',
      status: 'warning',
      re: /(brez\s+uporabnega\s+dovoljenja|v\s+gradnji|neurejena\s+zk)/i
    },
    // Serbia
    {
      id: 'rs-neuknjizeno',
      country: 'RS',
      label: 'Which rights and floor area appear in the RGZ extract?',
      ru: 'Какие права и площадь указаны в выписке RGZ?',
      status: 'warning',
      re: /(neuknjižen[oa]?|neuknjizen[oa]?|неукњижен[оа]?|u\s+izgradnji|у\s+изградњи|predato\s+za\s+legalizaciju|ozakonjenje|озакоњење)/i
    },
    {
      id: 'rs-uknjizeno',
      country: 'RS',
      label: 'Uknjizeno (RGZ Registered)',
      status: 'mentioned',
      re: /(?<!ne)(uknjižen[oa]?|uknjizen[oa]?)|(?<!не)(укњижен[оа]?)|\brgz\b/i
    },
    // North Macedonia
    {
      id: 'mk-no-imoten',
      country: 'MK',
      label: 'Can I see the current property sheet from the cadastre?',
      ru: 'Можно посмотреть свежую выписку из кадастра?',
      status: 'warning',
      re: /(без\s+имотен\s+лист|bez\s+imoten\s+list|во\s+градба|vo\s+gradba)/i
    },
    {
      id: 'mk-imoten-list',
      country: 'MK',
      label: 'Imoten list (AKN Cadastre Deed)',
      status: 'mentioned',
      re: /(?<!без\s)(?<!bez\s)(имотен\s+лист|imoten\s+list|чист\s+имотен\s+лист)/i
    },
    // Croatia / Romania / DACH / NL / UAE / US
    {
      id: 'hr-vlasnicki',
      country: 'HR',
      label: 'Vlasnički list / Uporabna dozvola',
      status: 'mentioned',
      re: /(vlasni[čc]ki\s+list|uporabna\s+dozvola|uredno\s+vlasni[šs]tvo)/i
    },
    {
      id: 'ro-intabulat',
      country: 'RO',
      label: 'Intabulat / Extras Carte Funciară',
      status: 'mentioned',
      re: /(intabulat|carte\s+funciar[ăa]|cadastru\s+[șs]i\s+intabulare)/i
    },
    {
      id: 'de-erbbaurecht',
      country: 'DE',
      label: 'How long is left on the ground lease and when is the rent reviewed?',
      ru: 'На какой срок арендована земля и когда пересмотрят плату?',
      status: 'warning',
      re: /(\berbbaurecht\b|\berbpacht\b)/i
    },
    {
      id: 'nl-erfpacht',
      country: 'NL',
      label: 'Is the ground rent prepaid? If so, until when?',
      ru: 'Оплачена ли аренда земли вперёд и на какой срок?',
      status: 'warning',
      re: /(\berfpacht\b)/i
    },
    {
      id: 'ae-offplan',
      country: 'AE',
      label: 'Where is the project registered and what is the agreed handover date?',
      ru: 'Где зарегистрирован проект и какой срок сдачи указан в договоре?',
      status: 'warning',
      re: /(off[\s-]?plan|\boqood\b|handover\s+202[6-9])/i
    },
    {
      id: 'us-hoa-special',
      country: 'US',
      label: 'What extra assessments or approvals are pending?',
      ru: 'Какие дополнительные взносы или согласования предстоят?',
      status: 'warning',
      re: /(special\s+assessment|\bco-?op\b|land\s+lease)/i
    }
  ];

  function detectPortal(urlStr) {
    try {
      const url = new URL(urlStr);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
      const host = url.hostname.toLowerCase().replace(/^www\./, '');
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
    const code = String(currency || '').toUpperCase();
    const rate = FX_RATES[code];
    if (!rate) return null;
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return Math.round(amount / rate);
  }

  function convertSqftToSqm(sqft) {
    if (!Number.isFinite(sqft) || sqft <= 0) return null;
    return Math.round(sqft * SQFT_TO_SQM);
  }

  function parseNumericToken(raw) {
    if (raw === null || raw === undefined) return null;
    let cleaned = String(raw).replace(/\u00a0/g, ' ').trim();
    cleaned = cleaned.replace(/[^\d.,\s]/g, '').trim();
    if (!cleaned) return null;

    cleaned = cleaned.replace(/\s+/g, '');

    const dotCount = (cleaned.match(/\./g) || []).length;
    const commaCount = (cleaned.match(/,/g) || []).length;

    if (dotCount > 0 && commaCount > 0) {
      const lastDot = cleaned.lastIndexOf('.');
      const lastComma = cleaned.lastIndexOf(',');
      if (lastComma > lastDot) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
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
    const perAreaNeg = '(?!\\d|[.,]\\d)(?!\\s*(?:\\/|per)?\\s*(?:m2|m²|sq\\.?\\s*m|sq\\.?\\s*ft|sqft|ft²|кв\\.?\\s*м|τ\\.?μ\\.?))';
    const patterns = [
      { currency: 'EUR', re: new RegExp(`(?:€|EUR)\\s*${numPattern}${perAreaNeg}`, 'gi') },
      { currency: 'EUR', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:€|EUR|евро|ευρώ|evr)${perAreaNeg}`, 'gi') },
      { currency: 'GBP', re: new RegExp(`(?:£|GBP)\\s*${numPattern}${perAreaNeg}`, 'gi') },
      { currency: 'GBP', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:£|GBP)${perAreaNeg}`, 'gi') },
      { currency: 'USD', re: new RegExp(`(?:US\\$|USD|\\$)\\s*${numPattern}${perAreaNeg}`, 'gi') },
      { currency: 'USD', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:USD|US\\$)${perAreaNeg}`, 'gi') },
      { currency: 'CHF', re: new RegExp(`(?:CHF|Fr\\.?)\\s*${numPattern}${perAreaNeg}`, 'gi') },
      { currency: 'CHF', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*CHF${perAreaNeg}`, 'gi') },
      { currency: 'AED', re: new RegExp(`(?:AED|د\\.إ)\\s*${numPattern}${perAreaNeg}`, 'gi') },
      { currency: 'AED', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:AED|د\\.إ)${perAreaNeg}`, 'gi') },
      { currency: 'PLN', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:zł|zl|PLN)${perAreaNeg}`, 'gi') },
      { currency: 'RON', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:RON|lei)${perAreaNeg}`, 'gi') },
      { currency: 'BGN', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:лв\\.?|BGN|лева)${perAreaNeg}`, 'gi') },
      { currency: 'RSD', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:RSD|дин\\.?|din\\.?|dinara|динара)${perAreaNeg}`, 'gi') },
      { currency: 'MKD', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:MKD|ден\\.?|den\\.?|денари)${perAreaNeg}`, 'gi') },
      { currency: 'CZK', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:Kč|Kc|CZK)${perAreaNeg}`, 'gi') },
      { currency: 'DKK', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:DKK|kr\\.)${perAreaNeg}`, 'gi') },
      { currency: 'HUF', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:Ft|HUF)${perAreaNeg}`, 'gi') },
      { currency: 'NOK', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:NOK)${perAreaNeg}`, 'gi') },
      { currency: 'SEK', re: new RegExp(`(?<![A-Za-z0-9])${numPattern}\\s*(?:SEK|kr)${perAreaNeg}`, 'gi') }
    ];

    for (const { currency, re } of patterns) {
      let match;
      while ((match = re.exec(text)) !== null) {
        const value = parseNumericToken(match[1]);
        if (!value) continue;
        const eur = convertToEur(value, currency);
        if (eur && eur >= 12000 && eur <= 50000000) {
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
    const sqmRe = /(?<![\d.,])(\d{2,4}(?:[.,]\d{1,2})?)\s*(?:m²|m2|sq\.?\s*m|sqm|кв\.?\s*м\.?|τ\.?\s*μ\.?|τμ)/gi;
    let match;
    while ((match = sqmRe.exec(text)) !== null) {
      const immediateBefore = text.slice(Math.max(0, match.index - 2), match.index);
      if (/\//.test(immediateBefore)) continue;
      const val = parseNumericToken(match[1]);
      if (val && val >= 14 && val <= 2500) {
        candidates.push({ areaSqm: val, unit: 'sqm', index: match.index });
      }
    }

    const sqftRe = /(?<![\d.,])(\d{3,5}(?:[,\s]\d{3})*(?:\.\d{1,2})?)\s*(?:sq\.?\s*ft\.?|sqft|ft²|ft2|square\s+feet)/gi;
    while ((match = sqftRe.exec(text)) !== null) {
      const immediateBefore = text.slice(Math.max(0, match.index - 2), match.index);
      if (/\//.test(immediateBefore)) continue;
      const val = parseNumericToken(match[1]);
      const sqm = convertSqftToSqm(val);
      if (sqm && sqm >= 14 && sqm <= 2500) {
        candidates.push({ areaSqm: sqm, rawSqft: Math.round(val), unit: 'sqft', index: match.index });
      }
    }

    candidates.sort((a, b) => a.index - b.index);
    return candidates;
  }

  function normalizeImageUrl(url) {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
      if (/\.(svg|ico)(\?|$)/i.test(trimmed)) return null;
      if (/(logo|icon|avatar|sprite|pixel|tracking|badge)/i.test(trimmed)) return null;
      return trimmed;
    }
    return null;
  }

  function flattenJsonLdNodes(parsed) {
    const nodes = [];
    const queue = Array.isArray(parsed) ? [...parsed] : [parsed];
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item || typeof item !== 'object') continue;
      nodes.push(item);
      if (Array.isArray(item['@graph'])) {
        for (const g of item['@graph']) queue.push(g);
      }
      if (item.mainEntity && typeof item.mainEntity === 'object') {
        queue.push(item.mainEntity);
      }
    }
    return nodes;
  }

  function extractStructuredData(doc) {
    const result = {
      price: null,
      currency: null,
      areaSqm: null,
      locationText: '',
      descriptionText: '',
      photoUrls: []
    };
    if (!doc) return result;

    const seenPhotos = new Set();
    const pushPhoto = (raw) => {
      if (!raw) return;
      if (Array.isArray(raw)) {
        for (const item of raw) pushPhoto(item);
        return;
      }
      const candidate = typeof raw === 'string' ? raw : (raw.url || raw.contentUrl || null);
      const norm = normalizeImageUrl(candidate);
      if (norm && !seenPhotos.has(norm) && seenPhotos.size < 24) {
        seenPhotos.add(norm);
        result.photoUrls.push(norm);
      }
    };

    // 1. JSON-LD (RealEstateListing, Offer, Apartment, SingleFamilyResidence, Residence, Product)
    try {
      const scripts = doc.querySelectorAll('script[type="application/ld+json"]');
      for (const script of scripts) {
        const raw = (script.textContent || '').trim();
        if (!raw || raw.length > 200000) continue;
        let data;
        try {
          data = JSON.parse(raw);
        } catch (_) {
          continue;
        }
        const nodes = flattenJsonLdNodes(data);
        for (const node of nodes) {
          const types = [].concat(node['@type'] || []).map((t) => String(t).toLowerCase());
          const isListing = types.some((t) =>
            t.includes('realestatelisting') ||
            t.includes('apartment') ||
            t.includes('residence') ||
            t.includes('house') ||
            t.includes('offer') ||
            t.includes('product') ||
            t.includes('accommodation')
          );
          if (!isListing && !node.offers && !node.floorSize) continue;

          const offers = Array.isArray(node.offers) ? node.offers : [node.offers || node];
          if (offers.length > 1 || (result.price && offers[0]?.price !== undefined &&
            (parseNumericToken(offers[0].price) !== result.price || String(offers[0].priceCurrency || node.priceCurrency || '').toUpperCase() !== result.currency))) {
            result.multiple = true;
          }
          const offer = offers[0];
          if (!result.price && offer && offer.price !== undefined) {
            const p = parseNumericToken(offer.price);
            if (p) {
              result.price = p;
              result.currency = String(offer.priceCurrency || node.priceCurrency || '').toUpperCase();
            }
          }

          if (node.floorSize) {
            const fsVal = typeof node.floorSize === 'object' ? node.floorSize.value : node.floorSize;
            const fsUnit = typeof node.floorSize === 'object'
              ? String(node.floorSize.unitCode || node.floorSize.unitText || 'MTK').toUpperCase()
              : 'MTK';
            const parsedVal = parseNumericToken(fsVal);
            if (parsedVal) {
              const sqm = /(FTK|SQFT|SQ\.?\s*FT|FT2|FT²)/.test(fsUnit)
                ? convertSqftToSqm(parsedVal)
                : /^(?:MTK|SQM|M²|M2|SQ\.?\s*M)$/.test(fsUnit) ? parsedVal : null;
              if (sqm && sqm >= 14 && sqm <= 2500) {
                if (result.areaSqm && result.areaSqm !== sqm) result.multiple = true;
                result.areaSqm = sqm;
              }
            }
          }

          if (!result.descriptionText && typeof node.description === 'string' && node.description.trim().length > 20) {
            result.descriptionText = node.description.replace(/\s+/g, ' ').trim();
          }

          if (node.address && typeof node.address === 'object') {
            const addrParts = [
              node.address.streetAddress,
              node.address.addressLocality,
              node.address.addressRegion,
              node.address.addressCountry
            ].filter(Boolean);
            if (addrParts.length > 0) {
              result.locationText += ' ' + (node.address.addressLocality || addrParts.join(', '));
            }
          }

          pushPhoto(node.image);
          pushPhoto(node.photo);
        }
      }
    } catch (_) {
      // Ignore JSON-LD extraction errors
    }

    // 2. OpenGraph & meta tags fallback
    const readMeta = (selector) => {
      try {
        const el = doc.querySelector(selector);
        return el ? (el.getAttribute('content') || '').trim() : '';
      } catch (_) {
        return '';
      }
    };

    const ogPrice = readMeta('meta[property="product:price:amount"], meta[property="og:price:amount"]');
    const ogCurrency = readMeta('meta[property="product:price:currency"], meta[property="og:price:currency"]');
    if (!result.price && ogPrice) {
      const p = parseNumericToken(ogPrice);
      if (p) {
        result.price = p;
        result.currency = (ogCurrency || '').toUpperCase();
      }
    }

    const ogDesc = readMeta('meta[property="og:description"], meta[name="description"]');
    if (!result.descriptionText && ogDesc) {
      result.descriptionText = ogDesc;
    }

    const ogImg = readMeta('meta[property="og:image"], meta[name="twitter:image"]');
    if (ogImg) pushPhoto(ogImg);

    return result;
  }

  function extractPhotoUrls(doc, structuredPhotos) {
    const urls = [];
    const seen = new Set();
    const add = (u) => {
      const norm = normalizeImageUrl(u);
      if (norm && !seen.has(norm) && urls.length < 24) {
        seen.add(norm);
        urls.push(norm);
      }
    };

    if (Array.isArray(structuredPhotos)) {
      for (const u of structuredPhotos) add(u);
    }

    if (doc) {
      try {
        const imgs = doc.querySelectorAll('img[src], img[data-src]');
        for (let i = 0; i < Math.min(imgs.length, 40); i += 1) {
          const img = imgs[i];
          const w = Number(img.naturalWidth || img.width || 0);
          const h = Number(img.naturalHeight || img.height || 0);
          if ((w > 0 && w < 120) || (h > 0 && h < 90)) continue;
          add(img.getAttribute('data-src') || img.getAttribute('src'));
        }
      } catch (_) {
        // Ignore DOM image errors
      }
    }
    return urls;
  }

  function extractDescriptionText(doc, structuredDesc) {
    const parts = [];
    if (structuredDesc) parts.push(structuredDesc);
    if (doc) {
      const descSelectors = [
        '[data-testid*="description" i]',
        '[class*="description" i]',
        '[id*="description" i]',
        'article p',
        'main p'
      ];
      for (const sel of descSelectors) {
        try {
          const nodes = doc.querySelectorAll(sel);
          for (let i = 0; i < Math.min(nodes.length, 8); i += 1) {
            const t = (nodes[i].textContent || '').replace(/\s+/g, ' ').trim();
            if (t.length >= 20 && !parts.includes(t)) {
              parts.push(t);
            }
          }
        } catch (_) {
          // Ignore selector errors
        }
      }
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
  }

  function detectCorridor(text, urlStr, portal) {
    let path = '';
    try { path = decodeURIComponent(new URL(urlStr).pathname); } catch { /* No usable path. */ }
    const combined = `${path} ${text || ''}`.replace(/[-_+]/g, ' ');
    const matches = CORRIDOR_PATTERNS.filter((item) =>
      (!portal || item.country === portal.countryCode) && item.re.test(combined));
    if (matches.length !== 1) return { corridorId: null, countryCode: portal?.countryCode || null, city: null };
    const [item] = matches;
    return { corridorId: item.id, countryCode: item.country, city: item.label };
  }

  function detectLegalCues(text, countryCode) {
    const cues = LEGAL_RULES.filter((rule) =>
      (!rule.country || rule.country === countryCode) && rule.re.test(text)
    ).map(({ id, label, status, ru }) => ({ id, label, status, ru }));
    // A phrase in an advert cannot establish clean title or registration.
    const building = /(?:off[- ]plan|under construction|в строеж|груб строеж|v gradnji|акт 14|на зелено)/iu.test(text);
    return { cues, titleStage: building ? 'offplan_or_act14' : 'unverified_stage' };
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
      '[class*="surface" i]',
      '[class*="location" i]',
      '[class*="address" i]',
      '[class*="detail" i]',
      '[class*="spec" i]',
      '[class*="param" i]',
      '[class*="feature" i]'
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
      ? doc.body.innerText.replace(/\s+/g, ' ').slice(0, 14000)
      : (doc.body && doc.body.textContent ? doc.body.textContent.replace(/\s+/g, ' ').slice(0, 14000) : '');
    return { headline, fullText: `${headline} | ${bodyText}` };
  }

  function parseListing(doc, urlStr) {
    const portal = detectPortal(urlStr || '');
    const structured = extractStructuredData(doc);
    const { headline, fullText } = collectPriorityText(doc);
    const combinedText = `${structured.locationText} ${structured.descriptionText} ${fullText}`.trim();

    const primary = `${structured.locationText} ${headline}`;
    const rental = /(?:^|[\s/|])(?:rent(?:al|ing|als)?|to let|наем|под наем|издавање|izdavanje|oddaja|наеми|ενοικίαση|alquiler|location meublée|аренда)(?:$|[\s/|,.])/iu.test(primary);
    const prices = extractPriceCandidates(headline);
    const areas = extractAreaCandidates(headline);
    const currency = structured.currency;
    const eur = structured.price && currency ? convertToEur(structured.price, currency) : null;
    if (eur && eur >= 12000 && eur <= 50000000) {
      prices.push({ rawAmount: Math.round(structured.price), currency, askingEur: eur });
    }
    if (structured.areaSqm) areas.push({ areaSqm: structured.areaSqm });
    const strict = (list, key) => {
      if (rental || structured.multiple || new Set(list.map(key)).size !== 1) return null;
      return list[0];
    };
    const bestPrice = strict(prices.length ? prices : extractPriceCandidates(combinedText),
      (p) => `${p.rawAmount} ${p.currency}`);
    const bestArea = strict(areas.length ? areas : extractAreaCandidates(combinedText), (a) => a.areaSqm);
    const location = detectCorridor(primary, urlStr, portal);
    const legal = detectLegalCues(combinedText, location.countryCode);
    const photoUrls = extractPhotoUrls(doc, structured.photoUrls);
    const descriptionText = extractDescriptionText(doc, structured.descriptionText);

    return {
      url: urlStr || '',
      portalDomain: portal ? portal.domain : null,
      countryCode: location.countryCode,
      corridorId: location.corridorId,
      city: location.city,
      askingEur: bestPrice ? bestPrice.askingEur : null,
      rawPriceAmount: bestPrice ? bestPrice.rawAmount : null,
      rawCurrency: bestPrice?.currency || null,
      rental,
      areaSqm: bestArea ? bestArea.areaSqm : null,
      titleStage: legal.titleStage,
      legalCues: legal.cues,
      photoUrls,
      descriptionText,
      snippet: headline.slice(0, 280)
    };
  }

  const api = {
    FX_RATES,
    SQFT_TO_SQM,
    PORTALS,
    CORRIDOR_PATTERNS,
    detectPortal,
    convertToEur,
    convertSqftToSqm,
    parseNumericToken,
    extractPriceCandidates,
    extractAreaCandidates,
    extractStructuredData,
    extractPhotoUrls,
    extractDescriptionText,
    detectCorridor,
    detectLegalCues,
    parseListing
  };

  root.BalkanRealtyParser = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
