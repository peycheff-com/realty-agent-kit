// Outbound requests always target the configured server. Tool arguments
// cannot change the destination, headers or timeout. Never follow redirects.
export const PROTOCOL = '2026-07-28';
export const CLASSIC = ['2025-11-25','2025-06-18','2025-03-26'];
export const VERSION = 'io.modelcontextprotocol/protocolVersion';
export const CAPS = 'io.modelcontextprotocol/clientCapabilities';
export const INFO = 'io.modelcontextprotocol/serverInfo';
export const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const DEFAULT = 'https://realty.peycheff.com/mcp';

export function endpoint(raw) {
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash ||
      !['/mcp','/api/mcp'].includes(url.pathname) ||
      !(url.origin === 'https://realty.peycheff.com' ||
        (['http:','https:'].includes(url.protocol) && ['127.0.0.1','[::1]','localhost'].includes(url.hostname)))) {
    throw new Error('Use the published Realty endpoint or a loopback test server.');
  }
  return url.href;
}

async function parse(response) {
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  if (!['application/json','text/event-stream'].includes(type)) throw new Error('unexpected_response');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 524288) throw new Error('response_too_large');
    chunks.push(chunk);
    if (type !== 'text/event-stream') continue;
    const blocks = Buffer.concat(chunks).toString('utf8').split(/\r?\n\r?\n/);
    blocks.pop();
    for (const block of blocks) {
      const data = block.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n');
      if (data && JSON.parse(data).id !== undefined) return JSON.parse(data);
    }
  }
  if (type !== 'application/json') throw new Error('incomplete_response');
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function client(url = DEFAULT, perform = fetch) {
  const address = endpoint(url);
  let sequence = 0;
  async function rpc(method, args = {}) {
    const id = ++sequence;
    const headers = { 'Content-Type':'application/json', Accept:'application/json, text/event-stream',
      'MCP-Protocol-Version':PROTOCOL, 'Mcp-Method':method, 'User-Agent':'realty-agent-kit/2.1' };
    const mirror = method === 'resources/read' ? args.uri : method === 'tools/call' ? args.name : null;
    if (mirror) headers['Mcp-Name'] = mirror;
    const params = { ...args, _meta:{ [VERSION]:PROTOCOL, [CAPS]:{} } };
    const response = await perform(address,{ method:'POST', headers, redirect:'error', credentials:'omit',
      body:JSON.stringify({ jsonrpc:'2.0', id, method, params }), signal:AbortSignal.timeout(15000) });
    if (response.status === 429) throw new Error('rate_limited');
    if (!response.ok) throw new Error('service_response');
    const message = await parse(response);
    if (message.jsonrpc !== '2.0' || message.id !== id || message.error ||
        message.result?.resultType !== 'complete') throw new Error('invalid_response');
    const { resultType,_meta,...result } = message.result;
    return result;
  }
  async function call(name,args) {
    const result = await rpc('tools/call',{ name, arguments:args });
    if (result.isError) throw new Error('input_rejected');
    if (!object(result.structuredContent)) throw new Error('invalid_payload');
    return result.structuredContent;
  }
  return { rpc, call };
}
