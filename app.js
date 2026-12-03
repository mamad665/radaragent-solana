// RadarAgent app — live CoinGecko data + Solana RPC, agent scan loop, wallet watch.
// Read-only by design: no keys, no signing, no trading. Market data: CoinGecko API.

import { MODEL, buildBoard, comparables, briefFor, fmtUsd, fmtPrice, fmtPct } from './radar-core.js';

const params = new URLSearchParams(location.search);
const CG = 'https://api.coingecko.com/api/v3';
const RPC = 'https://api.mainnet-beta.solana.com';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const DEMO_WALLET = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'; // public exchange hot wallet — rich, always active
const MY_WALLET = 'GhUj2upNpDUjA5MorFgdFeNGTEpgK1mw9jocFG2sZW8F';

const $ = (id) => document.getElementById(id);
const state = {
  board: [],
  trending: [],
  solPrice: null,
  lastScan: null,
  autoScan: false,
  autoTimer: null,
  watchlist: new Map(), // id -> {addedPrice, threshold}
  alerts: [],
  decisions: [],
  selectedId: null,
  wallet: { address: DEMO_WALLET, lastSigs: new Set(), loaded: false },
  cache: new Map(),
};

function cgKey() {
  return localStorage.getItem('radaragent-cg-key') || '';
}

async function cg(path, { ttl = 55_000 } = {}) {
  const hit = state.cache.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const headers = {};
  const key = cgKey();
  if (key) headers['x-cg-demo-api-key'] = key;
  const res = await fetch(`${CG}${path}`, { headers });
  if (res.status === 429) throw new Error('rate-limited');
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  const data = await res.json();
  state.cache.set(path, { at: Date.now(), data });
  return data;
}

const RPC_ENDPOINTS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana-rpc.publicnode.com',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params = []) {
  const endpoints = RPC_ENDPOINTS;
  let lastErr = null;
  for (const endpoint of endpoints) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        if (res.status === 429) { lastErr = new Error('Solana RPC 429 (rate limited)'); await sleep(1200 * (attempt + 1)); continue; }
        if (!res.ok) throw new Error(`Solana RPC ${res.status}`);
        const body = await res.json();
        if (body.error) throw new Error(body.error.message || 'RPC error');
        return body.result;
      } catch (e) {
        lastErr = e;
        if (!/429|fetch|network/i.test(e.message)) throw e;
        await sleep(800 * (attempt + 1));
      }
    }
  }
  throw lastErr || new Error('RPC unreachable');
}

function setStatus(msg, kind = '') {
  const el = $('status');
  el.textContent = msg;
  el.className = `status ${kind}`;
}

function logDecision(action, subject, reason) {
  const entry = { at: new Date(), action, subject, reason };
  state.decisions.unshift(entry);
  state.decisions = state.decisions.slice(0, 40);
  renderDecisions();
}

function pushAlert(text) {
  state.alerts.unshift({ at: new Date(), text });
  state.alerts = state.alerts.slice(0, 12);
  renderAlerts();
}

/* ---------- snapshot fallback ----------
   A real CoinGecko snapshot captured at build time, so the demo renders genuine
   market research even where the live API is unreachable. The live scan replaces
   it as soon as the API answers; the status line always says which is shown. */

async function loadSnapshot() {
  try {
    const res = await fetch('snapshot.json');
    if (!res.ok) return;
    const snap = await res.json();
    const trendingIds = new Set((snap.trending || []).map((c) => c.item.id));
    state.trending = snap.trending || [];
    state.solPrice = snap.solana || null;
    state.board = buildBoard(snap.markets || [], trendingIds);
    state.lastScan = new Date(snap.captured_at);
    renderBoard();
    renderTrending();
    renderSolStrip();
    agentPass(new Map());
    setStatus(`Showing market snapshot captured ${state.lastScan.toLocaleString()} — live scan running… · Data by CoinGecko API`, 'warn');
  } catch { /* no snapshot: live scan only */ }
}

/* ---------- market scan ---------- */

