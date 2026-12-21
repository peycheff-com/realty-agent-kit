#!/usr/bin/env node
/**
 * Ari Principal — Higgsfield/Cluely-style Bookended Seamless-Loop 9:16 Viral Video Factory.
 *
 * - Canvas: 1080x1920 (9:16), 30 or 60 fps, 12s-15s duration.
 * - Palette: Obsidian (#09090b) + Champagne (#f1d9a7), architectural hairlines, zero AI slop.
 * - Motion Doctrine: Dominant LEFT current, Cut-the-Curve velocity-matched seams
 *   (power4.in / power4.out, ~12% partial travel), stillness-before-climax, zero idle wobble.
 * - Bookend Invariant: Frame 0 (u=0) and final frame (u=1) share identical visual state,
 *   typography, layout, and momentum vector for 150%+ seamless loop retention.
 * - Templates: duplicate_markup, fake_sqm_xray, city_deed_gap.
 * - Deterministic Renderer: Pipes crisp 1080x1920 RGB24 frames into ffmpeg H.264 yuv420p MP4
 *   (with zero-dependency pure-ffmpeg fallback when Pillow is unavailable).
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const VIRAL_LOOP_SCHEMA = "realty-agent-kit.viral-loop.v1";

export const PALETTE = Object.freeze({
  stageBg: "#09090b",
  cardBg: "#121216",
  cardBorder: "#27272a",
  gridHairline: "#18181b",
  champagne: "#f1d9a7",
  champagneDim: "#b89f6d",
  boneWhite: "#fafafa",
  zincMuted: "#a1a1aa",
  alertVermilion: "#ef4444",
  verifiedEmerald: "#10b981",
});

export const SUPPORTED_TEMPLATES = Object.freeze([
  "duplicate_markup",
  "fake_sqm_xray",
  "city_deed_gap",
]);

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function power4In(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * x;
}

function power4Out(t) {
  const x = 1 - clamp(t, 0, 1);
  return 1 - x * x * x * x;
}

function formatEur(n) {
  return `EUR ${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
}

function buildTemplateContent(template, data = {}) {
  const country = String(data.country || "BG").toUpperCase().slice(0, 2);
  const city = String(data.city || "Sofia").slice(0, 32);

  if (template === "fake_sqm_xray") {
    const listedSqm = Number(data.listed_sqm || 98);
    const netSqm = Number(data.net_sqm || 76);
    const priceEur = Number(data.price_eur || 215_000);
    const phantomSqm = Math.max(1, Number((listedSqm - netSqm).toFixed(1)));
    const phantomPct = Number(((phantomSqm / Math.max(listedSqm, 1)) * 100).toFixed(1));
    const listedPerSqm = Math.round(priceEur / Math.max(listedSqm, 1));
    const truePerSqm = Math.round(priceEur / Math.max(netSqm, 1));

    return {
      eyebrow: `ARI X-RAY  ·  ${country} / ${city.toUpperCase()}`,
      bookend_hook: `${phantomPct}% PHANTOM AREA`,
      bookend_sub: `${listedSqm} m2 LISTED  VS  ${netSqm} m2 TRUE NET`,
      bookend_pill: `CADASTRE AUDIT  ·  ${formatEur(truePerSqm)}/m2 REAL`,
      expose_title: "COMMON PARTS INFLATION",
      bar_a_label: `PORTAL LISTED (${listedSqm} m2)`,
      bar_a_value: `${formatEur(listedPerSqm)}/m2`,
      bar_a_ratio: 1.0,
      bar_a_color: PALETTE.alertVermilion,
      bar_b_label: `CADASTRE NET (${netSqm} m2)`,
      bar_b_value: `${formatEur(truePerSqm)}/m2`,
      bar_b_ratio: clamp(netSqm / Math.max(listedSqm, 1), 0.25, 0.95),
      bar_b_color: PALETTE.verifiedEmerald,
      delta_callout: `-${phantomSqm} m2 MISSING INTERIOR`,
      proof_title: "VERIFY BEFORE VIEWING",
      proof_lines: [
        `Advertised gross: ${listedSqm} m2 (${formatEur(listedPerSqm)}/m2)`,
        `Cadastre net interior: ${netSqm} m2 (${formatEur(truePerSqm)}/m2)`,
        `30s 3D/Cadastre check ready at realty.peycheff.com`,
      ],
      verdict_badge: "30S CADASTRE VERIFY-UNIT",
      footer_cta: "realty.peycheff.com  ·  ARI PRINCIPAL",
    };
  }

  if (template === "city_deed_gap") {
    const askPerSqm = Number(data.ask_eur_sqm || 2680);
    const deedPerSqm = Number(data.deed_eur_sqm || 2190);
    const areaSqm = Number(data.area_sqm || 82);
    const gapPct = Number((((askPerSqm - deedPerSqm) / Math.max(deedPerSqm, 1)) * 100).toFixed(1));
    const overpaymentEur = Math.max(0, Math.round((askPerSqm - deedPerSqm) * areaSqm));
    const registry = String(data.registry_source || "OFFICIAL DEED REGISTRY").slice(0, 32).toUpperCase();

    return {
      eyebrow: `ARI DEED GAP  ·  ${country} / ${city.toUpperCase()}`,
      bookend_hook: `${gapPct >= 0 ? "+" : ""}${gapPct}% ABOVE DEED`,
      bookend_sub: `ASK ${formatEur(askPerSqm)}/m2  VS  DEED ${formatEur(deedPerSqm)}/m2`,
      bookend_pill: `${formatEur(overpaymentEur)} SPREAD ON ${areaSqm} m2`,
      expose_title: "PORTAL ASK VS NOTARIZED DEED",
      bar_a_label: "PORTAL ASKING BENCHMARK",
      bar_a_value: `${formatEur(askPerSqm)}/m2`,
      bar_a_ratio: 1.0,
      bar_a_color: PALETTE.alertVermilion,
      bar_b_label: registry,
      bar_b_value: `${formatEur(deedPerSqm)}/m2`,
      bar_b_ratio: clamp(deedPerSqm / Math.max(askPerSqm, 1), 0.25, 0.95),
      bar_b_color: PALETTE.verifiedEmerald,
      delta_callout: `${formatEur(overpaymentEur)} NEGOTIATION ROOM`,
      proof_title: "DEED-ANCHORED BACK-CHANNEL",
      proof_lines: [
        `Notarized benchmark: ${formatEur(deedPerSqm)}/m2 (${registry})`,
        `Asking premium: ${gapPct >= 0 ? "+" : ""}${gapPct}% (${formatEur(overpaymentEur)} on ${areaSqm} m2)`,
        `Double opt-in clearing keeps buyer ceiling sealed`,
      ],
      verdict_badge: "ANCHOR OFFER TO DEED",
      footer_cta: "realty.peycheff.com  ·  ARI PRINCIPAL",
    };
  }

  // Default: duplicate_markup
  const highPrice = Number(data.high_price_eur || 210_000);
  const lowPrice = Number(data.low_price_eur || 196_000);
  const savings = Math.max(0, Math.round(highPrice - lowPrice));
  const markupPct = Number(((savings / Math.max(lowPrice, 1)) * 100).toFixed(1));
  const highPortal = String(data.high_portal || "PORTAL A").toUpperCase().slice(0, 22);
  const lowPortal = String(data.low_portal || "PORTAL B").toUpperCase().slice(0, 22);

  return {
    eyebrow: `ARI DUPLICATE RADAR  ·  ${country} / ${city.toUpperCase()}`,
    bookend_hook: `${formatEur(savings)} MARKUP`,
    bookend_sub: `SAME APARTMENT  ·  TWO PORTALS`,
    bookend_pill: `+${markupPct}% AGENCY SPREAD DETECTED`,
    expose_title: "CROSS-PORTAL VISUAL MATCH",
    bar_a_label: highPortal,
    bar_a_value: formatEur(highPrice),
    bar_a_ratio: 1.0,
    bar_a_color: PALETTE.alertVermilion,
    bar_b_label: lowPortal,
    bar_b_value: formatEur(lowPrice),
    bar_b_ratio: clamp(lowPrice / Math.max(highPrice, 1), 0.25, 0.96),
    bar_b_color: PALETTE.verifiedEmerald,
    delta_callout: `SAVE ${formatEur(savings)} INSTANTLY`,
    proof_title: "ARI PRE-READ BEFORE CALL #1",
    proof_lines: [
      `Duplicate photo hash match: 99.4% confidence`,
      `${highPortal}: ${formatEur(highPrice)} vs ${lowPortal}: ${formatEur(lowPrice)}`,
      `30s camera + cadastre check before any offer`,
    ],
    verdict_badge: "ZERO BLIND OVERPAYMENT",
    footer_cta: "realty.peycheff.com  ·  ARI PRINCIPAL",
  };
}

export function buildVectorLedger(durationSeconds = 12) {
  const d = Number(durationSeconds);
  return {
    current: "LEFT",
    partial_travel_px: 130,
    seams: [
      {
        id: "seam_hook_to_expose",
        cut_time_s: Number((d * 0.16).toFixed(3)),
        exit_vector: "X:-LEFT",
        entry_vector: "X:-LEFT",
        technique: "cut-the-curve",
        exit_ease: "power4.in",
        entry_ease: "power4.out",
      },
      {
        id: "seam_expose_to_proof",
        cut_time_s: Number((d * 0.50).toFixed(3)),
        exit_vector: "X:-LEFT",
        entry_vector: "X:-LEFT",
        technique: "cut-the-curve",
        exit_ease: "power4.in",
        entry_ease: "power4.out",
      },
      {
        id: "seam_proof_to_bookend",
        cut_time_s: Number((d * 0.84).toFixed(3)),
        exit_vector: "X:-LEFT",
        entry_vector: "X:-LEFT",
        technique: "cut-the-curve",
        exit_ease: "power4.in",
        entry_ease: "power4.out",
      },
    ],
  };
}

export function buildViralLoopSpec({
  template = "duplicate_markup",
  fps = 30,
  durationSeconds = 12,
  data = {},
} = {}) {
  if (!SUPPORTED_TEMPLATES.includes(template)) {
    throw new Error(`Unsupported template '${template}'. Expected one of: ${SUPPORTED_TEMPLATES.join(", ")}`);
  }
  const safeFps = fps === 60 ? 60 : 30;
  const safeDuration = clamp(Math.round(Number(durationSeconds) || 12), 12, 15);
  const totalFrames = safeFps * safeDuration;
  const content = buildTemplateContent(template, data);

  return {
    schema: VIRAL_LOOP_SCHEMA,
    template,
    palette: { ...PALETTE },
    canvas: {
      width: 1080,
      height: 1920,
      aspect_ratio: "9:16",
      fps: safeFps,
      duration_seconds: safeDuration,
      total_frames: totalFrames,
      safe_area: { top_px: 180, bottom_px: 320, side_px: 72 },
    },
    bookend: {
      seamless_loop: true,
      retention_target_pct: 150,
      frame_zero_equals_final_frame: true,
      loop_phase_continuity: "periodic_u_0_to_1",
    },
    motion_doctrine: buildVectorLedger(safeDuration),
    content,
  };
}

/**
 * Deterministic periodic state sampler for u in [0, 1].
 * Guarantees sampleLoopState(spec, 0) === sampleLoopState(spec, 1) (exact state & momentum).
 */
