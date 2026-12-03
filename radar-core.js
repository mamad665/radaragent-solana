// RadarAgent core — radar-3 scoring model, evolved from Token Radar (radar-2).
//
// radar-2 scored pre-token protocols from a sealed snapshot with a peer multiple,
// growth, maturity and breadth. radar-3 keeps the same transparent style — every
// constant stated, every row scored by the same function, no token special-cased —
// and points it at live CoinGecko market data for Solana-ecosystem tokens:
//
//   momentum  = clamp(0.5*chg1h + 0.35*chg24h + 0.15*chg7d, -40, 80), scaled 0..40
//   liquidity = volume/market-cap ratio on a log scale, 0..25 (ratio >= 0.30 maxes)
//   maturity  = market-cap rank band, 0..20 (deeper long tail scores less)
//   trend     = 15 when the token is on CoinGecko's trending list, else 0
//   score     = momentum + liquidity + maturity + trend   (0..100)
//
// The agent layer turns scores into decisions: ALERT (score >= 70 with a momentum
// spike), WATCH (score >= 45), IGNORE (thin liquidity or weak score). Briefs are
// generated from the token's own numbers only.

export const MODEL = {
  version: 'radar-3',
  momentumWeights: { h1: 0.5, h24: 0.35, d7: 0.15 },
  momentumFloor: -40,
  momentumCap: 80,
  momentumMax: 40,
  liquidityMax: 25,
  liquidityFullRatio: 0.3,
  maturityMax: 20,
  trendMax: 15,
  alertScore: 70,
  watchScore: 45,
  thinRatio: 0.01,
};

const STABLE_SYMBOLS = new Set([
  'usdt', 'usdc', 'dai', 'usds', 'pyusd', 'usdg', 'usd1', 'usde', 'fdusd', 'tusd',
  'usdp', 'gusd', 'lusd', 'frax', 'usdd', 'usdx', 'eurs', 'eurc', 'xaut', 'paxg',
  'eurcv', 'eure', 'euroc', 'xsgd', 'gyen', 'zarp', 'brz', 'audd', 'nzds', 'tryb',
  'ngnc', 'mxnt', 'cadc', 'chfau', 'jpyc', 'krw1', 'sgd1', 'hkd1', 'gbpt',
  'sofid', 'xusd', 'ausd', 'usd0', 'usda', 'usdn', 'usdm', 'usdh', 'usdo', 'usdr',
]);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function isStablecoin(t) {
  const sym = (t.symbol || '').toLowerCase();
  if (STABLE_SYMBOLS.has(sym)) return true;
  // Heuristic: dollar-named token pinned to $1 with a flat day is a stablecoin.
  const p = t.current_price ?? 0;
  const flat = Math.abs(t.price_change_percentage_24h_in_currency ?? t.price_change_percentage_24h ?? 0) < 0.2;
  return sym.includes('usd') && p >= 0.97 && p <= 1.03 && flat;
}

/** Score one CoinGecko markets row. `trendingIds` is a Set of CoinGecko ids. */
export function scoreToken(t, trendingIds = new Set()) {
  const chg1h = t.price_change_percentage_1h_in_currency ?? 0;
  const chg24h = t.price_change_percentage_24h_in_currency ?? t.price_change_percentage_24h ?? 0;
  const chg7d = t.price_change_percentage_7d_in_currency ?? 0;

  const rawMomentum =
    MODEL.momentumWeights.h1 * chg1h +
    MODEL.momentumWeights.h24 * chg24h +
    MODEL.momentumWeights.d7 * chg7d;
  const momentum =
    ((clamp(rawMomentum, MODEL.momentumFloor, MODEL.momentumCap) - MODEL.momentumFloor) /
      (MODEL.momentumCap - MODEL.momentumFloor)) *
    MODEL.momentumMax;

  const ratio = t.market_cap > 0 ? (t.total_volume ?? 0) / t.market_cap : 0;
  const liquidity =
    ratio <= 0
      ? 0
      : clamp(Math.log10(ratio / MODEL.thinRatio) / Math.log10(MODEL.liquidityFullRatio / MODEL.thinRatio), 0, 1) *
        MODEL.liquidityMax;

  const rank = t.market_cap_rank ?? 9999;
  const maturity = rank <= 50 ? 20 : rank <= 200 ? 15 : rank <= 500 ? 10 : rank <= 1000 ? 6 : 3;

  const trend = trendingIds.has(t.id) ? MODEL.trendMax : 0;

  const score = Math.round((momentum + liquidity + maturity + trend) * 10) / 10;
  return {
    score,
    parts: {
      momentum: Math.round(momentum * 10) / 10,
      liquidity: Math.round(liquidity * 10) / 10,
      maturity,
      trend,
    },
    rawMomentum: Math.round(rawMomentum * 100) / 100,
    volumeRatio: ratio,
    chg1h, chg24h, chg7d,
  };
}

