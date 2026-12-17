# Milestone 3 server contract

Authority order: `GAME_DESIGN_DOCUMENT.md` v4.3, then `docs/ENGINE_CONTRACT.md`, then this file. This file fixes the server's architecture and records how it reads places where the GDD is silent. It may never override the GDD. If they conflict, stop and report.

## 1. Conventions
- ESM, strict TypeScript from `tsconfig.base.json`, `.js` import suffixes, no `any`, no unchecked casts of request data. `tsc -p apps/server` typechecks src and tests with no emit.
- Node 22, Fastify 5, `pg`, `bullmq`/`ioredis` only in the production queue and fan-out adapters. Tests use Vitest and `app.inject`.
- **All domain maths and state transitions come from `@bloomshock/engine`.** Server code loads rows, maps them to engine state, calls the engine, writes the result and ledger. Never re-derive a formula, cap, odds table, timer or price that the engine exports as a function or constant.
- Time comes only from an injected `Clock`, ids from an injected `IdSource`, randomness from an injected `RandomSource` (production: `node:crypto`). No direct `Date.now`/`Math.random` in domain code.
- Every emitted telemetry event goes through `@bloomshock/telemetry` validation and is written in the same transaction as the change.

## 2. Layout
- `src/app.ts` `buildApp(deps)`; `src/index.ts` process entry and graceful shutdown; `src/config.ts` validated env. Production refuses to start without `DATABASE_URL`, `JWT_SECRET`, `SERVER_SECRET` and `REVENUECAT_WEBHOOK_AUTH`. The in-memory store is refused in production.
- `src/store/` transaction interface, table definitions, memory adapter, Postgres adapter, migration runner.
- `src/services/*.ts` one per domain; `src/routes/*.ts` thin Fastify plugins with JSON schema validation; `src/worker.ts` sweeper; `src/push.ts`; `src/events.ts`.
- `migrations/001_init.sql` plus incremental SQL migrations. The runner records each complete filename.

## 3. Store
- One `Store` with `transaction(fn)` and `read(fn)`. A transaction offers typed row operations (get, find, insert, insert-if-absent, update, delete) over a declared table registry, with `forUpdate`. Services are written once and run on both adapters.
- Postgres: one pooled client, explicit `BEGIN` / `SELECT … FOR UPDATE` / `COMMIT`, `ROLLBACK` on error, always released; retries `40001` and `40P01` a bounded number of times. Identifiers come only from the registry; values are always parameters. Bigints that hold money are parsed to safe integers or rejected.
- Memory: serialized transactions, full rollback on throw, rows copied in and out, and the same primary key, unique and non-negative money constraints as SQL.
- **Lock order**, always: accounts ascending by id, then beds/plants ascending by id, then raids, listings, guilds, then everything else. All wallet changes lock the account's wallet row first. Harvest, Raid, Preserve and Graft lock the same `plant_id` row and check `state != COMMITTED`.
- External calls (push, RevenueCat) never happen inside a transaction. Use the outbox.
- `audit_ledger` is append-only and gets every posting. Each transaction sums to zero per currency. The wallet row equals the sum of its postings.

## 4. HTTP rules
- Every response, including errors, 404s, SSE and hijacked replies, carries `X-Server-Time-Ms`.
- Errors are `{ error: { code, message } }`. `EngineError` maps to 409 (or 422 for invalid input). Never leak stack traces or SQL.
- Sessions are HMAC-signed bearer tokens. Guest auth takes an optional device key so a repeat call restores the same account.
- Economy POSTs accept an `Idempotency-Key` header (or body `idempotencyKey`) where no natural key exists. Same key with the same body replays the stored response; with a different body it returns 409.
- A client never supplies a price, balance, weight, seed, time, IP, ASN or outcome. A vine's kind is disclosed to the attacker once cut and to both sides after resolution. The attacker gets the engine's probabilistic tells once the mini-game starts. The real accuracy of a tell, roll seeds, server secrets and other players' private state stay private. Exact weather is exposed for the next 3 epochs only, then probability bands.

