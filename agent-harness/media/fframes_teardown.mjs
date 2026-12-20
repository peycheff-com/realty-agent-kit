#!/usr/bin/env node
/**
 * Rust `fframes` viral X-Ray property teardown video template generator.
 * Produces a deterministic 9:16 (1080x1920 @ 60fps, 18s) scene spec and Rust fframes module.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function buildXrayTeardownSpec(listing = {}) {
  const title = String(listing.title || "Sofia Lozenets 2-Bed X-Ray").slice(0, 80);
  const country = String(listing.country || "BG").toUpperCase();
  const askEur = Number(listing.price_eur || 185_000);
  const areaSqm = Number(listing.area_sqm || 82);
  const askPerSqm = Math.round(askEur / Math.max(areaSqm, 1));
  const deedPerSqm = Number(listing.deed_benchmark_eur_sqm || Math.round(askPerSqm * 0.92));
  const spreadPct = Number((((askPerSqm - deedPerSqm) / Math.max(deedPerSqm, 1)) * 100).toFixed(1));
  const closingCostsEur = Number(listing.closing_costs_eur || Math.round(askEur * 0.065));
  const landedTotalEur = askEur + closingCostsEur;
  const legalChecks = Array.isArray(listing.legal_checks) && listing.legal_checks.length > 0
    ? listing.legal_checks.slice(0, 4)
    : ["Act 16 / Occupancy Permit", "Land Registry Encumbrances", "Net vs Gross m2 Audit"];

  return {
    schema: "realty-agent-kit.fframes-teardown.v1",
    engine: "fframes-rust",
    canvas: { width: 1080, height: 1920, fps: 60, duration_seconds: 18, total_frames: 1080 },
    listing: {
      title,
      country,
      ask_eur: askEur,
      area_sqm: areaSqm,
      ask_eur_sqm: askPerSqm,
      deed_benchmark_eur_sqm: deedPerSqm,
      spread_pct: spreadPct,
      closing_costs_eur: closingCostsEur,
      landed_total_eur: landedTotalEur,
    },
    scenes: [
      {
        id: "hook_spread",
        start_frame: 0,
        end_frame: 180,
        headline: `${country} X-RAY: ${spreadPct >= 0 ? "+" : ""}${spreadPct}% vs DEED`,
        subline: `Ask EUR ${askPerSqm}/m2 vs Deed EUR ${deedPerSqm}/m2`,
      },
      {
        id: "legal_scan",
        start_frame: 180,
        end_frame: 480,
        headline: "REGISTRY & LEGAL CHECKS",
        bullets: legalChecks,
      },
      {
        id: "landed_cash",
        start_frame: 480,
        end_frame: 840,
        headline: "TRUE LANDED CASH",
        subline: `EUR ${landedTotalEur.toLocaleString("en-US")} (incl. EUR ${closingCostsEur.toLocaleString("en-US")} closing)`,
      },
      {
        id: "verdict_cta",
        start_frame: 840,
        end_frame: 1080,
        headline: spreadPct <= 0 ? "UNDER DEED BENCHMARK" : "NEGOTIATE BEFORE OFFER",
        cta: "realty.peycheff.com",
      },
    ],
  };
}

function rustEscape(str) {
  return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function renderFframesRustModule(spec) {
  const hook = spec.scenes[0];
  const landed = spec.scenes[2];
  const cta = spec.scenes[3];
  return `//! Auto-generated fframes Rust scene module for Realty X-Ray Teardown.
//! Render with: cargo run --release -- render --width ${spec.canvas.width} --height ${spec.canvas.height} --fps ${spec.canvas.fps}

use fframes::{Video, Frame, SVGRenderResult, svgr};

pub struct RealtyXrayTeardown;

impl Video for RealtyXrayTeardown {
    const FPS: usize = ${spec.canvas.fps};
    const WIDTH: usize = ${spec.canvas.width};
    const HEIGHT: usize = ${spec.canvas.height};

    fn duration(&self) -> fframes::Duration {
        fframes::Duration::from_frames(${spec.canvas.total_frames})
    }

    fn render_frame(&self, frame: Frame) -> SVGRenderResult {
        let (headline, subline) = if frame.index < 180 {
            ("${rustEscape(hook.headline)}", "${rustEscape(hook.subline)}")
        } else if frame.index < 480 {
            ("REGISTRY & LEGAL CHECKS", "${rustEscape(spec.listing.country)} | ${rustEscape(spec.listing.title)}")
        } else if frame.index < 840 {
            ("${rustEscape(landed.headline)}", "${rustEscape(landed.subline)}")
        } else {
            ("${rustEscape(cta.headline)}", "${rustEscape(cta.cta)}")
        };

        Ok(svgr!(
            <svg viewBox="0 0 1080 1920" xmlns="http://www.w3.org/2000/svg">
                <rect width="1080" height="1920" fill="#0B0F14" />
                <text x="80" y="760" fill="#F5F7FA" font-size="64" font-weight="700">{headline}</text>
                <text x="80" y="860" fill="#9FB3C8" font-size="40">{subline}</text>
            </svg>
        ))
    }
}
`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out-dir");
  const outDir = outIdx >= 0 ? args[outIdx + 1] : null;
  const spec = buildXrayTeardownSpec();
  const rustSrc = renderFframesRustModule(spec);
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "teardown-spec.json"), JSON.stringify(spec, null, 2));
    fs.writeFileSync(path.join(outDir, "xray_teardown.rs"), rustSrc);
  }
  console.log(JSON.stringify({ ok: true, schema: spec.schema, total_frames: spec.canvas.total_frames, out_dir: outDir }));
}
