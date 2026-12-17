// eclipse-email-send.js
// Envía el resumen diario de demanda Eclipse 2027
// Ejecutar: node eclipse-email-send.js
// GitHub Actions: diariamente a las 8:00 CET

require('dotenv').config();
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

const RECIPIENTS = [
  'victorarias@kampaoh.com',
  'salva@kampaoh.com',
  'arturoestrada@kampaoh.com',
  'carlosencuentra@kampaoh.com',
  'andreamenacho@kampaoh.com',
];

// Ventana de datos: últimos 7 días completos (excluye hoy y ayer)
function getDateWindow() {
  const today = new Date();
  const endDate   = new Date(today); endDate.setDate(today.getDate() - 2);   // anteayer
  const startDate = new Date(today); startDate.setDate(today.getDate() - 9); // 7 días antes de anteayer
  const prevEnd   = new Date(today); prevEnd.setDate(today.getDate() - 9);
  const prevStart = new Date(today); prevStart.setDate(today.getDate() - 16);

  const fmt = d => d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  return {
    current: `${fmt(startDate)} – ${fmt(endDate)}`,
    previous: `${fmt(prevStart)} – ${fmt(prevEnd)}`,
    label: `${fmt(startDate)}–${fmt(endDate)}`,
  };
}

async function sendEclipseEmail() {
  const templatePath = path.join(__dirname, 'eclipse-email-template.html');
  let html = fs.readFileSync(templatePath, 'utf8');

  // Actualizar fecha del email y ventana de datos en el HTML
  const { current, previous, label } = getDateWindow();
  const today = new Date().toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });

  html = html.replace(/18 dic 2026/, today);
  html = html.replace(/9–15 dic vs 2–8 dic/g, `${current} vs ${previous}`);
  html = html.replace(/Ranking · consultas 9–15 dic/, `Ranking · consultas ${label}`);
  html = html.replace(/Top combinaciones.*?variación vs 2–8 dic/,
    `Top combinaciones (check-in + noches) · ${label} · variación vs ${previous}`);

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: {
      user: 'victorarias@kampaoh.com',
      pass: process.env.GMAIL_APP_PASSWORD,
    },
  });

  const daysToEclipse = Math.round((new Date('2027-08-02') - new Date()) / 86400000);

  await transporter.sendMail({
    from: '"Kampaoh Analytics" <victorarias@kampaoh.com>',
    to: RECIPIENTS.join(', '),
    subject: `☀️ Eclipse 2027 · Demanda Booking Engine – ${today} (${daysToEclipse}d)`,
    html,
  });

  console.log(`✅ Email enviado a ${RECIPIENTS.length} destinatarios — ${today}`);
}

sendEclipseEmail().catch(err => {
  console.error('❌ Error enviando email:', err.message);
  process.exit(1);
});
