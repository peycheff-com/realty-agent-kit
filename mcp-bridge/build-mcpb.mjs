#!/usr/bin/env node
/**
 * Builds and validates a desktop MCP Bundle (.mcpb) archive for Peycheff Realty.
 * Uses zero runtime npm dependencies (pure-Node ZIP builder with CRC32 + manifest validation).
 *
 * Usage:
 *   node mcp-bridge/build-mcpb.mjs [--out /tmp/realty-agent-kit.mcpb]
 */

import { tools } from './lib/tools.mjs';
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Creates a valid uncompressed (STORE) PKZIP archive buffer from [{ name, data: Buffer }].
 */
function createZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
    const crc = crc32(dataBuf);
    const size = dataBuf.length;

    // Local file header (30 bytes)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // compression method: STORE
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18); // compressed size
    localHeader.writeUInt32LE(size, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, dataBuf);

    // Central directory header (46 bytes)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function buildMcpbManifest() {
  return {
    manifest_version: "0.4",
    name: "realty-agent-kit",
    display_name: "Peycheff Realty",
    version: JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "mcp-bridge/package.json"), "utf8")).version,
    description: "Compare apartment prices and costs in five Balkan markets, check EFEHR area data and keep broker replies private. Includes sixteen research packs.",
    author: {
      name: "Peycheff Realty",
      url: "https://realty.peycheff.com",
    },
    homepage: "https://realty.peycheff.com",
    repository: {
      type: "git",
      url: "https://github.com/peycheff-com/realty-agent-kit",
    },
    license: "MIT",
    server: {
      type: "node",
      entry_point: "mcp-bridge/bin/realty-mcp.mjs",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/mcp-bridge/bin/realty-mcp.mjs"],
        env: {
          REALTY_MCP_URL: "https://realty.peycheff.com/mcp",
        },
      },
    },
    tools: tools.map(({ name,description })=>({ name,description })),
    compatibility: {
      claude_desktop: ">=0.10.0",
      platforms: ["darwin", "win32", "linux"],
      runtimes: {
        node: ">=22.0.0",
      },
    },
  };
}

export function buildMcpbBundle({ outPath } = {}) {
  const targetPath =
    outPath ||
    process.env.MCPB_OUT ||
    path.join(os.tmpdir(), "realty-agent-kit.mcpb");

  const manifest = buildMcpbManifest();
  const files = [
    "LICENSE",
    "mcp-bridge/package.json",
    "mcp-bridge/bin/realty-mcp.mjs",
    "mcp-bridge/bin/balkan-realty-mcp.mjs",
    "mcp-bridge/lib/remote.mjs",
    "mcp-bridge/lib/tools.mjs",
    "mcp-bridge/lib/catalog.mjs",
    "mcp-bridge/lib/protocol.mjs",
    "mcp-bridge/lib/certificate.js",
    "mcp-app/xray-card.html",
    "datasets/ground-motion.json",
    "ai-auditor/listing_auditor.mjs",
    "packs/index.json",
    ...fs.readdirSync(path.join(REPO_ROOT,"packs")).filter(f=>/^[A-Z]{2}\.json$/.test(f)).sort().map(f=>"packs/"+f),
  ];
  const entries = [
    { name:"manifest.json",data:Buffer.from(JSON.stringify(manifest,null,2)+"\n","utf8") },
    ...files.map(name=>({ name,data:fs.readFileSync(path.join(REPO_ROOT,name)) })),
  ];

  const zipBuf = createZipBuffer(entries);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, zipBuf);

  // Validate PKZIP magic bytes and entry names
  const written = fs.readFileSync(targetPath);
  if (written.length < 22 || written.readUInt32LE(0) !== 0x04034b50) {
    throw new Error("Generated .mcpb archive failed PKZIP magic validation");
  }
  const asUtf8 = written.toString("latin1");
  for (const e of entries) {
    if (!asUtf8.includes(e.name)) {
      throw new Error(`Generated .mcpb archive missing entry: ${e.name}`);
    }
  }

  return {
    outPath: targetPath,
    bytes: written.length,
    entries: entries.map((e) => e.name),
    manifest,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let outPath;
  for (let i = 2; i < process.argv.length; i += 1) {
    if ((process.argv[i] === "--out" || process.argv[i] === "-o") && process.argv[i + 1]) {
      outPath = path.resolve(process.argv[i + 1]);
      i += 1;
    }
  }
  const result = buildMcpbBundle({ outPath });
  console.log(JSON.stringify({ ok: true, outPath: result.outPath, bytes: result.bytes, entries: result.entries }));
}
