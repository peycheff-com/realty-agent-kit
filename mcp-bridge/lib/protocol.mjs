import { readFileSync } from 'node:fs';
import { CAPS, CLASSIC, INFO, PROTOCOL, VERSION, object } from './remote.mjs';
import { card, execute, tools, verify } from './tools.mjs';

const versions = [PROTOCOL,...CLASSIC];
const { version } = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
const serverInfo = { name:'realty-agent-kit', title:'Peycheff Realty', version,
  websiteUrl:'https://realty.peycheff.com/en/agents/' };
const capabilities = { tools:{ listChanged:false }, resources:{ listChanged:false, subscribe:false } };
const instructions = 'Data are scoped by source. Give the buyer the basis and missing facts. Recheck a changing listing before acting. Never share a receipt or contact a broker automatically.';
const html = readFileSync(new URL('../../mcp-app/xray-card.html',import.meta.url),'utf8');
const errors = {
  place_conflict:'Check the country, location and portal. They do not agree.',
  unknown_market:'Use a supported country code. Search the country packs first.',
  unsupported_host:'Use a supported public portal or supply the location, price and area.',
  consent_required:'Create links only at the buyer’s explicit request.',
  principal_consent_required:'Submit a Principal brief only at the user’s explicit request.',
  invalid_arguments:'Check the fields and units against the tool schema.',
  input_rejected:'Check the public listing, location and amounts.',
  rate_limited:'Request limit reached. Try later.',
  inconsistent_quote:'The price or cost calculation disagrees with the request or the current schedule. Review the source.',
  inconsistent_watch:'The price change could not be verified. Keep the prior price.',
  watch_facts:'Send the previous location, area, price and listing URL only.',
  missing_shortlist_inputs:'Provide listingPlace, targetAreaSqm and budgetEur.',
  missing_price_inputs:'Provide the location, price and floor area.',
  missing_replay_inputs:'Provide replayId, or corridorId together with askingEur and areaSqm.',
  public_facts_only:'Remove contact details and private links from the text.',
  url:'Use a public HTTPS listing without credentials.',
  coordinates:'Provide both coordinates or a city name.',
};
const payload = data => ({ isError:false, structuredContent:data, content:[{ type:'text',text:JSON.stringify(data) }] });

export function rpcError(id,code,message,data) {
  return { jsonrpc:'2.0',id,error:{code,message,...(data ? {data} : {})} };
}

export async function dispatch(msg,remote,legacy=false) {
  const hasId = typeof msg?.id === 'string' || Number.isSafeInteger(msg?.id);
  const id = hasId ? msg.id : null;
  const fail = (...rest)=>rpcError(id,...rest);
  if (!object(msg) || msg.jsonrpc !== '2.0' || (msg.id !== undefined && !hasId) ||
      typeof msg.method !== 'string' || !msg.method || (msg.params !== undefined && !object(msg.params))) {
    return fail(-32600,'Expected a JSON-RPC request.');
  }
  // No notification may reach a tool or create an invitation.
  if (!hasId) return null;
  const { method,params={} } = msg;
  const version = params._meta?.[VERSION];
  const modern = version !== undefined || method === 'server/discover';
  if (modern && version !== PROTOCOL) return fail(-32022,'Unsupported protocol version',{ supported:versions,requested:version });
  if (modern && !object(params._meta?.[CAPS])) return fail(-32602,'Include per-request client capabilities.');
  const ok = data => ({ jsonrpc:'2.0',id,result:modern ?
    { ...data,resultType:'complete',_meta:{ [INFO]:serverInfo } } : data });
  const catalog = value=>ok(modern ? { ttlMs:300000,cacheScope:'public',...value } : value);
  if (method === 'server/discover') return catalog({ supportedVersions:versions,capabilities,instructions });
  if (!modern && method === 'initialize') {
    const protocolVersion = CLASSIC.includes(params.protocolVersion) ? params.protocolVersion : CLASSIC[0];
    return ok({ protocolVersion,capabilities,serverInfo,instructions });
  }
  if (method === 'ping') return ok({});
  if (params.cursor !== undefined) return fail(-32602,'Invalid cursor.');
  if (method === 'resources/list') return catalog({ resources:[card] });
  if (method === 'resources/templates/list') return catalog({ resourceTemplates:[] });
  if (method === 'resources/read') {
    if (params.uri !== card.uri) return fail(-32002,'Unknown resource.');
    return catalog({ contents:[{ uri:card.uri,mimeType:card.mimeType,_meta:card._meta,text:html }] });
  }
  if (method === 'tools/list') {
    if (!legacy) return catalog({ tools });
    try { return ok(await remote.rpc('tools/list')); }
    catch { return fail(-32603,'Cannot read the public server catalog.'); }
  }
  if (method !== 'tools/call') return fail(-32601,'Unknown method.');
  const { name,arguments:args={} } = params;
  if (!object(args) || typeof name !== 'string') return fail(-32602,'Invalid tool call.');
  try {
    if (legacy) {
      if (!['xray_balkan_listing','compare_balkan_corridors','get_notary_benchmarks','create_broker_verification_brief','submit_principal_brief','get_building_ledger','get_action_replay'].includes(name)) {
        return fail(-32602,'Unknown public tool.');
      }
      const result = await remote.call(name,args);
      return ok(payload(name === 'xray_balkan_listing' ? verify(result,args) : result));
    }
    const tool = tools.find(t=>t.name === name);
    if (!tool) return fail(-32602,'Unknown local tool.');
    return ok(payload(await execute(tool,args,remote)));
  } catch (reason) {
    const text = Object.hasOwn(errors,reason.message) ? errors[reason.message] :
      'No confirmed result. Keep any earlier reading. Check for an existing invitation before retrying.';
    return ok({ isError:true,content:[{type:'text',text}] });
  }
}
