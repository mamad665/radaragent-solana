// Node test harness: proves radar-core scoring + briefs on live CoinGecko data,
// and the Solana wallet-read path on a real mainnet address sampled from a recent block.
import { buildBoard, briefFor, fmtUsd, fmtPct } from './radar-core.js';

const CG = 'https://api.coingecko.com/api/v3';
const RPC = 'https://api.mainnet-beta.solana.com';
const j = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u} -> ${r.status}`); return r.json(); };
const rpc = async (method, params = []) => {
  const r = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const b = await r.json(); if (b.error) throw new Error(b.error.message); return b.result;
};

const [p1, p2, trending] = await Promise.all([
  j(`${CG}/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=1&sparkline=false&price_change_percentage=1h,24h,7d`),
  j(`${CG}/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=2&sparkline=false&price_change_percentage=1h,24h,7d`),
  j(`${CG}/search/trending`),
]);
const trendingIds = new Set(trending.coins.map((c) => c.item.id));
const board = buildBoard([...p1, ...p2], trendingIds);
console.log(`BOARD: ${board.length} tokens scored (stables excluded)`);
for (const r of board.slice(0, 8)) {
  console.log(`  ${r.score.toString().padStart(5)}  ${r.token.name} (${r.token.symbol.toUpperCase()})  ${fmtPct(r.chg24h)} 24h  mcap ${fmtUsd(r.token.market_cap)}  [${r.decision.action}] M${r.parts.momentum} L${r.parts.liquidity} Mat${r.parts.maturity} T${r.parts.trend}`);
}
console.log('\nBRIEF (top token):\n' + briefFor(board[0].token, board[0]));
const alert = board.find((r) => r.decision.action === 'ALERT');
console.log('\nALERTS:', board.filter((r) => r.decision.action === 'ALERT').length, alert ? `— e.g. ${alert.token.name}` : '');

// Wallet path: sample a signer from a recent block, read balance + token accounts.
const slot = await rpc('getSlot');
let demo = null;
for (let back = 5; back < 60 && !demo; back += 5) {
  try {
    const block = await rpc('getBlock', [slot - back, { maxSupportedTransactionVersion: 0, transactionDetails: 'accounts', rewards: false }]);
    for (const tx of block?.transactions ?? []) {
      const signer = tx.transaction.accountKeys.find((k) => k.signer)?.pubkey;
      if (!signer) continue;
      const toks = await rpc('getTokenAccountsByOwner', [signer, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'jsonParsed' }]);
      const nz = toks.value.filter((a) => (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0) > 0);
      if (nz.length >= 2) { demo = { address: signer, tokens: nz.length }; break; }
    }
  } catch { /* skip empty slot */ }
}
if (demo) {
  const bal = await rpc('getBalance', [demo.address]);
  console.log(`\nWALLET PATH OK: demo ${demo.address} — ${(bal.value / 1e9).toFixed(4)} SOL, ${demo.tokens} non-zero token accounts`);
  console.log('DEMO_WALLET=' + demo.address);
} else {
  console.log('\nWALLET PATH: no demo signer found in sampled blocks (RPC itself responded)');
}
console.log('\nALL CHECKS DONE');
