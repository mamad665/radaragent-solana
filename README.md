# RadarAgent — Solana Long-Tail Market Agent

An AI market agent for Solana's long tail. RadarAgent scans 200 Solana-ecosystem
tokens on live CoinGecko data, scores them with a transparent radar model,
writes plain-language research briefs, watches Solana wallets on-chain, and
keeps a decision log of what it alerts on, watches, or ignores — and why.

**Data by CoinGecko API.** Solana chain data via public mainnet RPC. Read-only:
the agent never trades, never signs, never holds keys.

Built for the **Superteam × CoinGecko Long Tail hackathon** (AI Agents track).

## What is new here (vs Token Radar)

RadarAgent evolves [Token Radar](https://github.com/mamad665/token-radar)
(radar-2), a make.fun entry that scored pre-token protocols from a sealed
snapshot. The new feature, built during the Long Tail window (from 1 Dec 2026),
turns that static scorer into a live agent:

| | Token Radar (radar-2) | RadarAgent (radar-3) |
|---|---|---|
| Data | Sealed snapshot file | **Live CoinGecko API** (markets, trending, token prices), auto-refreshing; a real CoinGecko snapshot captured at build time renders instantly and is replaced by live data as soon as the API answers (the status line always says which is shown) |
| Universe | Pre-token protocols | **200 Solana-ecosystem tokens**, refreshed per scan |
| Model | Peer FDV/TVL × growth × maturity × breadth | Momentum × liquidity × maturity × trend — same transparent style, live inputs |
| Output | Static ranked board | Ranked board **+ agent briefs, alerts, watchlist, decision log** |
| Chain | None | **Solana mainnet**: wallet balances, SPL/Token-2022 accounts, signatures, epoch/slot strip |
| Behavior | One-shot report | **Autonomous scan loop** (60s) that researches, monitors, decides and explains |

The scoring DNA is inherited on purpose: every constant is stated in the UI,
every token is scored by the same function, and nothing is special-cased.

## How the agent works

1. **Research** — each scan pulls CoinGecko markets (Solana-ecosystem category,
   pages 1–2, with 1h/24h/7d changes and 7d sparklines) plus the trending list.
2. **Score** — radar-3: momentum (0–40, weighted 1h/24h/7d), liquidity (0–25,
   volume/market-cap on a log scale), maturity (0–20, market-cap rank band),
   trend (0–15, CoinGecko trending membership). Stablecoins are excluded.
3. **Decide** — ALERT (score ≥ 70 with a momentum spike), WATCH (≥ 45), or
   IGNORE (volume under 1% of market cap, or a weak score). Every decision is
   logged with its reason.
4. **Explain** — clicking a token generates a research brief from its own
   numbers: move size, volume quality, trend status, long-tail risk flags,
   and comparable peers in the same maturity band.
5. **Monitor** — watchlist tokens alert at ±5% moves; the wallet panel reads
   any Solana address (SOL balance, token accounts valued with CoinGecko
   prices, recent signatures) and flags new transactions between checks.

## CoinGecko API usage

- `GET /coins/markets` — Solana-ecosystem universe with price changes + sparklines
- `GET /search/trending` — trend signal
- `GET /simple/price` — SOL reference price
- `GET /simple/token_price/solana` — per-mint pricing for wallet holdings

Runs keyless on the public API with caching and graceful rate-limit handling.
An optional API key field (stored only in the browser) raises the limits.

## Solana usage

Public mainnet JSON-RPC: `getEpochInfo`, `getBlockHeight`, `getBalance`,
`getTokenAccountsByOwner` (SPL Token + Token-2022, jsonParsed),
`getSignaturesForAddress`, with endpoint fallback and 429 backoff. All reads;
no wallet connection, no signing.

## Screenshots

![Radar board and agent brief](screenshots/board-and-brief.png)

![Solana wallet watch](screenshots/wallet-watch.png)

## Run it

Static site, no build step:

```bash
node server.mjs        # dev server with CoinGecko/RPC proxy on :8791
# or serve the folder with any static host; the app calls the public APIs directly
```

`node test.mjs` runs the scoring model and the wallet-read path against live
data from the command line.

## Files

- `index.html`, `style.css` — page shell and styling
- `radar-core.js` — radar-3 scoring model, decisions, briefs (pure, testable)
- `app.js` — data fetching, rendering, agent loop, wallet watch
- `server.mjs` — local dev server (static + API proxy)
- `test.mjs` — live-data test harness

## Honesty notes

RadarAgent is a research and monitoring tool, not financial advice and not a
trading bot. Scores summarize public market data; thin long-tail tokens can
move violently on little volume, and the agent says so when it sees it.
