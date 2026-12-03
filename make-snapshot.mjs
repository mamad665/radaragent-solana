// Captures a real CoinGecko snapshot for the demo fallback (run at build time).
import { writeFileSync } from 'node:fs';
const CG = 'https://api.coingecko.com/api/v3';
const j = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u} -> ${r.status}`); return r.json(); };
const [p1, p2, trending, sol] = await Promise.all([
  j(`${CG}/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=1&sparkline=true&price_change_percentage=1h,24h,7d`),
  j(`${CG}/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=100&page=2&sparkline=true&price_change_percentage=1h,24h,7d`),
  j(`${CG}/search/trending`),
  j(`${CG}/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true`),
]);
const trim = (t) => ({
  id: t.id, symbol: t.symbol, name: t.name, image: t.image,
  current_price: t.current_price, market_cap: t.market_cap, market_cap_rank: t.market_cap_rank,
  total_volume: t.total_volume,
  price_change_percentage_1h_in_currency: t.price_change_percentage_1h_in_currency,
  price_change_percentage_24h_in_currency: t.price_change_percentage_24h_in_currency,
  price_change_percentage_7d_in_currency: t.price_change_percentage_7d_in_currency,
  sparkline_in_7d: { price: (t.sparkline_in_7d?.price || []).filter((_, i) => i % 4 === 0) },
});
const snap = {
  captured_at: new Date().toISOString(),
  source: 'CoinGecko API (coins/markets solana-ecosystem, search/trending, simple/price)',
  markets: [...p1, ...p2].map(trim),
  trending: trending.coins,
  solana: sol.solana,
};
writeFileSync(new URL('./snapshot.json', import.meta.url), JSON.stringify(snap));
console.log(`snapshot: ${snap.markets.length} markets, captured ${snap.captured_at}`);
