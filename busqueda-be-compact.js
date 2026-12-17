#!/usr/bin/env node
// busqueda-be-compact.js — Genera busqueda-be-data-3m.json (90 días actual + 90 días LY)
// Funciona en dos modos:
//   1. Desde fuente local: lee busqueda-be-data.json y recorta (si existe)
//   2. Incremental GA4: descarga solo los días que faltan y actualiza el compacto

const { BetaAnalyticsDataClient } = require("@google-analytics/data");
const fs   = require("fs");
const path = require("path");

const CREDENTIALS_PATH = path.join(__dirname, "ga4-credentials.json");
const PROPERTY_ID      = "347358752";
const PROP_MAP_PATH    = path.join(__dirname, "property-map.json");

const SRC      = path.join(__dirname, "busqueda-be-data.json");
const SRC_ALL  = path.join(__dirname, "busqueda-be-data-all.json");
const OUT      = path.join(__dirname, "busqueda-be-data-3m.json");
const OUT_ALL  = path.join(__dirname, "busqueda-be-data-all-3m.json");

const PROP_MAP = fs.existsSync(PROP_MAP_PATH)
  ? JSON.parse(fs.readFileSync(PROP_MAP_PATH, "utf8")) : {};

const DAYS = 90;   // ventana actual
const BUFFER = 5;  // días de margen para datos tardíos en GA4

