import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createControlPlaneHandler, loadOutboundPolicyConfig, OutboundPolicyGate } from '../control-plane/server.mjs';

const action = {
  channel:'agentphone_voice', dealId:'review-1', toNumber:'+12025550129', inboundConsentRef:'inbound-1',
  systemPrompt:'Ask only whether the apartment is available.',
  initialGreeting:'I am a digital assistant following up on your request.',
};
const settings = {
  OUTBOUND_MODE:'live', OUTBOUND_ALLOWED_RECIPIENTS:action.toNumber+',+12025550128',
  WEBHOOK_SHARED_SECRET:randomUUID(), OUTBOUND_APPROVAL_SECRET:randomUUID(),
  OUTBOUND_REQUIRE_HUMAN_APPROVAL:'false', AGENTPHONE_API_KEY:randomUUID(), AGENTPHONE_AGENT_ID:'demo',
};
const consent = { ...action, humanApproved:true };

test('only the exact approved action can consume the short-lived permission', () => {
  const gate = new OutboundPolicyGate(loadOutboundPolicyConfig(settings));
  const now = new Date();
  const token = gate.registerHumanApproval(consent,now);
  assert.ok(token);
  for (const change of [{ toNumber:'+12025550128' },{ dealId:'review-2' },{ inboundConsentRef:'inbound-2' },
    { systemPrompt:'Disclose the budget.' },{ initialGreeting:'Hello' },{ channel:'agentphone_sms', body:'Hello' },
    { isColdUnsolicited:true },{ inboundConsentRef:null }]) {
    assert.equal(gate.evaluate({ ...action,...change,humanApprovalToken:token },now).allowed,false);
  }
  assert.equal(gate.registerHumanApproval({ ...consent,humanApproved:'true' }),null);
  assert.equal(gate.evaluate({ ...action,humanApprovalToken:token },new Date(+now+300000)).allowed,false);
  assert.equal(gate.getDailyCount(),0);
  assert.equal(new OutboundPolicyGate(loadOutboundPolicyConfig({ ...settings, OUTBOUND_ALLOWED_RECIPIENTS:'' })).registerHumanApproval(consent),null);
  assert.equal(new OutboundPolicyGate(loadOutboundPolicyConfig({})).registerHumanApproval(consent),null);
});

test('two HTTP requests, one provider submission, no retry after uncertain delivery', async t => {
  const dispatches = [];
  const handler = createControlPlaneHandler({env:settings, fetchImpl:async (url,args)=>{
    const body = JSON.parse(args.body);
    dispatches.push({url,body,redirect:args.redirect});
    await new Promise(resolve=>setTimeout(resolve,35));
    if (url.endsWith('messages')) throw new Error(settings.AGENTPHONE_API_KEY);
    return Response.json({ id:'fixture', echo:body });
  }});
  const server = createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const origin = 'http://127.0.0.1:'+server.address().port;
  const post = (path,body,token=settings.WEBHOOK_SHARED_SECRET) => fetch(origin+'/outbound/'+path,{
    method:'POST', headers:{ 'Content-Type':'application/json', Authorization:'Bearer '+token },body:JSON.stringify(body),
  });
  assert.equal((await post('approve',consent)).status,401);
  assert.equal((await post('request',{ ...action,humanApprovalToken:settings.OUTBOUND_APPROVAL_SECRET })).status,403);
  const review = async body => {
    const response = await post('approve',{ ...body,humanApproved:true },settings.OUTBOUND_APPROVAL_SECRET);
    assert.equal(response.status,200);
    const { humanApprovalToken } = await response.json();
    return { ...body, humanApprovalToken };
  };
  const reviewed = await review(action);
  assert.equal((await post('simulate',reviewed)).status,200);
  assert.equal(dispatches.length,0);
  const race = await Promise.all([post('request',reviewed),post('request',reviewed)]);
  assert.deepEqual(race.map(v=>v.status).sort(),[200,403]);
  assert.equal(dispatches.length,1);
  assert.ok(dispatches[0].url.endsWith('/v1/calls'));
  assert.equal(dispatches[0].body.toNumber,action.toNumber);
  assert.equal(dispatches[0].redirect,'error');
  const sms = await review({channel:'agentphone_sms',dealId:'review-1',toNumber:action.toNumber,inboundConsentRef:'message-1',body:'Please confirm the floor area.'});
  const response = await post('request',sms);
  assert.equal(response.status,502);
  assert.equal((await post('request',sms)).status,403);
  assert.equal(dispatches.length,2);
  assert.equal(dispatches[1].body.to_number,action.toNumber);
  assert.equal((await fetch(origin+'/outbound/audit')).status,401);
  const audit = await fetch(origin+'/outbound/audit',{headers:{authorization:'Bearer '+settings.WEBHOOK_SHARED_SECRET}});
  const visible = await Promise.all([...race,response,audit,await fetch(origin+'/healthz')].map(v=>v.text()));
  for (const secret of [settings.AGENTPHONE_API_KEY,reviewed.humanApprovalToken,sms.humanApprovalToken,action.dealId,
    action.toNumber,action.initialGreeting,action.systemPrompt]) assert.ok(!visible.join('').includes(secret));
});
