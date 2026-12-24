# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Project

DocAI — a company run by a human CEO and a set of agent teams, reporting to the CEO over Telegram.

It started as, and still contains, the daily market report: after the US market closes it collects the closing quotes for the broad indices and the sector ETFs, summarises the session, and projects which KRX sectors are likely to be affected on the next Korean trading day. That report has to be ready before KRX opens at 09:00 KST, because the trading team reads it.

The package name in `package.json` is `docai` and the repo directory is `aisaas`; both predate the current scope and are kept as-is.

The hard rules (Clerk integration, secret handling, queueing, webhook verification) live in `AGENTS.md`, imported above, so they are always loaded alongside this file.

## Commands

```bash
npm run dev      # dev server (Turbopack, port 3000)
npm run build    # production build
npm start        # serve the production build
npm run lint     # eslint (flat config)
```

```bash
npm test         # vitest, the merge gate
npm run test:watch
```

`npm test` must pass before anything merges. It runs in about a second and needs no Docker, no credentials and no network — a gate that needs setting up is one that gets skipped. `npx tsc --noEmit` is the type check (`noEmit` is already set in tsconfig).

Tests live in `tests/`, organised by department, and `tests/README.md` says where a new one goes. The short version: a new strategy gets its own file for its own decisions and needs no changes to `tests/trading/invariants.test.ts`, which runs against generated proposals and so covers new strategies by construction. Only a new promise the desk makes belongs in that file.

## Stack

Pinned — update this file when it changes.

- Next.js 16.2.x / App Router / TypeScript / Tailwind CSS v4
- Auth: Clerk (`@clerk/nextjs`)
- DB: Supabase (`@supabase/supabase-js`), Postgres
- Queue: Upstash QStash (`@upstash/qstash`)
- Models: Anthropic (`@anthropic-ai/sdk`)
- Deploy: Vercel

The Clerk, Supabase, QStash, and Anthropic SDKs are all installed. `package.json` also pins `sharp` and `postcss` overrides to patched versions — leave them. Still check `package.json` before importing anything beyond this list: there is no test runner, no ORM, and no UI library.

`.gitignore` ignores `.env*` wholesale, but **`.env.example` was force-added and is tracked** — it is the one env file that reaches the remote, so it must never hold a real value. `.env.local` stays local. Adding a variable means editing both.

## Architecture

Work is split into teams under `lib/teams/`, all sharing the same infrastructure.

**Jobs and workers.** Per the queueing rule in `AGENTS.md`, `app/api/jobs/*` is the scheduled entry point: it enqueues to QStash and returns. `app/api/workers/*` does the work. A job that would exceed the function ceiling is split across several workers chained through the queue — the market report does generation and translation as two workers, and the strategy team has four. `app/api/jobs/failure` is QStash's failure callback, so a run killed mid-flight still reports itself.

Not everything is a schedule. `workers/position-watch` is a **chain**: while the desk holds anything it polls the balance every 15s and acts on the exits, then queues its own successor. QStash crons are minute-grained at best, and a stop checked every five minutes is not a stop — a position read −1.55% at 09:16 and −5.21% at 09:20 on 2026-09-03. The chain ends when the desk is flat, when the session closes, or at a generation cap, so a bug cannot leave a function re-queueing itself forever.

**Schedules live in QStash, not in this repo.** Nothing here creates or verifies them, so this table is a transcription — if it disagrees with the Upstash console, the console wins. Crons are UTC.

| Job | Cron | KST |
|---|---|---|
| `market-close` | `0 22 * * 1-5` | 07:00 |
| `trading` | `40 23 * * 0-4` | 08:40 |
| `trading-tick` | `10-59/5 0`, `*/5 1-5`, `0-10/5 6` (all `* * 1-5`) | 09:10–15:10, every 5 min |
| `trading-close` | `15 6 * * 1-5` | 15:15 |
| `strategy-meeting` | `0 0,4 * * *` | 09:00, 13:00 |
| `strategy-report` | `0 8 * * *` | 17:00 |

`TRADING_CONFIG.tickIntervalMinutes` is documentation only — nothing reads it. Changing the tick cadence means changing the three `trading-tick` crons.

The close is 15:15, not 15:30: KRX runs a closing auction from 15:20, so an order sent at the bell does not trade and the position would carry overnight.

**Runs.** Every team writes to the shared `runs` table via `lib/runs.ts` (team, kind, key, status, phase). This is what `/status` reads, and it is how a multi-worker pipeline keeps one identity end to end.

**Who is on duty** is `lib/teams/roster.ts`, not the schedules. A department that is off duty still gets woken; its job endpoint declines the work, claims no run and spends nothing. Only the endpoints that *begin* a day's work consult it — `trading-tick` and `trading-close` deliberately do not, because gating them would let a desk stood down mid-morning stop running its stop-losses while still holding stock.

As of 2026-12-24 every department is stood down. The reasons are recorded in the roster; in short, the paper account's 모의투자 registration lapsed, the strategy is being reworked before new credentials are issued, and the market report was stood down with the desk because the desk is its only reader.

