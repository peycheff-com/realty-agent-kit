import { buildingLedgerUrl, priceCardUrl, principalDeepLink, replayCardUrl } from './public-card.js';
import { buildMintBriefCallbackData, DEFAULT_API_BASE } from './intake.js';

export const escapeHtml = value=>String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function formatEur(amount,lang='en') {
  if (!Number.isFinite(amount)) return '';
  return amount.toLocaleString(lang === 'ru' ? 'ru-RU' : 'en-IE',{style:'currency',currency:'EUR',maximumFractionDigits:0});
}
export function formatStartHtml(lang) {
  return lang === 'ru' ?
    'Пришлите ссылку с любого из 52 европейских порталов или напишите запрос обычными словами — например, Любляна 60 м² 330 000 евро.\nИщете закрытую сделку? Просто напишите «куплю София 80 м² до 220 тыс.» — контакты и бюджет остаются только у вас.' :
    'Send a listing link from 52 European portals, or write in plain English — e.g. Ljubljana 60 m² €330,000.\nLooking off-market? Just say "buy Sofia 80 m² up to €220k" — your contacts and ceiling stay private.';
}
export function formatXrayHtml(data,lang='en') {
  const x = data?.xray || data;
  const ru = lang === 'ru';
  if (!x?.complete) {
    const names = ru ? { askingEur:'цену в евро',areaSqm:'площадь',corridorId:'город' } :
      { askingEur:'price in euros',areaSqm:'floor area',corridorId:'location' };
    const missing = (data?.partial?.missing || x?.missing || []).map(k=>names[k]).filter(Boolean);
    return missing.length ? (ru ? 'Проверьте ' : 'Check the ') + missing.join(', ') + '.\n' +
      (ru ? 'Пришлите город, площадь и цену одним сообщением.' : 'Send the location, area and price together.') : formatStartHtml(lang);
  }
  const { corridor, input, reference:r, metrics:m, closing:c } = x;
  const card = priceCardUrl(input,lang);
  const euros = n=>formatEur(n,lang);
  const delta = m.deltaPct.toLocaleString(lang,{signDisplay:'exceptZero'});
  const unit = ru ? 'м²' : 'm²';
  return [
    `<b>${escapeHtml(corridor.name[lang])}, ${input.areaSqm.toLocaleString(lang)} ${unit}</b> · ${euros(input.askingEur)} (${delta}%)`,
    `${escapeHtml(r.method[lang])} ${euros(r.value)}/${unit} · <a href="${escapeHtml(r.url)}">${escapeHtml(r.publisher)}</a>`,
    `${ru ? 'С расходами' : 'All-in cash'} <b>${euros(c.allInEur)}</b>${card ? ` · <a href="${card}">${ru ? 'Карточка' : 'Price card'}</a>` : ''}`,
  ].join('\n');
}
export function formatCompareHtml(data,lang='en') {
  const ru = lang === 'ru';
  const lines = data.corridors.slice(0,5).map(c=>{
    const ref = c.reference;
    return `<b>${escapeHtml(c.name || c.corridorName[lang])}</b> ${formatEur(c.targetAllInEur,lang)}\n<a href="${escapeHtml(ref.url)}">${escapeHtml(ref.publisher)}</a>, ${escapeHtml(ref.method[lang])}`;
  });
  const title = `${data.targetAreaSqm.toLocaleString(lang)} ${ru ? 'м² с расходами, до' : 'm² including costs, up to'} ${formatEur(data.budgetEur,lang)}`;
  return [title,...(lines.length ? lines : [ru ? 'Подходящих мест в выборке нет.' : 'No matches in this sample.'])].join('\n\n');
}

export function message(chat_id,text,reply_markup,protect_content=false,card=null) {
  return { method:'sendMessage', payload:{ chat_id, text, parse_mode:'HTML', protect_content,
    link_preview_options:!protect_content && /^https:\/\/realty\.peycheff\.com\/(?:x\/a[a-z0-9]{8,11}|og\/[\w./-]+\.png)$/.test(card)
      ? {url:card,prefer_large_media:true} : { is_disabled:true },...(reply_markup ? { reply_markup } : {}) } };
}

