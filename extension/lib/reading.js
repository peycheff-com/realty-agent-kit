// Runs in Chrome's isolated world. The same compact sheet is used on the
// listing and in the extension popup.
(() => {
  const language = navigator.language.startsWith('ru') ? 'ru' : 'en';
  const ru = language === 'ru';
  const t = (en, russian) => ru ? russian : en;
  const per = t('/m²', '/м²');
  const numeral = (value) => value.toLocaleString(ru ? 'ru-RU' : 'en-US');
  const money = (value, currency = 'EUR') => value.toLocaleString(ru ? 'ru-RU' : 'en-IE',
    { style: 'currency', currency, maximumFractionDigits: 0 });
  const countrySet = new Set(['BG', 'GR', 'SI', 'RS', 'MK']);
  const closeText = t('Close', 'Закрыть');

  // Detect local price-drop or multi-agency duplicate spread cues on the page
  // without sending any page text over the network.
  function detectLocalSpread(askingEur) {
    if (!Number.isFinite(askingEur) || askingEur < 15000) return null;
    const struck = [...document.querySelectorAll('del, s, [class*="old-price"], [class*="previous-price"], [class*="price-drop"]')]
      .map((n) => (n.textContent || '').replace(/[^\d]/g, ''))
      .map((s) => Number(s))
      .find((n) => Number.isFinite(n) && n > askingEur && n <= askingEur * 1.6);
    if (!struck) return null;
    const spreadEur = Math.round(struck - askingEur);
    return spreadEur >= 1000 ? { spreadEur, kind: 'listed_drop' } : null;
  }

  // Never send page text, images, search parameters or account details
  // across the extension boundary.
  function read() {
    const data = globalThis.BalkanRealtyParser.parseListing(document, location.href);
    const { city, corridorId, areaSqm, countryCode, askingEur, rawPriceAmount, rawCurrency, rental, legalCues } = data;
    const heading = document.querySelector('h1')?.textContent || document.title;
    const zone = globalThis.RealtyAreas?.suggest(countryCode,heading);
    const duplicateSpread = detectLocalSpread(askingEur);
    return { city, corridorId, areaSqm, countryCode, askingEur, rawPriceAmount, rawCurrency, rental, zone, duplicateSpread,
      cues: legalCues.filter((c) => c.status === 'warning').map((c) => ru ? c.ru : c.label).slice(0, 3) };
  }

  function el(type, value, style) {
    const node = document.createElement(type);
    if (value) node.textContent = value;
    if (style) node.className = style;
    return node;
  }

  function button(label, fn, style) {
    const target = el('button', label, style);
    target.type = 'button';
    target.addEventListener('click', event => {
      if (event.isTrusted && !target.disabled) fn(target);
    });
    return target;
  }

  function mark() {
    const ns = 'http://www.w3.org/2000/svg';
    const logo = document.createElementNS(ns, 'svg');
    logo.setAttribute('viewBox', '0 0 24 24');
    logo.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', 'M2 19V7l10-5 10 5v10l-10 5V12l10-5M2 7l10 5M7 20V9.5');
    logo.append(line);
    return logo;
  }

  const style = `
    :host, .realty { all: initial; display:block; font: 15px/1.42 system-ui,sans-serif; text-align:left;
      color:#fbf9f4; color-scheme:dark; font-variant-numeric:tabular-nums }
    .realty * { box-sizing:border-box; margin:0; padding:0; font:inherit; color:inherit }
    .realty svg { stroke:#efd6a8; fill:none; stroke-width:1.55; stroke-linejoin:round;
      stroke-linecap:round; width:24px; height:24px; flex:none }
    .realty button { border:0; background:none; cursor:pointer; padding:0 12px; min-height:44px;
      display:flex; gap:9px; align-items:center; justify-content:center; border-radius:28px; font-weight:550 }
    .realty input[readonly] { width:100%; min-height:44px; margin-top:8px; background:#09090b; color:#fbf9f4; border:1px solid #939395; padding:6px; border-radius:12px }
    @media (hover: hover) { .realty button:hover { background:#ffffff19 } }
    .realty button:disabled { opacity:.78; cursor:progress }
    .realty button:focus-visible { outline:3px solid #86caff; outline-offset:2px }
    .realty .chip, .realty section { background:#121214; color:#fbf9f4; border:1px solid #545250;
      box-shadow:0 6px 28px #0004,0 1px 5px #0003; overflow-wrap:anywhere; max-width:calc(100vw - 28px) }
    .realty .chip { display:flex; border-radius:28px; justify-content:space-between; align-items:center }
    .realty .chip button:first-child { padding-left:15px; min-height:46px }
    .realty .close { font-size:24px; width:44px; font-weight:350; color:#d5d4ce }
    .realty section { width:342px; padding:9px 20px 20px; border-radius:24px; max-height:calc(100dvh - 28px); overflow:auto }
    .realty section.popup { border:0; max-height:560px; max-width:none; border-radius:0; box-shadow:none }
    .realty header { min-height:44px; display:flex; align-items:center; gap:9px; font-weight:570; margin-bottom:13px }
    .realty header .close { margin:0 -10px 0 auto }
    .realty h1, .realty h2 { font-size:32px; font-weight:535; line-height:1.11; letter-spacing:-.043em; margin:6px 0 }
    .realty h2 { color:#efd6a8 }
    .realty p { color:#c6c5c3; margin:6px 0; font-size:14px }
    .realty b { display:block; font-weight:570; margin-top:12px }
    .realty .primary { width:100%; background:#efd6a8; color:#231a0c; margin-top:16px; min-height:48px }
    @media (hover: hover) { .realty .primary:hover { background:#ffeac4 } }
    .realty .edit { width:100%; margin-top:4px; color:#efd6a8 }
    .realty .alert { margin-top:10px; padding:10px 12px; border-radius:14px; background:#2a2013; border:1px solid #6b5230; color:#f7e2bc; font-size:13px }
    .realty .tools { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:12px }
    .realty .tool { width:100%; background:#1d1d21; border:1px solid #3c3b3a; color:#fbf9f4; font-size:13px; border-radius:14px; padding:0 10px }
    @media (hover: hover) { .realty .tool:hover { background:#29292f } }
    .realty .evidence { border-top:1px solid #494949; margin-top:15px; padding-top:11px }
    .realty .hint { margin-top:15px; color:#b6b5b3; font-size:13px }
  `;

  function mount(root) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(style);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    const main = el('div', null, 'realty');
    main.lang = language;
    root.append(main);
    return main;
  }

  function showFacts(main, data, close) {
    const sheet = el('section', null, close ? '' : 'popup');
    const header = el('header', 'Peycheff Realty');
    header.prepend(mark());
    const quit = button('×', close || (() => window.close()), 'close');
    quit.setAttribute('aria-label', closeText);
    header.append(quit);
    sheet.append(header);
    sheet.setAttribute('aria-label', 'Peycheff Realty');
    const { city, countryCode, corridorId, askingEur, areaSqm, rawCurrency, rawPriceAmount, cues } = data;
    const relevant = countrySet.has(countryCode);
    const area = areaSqm ? numeral(areaSqm) + t(' m²', ' м²') : '';
    const price = rawPriceAmount ? money(rawPriceAmount, rawCurrency) : '';
    const headline = [city || countryCode, area].filter(Boolean).join(', ');
    const complete = price && area;
    if (data.rental) {
      sheet.append(el('h1', t('For rent', 'Аренда')), el('p', t('I compare apartments for sale.', 'Я сравниваю квартиры на продажу.')));
    } else {
      const rate = complete ? money(Math.round(rawPriceAmount / areaSqm), rawCurrency) + per : '';
      const missing = t('Check the listing', 'Сверьте с объявлением');
      sheet.append(el('p', headline), el('h1', price || missing), el('p', rate));
      if (price && rawCurrency !== 'EUR') {
        sheet.append(el('p', t('Approx. ', 'Примерно ') + money(askingEur) + t(' at an illustrative rate.', ' по примерному курсу.')));
      }
      if (!complete) sheet.append(el('p', t('I couldn’t isolate one price and one floor area.', 'Не удалось однозначно определить цену и площадь.')));
      if (cues.length) {
        sheet.append(el('b', t('Check with the seller', 'Уточните у продавца')));
        for (const cue of cues) sheet.append(el('p', cue));
      }
      if (data.duplicateSpread?.spreadEur) {
        sheet.append(el('div',
          t('Spread alert: ', 'Разница цены: ') + money(data.duplicateSpread.spreadEur) +
          t(' listed gap on this property.', ' на этой странице.'), 'alert'));
      }
      if (relevant) actions(sheet, { corridorId, askingEur: rawCurrency === 'EUR' ? askingEur : null, areaSqm });
      else if (['GB','FR','IT'].includes(countryCode)) districtLink(sheet,data);
      else sheet.append(el('p', t('Local reading only. I have no price comparison here.',
        'Данные остались в браузере. Для этого места у меня нет цен для сравнения.'), 'hint'));
      quickLinks(sheet, data);
    }
    main.replaceChildren(sheet);
    if (close) quit.focus({ preventScroll: true });
  }

  function quickLinks(sheet, data) {
    const bar = el('div', null, 'tools');
    const payload = {
      lang: language,
      countryCode: data.countryCode,
      corridorId: data.corridorId,
      city: data.city,
      askingEur: data.rawCurrency === 'EUR' ? data.askingEur : undefined,
      areaSqm: data.areaSqm,
    };
    const open = async (action) => {
      try { await chrome.runtime.sendMessage({ action, ...payload }); }
      catch { /* popup or disconnected worker */ }
    };
    bar.append(
      button(t('Building Ledger', 'История дома'), () => open('building'), 'tool'),
      button(t('Ask Ari (Back-Channel)', 'Спросить Ари'), () => open('principal'), 'tool'),
    );
    sheet.append(bar);
  }

  function districtLink(sheet,{countryCode,zone}) {
    const explanation = {
      FR:t('Recorded sales per m² of built area. Check how this listing measures it.', 'Сделки за м² застроенной площади. Проверьте, как посчитан метраж.'),
      GB:t('Resale prices for whole properties in England and Wales.', 'Цены перепродаж в Англии и Уэльсе за объект целиком.'),
      IT:t('Milan OMI quotations use gross area. No individual sale prices.', 'Ориентиры OMI для Милана по общей площади. Цен отдельных сделок нет.'),
    }[countryCode];
    const label=zone ? t('Check ','Проверить ')+zone.name : t('Choose a district','Выбрать район');
    const status=el('p',t('The price and address stay in this tab.', 'Цена и адрес останутся в этой вкладке.'),'hint');
    status.setAttribute('role','status');
    sheet.append(el('p',explanation),status,button(label,async target=>{
      if (target.hasAttribute('aria-busy')) return;
      target.setAttribute('aria-busy','true');
      try{
        const result=await chrome.runtime.sendMessage({action:'district',lang:language,countryCode,code:zone?.code});
        if(!result?.opened)throw new Error('district');
      }catch{status.textContent=t('Could not open the report.', 'Не удалось открыть район.');}
      finally{target.removeAttribute('aria-busy');}
    },'primary'));
  }

  function actions(sheet, facts) {
    const { corridorId, askingEur, areaSqm } = facts;
    const ready = corridorId && askingEur >= 15000 && askingEur <= 12000000 && areaSqm >= 14 && areaSqm <= 900;
    const output = el('div');
    output.setAttribute('role', 'status');
    const send = async (action) => {
      try { return await chrome.runtime.sendMessage({ action, lang: language, ...facts }); }
      catch { return null; }
    };
    const offline = t('I couldn’t connect. Check the listing again.', 'Сервис недоступен. Проверьте объявление ещё раз.');
    const review = button(t('Review on Realty', 'Проверить на Realty'), async () => {
      if (!(await send('review'))?.opened) output.textContent = offline;
    }, ready ? 'edit' : 'primary');
    sheet.append(output);
    if (ready) {
      const notice = el('p', t('Only the city, price and area go to Realty.', 'На Realty попадут только город, цена и площадь.'), 'hint');
      const trigger = button(t('Compare price', 'Сравнить цену'), async (target) => {
        target.disabled = true;
        target.textContent = t('Comparing', 'Сравниваю');
        const result = await send('compare');
        if (!result) {
          output.textContent = offline;
          target.disabled = false;
          target.textContent = t('Try again', 'Повторить');
          return;
        }
        notice.remove();
        target.remove();
        output.className = 'evidence';
        const pct = numeral(Math.abs(result.delta)) + '%';
        const difference = result.delta === 0 ? t('At the reference price', 'На уровне ориентира') :
          (result.delta > 0 ? t(pct + ' above', 'На ' + pct + ' выше') : t(pct + ' below', 'На ' + pct + ' ниже'));
        output.replaceChildren(el('h2', difference), el('p', result.method[language] + ', ' + money(result.rate) + per),
          el('p', result.publisher), el('b', t('Est. total ', 'С расходами примерно ') + money(result.allInEur)));
        if (result.duplicateSpread?.spreadEur) {
          output.append(el('div',
            t('Cross-portal duplicate spread: ', 'Разброс на порталах: ') +
            money(result.duplicateSpread.spreadEur) +
            t(' across ' + result.duplicateSpread.portalCount + ' portals.', ' на ' + result.duplicateSpread.portalCount + ' порталах.'),
            'alert'));
        }
        const copyControl = (label, copiedLabel, value) => button(label, async (control) => {
          try {
            await navigator.clipboard.writeText(value);
            control.textContent = copiedLabel;
          } catch {
            const fallback = el('input');
            fallback.readOnly = true;
            fallback.value = value;
            fallback.setAttribute('aria-label', t('Copy this link', 'Скопируйте ссылку'));
            control.replaceWith(fallback);
            fallback.focus();
            fallback.select();
          }
        }, 'edit');
        if (/^https:\/\/realty\.peycheff\.com\/x\/a[a-z0-9]{8,11}$/.test(result.shareUrl)) {
          review.after(copyControl(
            t('Copy public card link', 'Скопировать ссылку на карточку'),
            t('Link copied', 'Ссылка скопирована'),
            result.shareUrl,
          ));
        }
        if (/^https:\/\/realty\.peycheff\.com\/(?:en|ru)\/replay\/a[a-z0-9]{8,11}\/$/.test(result.replayUrl)) {
          review.after(copyControl(
            t('Copy Negotiation Replay', 'Скопировать карту торга'),
            t('Replay copied', 'Карта торга скопирована'),
            result.replayUrl,
          ));
        }
        review.className = 'primary';
        review.textContent = t('Check costs on Realty', 'Уточнить расходы на Realty');
        review.focus({ preventScroll: true });
      }, 'primary');
      sheet.append(notice, trigger);
    }
    sheet.append(review);
  }

  function badge(main, data, expand, remove) {
    const chip = el('div', null, 'chip');
    const rate = money(Math.round(data.rawPriceAmount / data.areaSqm), data.rawCurrency);
    const inspect = button(rate + per, expand);
    inspect.setAttribute('aria-label', 'Peycheff Realty, ' + inspect.textContent);
    inspect.prepend(mark());
    const hide = button('×', remove, 'close');
    hide.setAttribute('aria-label', t('Hide on this page', 'Скрыть на этой странице'));
    chip.append(inspect, hide);
    main.replaceChildren(chip);
    return inspect;
  }

  globalThis.RealtyReading = { read, mount, showFacts, badge };
})();
