/* ═══════════════════════════════════════════════════════
   BLE TRILATERATION GATEWAY DASHBOARD
   dashboard.js — Engine + Simulation + Map + WebSocket
   ═══════════════════════════════════════════════════════ */

'use strict';

/* ── Configuration ──────────────────────────────────── */
const CONFIG = {
  /* Station physical layout (metres).
     Change these to match your actual room/floor plan. */
  stations: [
    { id: 0, name: 'STATION 1', mac: '68:25:DD:FD:2E:44', x: 0,  y: 0  },
    { id: 1, name: 'STATION 2', mac: 'AA:BB:CC:DD:EE:01', x: 10, y: 0  },
    { id: 2, name: 'STATION 3', mac: 'FF:EE:DD:CC:BB:02', x: 5,  y: 8  },
  ],

  /* Area dimensions (metres) for the 2D map */
  mapW: 12,
  mapH: 10,

  /* RSSI path-loss model: RSSI = -TxPower - 10*n*log10(d)
     n=2 free-space, n=2.5~3.5 indoor */
  txPower: 60,
  pathLossN: 2.5,

  /* WebSocket endpoint — change when connecting real C++ gateway.
     Leave empty ('') to use simulation mode only. */
  wsEndpoint: '',
  wsReconnectMs: 3000,
};

/* ── State ───────────────────────────────────────────── */
const state = {
  running:    false,
  simTimer:   null,
  upTimer:    null,
  upSec:      0,
  totalPkt:   0,
  totalPos:   0,
  interval:   500,
  tagStore:   {},   // tagId → { d:[d0,d1,d2], rssi:[r0,r1,r2], ts, pos }
  stnPkt:     [0, 0, 0],
  stnActive:  [false, false, false],
  rowMap:     {},   // tagId → <tr>
  rowCount:   0,
  ws:         null,
  wsConnected:false,
};

/* ── Simulation data (mirrors real C++ output) ───────── */
/* Format: { id, stn (0-2), rssi, dist } — same as C++ Gateway serial output */
const SIM_PACKETS = [
  { id:1, stn:0, rssi:-46, dist:0.74 }, { id:1, stn:0, rssi:-45, dist:0.68 },
  { id:1, stn:0, rssi:-44, dist:0.63 }, { id:1, stn:0, rssi:-43, dist:0.58 },
  { id:1, stn:1, rssi:-60, dist:1.38 }, { id:1, stn:1, rssi:-58, dist:1.22 },
  { id:1, stn:1, rssi:-59, dist:1.30 }, { id:1, stn:2, rssi:-70, dist:2.51 },
  { id:1, stn:2, rssi:-68, dist:2.24 }, { id:1, stn:2, rssi:-69, dist:2.37 },
  { id:2, stn:0, rssi:-55, dist:1.12 }, { id:2, stn:0, rssi:-54, dist:1.05 },
  { id:2, stn:1, rssi:-50, dist:0.89 }, { id:2, stn:1, rssi:-49, dist:0.84 },
  { id:2, stn:1, rssi:-51, dist:0.95 }, { id:2, stn:2, rssi:-62, dist:1.58 },
  { id:2, stn:2, rssi:-63, dist:1.66 }, { id:2, stn:2, rssi:-61, dist:1.50 },
  { id:3, stn:2, rssi:-42, dist:0.54 }, { id:3, stn:2, rssi:-41, dist:0.50 },
  { id:3, stn:0, rssi:-72, dist:2.82 }, { id:3, stn:0, rssi:-74, dist:3.16 },
  { id:3, stn:1, rssi:-68, dist:2.24 }, { id:3, stn:1, rssi:-67, dist:2.11 },
  { id:4, stn:0, rssi:-48, dist:0.79 }, { id:4, stn:1, rssi:-55, dist:1.12 },
  { id:4, stn:1, rssi:-54, dist:1.05 }, { id:4, stn:2, rssi:-65, dist:1.88 },
  { id:4, stn:2, rssi:-64, dist:1.78 }, { id:4, stn:0, rssi:-47, dist:0.75 },
];
let simIdx = 0;