## 5. Interpretations (GDD silent)
Everything here that is a tunable number lives in `src/game-config.ts`, marked provisional.
- **S-01 Shop stock.** The GDD gives seed prices and a 5-minute cycle but no stock odds. Stock is derived from `HMAC(server_secret, shop_epoch_id)`: 6 slots, two Common, one Rare, one Epic/Titan, one Support, and one slot that is Mythic 2%, Prismatic 0.5%, else Common. Needs product confirmation.
- **S-02 Preserve and Graft fees.** The GDD gives only the combined daily sink (1,200 ☀). Each fee is 600 ☀. Needs product confirmation.
- **S-03 Raid charges.** The GDD names the charge but not its supply. An account has 5 per UTC day, matching 5 rewarded raids.
- **S-04 Species.** Seed rows carry a class and neutral species id `sp_<rarity>_<nn>`; clients map art.
- **S-05 Beds.** Unlock by roadmap phase (§6.2), with no price, because none is given.
- **S-06 Refund shortfall.** A refund or chargeback removes the exact Purchased 💧 and unredeemed entitlements. If some were already spent, the shortfall is recorded as a debt and later Purchased credits pay it first. Balances never go negative.
- **S-07 NPC bid bands.** Provisional species/appraisal bands in config, funded only by the Treasury.
- **S-08 ASN.** An injected `AsnResolver` supplies it. An unknown ASN fails the web tap closed.
- **S-09 Extra routes.** The GDD flow needs a few routes beyond the M3 list: Daily Storm `placement`, `decide`, `attempt`; raid `cut`; gacha target selection within `pull`. They are additive.
- **S-12 Daily Storm attempts.** One ranked attempt per account and UTC day, enforced by a partial unique index on `(account_id, day) WHERE ranked`. Practice attempts on past days are unlimited rows.
- **S-10 Handles.** 3–20 of `[A-Za-z0-9_]`, unique case-insensitively, filtered after leetspeak and separator normalization.
- **S-11 Push payload signing.** Ed25519 so a client can verify with a public key.
- **S-13 Online presence.** "Online" is a server lease renewed by `sync/delta` and by an open event stream (90s). An epoch that starts inside the lease resolves live (Hold is the default). Any other epoch goes through the engine's offline replay. A client flag never decides this.
- **S-14 Daily Contracts.** Each of the three eight-hour UTC windows has one contract for four server-recorded harvests. Completion pays floor(1,750 / 3) Suncoins from ledgered issuance, applies any active Pact bonus at completion, and earns one shield subject to the engine's storage cap. The shield earn interval uses the UTC window opening. Completing all three windows in one UTC day records one contract set. Needs product confirmation.
- **S-15 Rewarded ads.** An Ordinary Harvest ad credits 125 Suncoins from `issuance:rewarded-ad`, derived by dividing the engine's daily ad faucet by the placement cap and rounding down. Incubator ads target a growing Flora or Titan owned by the player and shorten its timer by up to 15 minutes. A matured or otherwise unavailable plant yields one bound Speed-Grow Fertilizer instead. Contract ads yield one bound `contract_cosmetic_fragment`. The fragment has no gameplay effect. A Post-Raid Shield ad can start during the engine's six-hour window after a raid resolves against the player. Delivery adds two hours to the later of the current time and the current immunity end.
  - Every attempt occupies a slot on its creation date in UTC until it expires. The engine supplies the daily limits of two Harvest ads, two Incubator ads, one Contract ad, one Post-Raid Shield ad, and six total. Starts with neither callback expire after 15 minutes. Client-completed attempts awaiting verification expire 24 hours after client completion. A late client callback is recorded on an expired attempt. A late verified receipt admits an expired attempt only when both original-day limits have room. A receipt that arrives when either limit is full is retained with status `expired`.
  - A verified AdMob receipt is durable before an immediate grant is attempted. The account row lock serializes cap checks, callback transitions and delivery. A pending grant returns the recorded attempt state after a transient delivery error. The worker sweeps every 15 seconds and reconciles eligible, undelivered receipts starting at 60 seconds. It skips ejected players. The outcome, currency postings, telemetry and compensation outbox event commit together. Sync repeats `pendingAdCompensations`, including rewards credited by the worker, until `POST /v1/ads/compensations/ack` records the first acknowledgement in `player_notified_at`. Acknowledgement returns only the caller?s compensated attempts.
  - AdMob signature verification uses the UTF-8 percent-decoded query before the final `signature` and `key_id` parameters and preserves literal `+` characters. The verifier reads receipt fields from that same decoded text and rejects duplicate AdMob field names. Shared-secret callbacks and unsigned callbacks in development and tests use standard query parsing.

  - The provisional Ordinary Harvest start window is 24 hours. A five-stack harvest is the jackpot. Only terminal Flora and Titan harvests below that stack count qualify, and an active or granted attempt reserves the bound plant. Expiration releases the reservation. Delivery rechecks the bound plant and competing attempts without reapplying the start window. An inadmissible receipt is retained on an expired attempt.
  - Optional `ADMOB_AD_UNIT_MAP` binds verified callbacks to the placement?s configured IDs using the segment after the last slash. Omitted or mismatched receipt units are ignored when binding is enabled.