export function buttons(q,lang) {
  const ru = lang === 'ru';
  const data = buildMintBriefCallbackData(q);
  const review = data ? new URLSearchParams({review:q.input.corridorId,area:String(q.input.areaSqm),eur:String(q.input.askingEur)}) : null;
  const url = DEFAULT_API_BASE + '/' + lang + '/' + (review ? '#'+review : '');
  const rows = [[{ text:ru ? 'Проверить на Realty' : 'Review on Realty',url }]];
  if (data) {
    rows.push([{ text:ru ? 'Личное приглашение брокеру / собственнику' : 'Private Broker/Owner Invitation', callback_data:data }]);
  } else if (q?.country?.code || q?.input?.corridorId) {
    rows.push([{ text:ru ? 'Личный канал Ари (брокер / собственник)' : 'Private Broker/Owner Invitation', url: principalDeepLink({
      countryCode: q.country?.code,
      corridorId: q.input?.corridorId,
      askingEur: q.input?.askingEur,
      areaSqm: q.input?.areaSqm,
    }, lang) }]);
  }
  const replay = q?.complete ? (q.replayUrl || replayCardUrl(q.input, lang)) : null;
  const ledger = q?.complete ? (q.buildingLedgerUrl || buildingLedgerUrl({
    countryCode: q.country?.code,
    corridorId: q.input?.corridorId,
    city: q.corridor?.name?.en,
  }, lang)) : null;
  const viralRow = [];
  if (replay) viralRow.push({ text: ru ? 'Карта торга' : 'Negotiation Replay Card', url: replay });
  if (ledger) viralRow.push({ text: ru ? 'История дома' : 'Building Ledger', url: ledger });
  if (viralRow.length) rows.push(viralRow);
  const link=q?.complete && priceCardUrl(q.input,lang);
  if(link) rows.push([{text:ru?'Скопировать ссылку на карточку':'Copy price card link',copy_text:{text:link}}]);
  return { inline_keyboard:rows };
}

export function formatPrincipalHtml(data, lang = 'en') {
  const ru = lang === 'ru';
  const receiptUrl = data?.receiptUrl;
  const status = data?.dealStatus || 'Qualified Active Dealmaking';
  const sideLabel = data?.side === 'seller'
    ? (ru ? 'Собственник (off-market)' : 'Quiet owner (off-market)')
    : (ru ? 'Покупатель (off-market)' : 'Private buyer (off-market)');
  return [
    ru ? '<b>Приватный пропуск сделки Ari</b>' : '<b>Ari Private Deal Pass</b>',
    `${ru ? 'Роль' : 'Role'}: ${escapeHtml(sideLabel)}`,
    `${ru ? 'Статус' : 'Status'}: <b>${escapeHtml(status)}</b>`,
    ru
      ? 'Эту ссылку никому не пересылайте. Раскрытие контактов происходит только при взаимном согласии сторон.'
      : 'Keep this Deal Pass private. Counterparties connect only after mutual opt-in.',
    ...(receiptUrl ? [`<a href="${escapeHtml(receiptUrl)}">${ru ? 'Открыть приватный пропуск' : 'Open Private Deal Pass'}</a>`] : []),
  ].join('\n');
}

export function principalButtons(data, lang = 'en') {
  const ru = lang === 'ru';
  const rows = [];
  if (data?.receiptUrl) {
    rows.push([{ text: ru ? 'Открыть приватный пропуск' : 'Open Private Deal Pass', url: data.receiptUrl }]);
  }
  return rows.length ? { inline_keyboard: rows } : undefined;
}