/* ── Trilateration (Least-Squares) ──────────────────── */
/**
 * Calculates (x,y) from 3 distance measurements using
 * algebraic trilateration — same algorithm used in C++ backend.
 *
 * @param {number} d0 distance to station 0 (m)
 * @param {number} d1 distance to station 1 (m)
 * @param {number} d2 distance to station 2 (m)
 * @returns {{ x: number, y: number }}
 */
function trilaterate(d0, d1, d2) {
  const [s0, s1, s2] = CONFIG.stations;
  const x1=s0.x, y1=s0.y;
  const x2=s1.x, y2=s1.y;
  const x3=s2.x, y3=s2.y;

  const A = 2*(x2-x1),  B = 2*(y2-y1);
  const C = d0*d0 - d1*d1 - x1*x1 + x2*x2 - y1*y1 + y2*y2;
  const D = 2*(x3-x1),  E = 2*(y3-y1);
  const F = d0*d0 - d2*d2 - x1*x1 + x3*x3 - y1*y1 + y3*y3;

  const det = A*E - B*D;
  if (Math.abs(det) < 1e-6) {
    /* Fallback: inverse-distance weighted centroid */
    const w0=1/(d0+0.01), w1=1/(d1+0.01), w2=1/(d2+0.01), wt=w0+w1+w2;
    return {
      x: parseFloat(((x1*w0+x2*w1+x3*w2)/wt).toFixed(2)),
      y: parseFloat(((y1*w0+y2*w1+y3*w2)/wt).toFixed(2)),
    };
  }
  return {
    x: parseFloat(((C*E - F*B)/det).toFixed(2)),
    y: parseFloat(((A*F - C*D)/det).toFixed(2)),
  };
}

/* ── Packet handler (shared by sim + WebSocket) ─────── */
function handlePacket(pkt) {
  /* pkt: { id, stn (0|1|2), rssi, dist } */
  const { id, stn, rssi, dist } = pkt;
  const ts = genTimestamp();

  state.totalPkt++;
  state.stnPkt[stn]++;

  addLog(
    `<span class="lc-dim">[${ts}]</span> ` +
    `MAC:<span class="lc-mac">${CONFIG.stations[stn].mac}</span> | ` +
    `ID:<span class="lc-id">${id}</span> | ` +
    `RSSI:<span class="lc-rssi">${rssi} dBm</span> | ` +
    `Distance:<span class="lc-dist">${dist} m</span>`
  );

  updateStationUI(stn, rssi, dist);

  /* Accumulate readings per tag */
  if (!state.tagStore[id]) {
    state.tagStore[id] = { d:[null,null,null], rssi:[null,null,null], ts, pos:null };
  }
  state.tagStore[id].d[stn]    = dist;
  state.tagStore[id].rssi[stn] = rssi;
  state.tagStore[id].ts        = ts;

  const d = state.tagStore[id].d;

  /* Calculate position when all 3 stations have contributed */
  if (d[0] !== null && d[1] !== null && d[2] !== null) {
    const pos = trilaterate(d[0], d[1], d[2]);
    state.tagStore[id].pos = pos;
    state.totalPos++;

    addLog(
      `<span class="lc-pos">>>> POSITION</span> ` +
      `ID:<span class="lc-id">${id}</span> ` +
      `X:<span class="lc-pos">${pos.x}m</span> ` +
      `Y:<span class="lc-pos">${pos.y}m</span> ` +
      `| D0:${d[0]}m D1:${d[1]}m D2:${d[2]}m`
    );

    renderTableRow(id, pos, d, ts);
    drawMap();
    document.getElementById('v-pos').textContent = state.totalPos;
  }

  updateStatCounters();
}

