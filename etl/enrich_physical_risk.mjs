#!/usr/bin/env node
/**
 * Physical & Environmental Risk Enrichment Helpers + Live Smoke Probe
 *
 * Covers three open geospatial/physical-risk layers for global real estate screening:
 * 1. EFEHR Seismic Hazard Services (OpenAPI 3.1, ETH Zurich)
 * 2. EEA Discomap ArcGIS REST (Noise & Airbase layers)
 * 3. Overture Maps GeoParquet on S3 (DuckDB httpfs + spatial query templates)
 */

import dns from "node:dns";
import path from "node:path";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const UA = "realty-agent-kit/2.1 (+https://github.com/peycheff-com/realty-agent-kit)";

export const EFEHR_OPENAPI_URL = "https://efehr-services.ethz.ch/hazard/api/openapi.json";
export const EFEHR_BASE_URL = "https://efehr-services.ethz.ch/hazard/api";
export const EEA_DISCOMAP_ROOT_URL = "https://noise.discomap.eea.europa.eu/arcgis/rest/services?f=pjson";
export const EEA_NOISE_FOLDER_URL = "https://noise.discomap.eea.europa.eu/arcgis/rest/services/Noise?f=pjson";
export const EEA_AIRBASE_FOLDER_URL = "https://noise.discomap.eea.europa.eu/arcgis/rest/services/Airbase?f=pjson";
export const OVERTURE_S3_BUCKET = "s3://overturemaps-us-west-2/release";

async function fetchJson(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: controller.signal,
    });
    const ok = res.ok;
    const data = ok ? await res.json() : null;
    return {
      url,
      httpStatus: res.status,
      reachable: ok,
      latencyMs: Date.now() - started,
      data,
    };
  } catch (err) {
    return {
      url,
      httpStatus: null,
      reachable: false,
      latencyMs: Date.now() - started,
      data: null,
      error: err?.message || "fetch_failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Build an EFEHR ESHM20 seismic hazard curve query URL for a WGS84 coordinate.
 */
export function buildEfehrHazardCurveUrl({ lat, lon, modelId = 81, imt = "PGA", soilType = "rock_vs30_800ms-1" }) {
  const params = new URLSearchParams({
    modelid: String(modelId),
    lon: String(lon),
    lat: String(lat),
    imt,
    soiltype: soilType,
    aggregationtype: "arithmetic",
  });
  return `${EFEHR_BASE_URL}/v1/curves?${params.toString()}`;
}

/**
 * Build an EEA Discomap ArcGIS REST identify URL for a WGS84 point.
 */
export function buildEeaDiscomapIdentifyUrl({
  servicePath = "Noise/END_Lden_2022_Agglomerations_Road/MapServer",
  lat,
  lon,
  tolerance = 2,
}) {
  const delta = 0.01;
  const extent = `${lon - delta},${lat - delta},${lon + delta},${lat + delta}`;
  const params = new URLSearchParams({
    f: "json",
    geometry: JSON.stringify({ x: lon, y: lat, spatialReference: { wkid: 4326 } }),
    geometryType: "esriGeometryPoint",
    sr: "4326",
    layers: "all",
    tolerance: String(tolerance),
    mapExtent: extent,
    imageDisplay: "400,400,96",
    returnGeometry: "false",
  });
  return `https://noise.discomap.eea.europa.eu/arcgis/rest/services/${servicePath}/identify?${params.toString()}`;
}

/**
 * Generate DuckDB SQL templates for querying Overture Maps GeoParquet on S3
 * around a property bounding box (buildings footprint + nearby places/amenities).
 */
export function buildOvertureDuckDbTemplates({ lat, lon, radiusDeg = 0.005, release = "2025-01-22.0" }) {
  const minLon = (lon - radiusDeg).toFixed(6);
  const maxLon = (lon + radiusDeg).toFixed(6);
  const minLat = (lat - radiusDeg).toFixed(6);
  const maxLat = (lat + radiusDeg).toFixed(6);

  return {
    release,
    bbox: { minLon: Number(minLon), maxLon: Number(maxLon), minLat: Number(minLat), maxLat: Number(maxLat) },
    buildingsSql: `INSTALL spatial; INSTALL httpfs; LOAD spatial; LOAD httpfs;
SET s3_region='us-west-2';
SELECT id, names.primary AS name, height, num_floors, class, ST_AsGeoJSON(geometry) AS geom_json
FROM read_parquet('${OVERTURE_S3_BUCKET}/${release}/theme=buildings/type=building/*', filename=true, hive_partitioning=1)
WHERE bbox.xmin <= ${maxLon} AND bbox.xmax >= ${minLon}
  AND bbox.ymin <= ${maxLat} AND bbox.ymax >= ${minLat}
LIMIT 100;`,
    placesSql: `INSTALL spatial; INSTALL httpfs; LOAD spatial; LOAD httpfs;
SET s3_region='us-west-2';
SELECT id, names.primary AS name, categories.primary AS category, confidence
FROM read_parquet('${OVERTURE_S3_BUCKET}/${release}/theme=places/type=place/*', filename=true, hive_partitioning=1)
WHERE bbox.xmin <= ${maxLon} AND bbox.xmax >= ${minLon}
  AND bbox.ymin <= ${maxLat} AND bbox.ymax >= ${minLat}
ORDER BY confidence DESC
LIMIT 50;`,
  };
}

/**
 * Run live smoke probes against EFEHR OpenAPI 3.1 and EEA Discomap REST services,
 * and return ready-to-run templates for a sample coordinate (default: Sofia, BG).
 */
export async function runPhysicalRiskProbe({ lat = 42.6977, lon = 23.3219 } = {}) {
  const [efehrSpec, eeaRoot, eeaNoise, eeaAir] = await Promise.all([
    fetchJson(EFEHR_OPENAPI_URL),
    fetchJson(EEA_DISCOMAP_ROOT_URL),
    fetchJson(EEA_NOISE_FOLDER_URL),
    fetchJson(EEA_AIRBASE_FOLDER_URL),
  ]);

  const efehrPaths = Object.keys(efehrSpec.data?.paths || {});
  const noiseServices = (eeaNoise.data?.services || []).map((s) => s.name);
  const airServices = (eeaAir.data?.services || []).map((s) => s.name);

  return {
    sampleCoordinate: { lat, lon },
    efehr: {
      url: EFEHR_OPENAPI_URL,
      httpStatus: efehrSpec.httpStatus,
      reachable: efehrSpec.reachable,
      latencyMs: efehrSpec.latencyMs,
      openapiVersion: efehrSpec.data?.openapi || null,
      title: efehrSpec.data?.info?.title || null,
      endpointCount: efehrPaths.length,
      samplePaths: efehrPaths.slice(0, 8),
      sampleCurveQueryUrl: buildEfehrHazardCurveUrl({ lat, lon }),
    },
    eeaDiscomap: {
      rootUrl: EEA_DISCOMAP_ROOT_URL,
      httpStatus: eeaRoot.httpStatus,
      reachable: eeaRoot.reachable,
      latencyMs: eeaRoot.latencyMs,
      foldersCount: (eeaRoot.data?.folders || []).length,
      noiseServiceCount: noiseServices.length,
      airbaseServiceCount: airServices.length,
      sampleNoiseServices: noiseServices.slice(0, 5),
      sampleAirbaseServices: airServices.slice(0, 5),
      sampleIdentifyUrl: buildEeaDiscomapIdentifyUrl({ lat, lon }),
    },
    overtureMaps: buildOvertureDuckDbTemplates({ lat, lon }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runPhysicalRiskProbe();
  console.log(JSON.stringify(result, null, 2));
}