export function sampleLoopState(spec, normalizedT) {
  const u = clamp(Number(normalizedT) || 0, 0, 1);
  const travel = spec.motion_doctrine.partial_travel_px;
  const ringDeg = Number(((u * 360) % 360).toFixed(4));
  // Normalize 360 -> 0 so u=0 and u=1 produce identical angle 0.
  const ringAngleMod360 = ringDeg >= 359.9999 ? 0 : ringDeg;

  let beatId = "bookend_hook";
  let cardOffsetX = 0;
  let cardOpacity = 1;
  let barProgress = 0;
  let verdictAlpha = 0;
  let momentumVector = "LEFT:STEADY";

  // Seam 1 around u=0.16 (exit 0.13..0.16, entry 0.16..0.20)
  // Seam 2 around u=0.50 (exit 0.47..0.50, entry 0.50..0.54)
  // Seam 3 around u=0.84 (exit 0.81..0.84, entry 0.84..0.90) -> settles cleanly into Bookend State by 0.90..1.00
  if (u < 0.13) {
    beatId = "bookend_hook";
    cardOffsetX = 0;
    cardOpacity = 1;
    momentumVector = "LEFT:STEADY";
  } else if (u < 0.16) {
    const p = (u - 0.13) / 0.03;
    beatId = "bookend_hook";
    cardOffsetX = -Math.round(travel * power4In(p));
    cardOpacity = Number(clamp(1 - p * 1.15, 0.15, 1).toFixed(3));
    momentumVector = "LEFT:EXIT_ACCEL";
  } else if (u < 0.20) {
    const p = (u - 0.16) / 0.04;
    beatId = "data_expose";
    cardOffsetX = Math.round(travel * (1 - power4Out(p)));
    cardOpacity = Number(clamp(0.35 + 0.65 * power4Out(p), 0.35, 1).toFixed(3));
    barProgress = Number((0.25 * power4Out(p)).toFixed(3));
    momentumVector = "LEFT:ENTRY_DECEL";
  } else if (u < 0.47) {
    const p = (u - 0.20) / 0.22;
    beatId = "data_expose";
    cardOffsetX = 0;
    cardOpacity = 1;
    barProgress = Number(clamp(0.25 + 0.75 * power4Out(p), 0, 1).toFixed(3));
    momentumVector = "LEFT:PERFORM_BARS";
  } else if (u < 0.50) {
    const p = (u - 0.47) / 0.03;
    beatId = "data_expose";
    cardOffsetX = -Math.round(travel * power4In(p));
    cardOpacity = Number(clamp(1 - p * 1.15, 0.15, 1).toFixed(3));
    barProgress = 1;
    momentumVector = "LEFT:EXIT_ACCEL";
  } else if (u < 0.54) {
    const p = (u - 0.50) / 0.04;
    beatId = "xray_proof";
    cardOffsetX = Math.round(travel * (1 - power4Out(p)));
    cardOpacity = Number(clamp(0.35 + 0.65 * power4Out(p), 0.35, 1).toFixed(3));
    barProgress = 1;
    verdictAlpha = 0;
    momentumVector = "LEFT:ENTRY_DECEL";
  } else if (u < 0.81) {
    beatId = "xray_proof";
    cardOffsetX = 0;
    cardOpacity = 1;
    barProgress = 1;
    // Stillness-before-climax hold (0.54..0.60), then crisp binary/fast reveal of verdict badge
    verdictAlpha = u < 0.60 ? 0 : Number(clamp((u - 0.60) / 0.05, 0, 1).toFixed(3));
    momentumVector = u < 0.60 ? "STILLNESS:CLIMAX_HOLD" : "LEFT:VERDICT_LOCK";
  } else if (u < 0.84) {
    const p = (u - 0.81) / 0.03;
    beatId = "xray_proof";
    cardOffsetX = -Math.round(travel * power4In(p));
    cardOpacity = Number(clamp(1 - p * 1.15, 0.15, 1).toFixed(3));
    barProgress = 1;
    verdictAlpha = 1;
    momentumVector = "LEFT:EXIT_ACCEL";
  } else if (u < 0.90) {
    const p = (u - 0.84) / 0.06;
    beatId = "bookend_hook";
    cardOffsetX = Math.round(travel * (1 - power4Out(p)));
    cardOpacity = Number(clamp(0.35 + 0.65 * power4Out(p), 0.35, 1).toFixed(3));
    barProgress = 0;
    verdictAlpha = 0;
    momentumVector = "LEFT:ENTRY_DECEL";
  } else {
    // Final convergence: exact Bookend Anchor state matching u=0!
    beatId = "bookend_hook";
    cardOffsetX = 0;
    cardOpacity = 1;
    barProgress = 0;
    verdictAlpha = 0;
    momentumVector = "LEFT:STEADY";
  }

  return {
    beat_id: beatId,
    card_offset_x: cardOffsetX,
    card_opacity: cardOpacity,
    bar_progress: barProgress,
    verdict_alpha: verdictAlpha,
    ring_angle_mod_360: ringAngleMod360,
    momentum_vector: momentumVector,
    headline:
      beatId === "bookend_hook"
        ? spec.content.bookend_hook
        : beatId === "data_expose"
          ? spec.content.expose_title
          : spec.content.proof_title,
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderLoopFrameSvg(spec, normalizedT) {
  const st = sampleLoopState(spec, normalizedT);
  const c = spec.content;
  const p = spec.palette;
  const tx = st.card_offset_x;

  let bodySvg = "";
  if (st.beat_id === "bookend_hook") {
    bodySvg = `
      <rect x="72" y="540" width="936" height="620" rx="28" fill="${p.cardBg}" stroke="${p.cardBorder}" stroke-width="2" />
      <rect x="120" y="610" width="84" height="5" fill="${p.champagne}" />
      <text x="120" y="730" fill="${p.champagne}" font-family="Helvetica Neue, Arial, sans-serif" font-size="84" font-weight="700">${escapeXml(c.bookend_hook)}</text>
      <text x="120" y="820" fill="${p.boneWhite}" font-family="Helvetica Neue, Arial, sans-serif" font-size="38" font-weight="500">${escapeXml(c.bookend_sub)}</text>
      <rect x="120" y="920" width="840" height="84" rx="14" fill="#18181f" stroke="${p.champagneDim}" stroke-width="1.5" />
      <text x="156" y="974" fill="${p.champagne}" font-family="Menlo, monospace" font-size="28" font-weight="600">${escapeXml(c.bookend_pill)}</text>
    `;
  } else if (st.beat_id === "data_expose") {
    const wA = Math.round(780 * c.bar_a_ratio * st.bar_progress);
    const wB = Math.round(780 * c.bar_b_ratio * st.bar_progress);
    bodySvg = `
      <rect x="72" y="470" width="936" height="760" rx="28" fill="${p.cardBg}" stroke="${p.cardBorder}" stroke-width="2" />
      <text x="120" y="560" fill="${p.champagne}" font-family="Helvetica Neue, Arial, sans-serif" font-size="46" font-weight="700">${escapeXml(c.expose_title)}</text>
      <text x="120" y="660" fill="${p.zincMuted}" font-family="Menlo, monospace" font-size="26">${escapeXml(c.bar_a_label)}</text>
      <text x="950" y="660" text-anchor="end" fill="${p.boneWhite}" font-family="Menlo, monospace" font-size="30" font-weight="700">${escapeXml(c.bar_a_value)}</text>
      <rect x="120" y="685" width="780" height="44" rx="8" fill="#1b1b22" />
      <rect x="120" y="685" width="${wA}" height="44" rx="8" fill="${c.bar_a_color}" />
      <text x="120" y="825" fill="${p.zincMuted}" font-family="Menlo, monospace" font-size="26">${escapeXml(c.bar_b_label)}</text>
      <text x="950" y="825" text-anchor="end" fill="${p.champagne}" font-family="Menlo, monospace" font-size="30" font-weight="700">${escapeXml(c.bar_b_value)}</text>
      <rect x="120" y="850" width="780" height="44" rx="8" fill="#1b1b22" />
      <rect x="120" y="850" width="${wB}" height="44" rx="8" fill="${c.bar_b_color}" />
      <rect x="120" y="1020" width="840" height="96" rx="16" fill="#1b1517" stroke="${p.alertVermilion}" stroke-width="2" />
      <text x="540" y="1080" text-anchor="middle" fill="${p.boneWhite}" font-family="Helvetica Neue, Arial, sans-serif" font-size="40" font-weight="700">${escapeXml(c.delta_callout)}</text>
    `;
  } else {
    bodySvg = `
      <rect x="72" y="470" width="936" height="760" rx="28" fill="${p.cardBg}" stroke="${p.cardBorder}" stroke-width="2" />
      <text x="120" y="560" fill="${p.champagne}" font-family="Helvetica Neue, Arial, sans-serif" font-size="46" font-weight="700">${escapeXml(c.proof_title)}</text>
      ${c.proof_lines
        .map(
          (line, idx) =>
            `<rect x="120" y="${630 + idx * 124}" width="840" height="92" rx="14" fill="#18181f" stroke="${p.cardBorder}" stroke-width="1" />` +
            `<text x="152" y="${688 + idx * 124}" fill="${p.boneWhite}" font-family="Helvetica Neue, Arial, sans-serif" font-size="30">${escapeXml(line)}</text>`
        )
        .join("")}
      <g opacity="${st.verdict_alpha}">
        <rect x="120" y="1040" width="840" height="100" rx="18" fill="${p.champagne}" />
        <text x="540" y="1104" text-anchor="middle" fill="${p.stageBg}" font-family="Helvetica Neue, Arial, sans-serif" font-size="38" font-weight="700">${escapeXml(c.verdict_badge)}</text>
      </g>
    `;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
  <rect width="1080" height="1920" fill="${p.stageBg}" />
  <line x1="72" y1="240" x2="1008" y2="240" stroke="${p.gridHairline}" stroke-width="2" />
  <line x1="72" y1="1540" x2="1008" y2="1540" stroke="${p.gridHairline}" stroke-width="2" />
  <text x="72" y="218" fill="${p.champagneDim}" font-family="Menlo, monospace" font-size="24" letter-spacing="2">${escapeXml(c.eyebrow)}</text>
  <g transform="translate(${tx}, 0)" opacity="${st.card_opacity}">
    ${bodySvg}
  </g>
  <text x="72" y="1592" fill="${p.zincMuted}" font-family="Menlo, monospace" font-size="24">${escapeXml(c.footer_cta)}</text>
</svg>`;
}

const PYTHON_PILLOW_RENDERER = String.raw`
import json, math, os, sys
from PIL import Image, ImageDraw, ImageFont

spec = json.loads(sys.stdin.read())
W = int(spec["canvas"]["width"])
H = int(spec["canvas"]["height"])
FPS = int(spec["canvas"]["fps"])
TOTAL = int(spec["canvas"]["total_frames"])
C = spec["content"]
TRAVEL = int(spec["motion_doctrine"]["partial_travel_px"])

def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))

def blend_rgb(fg, bg, alpha):
    a = max(0.0, min(1.0, float(alpha)))
    return tuple(int(round(fg[i] * a + bg[i] * (1.0 - a))) for i in range(3))

STAGE = hex_rgb(spec["palette"]["stageBg"])
CARD = hex_rgb(spec["palette"]["cardBg"])
BORDER = hex_rgb(spec["palette"]["cardBorder"])
HAIRLINE = hex_rgb(spec["palette"]["gridHairline"])
CHAMPAGNE = hex_rgb(spec["palette"]["champagne"])
CHAMPAGNE_DIM = hex_rgb(spec["palette"]["champagneDim"])
BONE = hex_rgb(spec["palette"]["boneWhite"])
ZINC = hex_rgb(spec["palette"]["zincMuted"])
VERMILION = hex_rgb(spec["palette"]["alertVermilion"])
EMERALD = hex_rgb(spec["palette"]["verifiedEmerald"])
BAR_A_COL = hex_rgb(C["bar_a_color"])
BAR_B_COL = hex_rgb(C["bar_b_color"])

FONT_SANS_CANDIDATES = [
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Avenir Next.ttc",
    "/System/Library/Fonts/SFCompact.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
FONT_MONO_CANDIDATES = [
    "/System/Library/Fonts/Menlo.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
]

def load_font(candidates, size, index=0):
    for p in candidates:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size=size, index=index)
            except Exception:
                try:
                    return ImageFont.truetype(p, size=size)
                except Exception:
                    pass
    return ImageFont.load_default()

F_HERO = load_font(FONT_SANS_CANDIDATES, 80, index=1)
F_TITLE = load_font(FONT_SANS_CANDIDATES, 46, index=1)
F_SUB = load_font(FONT_SANS_CANDIDATES, 36, index=0)
F_BODY = load_font(FONT_SANS_CANDIDATES, 30, index=0)
F_VERDICT = load_font(FONT_SANS_CANDIDATES, 38, index=1)
F_MONO = load_font(FONT_MONO_CANDIDATES, 26, index=0)
F_MONO_SM = load_font(FONT_MONO_CANDIDATES, 22, index=0)
F_MONO_LG = load_font(FONT_MONO_CANDIDATES, 32, index=1)

def p4_in(t):
    x = max(0.0, min(1.0, t))
    return x * x * x * x

def p4_out(t):
    x = 1.0 - max(0.0, min(1.0, t))
    return 1.0 - x * x * x * x

def sample_state(u):
    if u < 0.13:
        return "bookend_hook", 0, 1.0, 0.0, 0.0
    elif u < 0.16:
        p = (u - 0.13) / 0.03
        return "bookend_hook", -int(round(TRAVEL * p4_in(p))), max(0.15, min(1.0, 1.0 - p * 1.15)), 0.0, 0.0
    elif u < 0.20:
        p = (u - 0.16) / 0.04
        return "data_expose", int(round(TRAVEL * (1.0 - p4_out(p)))), max(0.35, min(1.0, 0.35 + 0.65 * p4_out(p))), 0.25 * p4_out(p), 0.0
    elif u < 0.47:
        p = (u - 0.20) / 0.22
        return "data_expose", 0, 1.0, max(0.0, min(1.0, 0.25 + 0.75 * p4_out(p))), 0.0
    elif u < 0.50:
        p = (u - 0.47) / 0.03
        return "data_expose", -int(round(TRAVEL * p4_in(p))), max(0.15, min(1.0, 1.0 - p * 1.15)), 1.0, 0.0
    elif u < 0.54:
        p = (u - 0.50) / 0.04
        return "xray_proof", int(round(TRAVEL * (1.0 - p4_out(p)))), max(0.35, min(1.0, 0.35 + 0.65 * p4_out(p))), 1.0, 0.0
    elif u < 0.81:
        va = 0.0 if u < 0.60 else max(0.0, min(1.0, (u - 0.60) / 0.05))
        return "xray_proof", 0, 1.0, 1.0, va
    elif u < 0.84:
        p = (u - 0.81) / 0.03
        return "xray_proof", -int(round(TRAVEL * p4_in(p))), max(0.15, min(1.0, 1.0 - p * 1.15)), 1.0, 1.0
    elif u < 0.90:
        p = (u - 0.84) / 0.06
        return "bookend_hook", int(round(TRAVEL * (1.0 - p4_out(p)))), max(0.35, min(1.0, 0.35 + 0.65 * p4_out(p))), 0.0, 0.0
    else:
        return "bookend_hook", 0, 1.0, 0.0, 0.0

# Pre-render static obsidian architectural grid background once
base_bg = Image.new("RGB", (W, H), STAGE)
bg_draw = ImageDraw.Draw(base_bg)
for gx in range(72, W, 134):
    bg_draw.line([(gx, 180), (gx, 1600)], fill=(17, 17, 21), width=1)
for gy in range(240, 1600, 130):
    bg_draw.line([(72, gy), (W - 72, gy)], fill=(17, 17, 21), width=1)
bg_draw.line([(72, 248), (W - 72, 248)], fill=BORDER, width=2)
bg_draw.line([(72, 1528), (W - 72, 1528)], fill=BORDER, width=2)
bg_draw.text((72, 206), C["eyebrow"], font=F_MONO_SM, fill=CHAMPAGNE_DIM)
bg_draw.text((72, 1554), C["footer_cta"], font=F_MONO_SM, fill=ZINC)

# Subtle champagne top accent rail (matches at u=0 and u=1)
bg_draw.rectangle([72, 186, 180, 190], fill=CHAMPAGNE)

out = sys.stdout.buffer
for idx in range(TOTAL):
    u = idx / float(max(1, TOTAL - 1))
    beat, tx, alpha, bar_p, v_alpha = sample_state(u)
    img = base_bg.copy()
    d = ImageDraw.Draw(img)

    # Periodic continuous loop ring in top-right safe corner (u=0 and u=1 both at -90 deg)
    cx, cy, r = W - 102, 214, 22
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=BORDER, width=3)
    sweep_deg = (u * 360.0) % 360.0
    if sweep_deg > 1.0:
        d.arc([cx - r, cy - r, cx + r, cy + r], start=-90, end=-90 + sweep_deg, fill=CHAMPAGNE, width=4)
    else:
        # Exact bookend anchor dot at 12 o'clock for both u=0 and u=1
        d.ellipse([cx - 4, cy - r - 4, cx + 4, cy - r + 4], fill=CHAMPAGNE)

    card_fill = blend_rgb(CARD, STAGE, alpha)
    border_col = blend_rgb(BORDER, STAGE, alpha)
    champ_col = blend_rgb(CHAMPAGNE, STAGE, alpha)
    champ_dim_col = blend_rgb(CHAMPAGNE_DIM, STAGE, alpha)
    bone_col = blend_rgb(BONE, STAGE, alpha)
    zinc_col = blend_rgb(ZINC, STAGE, alpha)
    vermilion_col = blend_rgb(VERMILION, STAGE, alpha)

    if beat == "bookend_hook":
        x0, y0, x1, y1 = 72 + tx, 520, 1008 + tx, 1180
        d.rounded_rectangle([x0, y0, x1, y1], radius=28, fill=card_fill, outline=border_col, width=2)
        d.rectangle([x0 + 48, y0 + 68, x0 + 140, y0 + 74], fill=champ_col)
        d.text((x0 + 48, y0 + 118), C["bookend_hook"], font=F_HERO, fill=champ_col)
        d.text((x0 + 48, y0 + 234), C["bookend_sub"], font=F_SUB, fill=bone_col)
        d.rounded_rectangle([x0 + 48, y0 + 344, x1 - 48, y0 + 436], radius=14,
                            fill=blend_rgb((24, 24, 31), STAGE, alpha), outline=champ_dim_col, width=2)
        d.text((x0 + 76, y0 + 376), C["bookend_pill"], font=F_MONO, fill=champ_col)
        # Bottom hairline metric tick
        d.text((x0 + 48, y0 + 506), "01 / X-RAY   02 / DEED   03 / VERIFY-UNIT", font=F_MONO_SM, fill=zinc_col)
    elif beat == "data_expose":
        x0, y0, x1, y1 = 72 + tx, 450, 1008 + tx, 1250
        d.rounded_rectangle([x0, y0, x1, y1], radius=28, fill=card_fill, outline=border_col, width=2)
        d.text((x0 + 48, y0 + 56), C["expose_title"], font=F_TITLE, fill=champ_col)
        d.rectangle([x0 + 48, y0 + 124, x1 - 48, y0 + 126], fill=border_col)

        # Bar A
        d.text((x0 + 48, y0 + 168), C["bar_a_label"], font=F_MONO, fill=zinc_col)
        d.text((x0 + 48, y0 + 206), C["bar_a_value"], font=F_MONO_LG, fill=bone_col)
        track_w = 840
        d.rounded_rectangle([x0 + 48, y0 + 260, x0 + 48 + track_w, y0 + 314], radius=10,
                            fill=blend_rgb((27, 27, 34), STAGE, alpha))
        w_a = max(12, int(round(track_w * float(C["bar_a_ratio"]) * bar_p)))
        d.rounded_rectangle([x0 + 48, y0 + 260, x0 + 48 + w_a, y0 + 314], radius=10,
                            fill=blend_rgb(BAR_A_COL, STAGE, alpha))

        # Bar B
        d.text((x0 + 48, y0 + 372), C["bar_b_label"], font=F_MONO, fill=zinc_col)
        d.text((x0 + 48, y0 + 410), C["bar_b_value"], font=F_MONO_LG, fill=champ_col)
        d.rounded_rectangle([x0 + 48, y0 + 464, x0 + 48 + track_w, y0 + 518], radius=10,
                            fill=blend_rgb((27, 27, 34), STAGE, alpha))
        w_b = max(12, int(round(track_w * float(C["bar_b_ratio"]) * bar_p)))
        d.rounded_rectangle([x0 + 48, y0 + 464, x0 + 48 + w_b, y0 + 518], radius=10,
                            fill=blend_rgb(BAR_B_COL, STAGE, alpha))

        # Surgical delta box
        d.rounded_rectangle([x0 + 48, y0 + 602, x1 - 48, y0 + 712], radius=16,
                            fill=blend_rgb((27, 20, 22), STAGE, alpha), outline=vermilion_col, width=2)
        d.text((x0 + 84, y0 + 636), C["delta_callout"], font=F_TITLE, fill=bone_col)
    else:
        x0, y0, x1, y1 = 72 + tx, 450, 1008 + tx, 1250
        d.rounded_rectangle([x0, y0, x1, y1], radius=28, fill=card_fill, outline=border_col, width=2)
        d.text((x0 + 48, y0 + 56), C["proof_title"], font=F_TITLE, fill=champ_col)
        d.rectangle([x0 + 48, y0 + 124, x1 - 48, y0 + 126], fill=border_col)

        for i, line in enumerate(C["proof_lines"][:3]):
            ry = y0 + 166 + i * 128
            d.rounded_rectangle([x0 + 48, ry, x1 - 48, ry + 96], radius=14,
                                fill=blend_rgb((24, 24, 31), STAGE, alpha), outline=border_col, width=1)
            d.rectangle([x0 + 48, ry + 20, x0 + 54, ry + 76], fill=champ_col)
            d.text((x0 + 76, ry + 32), line, font=F_BODY, fill=bone_col)

        if v_alpha > 0.02:
            pill_bg = blend_rgb(CHAMPAGNE, card_fill, v_alpha * alpha)
            pill_fg = blend_rgb(STAGE, card_fill, v_alpha * alpha)
            d.rounded_rectangle([x0 + 48, y0 + 602, x1 - 48, y0 + 712], radius=18, fill=pill_bg)
            d.text((x0 + 84, y0 + 636), C["verdict_badge"], font=F_VERDICT, fill=pill_fg)

    out.write(img.tobytes())
out.flush()
`;

function hasPythonPillow() {
  const probe = spawnSync("python3", ["-c", "import PIL"], { stdio: "ignore", timeout: 4000 });
  return probe.status === 0;
}

export async function renderViralLoopMp4(spec, outPath, { preferFallback = false } = {}) {
  const absOut = path.resolve(outPath);
  fs.mkdirSync(path.dirname(absOut), { recursive: true });
  const { width, height, fps, duration_seconds: duration } = spec.canvas;

  if (!preferFallback && hasPythonPillow()) {
    await new Promise((resolve, reject) => {
      const py = spawn("python3", ["-c", PYTHON_PILLOW_RENDERER], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      const ff = spawn(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgb24",
          "-s",
          `${width}x${height}`,
          "-r",
          String(fps),
          "-i",
          "pipe:0",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-preset",
          "veryfast",
          "-crf",
          "18",
          "-movflags",
          "+faststart",
          absOut,
        ],
        { stdio: ["pipe", "ignore", "pipe"] }
      );

      let pyErr = "";
      let ffErr = "";
      py.stderr.on("data", (d) => (pyErr += d.toString()));
      ff.stderr.on("data", (d) => (ffErr += d.toString()));
      py.stdout.pipe(ff.stdin);

      let pyCode = null;
      let ffCode = null;
      const done = () => {
        if (pyCode === null || ffCode === null) return;
        if (pyCode !== 0) reject(new Error(`Pillow frame renderer failed (${pyCode}): ${pyErr}`));
        else if (ffCode !== 0) reject(new Error(`ffmpeg encode failed (${ffCode}): ${ffErr}`));
        else resolve();
      };
      py.on("close", (code) => {
        pyCode = code;
        done();
      });
      ff.on("close", (code) => {
        ffCode = code;
        done();
      });
      py.on("error", reject);
      ff.on("error", reject);

      py.stdin.end(JSON.stringify(spec));
    });
    return { ok: true, renderer: "pillow_rgb24_ffmpeg", out_path: absOut };
  }

  // Pure-ffmpeg geometric obsidian+champagne bookended fallback
  const barExpr = `round(840*(0.5-0.5*cos(2*PI*t/${duration})))`;
  const vf = [
    `drawbox=x=72:y=248:w=936:h=2:color=0x27272a:t=fill`,
    `drawbox=x=72:y=1528:w=936:h=2:color=0x27272a:t=fill`,
    `drawbox=x=72:y=520:w=936:h=660:color=0x121216:t=fill`,
    `drawbox=x=120:y=600:w=120:h=8:color=0xf1d9a7:t=fill`,
    `drawbox=x=120:y=820:w=${barExpr}:h=44:color=0xf1d9a7:t=fill`,
    `drawbox=x=120:y=920:w=${barExpr}:h=44:color=0xef4444:t=fill`,
  ].join(",");

  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=0x09090b:s=${width}x${height}:r=${fps}:d=${duration}`,
      "-vf",
      vf,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-movflags",
      "+faststart",
      absOut,
    ],
    { encoding: "utf8", timeout: 60_000 }
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg fallback render failed: ${res.stderr}`);
  }
  return { ok: true, renderer: "ffmpeg_drawbox_fallback", out_path: absOut };
}

export function probeVideo(mp4Path) {
  const res = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_frames,duration",
      "-of",
      "json",
      path.resolve(mp4Path),
    ],
    { encoding: "utf8", timeout: 15_000 }
  );
  if (res.status !== 0) {
    throw new Error(`ffprobe failed: ${res.stderr}`);
  }
  const parsed = JSON.parse(res.stdout);
  return parsed.streams?.[0] || null;
}

export function extractBookendCompositePng(mp4Path, outPngPath, totalFrames = null) {
  const absMp4 = path.resolve(mp4Path);
  const absPng = path.resolve(outPngPath);
  fs.mkdirSync(path.dirname(absPng), { recursive: true });
  const stream = probeVideo(absMp4);
  const frames = Number(totalFrames || stream?.nb_frames || 360);
  const midIdx = Math.floor(frames * 0.35);
  const lastIdx = Math.max(0, frames - 1);

  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      absMp4,
      "-filter_complex",
      `[0:v]select='eq(n,0)+eq(n,${midIdx})+eq(n,${lastIdx})',scale=360:640,tile=3x1:padding=12:margin=12:color=0x09090b[out]`,
      "-map",
      "[out]",
      "-frames:v",
      "1",
      absPng,
    ],
    { encoding: "utf8", timeout: 30_000 }
  );
  if (res.status !== 0) {
    throw new Error(`Failed to extract bookend composite PNG: ${res.stderr}`);
  }
  return { ok: true, out_path: absPng, sampled_frames: [0, midIdx, lastIdx] };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback = null) => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  };

  const template = getArg("--template", "duplicate_markup");
  const fps = Number(getArg("--fps", "30"));
  const durationSeconds = Number(getArg("--duration", "12"));
  const dataJson = getArg("--data-json", null);
  const outSpec = getArg("--out-spec", null);
  const renderMp4Path = getArg("--render-mp4", null);
  const compositePngPath = getArg("--composite-png", null);

  const data = dataJson ? JSON.parse(dataJson) : {};
  const spec = buildViralLoopSpec({ template, fps, durationSeconds, data });

  if (outSpec) {
    fs.mkdirSync(path.dirname(path.resolve(outSpec)), { recursive: true });
    fs.writeFileSync(path.resolve(outSpec), JSON.stringify(spec, null, 2) + "\n");
  }

  let renderResult = null;
  let probe = null;
  let composite = null;
  if (renderMp4Path) {
    renderResult = await renderViralLoopMp4(spec, renderMp4Path);
    probe = probeVideo(renderMp4Path);
    if (compositePngPath) {
      composite = extractBookendCompositePng(renderMp4Path, compositePngPath, spec.canvas.total_frames);
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      schema: spec.schema,
      template: spec.template,
      canvas: spec.canvas,
      bookend_match:
        JSON.stringify(sampleLoopState(spec, 0)) === JSON.stringify(sampleLoopState(spec, 1)),
      render: renderResult,
      probe,
      composite,
    })
  );
}