/* ── Station UI ─────────────────────────────────────── */
function updateStationUI(si, rssi, dist) {
  const badge = document.getElementById(`s${si}-badge`);
  const card  = document.getElementById(`stn${si}`);

  document.getElementById(`s${si}-rssi`).textContent = rssi + ' dBm';
  document.getElementById(`s${si}-dist`).textContent = dist + ' m';
  document.getElementById(`s${si}-pkt`).textContent  = state.stnPkt[si];

  /* Signal strength bar: RSSI range -30 (strong) to -90 (weak) */
  const pct = Math.max(0, Math.min(100, ((-30 - rssi) / (-30 - -90)) * 100));
  const bar = document.getElementById(`s${si}-bar`);
  if (bar) bar.style.width = (100 - pct) + '%';

  badge.textContent = 'ACTIVE';
  badge.className = 'stn-badge active';
  card.classList.add('active');
  state.stnActive[si] = true;

  clearTimeout(window[`stnTimer${si}`]);
  window[`stnTimer${si}`] = setTimeout(() => {
    badge.textContent = 'WAIT';
    badge.className = 'stn-badge waiting';
    card.classList.remove('active');
    state.stnActive[si] = false;
    document.getElementById('v-stn').innerHTML =
      state.stnActive.filter(Boolean).length + '<span style="font-size:12px;color:#666">/3</span>';
  }, 1200);

  document.getElementById('v-stn').innerHTML =
    state.stnActive.filter(Boolean).length + '<span style="font-size:12px;color:#666">/3</span>';
}

/* ── Terminal log ────────────────────────────────────── */
function addLog(html) {
  const term = document.getElementById('terminal');
  const line = document.createElement('div');
  line.className = 'log-line';
  line.innerHTML = html;
  term.appendChild(line);
  if (document.getElementById('autoscroll').checked) {
    term.scrollTop = term.scrollHeight;
  }
  while (term.children.length > 200) term.removeChild(term.firstChild);
}

function clearLog() {
  document.getElementById('terminal').innerHTML = '';
}

/* ── Table ───────────────────────────────────────────── */
function renderTableRow(id, pos, d, ts) {
  const tbody = document.getElementById('pos-tbody');
  const emptyRow = document.querySelector('.empty-row');
  if (emptyRow) emptyRow.remove();

  if (state.rowMap[id]) {
    const tr = state.rowMap[id];
    tr.cells[2].innerHTML = `<span class="td-pos">X:${pos.x} Y:${pos.y}</span>`;
    tr.cells[3].innerHTML = `<span class="td-d1">${d[0]}m</span>`;
    tr.cells[4].innerHTML = `<span class="td-d2">${d[1]}m</span>`;
    tr.cells[5].innerHTML = `<span class="td-d3">${d[2]}m</span>`;
    tr.cells[6].innerHTML = `<span class="td-ts">${ts}</span>`;
    tr.classList.remove('row-flash');
    void tr.offsetWidth;
    tr.classList.add('row-flash');
    return;
  }

  state.rowCount++;
  const tr = document.createElement('tr');
  tr.className = 'row-flash';
  tr.innerHTML = `
    <td class="td-idx">${state.rowCount}</td>
    <td class="td-id">ID: ${id}</td>
    <td><span class="td-pos">X:${pos.x} Y:${pos.y}</span></td>
    <td><span class="td-d1">${d[0]}m</span></td>
    <td><span class="td-d2">${d[1]}m</span></td>
    <td><span class="td-d3">${d[2]}m</span></td>
    <td><span class="td-ts">${ts}</span></td>
    <td class="td-ok">● LOCATED</td>
  `;
  tbody.insertBefore(tr, tbody.firstChild);
  state.rowMap[id] = tr;

  const cnt = Object.keys(state.rowMap).length;
  document.getElementById('rec-count').textContent = cnt + ' record' + (cnt!==1?'s':'');
}

