#!/usr/bin/env node
// busqueda-be-compact.js — Genera busqueda-be-data-3m.json con solo los últimos 90 días
// Se ejecuta después de busqueda-be-refresh.js en el workflow

const fs = require('fs');
const path = require('path');

const SRC     = path.join(__dirname, 'busqueda-be-data.json');
const SRC_ALL = path.join(__dirname, 'busqueda-be-data-all.json');
const OUT     = path.join(__dirname, 'busqueda-be-data-3m.json');
const OUT_ALL = path.join(__dirname, 'busqueda-be-data-all-3m.json');

function compact(srcPath, outPath) {
  if (!fs.existsSync(srcPath)) {
    console.log(`  ⚠️  ${path.basename(srcPath)} no encontrado, saltando`);
    return;
  }
  const data = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
  const rows = data.rows || [];

  // Fecha de corte: 90 días atrás desde hoy
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 90);
  const cutoffInt = parseInt(
    cutoff.toISOString().slice(0,10).replace(/-/g, ''), 10
  );

  const filtered = rows.filter(r => r[0] >= cutoffInt);

  const out = {
    updated: data.updated,
    cols:    data.cols,
    rows:    filtered
  };

  fs.writeFileSync(outPath, JSON.stringify(out));
  const mb = (Buffer.byteLength(JSON.stringify(out)) / 1024 / 1024).toFixed(1);
  console.log(`  ✅ ${path.basename(outPath)} — ${filtered.length} filas (${mb} MB)`);
}

compact(SRC,     OUT);
compact(SRC_ALL, OUT_ALL);