async function scan() {
  setStatus('Scanning live markets…');
  try {
    const [p1r, p2r, trendingR, solR] = await Promise.allSettled([
      cg('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=1&sparkline=true&price_change_percentage=1h,24h,7d'),
      cg('/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=2&sparkline=true&price_change_percentage=1h,24h,7d'),
      cg('/search/trending'),
      cg('/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true'),
    ]);
    const p1 = p1r.status === 'fulfilled' ? p1r.value : [];
    const p2 = p2r.status === 'fulfilled' ? p2r.value : [];
    if (!p1.length && !p2.length) throw new Error(p1r.reason?.message || 'markets unavailable');
    const trending = trendingR.status === 'fulfilled' ? trendingR.value : { coins: [] };
    if (solR.status === 'fulfilled') state.solPrice = solR.value.solana;
    const trendingIds = new Set((trending.coins || []).map((c) => c.item.id));
    state.trending = trending.coins || [];
    const prevScores = new Map(state.board.map((r) => [r.token.id, r.score]));
    state.board = buildBoard([...p1, ...p2], trendingIds);
    state.lastScan = new Date();
    renderBoard();
    renderTrending();
    renderSolStrip();
    agentPass(prevScores);
    checkWatchlist();
    const partial = p1r.status !== 'fulfilled' || p2r.status !== 'fulfilled' || trendingR.status !== 'fulfilled';
    setStatus(`Live scan complete ${state.lastScan.toLocaleTimeString()} · ${state.board.length} Solana-ecosystem tokens scored${partial ? ' (partial data — one feed was rate-limited)' : ''} · Data by CoinGecko API`, partial ? 'warn' : 'ok');
  } catch (e) {
    if (e.message === 'rate-limited') {
      setStatus('CoinGecko rate limit hit — showing last good data. Add a free API key below for higher limits, or wait a minute.', 'warn');
      if (state.board.length) renderBoard();
    } else {
      setStatus(`Scan failed: ${e.message}. Retrying on next cycle.`, 'warn');
    }
  }
}

function agentPass(prevScores) {
  const alerts = state.board.filter((r) => r.decision.action === 'ALERT');
  for (const r of alerts.slice(0, 5)) {
    logDecision('ALERT', `${r.token.name} (${r.token.symbol.toUpperCase()})`, r.decision.reason);
  }
  const risers = state.board
    .filter((r) => prevScores.has(r.token.id) && r.score - prevScores.get(r.token.id) >= 8)
    .slice(0, 3);
  for (const r of risers) {
    logDecision('WATCH', `${r.token.name} (${r.token.symbol.toUpperCase()})`, `score jumped ${prevScores.get(r.token.id)} → ${r.score} since last scan`);
  }
  if (!alerts.length && !risers.length) {
    const top = state.board[0];
    if (top) logDecision('SCAN', 'Solana long tail', `top score ${top.score} (${top.token.name}); no alert-grade setups this cycle`);
  }
}

function checkWatchlist() {
  for (const [id, w] of state.watchlist) {
    const row = state.board.find((r) => r.token.id === id);
    if (!row) continue;
    const move = ((row.token.current_price - w.addedPrice) / w.addedPrice) * 100;
    if (Math.abs(move) >= w.threshold && !w.fired) {
      w.fired = true;
      pushAlert(`${row.token.name} moved ${fmtPct(move)} since you watched it (now ${fmtPrice(row.token.current_price)}). Agent score ${row.score}.`);
      logDecision('ALERT', `${row.token.name} (${row.token.symbol.toUpperCase()})`, `watchlist threshold hit: ${fmtPct(move)} since added`);
    }
  }
}

/* ---------- rendering ---------- */