/** The agent's decision for one scored token. */
export function decide(t, s) {
  if (s.volumeRatio < MODEL.thinRatio) {
    return { action: 'IGNORE', reason: `volume is only ${(s.volumeRatio * 100).toFixed(2)}% of market cap — too thin to trust the move` };
  }
  if (s.score >= MODEL.alertScore && s.rawMomentum >= 8) {
    if (s.chg24h < 0 && s.chg1h >= 8) {
      return { action: 'ALERT', reason: `score ${s.score} on a sharp 1h reversal (${fmtPct(s.chg1h)} in the last hour against a red day) — volatile, verify before acting` };
    }
    if (s.chg24h < 0) {
      return { action: 'ALERT', reason: `score ${s.score} with multi-day weighted momentum +${s.rawMomentum}% despite a red day (${fmtPct(s.chg24h)} 24h) — strong trend, cooling today` };
    }
    return { action: 'ALERT', reason: `score ${s.score} with weighted momentum +${s.rawMomentum}% — strong, liquid move` };
  }
  if (s.score >= MODEL.watchScore) {
    return { action: 'WATCH', reason: `score ${s.score} — healthy momentum and liquidity, keep monitoring` };
  }
  return { action: 'IGNORE', reason: `score ${s.score} — no compelling signal right now` };
}

/** A plain-language research brief generated from the token's own numbers. */
export function briefFor(t, s) {
  const lines = [];
  const dir = s.chg24h >= 0 ? 'up' : 'down';
  lines.push(
    `${t.name} (${(t.symbol || '').toUpperCase()}) is ${dir} ${Math.abs(s.chg24h).toFixed(1)}% in 24h ` +
      `(${s.chg1h >= 0 ? '+' : ''}${s.chg1h.toFixed(1)}% in the last hour, ${s.chg7d >= 0 ? '+' : ''}${s.chg7d.toFixed(1)}% over 7 days), ` +
      `ranked #${t.market_cap_rank ?? '—'} by market cap at ${fmtUsd(t.market_cap)}.`
  );
  if (s.volumeRatio >= 0.15) {
    lines.push(`Trading is heavy: 24h volume is ${(s.volumeRatio * 100).toFixed(0)}% of market cap, so the move has real flow behind it.`);
  } else if (s.volumeRatio >= MODEL.thinRatio) {
    lines.push(`Volume is moderate at ${(s.volumeRatio * 100).toFixed(1)}% of market cap.`);
  } else {
    lines.push(`Caution: volume is only ${(s.volumeRatio * 100).toFixed(2)}% of market cap — prices can jump on very little trading.`);
  }
  if (s.parts.trend > 0) lines.push('It is on CoinGecko\'s trending list right now, so attention is rising.');
  if (Math.abs(s.chg24h) >= 25) lines.push('A move this large in one day often retraces; size any interest accordingly.');
  if ((t.market_cap_rank ?? 9999) > 500) lines.push('This is deep long-tail territory: higher upside, materially higher risk of illiquidity.');
  const d = decide(t, s);
  lines.push(`Agent decision: ${d.action} — ${d.reason}.`);
  return lines.join(' ');
}

/** Rank the board: non-stable tokens scored, best first, ties by market cap. */
export function buildBoard(markets, trendingIds = new Set()) {
  return markets
    .filter((t) => t && t.id && !isStablecoin(t))
    .map((t) => {
      const s = scoreToken(t, trendingIds);
      return { token: t, ...s, decision: decide(t, s) };
    })
    .sort((a, b) => b.score - a.score || (b.token.market_cap ?? 0) - (a.token.market_cap ?? 0));
}

/** Comparable peers: same maturity band, nearest market caps (radar-2's comparables). */
export function comparables(board, row, n = 3) {
  const band = (r) => (r <= 50 ? 0 : r <= 200 ? 1 : r <= 500 ? 2 : r <= 1000 ? 3 : 4);
  const b = band(row.token.market_cap_rank ?? 9999);
  return board
    .filter((r) => r.token.id !== row.token.id && band(r.token.market_cap_rank ?? 9999) === b)
    .sort(
      (a, c) =>
        Math.abs(Math.log10((a.token.market_cap || 1) / (row.token.market_cap || 1))) -
        Math.abs(Math.log10((c.token.market_cap || 1) / (row.token.market_cap || 1)))
    )
    .slice(0, n);
}

export function fmtUsd(v) {
  if (v == null || !isFinite(v)) return '—';
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(2)}`;
}

export function fmtPrice(v) {
  if (v == null || !isFinite(v)) return '—';
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (v >= 1) return `$${v.toFixed(3)}`;
  if (v >= 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toPrecision(3)}`;
}

export function fmtPct(v) {
  if (v == null || !isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
}