function dateInt(iso) { return parseInt(iso.replace(/-/g, ""), 10); }
function intToIso(d) { const s = String(d); return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`; }
function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Rango "actual": excluyendo hoy y ayer (datos incompletos en GA4)
function currentWindow() {
  const to   = addDays(new Date().toISOString().slice(0, 10), -2);
  const from = addDays(to, -(DAYS - 1));
  return { from, to };
}
// Mismo rango pero un año antes
function lyWindow() {
  const cur = currentWindow();
  return { from: addDays(cur.from, -365), to: addDays(cur.to, -365) };
}

// ── Desde fuente local ─────────────────────────────────────────────────────
function compactFromLocal(srcPath, outPath, isAll) {
  if (!fs.existsSync(srcPath)) return false;
  const data = JSON.parse(fs.readFileSync(srcPath, "utf8"));

  const cur = currentWindow();
  const ly  = lyWindow();
  const curFrom = dateInt(cur.from), curTo = dateInt(cur.to);
  const lyFrom  = dateInt(ly.from),  lyTo  = dateInt(ly.to);

  const filtered = (data.rows || []).filter(r =>
    (r[0] >= curFrom && r[0] <= curTo) ||
    (r[0] >= lyFrom  && r[0] <= lyTo)
  );

  const out = { updated: data.updated, curFrom: cur.from, curTo: cur.to,
                lyFrom: ly.from, lyTo: ly.to, cols: data.cols, rows: filtered };
  fs.writeFileSync(outPath, JSON.stringify(out));
  const mb = (Buffer.byteLength(JSON.stringify(out)) / 1024 / 1024).toFixed(1);
  const curRows = filtered.filter(r => r[0] >= curFrom && r[0] <= curTo).length;
  const lyRows  = filtered.filter(r => r[0] >= lyFrom  && r[0] <= lyTo).length;
  console.log(`  ✅ ${path.basename(outPath)} — ${curRows} filas actuales + ${lyRows} LY (${mb} MB)`);
  return true;
}

// ── Parsers (mismos que busqueda-be-refresh.js) ───────────────────────────
function parseSearchUrl(url) {
  try {
    const qIdx = url.indexOf("?"); if (qIdx === -1) return null;
    const params = new URLSearchParams(url.slice(qIdx + 1));
    const label = (params.get("label") || "").trim();
    const checkin = params.get("checkin") || "", checkout = params.get("checkout") || "";
    if (!label || !checkin || !checkout) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkin) || !/^\d{4}-\d{2}-\d{2}$/.test(checkout)) return null;
    return { type: "zona", label, checkin, checkout,
             adults: parseInt(params.get("adults") || "0") || 0,
             children: parseInt(params.get("children") || "0") || 0,
             babies: parseInt(params.get("babies") || "0") || 0,
             fpa: params.get("fpa") === "pets" ? 1 : 0 };
  } catch(e) { return null; }
}
function parsePropertyUrl(url, pageTitle) {
  try {
    if (!url.includes("/property/")) return null;
    const qIdx = url.indexOf("?"); if (qIdx === -1) return null;
    const params = new URLSearchParams(url.slice(qIdx + 1));
    const checkin = params.get("checkin") || "", checkout = params.get("checkout") || "";
    if (!checkin && !checkout) return null;
    if (checkin && !/^\d{4}-\d{2}-\d{2}$/.test(checkin)) return null;
    if (checkout && !/^\d{4}-\d{2}-\d{2}$/.test(checkout)) return null;
    const label = (pageTitle || "").replace(/\s*·\s*Kampaoh\s*$/i, "").replace(/\s*\|\s*Kampaoh\s*$/i, "").trim();
    if (!label) return null;
    return { type: "propiedad", label, checkin: checkin || checkout, checkout: checkout || checkin,
             adults: parseInt(params.get("adults") || "0") || 0,
             children: parseInt(params.get("children") || "0") || 0,
             babies: parseInt(params.get("babies") || "0") || 0,
             fpa: params.get("fpa") === "pets" ? 1 : 0 };
  } catch(e) { return null; }
}

// ── Fetch de GA4 ───────────────────────────────────────────────────────────
async function fetchGA4Period(dateFrom, dateTo, isAll) {
  const client = new BetaAnalyticsDataClient({ keyFilename: CREDENTIALS_PATH });
  const pageSize = 10000;
  const baseFilter = [
    { filter: { fieldName: "eventName", stringFilter: { matchType: "EXACT", value: "page_view" } } },
    ...(!isAll ? [{ filter: { fieldName: "pageReferrer", stringFilter: { matchType: "CONTAINS", value: "booking.kampaoh.com" } } }] : []),
  ];

  async function fetchPages(extraFilter) {
    const allRows = []; let offset = 0;
    while (true) {
      const [res] = await client.runReport({
        property: `properties/${PROPERTY_ID}`,
        dimensions: [{ name: "pageLocation" }, { name: "date" }],
        metrics: [{ name: "activeUsers" }],
        dimensionFilter: { andGroup: { expressions: [...baseFilter, extraFilter] } },
        dateRanges: [{ startDate: dateFrom, endDate: dateTo }],
        limit: pageSize, offset,
      }, { timeout: 120000 });
      const rows = res.rows || [];
      rows.forEach(r => allRows.push(r));
      if (rows.length < pageSize) break;
      offset += pageSize;
    }
    return allRows;
  }

  async function fetchProps() {
    const allRows = []; let offset = 0;
    while (true) {
      const [res] = await client.runReport({
        property: `properties/${PROPERTY_ID}`,
        dimensions: [{ name: "pageLocation" }, { name: "date" }, { name: "pageTitle" }],
        metrics: [{ name: "activeUsers" }],
        dimensionFilter: { andGroup: { expressions: [
          ...baseFilter,
          { filter: { fieldName: "pageLocation", stringFilter: { matchType: "CONTAINS", value: "booking.kampaoh.com/property/" } } },
          { filter: { fieldName: "pageLocation", stringFilter: { matchType: "CONTAINS", value: "checkin=" } } },
        ]}},
        dateRanges: [{ startDate: dateFrom, endDate: dateTo }],
        limit: pageSize, offset,
      }, { timeout: 120000 });
      const rows = res.rows || [];
      rows.forEach(r => allRows.push(r));
      if (rows.length < pageSize) break;
      offset += pageSize;
    }
    return allRows;
  }

  const searchRaw = await fetchPages({
    filter: { fieldName: "pageLocation", stringFilter: { matchType: "CONTAINS", value: "booking.kampaoh.com/search?" } },
  });
  const propRaw = await fetchProps();

  const GENERIC_TITLES = new Set(["detalles del alojamiento","resultados de búsqueda","kampaoh","inicio","home","(not set)",""]);
  const titleMap = {};
  propRaw.forEach(row => {
    const url = row.dimensionValues[0].value, title = row.dimensionValues[2].value || "";
    const clean = title.replace(/\s*[·|]\s*Kampaoh\s*$/i, "").trim();
    if (!clean || GENERIC_TITLES.has(clean.toLowerCase())) return;
    try { const pk = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]; if (!titleMap[pk]) titleMap[pk] = clean; } catch(_) {}
  });

  const aggMap = {};
  searchRaw.forEach(row => {
    const url = row.dimensionValues[0].value, date = parseInt(row.dimensionValues[1].value);
    const count = parseInt(row.metricValues[0].value) || 0;
    const p = parseSearchUrl(url); if (!p) return;
    const key = `${p.type}|${date}|${p.label}|${p.checkin}|${p.checkout}|${p.adults}|${p.children}|${p.babies}|${p.fpa}`;
    if (!aggMap[key]) aggMap[key] = [date, p.type, p.label, p.checkin, p.checkout, p.adults, p.children, p.babies, p.fpa, 0];
    aggMap[key][9] += count;
  });
  propRaw.forEach(row => {
    const url = row.dimensionValues[0].value, date = parseInt(row.dimensionValues[1].value);
    const rawTitle = row.dimensionValues[2].value || "";
    const count = parseInt(row.metricValues[0].value) || 0;
    let resolvedTitle = rawTitle;
    try {
      const idMatch = url.match(/\/property\/(\d+)/);
      if (idMatch && PROP_MAP[idMatch[1]]) resolvedTitle = PROP_MAP[idMatch[1]] + " · Kampaoh";
      else {
        const cleanTitle = rawTitle.replace(/\s*[·|]\s*Kampaoh\s*$/i, "").trim();
        if (!cleanTitle || GENERIC_TITLES.has(cleanTitle.toLowerCase())) {
          const pk = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
          if (titleMap[pk]) resolvedTitle = titleMap[pk] + " · Kampaoh";
        }
      }
    } catch(_) {}
    const p = parsePropertyUrl(url, resolvedTitle); if (!p) return;
    const key = `${p.type}|${date}|${p.label}|${p.checkin}|${p.checkout}|${p.adults}|${p.children}|${p.babies}|${p.fpa}`;
    if (!aggMap[key]) aggMap[key] = [date, p.type, p.label, p.checkin, p.checkout, p.adults, p.children, p.babies, p.fpa, 0];
    aggMap[key][9] += count;
  });

  return Object.values(aggMap);
}

// ── Incremental update del archivo compacto vía GA4 ───────────────────────
async function incrementalUpdate(outPath, isAll) {
  const cur = currentWindow();
  const ly  = lyWindow();

  let existing = { cols: ["date","type","label","checkin","checkout","adults","children","babies","fpa","count"], rows: [] };
  if (fs.existsSync(outPath)) {
    try { existing = JSON.parse(fs.readFileSync(outPath, "utf8")); } catch(e) {}
  }
  if (!Array.isArray(existing.rows)) existing.rows = [];

  // Qué fechas ya tenemos
  const datesInFile = new Set(existing.rows.map(r => r[0]));

  // Generar lista de fechas a descargar para cada período
  function missingDates(from, to) {
    const missing = []; let d = from;
    while (d <= to) {
      if (!datesInFile.has(dateInt(d))) missing.push(d);
      d = addDays(d, 1);
    }
    return missing;
  }

  const curMissing = missingDates(cur.from, cur.to);
  const lyMissing  = missingDates(ly.from, ly.to);

  console.log(`  Período actual: ${cur.from} → ${cur.to} (${curMissing.length} días por descargar)`);
  console.log(`  Período LY:     ${ly.from} → ${ly.to} (${lyMissing.length} días por descargar)`);

  async function fetchIfNeeded(missing, label) {
    if (!missing.length) { console.log(`  → ${label}: ya completo`); return []; }
    // Agrupar en rangos contiguos
    const ranges = [];
    let start = missing[0], prev = missing[0];
    for (let i = 1; i < missing.length; i++) {
      const next = addDays(prev, 1);
      if (missing[i] === next) { prev = missing[i]; }
      else { ranges.push({ from: start, to: prev }); start = missing[i]; prev = missing[i]; }
    }
    ranges.push({ from: start, to: prev });

    let rows = [];
    for (const r of ranges) {
      console.log(`  → ${label}: descargando ${r.from} → ${r.to}...`);
      const fetched = await fetchGA4Period(r.from, r.to, isAll);
      rows = rows.concat(fetched);
    }
    return rows;
  }

  const newCur = await fetchIfNeeded(curMissing, "actual");
  const newLY  = await fetchIfNeeded(lyMissing,  "LY");

  // Merge: eliminar fechas actualizadas y añadir las nuevas
  const allNew = [...newCur, ...newLY];
  if (allNew.length > 0) {
    const newDates = new Set(allNew.map(r => r[0]));
    existing.rows = existing.rows.filter(r => !newDates.has(r[0]));
    existing.rows = existing.rows.concat(allNew);
  }

  // Recortar a ventana válida
  const curFromInt = dateInt(cur.from), curToInt = dateInt(cur.to);
  const lyFromInt  = dateInt(ly.from),  lyToInt  = dateInt(ly.to);
  existing.rows = existing.rows.filter(r =>
    (r[0] >= curFromInt && r[0] <= curToInt) ||
    (r[0] >= lyFromInt  && r[0] <= lyToInt)
  );
  existing.rows.sort((a, b) => a[0] - b[0]);
  existing.updated = cur.to;
  existing.curFrom = cur.from; existing.curTo = cur.to;
  existing.lyFrom  = ly.from;  existing.lyTo  = ly.to;
  existing.cols = ["date","type","label","checkin","checkout","adults","children","babies","fpa","count"];

  fs.writeFileSync(outPath, JSON.stringify(existing));
  const mb = (Buffer.byteLength(JSON.stringify(existing)) / 1024 / 1024).toFixed(1);
  const curRows = existing.rows.filter(r => r[0] >= curFromInt).length;
  const lyRows  = existing.rows.filter(r => r[0] < curFromInt).length;
  console.log(`  ✅ ${path.basename(outPath)} — ${curRows} filas actuales + ${lyRows} LY (${mb} MB)`);
}

// ── Main ───────────────────────────────────────────────────────────────────
async function main() {
  const hasCredentials = fs.existsSync(CREDENTIALS_PATH);

  // Si existe la fuente local completa, úsala; si no, descarga incremental desde GA4
  console.log("Generando busqueda-be-data-3m.json (actual + LY)...");
  const usedLocal = compactFromLocal(SRC, OUT, false);
  if (!usedLocal) {
    if (!hasCredentials) { console.log("  ⚠️  Sin ga4-credentials.json — sin datos"); return; }
    console.log("  Fuente local no disponible → descarga incremental desde GA4");
    await incrementalUpdate(OUT, false);
  }

  console.log("Generando busqueda-be-data-all-3m.json (actual + LY)...");
  const usedLocalAll = compactFromLocal(SRC_ALL, OUT_ALL, true);
  if (!usedLocalAll) {
    if (!hasCredentials) { console.log("  ⚠️  Sin ga4-credentials.json — sin datos"); return; }
    console.log("  Fuente local no disponible → descarga incremental desde GA4");
    await incrementalUpdate(OUT_ALL, true);
  }
}

main().catch(e => { console.error("❌ Error:", e.message); process.exit(1); });