**Teams.**
- `market-report` — Finnhub quotes → Anthropic summary → KRX sector outlook, English as the source of record with a Korean translation. Notifies over Telegram. Its sector view is the only input that distinguishes `agent-v1` from the rule-based desk beside it, so it goes on and off duty with the trading desk — and one session earlier, since a desk that opens before the first report has run is trading blind. **Stood down 2026-12-24.**
- `trading` — morning day-trading against the Korea Investment **paper** account. **Stood down 2026-12-24**: the paper account's 모의투자 registration lapsed (`inquire-balance` returns rt_cd=1 `모의투자 신청내역을 확인하세요` — an authenticated refusal, so the app key is still good), and the strategy is being reworked before credentials are re-issued. Every limit lives in `lib/teams/trading/config.ts` as code, never as prompt; exits are generated by the risk gate and a strategy cannot propose them. `kis.ts` refuses to run against the live host at all. The candidate screen runs inside each tick, not at open: it reads today's accumulated turnover, which is zero before the bell. It costs six ranking calls and nothing else — the response carries shares outstanding and KIS's own traded-value-to-market-cap figure, so no per-ticker quote is needed. Those six are one per market per price band, because the endpoint returns thirty rows ranked by *absolute* turnover, which contradicts a screen looking for turnover relative to size; banding by price took the pool from 60 names to 180.

  Several strategies run side by side, registered in `strategies/index.ts` with a `priority` and a `live` flag. `capitalKrw` (₩20m, a decision rather than a reading of the deposit) is split evenly among the live ones at the open and frozen in the run metadata; the per-order ceiling is that budget over `maxEntriesPerDay`, so the two cannot drift apart. A ticker is claimed by whoever's buy reaches the broker first and stays claimed for the session, which is what keeps per-strategy profit attributable — and it means fills can be read straight off the balance, since a name is bought exactly once a day. A non-live strategy still runs and records what it would have done. Loss limits gate entries only, never exits.
- `strategy` — researches business ideas across the day's meetings and files one to the CEO at 17:00 KST. The cycle key is computed (`cycle.ts`), not taken from the calendar, because a meeting after the filing already belongs to tomorrow. **Stood down**: `strategy/search` was 84% of all model spend at $0.85 a call, because the web search results return into context at ~127k input tokens.

**Talking to the CEO.** `lib/telegram/` handles both directions. Outbound is notifications; inbound is a command registry (`commands.ts`) where `/help` is generated from the registry, so a command cannot be added undocumented. `TELEGRAM_CHAT_ID` doubles as the allowlist, and the webhook checks the secret header. `lib/approvals.ts` plus `/approvals` is the gate for anything needing a human decision.

**Trading results** are captured at the close by `lib/teams/trading/performance.ts` and stored in `equity_snapshots`, one row per trading day and environment. This exists because the broker forgets a position the moment it is flattened — the balance never says what a closed trade sold for — so a session's result is recoverable for about an hour and then gone. Fill prices come from one execution-inquiry call a day, and realised profit is credited per strategy, which is only possible because a ticker belongs to exactly one strategy for the session. `/performance` reads it; returns are summed rather than compounded, because the desk flattens daily and starts again from the same fixed capital.

**Model usage** goes through `lib/llm.ts`, which records every call to `llm_usage` (tokens, cache, web searches). `/cost` prices that table from the rate table in `commands.ts` — update the rates there when pricing changes.

## Next.js 16 specifics

Per `AGENTS.md`, read `node_modules/next/dist/docs/` before writing code. Load-bearing deltas from Next 14/15 habits:

- **Request APIs are async** — `params`, `searchParams`, `cookies()`, `headers()`, and `draftMode()` must be awaited. Same for `icon`/`opengraph-image` params and `sitemap`'s `id`.
- **`middleware.ts` is now `proxy.ts`** — Next 16 renamed it; `middleware.ts` is deprecated and must never be created. The file goes at the repo root (`proxy.ts`, alongside `app/`) because this project has no `src/` directory, and it exports `proxy`. Same functionality, new name.
- **Turbopack is the default** for both dev and build.
- **`next lint` was removed** — hence `"lint": "eslint"` and the flat config in `eslint.config.mjs`.
- **Caching**: `use cache` plus `cacheComponents: true` in `next.config.ts` is the current model; `experimental.dynamicIO` and `experimental.useCache` are gone. Cache Components are not enabled here, so `node_modules/next/dist/docs/01-app/02-guides/caching-without-cache-components.md` describes current behavior.
- `images.domains` and `next/legacy/image` are deprecated, and several `next/image` defaults changed.

Full list: `node_modules/next/dist/docs/01-app/02-guides/upgrading/version-16.md`

## Conventions

- Tailwind CSS v4 via `@tailwindcss/postcss` — the theme lives in the `@theme inline` block in `app/globals.css`; there is no `tailwind.config.js`.
- Path alias `@/*` maps to the repo root (not `src/` — there is no `src/` directory).
- Dark mode has two independent mechanisms: `prefers-color-scheme` in `globals.css` swaps the `--background`/`--foreground` variables, while components use `dark:` variants directly. There is no theme provider or class-based toggle.
- Geist Sans/Mono load in `app/layout.tsx` and are exposed as `--font-sans`/`--font-mono`, but `globals.css` sets `body { font-family: Arial… }` — elements need an explicit `font-sans` class to get Geist.

## Workflow

- New features go on a branch. Never commit directly to main.
- Schema changes are recorded as Supabase migration files.
- Everything in the repository — docs, code, comments, commit messages, PR descriptions — is written in English. Conversation with the user is in Korean unless they ask for English.
