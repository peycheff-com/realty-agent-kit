import assert from 'node:assert/strict';
import test from 'node:test';
import { planUpdateActions, checkOutboundPolicy } from '../telegram-bot/src/handler.js';

const privateMsg = (extra = {}) => ({
  message: {
    message_id: 42,
    chat: { id: 9001, type: 'private' },
    from: { id: 9001, is_bot: false, language_code: 'en' },
    ...extra,
  },
});

test('Telegram Grok-grade Ari Agent handles natural EU queries, multimodal photo/voice, and 1-tap ari: callbacks', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url.endsWith('/api/ari/agent')) {
      return new Response(
        JSON.stringify({
          ok: true,
          transcript: body.audioBase64 ? 'Compare Lisbon and Valencia for 380k' : undefined,
          answer: 'Lisbon €5,650/m² vs Valencia €3,100/m².',
          profile: { corridorId: 'pt-lisbon' },
          cards: [
            {
              type: 'negotiation',
              playbook: {
                anchorOfferEur: 330000,
                targetOfferEur: 345000,
                walkAwayEur: 360000,
                nativeLang: 'pt',
                nativeMessage: 'Olá, pode confirmar a Certidão Permanente?',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ result: { message: { parts: [] } } }), { status: 200 });
  };

  // 1. Natural EU question routes to /api/ari/agent with hashed tg_ session token
  const qPlan = await planUpdateActions(
    privateMsg({ text: 'Compare Lisbon and Valencia for €380k and draft a Portuguese message' }),
    { fetchImpl: fakeFetch },
  );
  assert.equal(qPlan.handled, true);
  assert.equal(qPlan.actions.length, 1);
  assert.ok(qPlan.actions[0].payload.text.includes('Lisbon'));
  assert.ok(qPlan.actions[0].payload.text.includes('Certidão Permanente'));
  const agentCall = calls.find((c) => c.url.endsWith('/api/ari/agent'));
  assert.ok(agentCall && agentCall.body.sessionToken.startsWith('tg_'));

  // 2. Voice note with mediaPayload forwards audioBase64 to /api/ari/agent
  const vPlan = await planUpdateActions(
    privateMsg({ voice: { file_id: 'voice_123', duration: 6, mime_type: 'audio/ogg' } }),
    { fetchImpl: fakeFetch, mediaPayload: { audioBase64: 'T2dnUwACAAAAAAAA' } },
  );
  assert.equal(vPlan.handled, true);
  assert.ok(vPlan.actions[0].payload.text.includes('Voice:'));

  // 3. 1-tap ari:negotiate callback executes follow-up turn
  const cbPlan = await planUpdateActions(
    {
      callback_query: {
        id: 'cb_1',
        from: { id: 9001, is_bot: false, language_code: 'en' },
        data: 'ari:negotiate:pt-lisbon',
        message: {
          chat: { id: 9001, type: 'private' },
          from: { id: 777, is_bot: true },
          text: 'Lisbon',
          reply_markup: { inline_keyboard: [[{ text: 'Negotiate', callback_data: 'ari:negotiate:pt-lisbon' }]] },
        },
      },
    },
    { fetchImpl: fakeFetch },
  );
  assert.equal(cbPlan.handled, true);
  assert.equal(cbPlan.actions.length, 2);
  assert.equal(cbPlan.actions[0].method, 'answerCallbackQuery');
  assert.equal(checkOutboundPolicy(cbPlan.actions[1], { outboundMode: 'live', isReplyToInbound: true, chatId: 9001 }).allowed, true);
  assert.equal(checkOutboundPolicy(cbPlan.actions[1], { outboundMode: 'dry_run', isReplyToInbound: true, chatId: 9001 }).allowed, false);
});