function sparkline(canvas, prices) {
  if (!canvas || !prices || prices.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const min = Math.min(...prices), max = Math.max(...prices);
  const range = max - min || 1;
  ctx.clearRect(0, 0, w, h);
  ctx.beginPath();
  prices.forEach((p, i) => {
    const x = (i / (prices.length - 1)) * w;
    const y = h - 2 - ((p - min) / range) * (h - 4);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.strokeStyle = prices[prices.length - 1] >= prices[0] ? '#3ddc97' : '#ff6b6b';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function scoreBar(r) {
  const p = r.parts;
  const seg = (v, max, cls) => `<span class="seg ${cls}" style="width:${(v / max) * 100}%" title="${cls}: ${v}"></span>`;
  return `<div class="scorebar">${seg(p.momentum, MODEL.momentumMax, 'momentum')}${seg(p.liquidity, MODEL.liquidityMax, 'liquidity')}${seg(p.maturity, MODEL.maturityMax, 'maturity')}${seg(p.trend, MODEL.trendMax, 'trend')}</div>`;
}

function renderBoard() {
  const q = $('search').value.trim().toLowerCase();
  const minScore = Number($('minscore').value || 0);
  const mode = $('mode').value;
  let rows = state.board.filter((r) => r.score >= minScore);
  if (q) rows = rows.filter((r) => `${r.token.name} ${r.token.symbol}`.toLowerCase().includes(q));
  if (mode === 'gainers') rows = rows.filter((r) => r.chg24h > 0);
  if (mode === 'alerts') rows = rows.filter((r) => r.decision.action === 'ALERT');
  if (mode === 'watch') rows = rows.filter((r) => state.watchlist.has(r.token.id));
  rows = rows.slice(0, 60);

  $('board').innerHTML = rows
    .map(
      (r, i) => `
    <article class="row ${state.selectedId === r.token.id ? 'selected' : ''}" data-id="${r.token.id}">
      <div class="rank">#${i + 1}</div>
      <img class="coin" src="${r.token.image}" alt="" loading="lazy">
      <div class="main">
        <div class="name">${r.token.name} <span class="sym">${r.token.symbol.toUpperCase()}</span>
          <span class="badge ${r.decision.action.toLowerCase()}">${r.decision.action}</span></div>
        <div class="meta">mcap rank ${r.token.market_cap_rank ?? '—'} · ${fmtUsd(r.token.market_cap)} · vol ${fmtUsd(r.token.total_volume)}</div>
        ${scoreBar(r)}
      </div>
      <canvas class="spark" width="96" height="28"></canvas>
      <div class="nums">
        <div class="price">${fmtPrice(r.token.current_price)}</div>
        <div class="chg ${r.chg24h >= 0 ? 'up' : 'down'}">${fmtPct(r.chg24h)} <span>24h</span></div>
        <div class="chg ${r.chg1h >= 0 ? 'up' : 'down'}">${fmtPct(r.chg1h)} <span>1h</span></div>
      </div>
      <div class="score"><div class="score-num">${r.score}</div><div class="score-lbl">radar score</div></div>
    </article>`
    )
    .join('') || '<p class="empty">No tokens match. Run a scan or loosen the filters.</p>';

  document.querySelectorAll('#board .row').forEach((el) => {
    const row = state.board.find((r) => r.token.id === el.dataset.id);
    sparkline(el.querySelector('.spark'), row?.token.sparkline_in_7d?.price);
    el.addEventListener('click', () => selectToken(el.dataset.id));
  });
  if (state.selectedId) renderDetail();
}

function renderTrending() {
  $('trending').innerHTML = state.trending
    .slice(0, 7)
    .map((c) => `<span class="chip">${c.item.name} <b>${c.item.symbol}</b></span>`)
    .join('');
}

function renderSolStrip() {
  if (!state.solPrice) return;
  $('solprice').textContent = `SOL ${fmtPrice(state.solPrice.usd)} (${fmtPct(state.solPrice.usd_24h_change)} 24h)`;
}

async function renderNetwork() {
  try {
    const [epoch, height] = await Promise.all([rpc('getEpochInfo'), rpc('getBlockHeight')]);
    const pct = ((epoch.slotIndex / epoch.slotsInEpoch) * 100).toFixed(1);
    $('network').textContent = `Solana mainnet · epoch ${epoch.epoch} (${pct}% through) · slot ${epoch.absoluteSlot.toLocaleString()} · block ${height.toLocaleString()}`;
  } catch {
    $('network').textContent = 'Solana mainnet · RPC unreachable right now';
  }
}

function selectToken(id) {
  state.selectedId = id;
  renderBoard();
  renderDetail();
  $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderDetail() {
  const r = state.board.find((x) => x.token.id === state.selectedId);
  const el = $('detail');
  if (!r) { el.innerHTML = '<p class="empty">Select a token to read the agent brief.</p>'; return; }
  const t = r.token;
  const peers = comparables(state.board, r, 3);
  const watched = state.watchlist.has(t.id);
  el.innerHTML = `
    <h3>${t.name} <span class="sym">${t.symbol.toUpperCase()}</span> <span class="badge ${r.decision.action.toLowerCase()}">${r.decision.action}</span></h3>
    <p class="brief">${briefFor(t, r)}</p>
    <div class="grid">
      <div><span>Price</span><b>${fmtPrice(t.current_price)}</b></div>
      <div><span>Market cap</span><b>${fmtUsd(t.market_cap)}</b></div>
      <div><span>24h volume</span><b>${fmtUsd(t.total_volume)}</b></div>
      <div><span>Vol / mcap</span><b>${(r.volumeRatio * 100).toFixed(1)}%</b></div>
      <div><span>1h / 24h / 7d</span><b>${fmtPct(r.chg1h)} · ${fmtPct(r.chg24h)} · ${fmtPct(r.chg7d)}</b></div>
      <div><span>Score parts</span><b>M ${r.parts.momentum} · L ${r.parts.liquidity} · Mat ${r.parts.maturity} · T ${r.parts.trend}</b></div>
    </div>
    ${peers.length ? `<p class="peers">Comparables in the same maturity band: ${peers.map((p) => `${p.token.name} (score ${p.score})`).join(' · ')}</p>` : ''}
    <div class="actions">
      <button id="watchbtn">${watched ? 'Remove from watchlist' : 'Watch this token'}</button>
      <a href="https://www.coingecko.com/en/coins/${t.id}" target="_blank" rel="noopener">CoinGecko page ↗</a>
    </div>`;
  $('watchbtn').addEventListener('click', () => {
    if (state.watchlist.has(t.id)) {
      state.watchlist.delete(t.id);
      logDecision('WATCH', `${t.name} (${t.symbol.toUpperCase()})`, 'removed from watchlist by user');
    } else {
      state.watchlist.set(t.id, { addedPrice: t.current_price, threshold: 5, fired: false });
      logDecision('WATCH', `${t.name} (${t.symbol.toUpperCase()})`, `added to watchlist at ${fmtPrice(t.current_price)}; alert at ±5%`);
    }
    renderDetail();
    renderBoard();
  });
}

function renderDecisions() {
  $('decisions').innerHTML = state.decisions
    .map((d) => `<li><span class="badge ${d.action.toLowerCase()}">${d.action}</span> <b>${d.subject}</b> — ${d.reason} <time>${d.at.toLocaleTimeString()}</time></li>`)
    .join('') || '<li class="empty">No decisions yet — run a scan.</li>';
}

function renderAlerts() {
  $('alerts').innerHTML = state.alerts
    .map((a) => `<li>🔔 ${a.text} <time>${a.at.toLocaleTimeString()}</time></li>`)
    .join('') || '<li class="empty">No alerts yet. Watch a token and the agent will flag ±5% moves.</li>';
}

/* ---------- wallet watch (Solana) ---------- */

async function priceByMint(mint) {
  try {
    const d = await cg(`/simple/token_price/solana?contract_addresses=${mint}&vs_currencies=usd`, { ttl: 120_000 });
    return d[mint.toLowerCase()]?.usd ?? d[mint]?.usd ?? null;
  } catch { return null; }
}

const KNOWN_MINTS = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  So11111111111111111111111111111111111111112: 'wSOL',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'JUP',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'BONK',
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 'WIF',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'JTO',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: 'bSOL',
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: 'PYTH',
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': 'ETH (Wormhole)',
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'BTC (Wormhole)',
};

async function loadWallet() {
  const address = $('walletaddr').value.trim() || DEMO_WALLET;
  state.wallet.address = address;
  $('walletout').innerHTML = '<p class="empty">Reading Solana mainnet…</p>';
  try {
    const lamports = await rpc('getBalance', [address]);
    const classic = await rpc('getTokenAccountsByOwner', [address, { programId: TOKEN_PROGRAM }, { encoding: 'jsonParsed' }]);
    const t22 = await rpc('getTokenAccountsByOwner', [address, { programId: TOKEN_2022 }, { encoding: 'jsonParsed' }]);
    const sigs = await rpc('getSignaturesForAddress', [address, { limit: 8 }]);
    const sol = lamports.value / 1e9;
    const all = [...classic.value, ...t22.value]
      .map((a) => {
        const info = a.account.data.parsed.info;
        return { mint: info.mint, amount: info.tokenAmount.uiAmount ?? 0, decimals: info.tokenAmount.decimals, symbol: KNOWN_MINTS[info.mint] || null };
      })
      .filter((a) => a.amount > 0);
    const totalAccounts = all.length;
    // Price known majors first (real value), then the largest remaining balances.
    const known = all.filter((a) => a.symbol);
    const rest = all.filter((a) => !a.symbol).sort((a, b) => b.amount - a.amount);
    const accounts = [...known, ...rest].slice(0, 15);

    if (!state.solPrice) {
      try { state.solPrice = (await cg('/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true')).solana; renderSolStrip(); } catch { /* keep null */ }
    }
    const solUsd = state.solPrice?.usd ?? null;
    let total = solUsd ? sol * solUsd : 0;
    const priced = [];
    for (const a of accounts) {
      const px = a.mint === 'So11111111111111111111111111111111111111112' ? solUsd : await priceByMint(a.mint);
      const val = px != null ? px * a.amount : null;
      if (val != null) total += val;
      priced.push({ ...a, px, val });
      await sleep(120);
    }
    const rows = priced.sort((a, b) => (b.val ?? -1) - (a.val ?? -1)).slice(0, 12);

    const newSigs = sigs.filter((s) => state.wallet.loaded && !state.wallet.lastSigs.has(s.signature));
    if (newSigs.length) {
      pushAlert(`Wallet ${address.slice(0, 4)}…${address.slice(-4)}: ${newSigs.length} new transaction(s) since last check.`);
      logDecision('ALERT', `Wallet ${address.slice(0, 4)}…${address.slice(-4)}`, `${newSigs.length} new signature(s) on Solana mainnet`);
    }
    state.wallet.lastSigs = new Set(sigs.map((s) => s.signature));
    state.wallet.loaded = true;

    $('walletout').innerHTML = `
      <div class="grid">
        <div><span>SOL balance</span><b>${sol.toFixed(4)} SOL${solUsd ? ` · ${fmtUsd(sol * solUsd)}` : ''}</b></div>
        <div><span>Token accounts (non-zero)</span><b>${totalAccounts.toLocaleString()}</b></div>
        <div><span>Estimated wallet value</span><b>${fmtUsd(total)}</b></div>
      </div>
      ${rows.length ? `<table class="wtable"><thead><tr><th>Token</th><th>Amount</th><th>Price</th><th>Value</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td class="mono">${r.symbol ? `<b>${r.symbol}</b> ` : ''}${r.mint.slice(0, 6)}…${r.mint.slice(-4)}</td><td>${r.amount.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td><td>${r.px != null ? fmtPrice(r.px) : '—'}</td><td>${r.val != null ? fmtUsd(r.val) : '—'}</td></tr>`).join('')}
      </tbody></table><p class="small">Top holdings by value; ${totalAccounts.toLocaleString()} non-zero token accounts in total. Prices via CoinGecko token_price.</p>` : '<p class="empty">No non-zero token accounts. Try another address — the agent reads any Solana wallet, read-only.</p>'}
      <h4>Recent activity</h4>
      <ul class="sigs">${sigs.map((s) => `<li><a href="https://explorer.solana.com/tx/${s.signature}" target="_blank" rel="noopener">${s.signature.slice(0, 12)}…</a> ${s.err ? '<span class="down">failed</span>' : '<span class="up">confirmed</span>'} <time>${s.blockTime ? new Date(s.blockTime * 1000).toLocaleString() : ''}</time></li>`).join('') || '<li class="empty">No recent transactions.</li>'}</ul>`;
    logDecision('SCAN', `Wallet ${address.slice(0, 4)}…${address.slice(-4)}`, `${sol.toFixed(4)} SOL, ${totalAccounts.toLocaleString()} token accounts, est. ${fmtUsd(total)}`);
  } catch (e) {
    $('walletout').innerHTML = `<p class="empty">Could not read that wallet: ${e.message}. Check the address and try again.</p>`;
  }
}

/* ---------- wiring ---------- */

function setAuto(on) {
  state.autoScan = on;
  clearInterval(state.autoTimer);
  if (on) {
    state.autoTimer = setInterval(() => { scan(); renderNetwork(); }, 60_000);
    logDecision('SCAN', 'Agent', 'auto-scan on — rescanning every 60 seconds');
  }
  $('autobtn').textContent = on ? 'Auto-scan: ON (60s)' : 'Auto-scan: OFF';
}

document.addEventListener('DOMContentLoaded', () => {
  $('walletaddr').value = DEMO_WALLET;
  $('scanbtn').addEventListener('click', scan);
  $('autobtn').addEventListener('click', () => setAuto(!state.autoScan));
  $('walletbtn').addEventListener('click', loadWallet);
  $('demobtn').addEventListener('click', () => { $('walletaddr').value = DEMO_WALLET; loadWallet(); });
  $('mybtn').addEventListener('click', () => { $('walletaddr').value = MY_WALLET; loadWallet(); });
  $('search').addEventListener('input', renderBoard);
  $('minscore').addEventListener('input', renderBoard);
  $('mode').addEventListener('change', renderBoard);
  $('savekey').addEventListener('click', () => {
    const v = $('apikey').value.trim();
    if (v) localStorage.setItem('radaragent-cg-key', v); else localStorage.removeItem('radaragent-cg-key');
    state.cache.clear();
    setStatus(v ? 'API key saved in this browser. Rescanning…' : 'API key cleared. Rescanning…', 'ok');
    scan();
  });
  if (cgKey()) $('apikey').value = cgKey();
  renderDecisions();
  renderAlerts();
  renderDetail();
  renderNetwork();
  loadSnapshot().then(() => scan()).then(() => {
    loadWallet();
    if (params.get('demo') === '1' && state.board.length) {
      // Demo landing: open the top token's brief and seed a watchlist entry.
      selectToken(state.board[0].token.id);
      const second = state.board[1];
      if (second) {
        state.watchlist.set(second.token.id, { addedPrice: second.token.current_price * 0.93, threshold: 5, fired: false });
        checkWatchlist();
      }
    }
  });
});
