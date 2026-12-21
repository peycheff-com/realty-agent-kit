#!/usr/bin/env node
import { once } from 'node:events';
import { client,DEFAULT } from '../lib/remote.mjs';
import { dispatch,rpcError } from '../lib/protocol.mjs';

const argv = process.argv.slice(2);
let server = process.env.REALTY_MCP_URL || process.env.BALKAN_REALTY_MCP_URL || DEFAULT;
let legacy = process.env.REALTY_MCP_LEGACY_COMPAT === '1';
while (argv.length) {
  const flag = argv.shift();
  if (flag === '--legacy-passthrough') legacy = true;
  else if (['--url','-u'].includes(flag) && argv.length) server = argv.shift();
  else {
    process.stderr.write('Usage: realty-mcp [--url URL] [--legacy-passthrough]\n');
    process.exit(['--help','-h'].includes(flag) ? 0 : 2);
  }
}

// A frame is at most 64 KiB. Decode only complete UTF-8 lines. Discard
// the entire remainder of an oversized request before the next message.
async function* messages(stream) {
  let partial = Buffer.alloc(0);
  let tooBig = false;
  for await (const chunk of stream) {
    let pos = 0;
    while (pos < chunk.length) {
      const end = chunk.indexOf(10,pos);
      const slice = chunk.subarray(pos,end < 0 ? chunk.length : end);
      if (partial.length + slice.length > 65536) tooBig = true;
      if (!tooBig) partial = Buffer.concat([partial,slice]);
      if (end < 0) break;
      if (tooBig || partial.length) yield tooBig ? null : partial;
      tooBig = false;
      partial = Buffer.alloc(0);
      pos = end+1;
    }
  }
  if (partial.length || tooBig) yield tooBig ? null : partial;
}

async function serve(remote) {
  const decoder = new TextDecoder('utf-8',{ fatal:true });
  for await (const line of messages(process.stdin)) {
    let reply;
    if (line === null) reply = rpcError(null,-32600,'Request too large.');
    else {
      try { reply = await dispatch(JSON.parse(decoder.decode(line)),remote,legacy); }
      catch { reply = rpcError(null,-32700,'Invalid JSON.'); }
    }
    if (reply && !process.stdout.write(JSON.stringify(reply)+'\n')) await once(process.stdout,'drain');
  }
}
try { await serve(client(server)); }
catch {
  process.stderr.write('The local bridge stopped. Check the endpoint and standard streams.\n');
  process.exitCode = 1;
}