- **S-16 Client telemetry.** Accept `install_attributed`, `tutorial_step`, `share_artifact_exported`, `replay_render_failed`, `offer_impression`, `offer_dismissed` and `purchase_started` with empty balance deltas. The server supplies the cohort and deduplicates by account and canonical event hash.
- **S-17 Garden move.** The destination is the anchor for every piece. A Titan can overlap its own footprint. The target bed supplies Overnight Risk Hold and applies the Black Lantern effect when eligible. The account and ordered bed, plant and raid locks serialize the move. An outstanding offline strike prevents changing cells.
- **S-18 Sync.** Return the current bottled weather until its expiry. Return non-retired preserved specimens, the Heirloom and auction purchases as Dome trophies. Reaction IDs are the engine's consecutive-pair matches.
- **S-19 Raid responses.** Both sides receive the reserve and positive lantern escrow from commitment onward. The defender also sees them before commitment and on cancellation. A final cut includes the attacker's game view, the outcome and `RESOLVED` status. Resolved views list cut outcomes in order. Cut retries return the stored response.
- **S-20 Season free track.** Needs product confirmation. Count Daily Contracts completed during the current season, capped at the engine's 50 tiers. The Season Pass offer becomes eligible at the engine's Free Tier 5 threshold for a player who does not own the active season's pass.
- **S-21 Replay export.** Validate the V1 strike-log envelope and use the exact log's SHA-256 as the account-scoped deduplication key. Requeueing a failed export consumes a UTC-day slot. Share codes are HMACs of the server-generated job IDs. The worker probes FFmpeg at most once per 30 seconds with a two-second subprocess timeout, sweeps every five seconds, and claims a two-minute lease with a 90-second renderer cancellation deadline. Three expired claims exhaust a job. Renderer calls run outside transactions and must honor cancellation. The renderer is responsible for decoding, encoding, storage and returning an HTTPS download URL.

## 6. Shared seams
Other services must go through these rather than reimplement them.
- `plants.ts`: `loadBoard(tx, accountId, { forUpdate })` returns rows plus an engine `Board`; `plantFromRow(row): Plant`; `savePlant(tx, row, plant, extra?)`; `resolveDueWeather(tx, deps, accountId)`, the only place weather is applied.
- `raid-state.ts`: `loadRaidSlice(tx, deps, accountIds, fruitIds)` and `saveRaidSlice(tx, before, after)`; `advanceRaids(tx, deps, accountIds)` applies due `T0` and timeouts; `settleFruitTerminal(tx, deps, { plantRow, terminal, fee })` is the only way Harvest, Shatter, Preserve or Graft credits a player. It handles LOCKED cancellation and refund, transfer repayment and lantern escrow through the engine, and applies the postings. `noteBeacon(tx, deps, plantRow)` runs after any accepted strike.
- `progress.ts`: `recordHarvest`, `recordActiveDay`, `recordContractSet`, `recordVoluntaryHold`. These update counters used by auction eligibility and referral milestones.
- `moderation.ts`: `isBlocked(tx, a, b)` and `publicHandle(tx, accountId, viewerId?)`, which respect blocks, ejection and the privacy toggle.
