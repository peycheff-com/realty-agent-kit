// Private replies only. A dry run performs no network I/O.
import {
  ask, DEFAULT_API_BASE, DEFAULT_TELEGRAM_API_BASE, DEFAULT_USER_AGENT,
  detectLang, extractMediaIntake, extractPortalUrl, extractPrincipalBrief, hasMarket, parseMintBriefCallbackData,
} from './intake.js';
import { priceCardUrl } from './public-card.js';
import {
  buttons, escapeHtml, formatStartHtml, formatXrayHtml, formatCompareHtml,
  formatBriefHtml, formatPrincipalHtml, principalButtons, formatAriAgentHtml, ariAgentButtons, message,
} from './replies.js';
export * from './intake.js';
export * from './replies.js';

const silent = () => ({ handled:false,actions:[] });
const plan = (...actions) => ({ handled:true,actions });
const isPrivate = (actor,chat) => Number.isSafeInteger(actor?.id) && actor.id > 0 &&
  actor.is_bot !== true && chat?.type === 'private' && chat.id === actor.id;
const own = (actor,msg) => isPrivate(actor,msg?.chat) && !msg.forward_origin && !msg.sender_chat &&
  !msg.business_connection_id && !msg.via_bot;

export function checkOutboundPolicy(action,{ outboundMode='dry_run',isReplyToInbound=false,chatId,callbackId }={}) {
  if (outboundMode !== 'live') return { allowed:false,reason:'dry_run' };
  const addressed = action?.method === 'sendMessage'
    ? Number.isSafeInteger(chatId) && chatId > 0 && action.payload?.chat_id === chatId
    : action?.method === 'answerCallbackQuery' && !!callbackId && callbackId === action.payload?.callback_query_id;
  return { allowed:Boolean(isReplyToInbound && addressed),reason:'private_reply_only' };
}

export async function callRealtyApi(path,{
  body,apiBase=DEFAULT_API_BASE,userAgent=DEFAULT_USER_AGENT,fetchImpl=fetch,
}={}) {
  const u = new URL(apiBase);
  if (!(u.origin === DEFAULT_API_BASE || (u.protocol === 'http:' && ['localhost','127.0.0.1'].includes(u.hostname))) ||
      !['/a2a','/api/xray','/api/briefs','/api/principal/intake','/api/ari/agent'].includes(path)) throw new Error('Unsupported Realty endpoint');
  const res = await fetchImpl(u.origin+path,{ method:'POST',redirect:'error',signal:AbortSignal.timeout(14000),
    headers:{'User-Agent':userAgent,'Content-Type':'application/json',...(path === '/a2a' ? {'A2A-Version':'1.0'} : {})},
    body:JSON.stringify(body) });
  if (!res.ok) throw new Error('Realty request failed');
  return res.json();
}

export async function callTelegramApi(method,payload,{ token,telegramApiBase=DEFAULT_TELEGRAM_API_BASE,fetchImpl=fetch }) {
  if (!token || telegramApiBase !== DEFAULT_TELEGRAM_API_BASE ||
      !['sendMessage','answerCallbackQuery'].includes(method)) throw new Error('Unexpected bot destination');
  const res = await fetchImpl(telegramApiBase+'/bot'+token+'/'+method,{ method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(12000) });
  if (!res.ok || !(await res.json()).ok) throw new Error('Bot request failed');
  return {ok:true};
}

function buttonMatch(cq) {
  return cq.message?.from?.is_bot === true && !cq.inline_message_id &&
    cq.message.reply_markup?.inline_keyboard?.some(row=>Array.isArray(row) && row.some(b=>b.callback_data === cq.data));
}