/* ── 2D Map Canvas ───────────────────────────────────── */
function drawMap() {
  const canvas = document.getElementById('map-canvas');
  if (!canvas) return;
  const ctx    = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const PAD = 28;
  const scaleX = (W - PAD*2) / CONFIG.mapW;
  const scaleY = (H - PAD*2) / CONFIG.mapH;

  /* World → canvas coords */
  const wx = x => PAD + x * scaleX;
  const wy = y => H - PAD - y * scaleY;

  /* Background */
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#060810';
  ctx.fillRect(0, 0, W, H);

  /* Grid */
  ctx.strokeStyle = '#1a1f2e';
  ctx.lineWidth   = 0.5;
  for (let gx=0; gx<=CONFIG.mapW; gx++) {
    ctx.beginPath(); ctx.moveTo(wx(gx), wy(0)); ctx.lineTo(wx(gx), wy(CONFIG.mapH)); ctx.stroke();
  }
  for (let gy=0; gy<=CONFIG.mapH; gy++) {
    ctx.beginPath(); ctx.moveTo(wx(0), wy(gy)); ctx.lineTo(wx(CONFIG.mapW), wy(gy)); ctx.stroke();
  }

  /* Station circles */
  const stnColors = ['#3b82f6','#f59e0b','#a78bfa'];
  CONFIG.stations.forEach((s,i) => {
    const cx=wx(s.x), cy=wy(s.y);
    /* Range ring */
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI*2);
    ctx.fillStyle = stnColors[i] + '14';
    ctx.fill();
    ctx.strokeStyle = stnColors[i] + '50';
    ctx.lineWidth = 1;
    ctx.stroke();
    /* Dot */
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI*2);
    ctx.fillStyle = stnColors[i];
    ctx.fill();
    /* Label */
    ctx.fillStyle = stnColors[i];
    ctx.font = 'bold 8px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('S'+(i+1), cx, cy - 10);
    /* MAC (tiny) */
    ctx.fillStyle = '#4a5568';
    ctx.font = '7px JetBrains Mono, monospace';
    ctx.fillText(s.mac.slice(-5), cx, cy + 18);
  });

  /* Tag positions */
  const tagColors = ['#06b6d4','#22c55e','#f59e0b','#ef4444','#a78bfa'];
  let tIdx = 0;
  for (const [id, data] of Object.entries(state.tagStore)) {
    if (!data.pos) { tIdx++; continue; }
    const tx = wx(data.pos.x), ty = wy(data.pos.y);
    const col = tagColors[tIdx % tagColors.length];

    /* Draw distance circles from stations */
    CONFIG.stations.forEach((s,i) => {
      if (data.d[i] !== null) {
        ctx.beginPath();
        ctx.arc(wx(s.x), wy(s.y), data.d[i]*scaleX, 0, Math.PI*2);
        ctx.strokeStyle = stnColors[i] + '28';
        ctx.lineWidth = 1;
        ctx.setLineDash([3,3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    });

    /* Cross-hair */
    ctx.strokeStyle = col + '60';
    ctx.lineWidth = 0.5;
    ctx.beginPath(); ctx.moveTo(tx-14,ty); ctx.lineTo(tx+14,ty); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(tx,ty-14); ctx.lineTo(tx,ty+14); ctx.stroke();

    /* Tag dot */
    ctx.beginPath();
    ctx.arc(tx, ty, 7, 0, Math.PI*2);
    ctx.fillStyle = col + '33';
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    /* Tag label */
    ctx.fillStyle = col;
    ctx.font = 'bold 9px JetBrains Mono, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('T'+id, tx, ty - 11);

    tIdx++;
  }

  /* Axis labels */
  ctx.fillStyle = '#2e3648';
  ctx.font = '8px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('0', wx(0), wy(0) + 14);
  ctx.fillText(CONFIG.mapW+'m', wx(CONFIG.mapW), wy(0) + 14);
  ctx.textAlign = 'right';
  ctx.fillText(CONFIG.mapH+'m', wx(0) - 4, wy(CONFIG.mapH) + 3);
}

/* ── Stat counters ───────────────────────────────────── */
function updateStatCounters() {
  document.getElementById('v-tags').textContent = Object.keys(state.tagStore).length;
  document.getElementById('v-pkt').textContent  = state.totalPkt;
}

/* ── Uptime clock ────────────────────────────────────── */
function fmtUptime(s) {
  const h = String(Math.floor(s/3600)).padStart(2,'0');
  const m = String(Math.floor((s%3600)/60)).padStart(2,'0');
  const sec = String(s%60).padStart(2,'0');
  return `${h}:${m}:${sec}`;
}

/* ── Timestamp generator ─────────────────────────────── */
let tsBase = 186121;
function genTimestamp() {
  tsBase += 100;
  return tsBase;
}

/* ── Run/Pause simulation ────────────────────────────── */
function toggleRun() {
  state.running = !state.running;
  const btn = document.getElementById('btn-run');

  if (state.running) {
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg> Pause Gateway`;
    btn.classList.add('paused');

    state.simTimer = setInterval(simStep, state.interval);
    state.upTimer  = setInterval(() => {
      state.upSec++;
      document.getElementById('uptime').textContent = fmtUptime(state.upSec);
    }, 1000);

    const dot  = document.getElementById('status-dot');
    const text = document.getElementById('status-text');
    const gws  = document.getElementById('gw-status');
    dot.classList.add('online');
    text.textContent = state.wsConnected ? 'WS CONNECTED' : 'SIMULATION';
    gws.classList.add('online');

    addLog('<span class="lc-sys">=== GATEWAY STARTED — ' + (state.wsConnected ? 'WebSocket mode' : 'Simulation mode') + ' ===</span>');
    drawMap();

    /* Attempt WebSocket connection if endpoint configured */
    if (CONFIG.wsEndpoint && !state.ws) initWebSocket();

  } else {
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg> Start Gateway`;
    btn.classList.remove('paused');
    clearInterval(state.simTimer);
    clearInterval(state.upTimer);

    document.getElementById('status-dot').classList.remove('online');
    document.getElementById('status-text').textContent = 'PAUSED';
    document.getElementById('gw-status').classList.remove('online');
    addLog('<span class="lc-dim">=== GATEWAY PAUSED ===</span>');
  }
}

/* ── Simulation step ─────────────────────────────────── */
function simStep() {
  if (simIdx >= SIM_PACKETS.length) simIdx = 0;
  handlePacket(SIM_PACKETS[simIdx++]);
}

/* ── Speed control ───────────────────────────────────── */
function setSpeed(v) {
  state.interval = parseInt(v);
  document.getElementById('spd-val').textContent = v + 'ms';
  if (state.running) {
    clearInterval(state.simTimer);
    state.simTimer = setInterval(simStep, state.interval);
  }
}

/* ── Clear all ───────────────────────────────────────── */
function clearAll() {
  if (state.running) toggleRun();
  state.tagStore = {}; state.rowMap = {}; state.rowCount = 0;
  state.stnPkt = [0,0,0]; state.stnActive = [false,false,false];
  state.totalPkt = 0; state.totalPos = 0; state.upSec = 0;
  simIdx = 0; tsBase = 186121;

  document.getElementById('terminal').innerHTML = '';
  document.getElementById('pos-tbody').innerHTML =
    `<tr class="empty-row"><td colspan="8"><div class="empty-state">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>
      <span>Waiting for data from 3 Stations...</span>
    </div></td></tr>`;
  document.getElementById('rec-count').textContent = '0 records';
  document.getElementById('uptime').textContent = '00:00:00';

  ['v-tags','v-pkt','v-pos'].forEach(id => document.getElementById(id).textContent = '0');
  document.getElementById('v-stn').innerHTML = '0<span style="font-size:12px;color:#666">/3</span>';

  [0,1,2].forEach(i => {
    document.getElementById(`s${i}-rssi`).textContent = '—';
    document.getElementById(`s${i}-dist`).textContent = '—';
    document.getElementById(`s${i}-pkt`).textContent  = '0';
    document.getElementById(`s${i}-badge`).textContent = 'WAIT';
    document.getElementById(`s${i}-badge`).className   = 'stn-badge waiting';
    document.getElementById(`stn${i}`).classList.remove('active');
    const bar = document.getElementById(`s${i}-bar`);
    if (bar) bar.style.width = '0%';
  });

  drawMap();
}

/* ═══════════════════════════════════════════════════════
   WebSocket — connects to real C++ Gateway
   ═══════════════════════════════════════════════════════

   Expected JSON from C++ Gateway (one packet per BLE frame):
   {
     "mac":  "68:25:DD:FD:2E:44",   // Station MAC
     "id":   1,                      // Tag ID
     "rssi": -46,                    // RSSI dBm
     "dist": 0.74                    // Distance metres
   }

   In your C++ Gateway code, add:
   ---
   #include <ArduinoJson.h>
   // After computing dist:
   StaticJsonDocument<128> doc;
   doc["mac"]  = station_mac;
   doc["id"]   = tag_id;
   doc["rssi"] = rssi_value;
   doc["dist"] = distance_m;
   serializeJson(doc, Serial);   // or WebSocket.broadcastTXT(...)
   Serial.println();
   ---
*/
function initWebSocket() {
  if (!CONFIG.wsEndpoint) return;
  addLog(`<span class="lc-sys">=== Connecting WebSocket: ${CONFIG.wsEndpoint} ===</span>`);
  try {
    state.ws = new WebSocket(CONFIG.wsEndpoint);

    state.ws.onopen = () => {
      state.wsConnected = true;
      addLog('<span class="lc-sys">=== WebSocket CONNECTED ===</span>');
      clearInterval(state.simTimer); /* Stop simulation when real data arrives */
    };

    state.ws.onmessage = (evt) => {
      try {
        const raw = JSON.parse(evt.data);
        /* Map MAC → station index */
        const si = CONFIG.stations.findIndex(s => s.mac === raw.mac);
        if (si < 0) return;
        handlePacket({ id: raw.id, stn: si, rssi: raw.rssi, dist: parseFloat(raw.dist.toFixed(2)) });
      } catch(e) {
        addLog('<span class="lc-err">WS parse error: ' + e.message + '</span>');
      }
    };

    state.ws.onclose = () => {
      state.wsConnected = false;
      addLog('<span class="lc-err">=== WebSocket CLOSED — reconnecting... ===</span>');
      state.ws = null;
      if (state.running) setTimeout(initWebSocket, CONFIG.wsReconnectMs);
    };

    state.ws.onerror = () => {
      addLog('<span class="lc-err">=== WebSocket ERROR ===</span>');
    };
  } catch(e) {
    addLog('<span class="lc-err">WebSocket init failed: ' + e.message + '</span>');
  }
}

/* ── Footer clock ────────────────────────────────────── */
function updateFooterTime() {
  const now = new Date();
  document.getElementById('footer-time').textContent =
    now.toLocaleString('th-TH', { timeZone:'Asia/Bangkok', hour12:false });
}

/* ── Init ─────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  /* Set station MACs from config */
  CONFIG.stations.forEach((s,i) => {
    document.getElementById(`s${i}-mac`).textContent = s.mac;
  });

  drawMap();
  updateFooterTime();
  setInterval(updateFooterTime, 1000);

  addLog('<span class="lc-sys">BLE Trilateration Gateway Dashboard ready.</span>');
  addLog('<span class="lc-dim">Press [Start Gateway] to begin simulation or connect WebSocket.</span>');
});
