// Print poller for Android (Termux): claims jobs from the ledger server and
// sends them to the receipt printer over ePOS-Print or raw TCP 9100.
// A job is claimed once; if the result is unknown it is never auto-reprinted.
//
// Usage:
//   IZU_LEDGER_URL=https://izu.usuiensan.dev IZU_LEDGER_POLLER_TOKEN=... \
//   PRINTER_HOST=192.168.68.104 PRINTER_MODE=epos node poller.mjs
import net from 'node:net';

const SERVER = (process.env.IZU_LEDGER_URL || '').replace(/\/$/, '');
const TOKEN = process.env.IZU_LEDGER_POLLER_TOKEN || '';
const PRINTER_HOST = process.env.PRINTER_HOST || '192.168.68.104';
const MODE = process.env.PRINTER_MODE || 'epos'; // epos | 9100
const DEVICE_ID = process.env.EPOS_DEVICE_ID || 'local_printer';
if (!SERVER || !TOKEN) { console.error('IZU_LEDGER_URL and IZU_LEDGER_POLLER_TOKEN are required'); process.exit(1); }

async function api(path, body) {
  const res = await fetch(SERVER + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  return res.json();
}

function print9100(bytes) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(9100, PRINTER_HOST);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('printer timeout')); }, 10000);
    socket.on('error', (e) => { clearTimeout(timer); reject(e); });
    socket.on('connect', () => socket.end(bytes, () => { clearTimeout(timer); resolve(); }));
  });
}

async function printEpos(bytes) {
  const hex = bytes.toString('hex');
  const soap = `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><command>${hex}</command></epos-print></s:Body></s:Envelope>`;
  const res = await fetch(`http://${PRINTER_HOST}/cgi-bin/epos/service.cgi?devid=${DEVICE_ID}&timeout=10000`, {
    method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8' }, body: soap,
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  if (!text.includes('success="true"')) throw new Error('ePOS failed: ' + text.slice(0, 200));
}

async function tick() {
  const { job } = await api('/api/print/claim');
  if (!job) return;
  console.log(`claimed job for entry ${job.entryId}`);
  let ok = false;
  try {
    const bytes = Buffer.from(job.data, 'base64');
    if (MODE === '9100') await print9100(bytes); else await printEpos(bytes);
    ok = true;
    console.log('printed');
  } catch (error) {
    console.error('print failed (marked unknown, not auto-reprinted):', error.message);
  }
  await api('/api/print/ack', { jobId: job.id, claimToken: job.claimToken, ok });
}

console.log(`poller started: server=${SERVER} printer=${PRINTER_HOST} mode=${MODE}`);
for (;;) {
  try { await tick(); } catch (error) { console.error(error.message); }
  await new Promise(r => setTimeout(r, 3000));
}