export function formatBriefHtml(data,lang='en') {
  const b = data.brief || data;
  return [
    lang === 'ru' ? '<b>Только для вас</b>' : '<b>Private receipt</b>',
    lang === 'ru' ? 'Перешлите брокеру только следующее сообщение. Ссылка действует 7 дней.' :
      'Forward only the next message to the broker. The link lasts seven days.',
    `<a href="${escapeHtml(b.buyerReceiptUrl)}">${lang === 'ru' ? 'Проверить ответ' : 'Check for a reply'}</a>`,
  ].join('\n');
}

export function formatAriAgentHtml(res, lang = 'en') {
  const ru = lang === 'ru';
  const lines = [];
  if (res?.transcript) {
    lines.push(`<i>${ru ? 'Голос:' : 'Voice:'} ${escapeHtml(String(res.transcript).slice(0, 180))}</i>`);
  }
  if (res?.answer) {
    lines.push(escapeHtml(String(res.answer).slice(0, 900)));
  }
  const cards = Array.isArray(res?.cards) ? res.cards : [];
  const neg = cards.find((c) => c.type === 'negotiation')?.playbook;
  if (neg) {
    lines.push(
      `<b>${ru ? 'План торга' : 'Negotiation'}</b>: ${formatEur(neg.anchorOfferEur, lang)} / ${formatEur(neg.targetOfferEur, lang)} / ${formatEur(neg.walkAwayEur, lang)}`,
    );
    if (neg.nativeMessage) {
      lines.push(`<code>${escapeHtml(String(neg.nativeMessage).slice(0, 420))}</code>`);
    }
  }
  const mort = cards.find((c) => c.type === 'mortgage')?.model;
  if (mort) {
    lines.push(
      `<b>${ru ? 'Ипотека и доходность' : 'Mortgage & Yield'}</b>: ${formatEur(mort.cashAtClosingEur, lang)}, ${formatEur(mort.monthlyPaymentEur, lang)}/${ru ? 'мес' : 'mo'} (+1.5%: ${formatEur(mort.stressMonthlyPaymentEur, lang)}), ${mort.netYieldPct}%`,
    );
  }
  const vis = cards.find((c) => c.type === 'vision')?.audit;
  if (vis) {
    lines.push(`<b>${ru ? 'Аудит фото' : 'Photo Audit'}</b>: ${escapeHtml(String(vis.conditionTier || 'inferred'))}`);
    if (vis.estimatedCapexNote) lines.push(escapeHtml(String(vis.estimatedCapexNote).slice(0, 220)));
  }
  const deal = cards.find((c) => c.type === 'deal_room');
  if (deal?.threadUrl) {
    lines.push(`<a href="${escapeHtml(deal.threadUrl)}">${ru ? 'Открыть приватную комнату сделки Ari' : 'Open Private Ari Deal Room'}</a>`);
  }
  return lines.length ? lines.join('\n\n') : formatStartHtml(lang);
}

export function ariAgentButtons(res, lang = 'en') {
  const ru = lang === 'ru';
  const rows = [];
  const corridorId = String(res?.profile?.corridorId || 'pt-lisbon').replace(/[^a-z0-9-]/gi, '').slice(0, 24) || 'pt-lisbon';
  const deal = Array.isArray(res?.cards) ? res.cards.find((c) => c.type === 'deal_room') : null;
  if (deal?.threadUrl && /^https:\/\/realty\.peycheff\.com\/p\/[\w-]{8,64}$/.test(deal.threadUrl)) {
    rows.push([{ text: ru ? 'Открыть комнату сделки (/p/)' : 'Open Deal Room (/p/)', url: deal.threadUrl }]);
  }
  rows.push([
    { text: ru ? 'План торга' : 'Negotiate', callback_data: `ari:negotiate:${corridorId}` },
    { text: ru ? 'Ипотека и доход' : 'Mortgage', callback_data: `ari:mortgage:${corridorId}` },
  ]);
  rows.push([
    { text: ru ? 'Радар цен' : 'Watch drops', callback_data: `ari:watch:${corridorId}` },
    { text: ru ? 'Открыть на Realty' : 'Open Realty', url: `${DEFAULT_API_BASE}/${lang}/` },
  ]);
  return { inline_keyboard: rows };
}