async function tgSessionToken(chatId) {
  const bytes = new TextEncoder().encode(`tg-ari:${chatId}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `tg_${hex.slice(0, 24)}`;
}

async function runAriCallback(cq, opts) {
  const m = /^ari:(negotiate|mortgage|watch):([a-z0-9-]{2,24})$/i.exec(cq.data || '');
  if (!m) return null;
  const [, action, corridorId] = m;
  const lang = detectLang(cq.from, cq.message?.text || '');
  const ru = lang === 'ru';
  const prompts = {
    negotiate: ru
      ? `Подготовь план торга и письмо брокеру на местном языке для ${corridorId}`
      : `Build a negotiation playbook and native-language broker draft for ${corridorId}`,
    mortgage: ru
      ? `Посчитай ипотеку с 25% взносом, стресс-тест +1.5% и чистую доходность для ${corridorId}`
      : `Model a 25% down mortgage with +1.5% stress test and net yield for ${corridorId}`,
    watch: ru
      ? `Включи радар отслеживания снижения цен и дублей для ${corridorId}`
      : `Activate proactive price-drop and duplicate watch for ${corridorId}`,
  };
  const sessionToken = await tgSessionToken(cq.from.id);
  const res = await callRealtyApi('/api/ari/agent', {
    ...opts,
    body: { message: prompts[action], lang, sessionToken, context: { corridorId } },
  });
  return plan(
    { method: 'answerCallbackQuery', payload: { callback_query_id: cq.id, text: ru ? 'Готово' : 'Done' } },
    message(cq.from.id, formatAriAgentHtml(res, lang), ariAgentButtons(res, lang)),
  );
}

async function invite(cq,opts) {
  if (!cq?.id || !own(cq.from,cq.message) || !buttonMatch(cq)) return silent();
  if (typeof cq.data === 'string' && cq.data.startsWith('ari:')) {
    const ariPlan = await runAriCallback(cq, opts);
    if (ariPlan) return ariPlan;
  }
  const body = parseMintBriefCallbackData(cq.data);
  const lang = detectLang(cq.from,cq.message.text);
  const ack = text=>({ method:'answerCallbackQuery',payload:{ callback_query_id:cq.id,text } });
  if (!body || !opts.allowCreate) return plan(ack(lang === 'ru' ? 'Проверьте цену ещё раз.' : 'Check the price again.'));
  const { brief:b } = await callRealtyApi('/api/briefs',{...opts,body});
  if (!b?.brokerUrl || !b.buyerReceiptUrl || b.corridorId !== body.corridorId ||
      !b.portalInquiryMessage.includes(b.brokerUrl) || b.portalInquiryMessage.includes('/r/') ||
      !/^https:\/\/realty\.peycheff\.com\/b\/[\w-]{24}$/.test(b.brokerUrl) ||
      !/^https:\/\/realty\.peycheff\.com\/r\/[\w-]{24}$/.test(b.buyerReceiptUrl)) throw new Error('Invalid invitation');
  return plan(
    ack(lang === 'ru' ? 'Приглашение готово' : 'Invitation ready'),
    message(cq.from.id,formatBriefHtml(b,lang),null,true),
    message(cq.from.id,escapeHtml(b.portalInquiryMessage)),
  );
}

async function question(text,lang,opts) {
  const part = ask(text,lang);
  if (!part) return {};
  const body = { jsonrpc:'2.0',id:1,method:'SendMessage',params:{ message:{
    messageId:crypto.randomUUID(),role:'ROLE_USER',parts:[part],
  },configuration:{ acceptedOutputModes:['application/json','text/plain'] } } };
  const result = await callRealtyApi('/a2a',{...opts,body});
  const replies=result.result?.message?.parts||[];
  return {data:replies.find(p=>p.data)?.data,summary:replies.find(p=>p.text)?.text};
}

export async function planUpdateActions(update,opts={}) {
  if (update?.callback_query) return invite(update.callback_query,opts);
  const msg = update?.message;
  if (!msg || !own(msg.from,msg)) return silent();
  const id = msg.chat.id;
  const text = (msg.text || msg.caption || '').trim();
  const lang = detectLang(msg.from,text);
  const ru = lang === 'ru';
  const reply = (value,q)=>plan(message(id,value,buttons(q,lang),false,q?.complete && priceCardUrl(q.input,lang)));
  if (/^\/(?:help|start)(?:\s|$)/i.test(text)) return reply(formatStartHtml(lang));
  const media = extractMediaIntake(msg);
  if (media && opts.mediaIntakeHook) await opts.mediaIntakeHook(media);
  if (media && opts.mediaPayload && (opts.mediaPayload.imageDataUrl || opts.mediaPayload.audioBase64)) {
    const sessionToken = await tgSessionToken(id);
    const res = await callRealtyApi('/api/ari/agent', {
      ...opts,
      body: {
        message: text || (media.kind === 'photo' ? (ru ? 'Проверь фото квартиры на состояние и ремонт' : 'Inspect this home photo for condition and CapEx') : ''),
        lang,
        sessionToken,
        ...(opts.mediaPayload.imageDataUrl ? { imageDataUrl: opts.mediaPayload.imageDataUrl } : {}),
        ...(opts.mediaPayload.audioBase64 ? { audioBase64: opts.mediaPayload.audioBase64 } : {}),
      },
    });
    return plan(message(id, formatAriAgentHtml(res, lang), ariAgentButtons(res, lang)));
  }
  if (media && !text) return reply(ru ?
    'Для расчёта нужны город, цена и площадь. Можно прислать ссылку на объявление.' :
    'Send a public listing or type the place, price and area.');
  const principal = extractPrincipalBrief(text, lang);
  if (principal) {
    if (principal.empty) {
      return reply(ru
        ? 'Напишите обычными словами: куплю или продам, город, площадь и бюджет — например, «куплю София Лозенец 80 м² до 220 тыс.».'
        : 'Just write in plain English: buy or sell, city, floor area and budget — e.g. "buy Sofia Lozenets 80 m² up to €220k".');
    }
    const res = await callRealtyApi('/api/principal/intake', { ...opts, body: principal });
    const intent = res?.intent || res;
    const rawToken = res?.token || res?.threadToken || intent?.token || intent?.threadToken;
    const rawReceipt = res?.receiptUrl || res?.threadUrl || intent?.receiptUrl || intent?.threadUrl ||
      (typeof rawToken === 'string' && /^[\w-]{8,64}$/.test(rawToken)
        ? `${DEFAULT_API_BASE}/p/${rawToken}` : null);
    if (!rawReceipt || !/^https:\/\/realty\.peycheff\.com\/p\/[\w-]{8,64}$/.test(rawReceipt)) {
      throw new Error('Invalid principal receipt');
    }
    const normalized = {
      receiptUrl: rawReceipt,
      side: res?.side || intent?.role || intent?.side || principal.side,
      dealStatus: res?.dealStatus || res?.status ||
        (intent?.qualifiedPro ? 'Qualified Active Dealmaking' : 'Qualified Active Dealmaking'),
      ...(Number.isSafeInteger(intent?.blindMatchCount) ? { blindMatchCount: intent.blindMatchCount } : {}),
    };
    return plan(message(id, formatPrincipalHtml(normalized, lang), principalButtons(normalized, lang), true));
  }
  const url = extractPortalUrl(text,msg.entities || msg.caption_entities);
  if (url && hasMarket(url)) {
    const data = await callRealtyApi('/api/xray',{ ...opts,body:{url,fetchMeta:true} });
    return reply(formatXrayHtml(data,lang),data.xray);
  }
  if (url || /https?:|www\./i.test(text)) return reply(ru ?
    'Эта ссылка не входит в 52 поддерживаемых портала. Пришлите ссылку с поддерживаемого портала или напишите город, площадь и цену.' :
    'This link is outside the 52 supported portals. Send a supported portal link or type the city, area and price.');
  if (!text || (/^\//.test(text) && !/^\/(?:xray|compare|principal)\b/i.test(text))) return silent();
  const {data,summary} = await question(text,lang,opts);
  if(data?.area || data?.report || data?.options){
    if(!summary)return reply(formatStartHtml(lang));
    const home=DEFAULT_API_BASE+'/'+lang+'/prices/';
    const url=data.report?.startsWith(home)?data.report:home;
    const label=ru?'Открыть на Realty':'Open on Realty';
    return plan(message(id,escapeHtml(summary),{inline_keyboard:[[{text:label,url}]]}));
  }
  if (Array.isArray(data?.corridors)) return reply(formatCompareHtml(data,lang));
  if (data?.complete) return reply(formatXrayHtml(data,lang),data);
  if (opts.useAriAgent !== false && !data?.error && !/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text) && text.length >= 6 && !/^\/(?:xray|compare)\b/i.test(text)) {
    try {
      const sessionToken = await tgSessionToken(id);
      const ariRes = await callRealtyApi('/api/ari/agent', {
        ...opts,
        body: { message: text, lang, sessionToken },
      });
      if (ariRes?.ok) {
        return plan(message(id, formatAriAgentHtml(ariRes, lang), ariAgentButtons(ariRes, lang)));
      }
    } catch {
      // Fall through to deterministic reply if agent endpoint is unreachable
    }
  }
  return reply(formatXrayHtml(data,lang),data);
}

export async function handleUpdate(update,env={},opts={}) {
  const mode = opts.outboundMode ?? env.OUTBOUND_MODE ?? 'dry_run';
  const token = opts.token ?? env.TELEGRAM_BOT_TOKEN;
  if (mode !== 'live' || !token) return { ...silent(),blocked:true };
  const inbound = update?.callback_query;
  const chat = inbound?.message?.chat || update?.message?.chat;
  if (!isPrivate(inbound?.from || update?.message?.from,chat)) return silent();
  const result = await planUpdateActions(update,{ ...opts,apiBase:opts.apiBase ?? env.REALTY_API_BASE,allowCreate:true });
  let sent=0;
  for (const action of result.actions) {
    const decision = checkOutboundPolicy(action,{outboundMode:mode,isReplyToInbound:true,chatId:chat.id,callbackId:inbound?.id});
    if (!decision.allowed) throw new Error('Destination rejected');
    await callTelegramApi(action.method,action.payload,{
      token, telegramApiBase:opts.telegramApiBase ?? env.TELEGRAM_API_BASE, fetchImpl:opts.fetchImpl,
    });
    sent++;
  }
  return { handled:result.handled,sent };
}
