# Milestone 3 server contract

Authority order: `GAME_DESIGN_DOCUMENT.md` v4.3, then `docs/ENGINE_CONTRACT.md`, then this file. This file fixes the server's architecture and records how it reads places where the GDD is silent. It may never override the GDD. If they conflict, stop and report.

## 1. Conventions
- ESM, strict TypeScript from `tsconfig.base.json`, `.js` import suffixes, no `any`, no unchecked casts of request data. `tsc -p apps/server` typechecks src and tests with no emit.
- Node 22, Fastify 5, `pg`, `bullmq`/`ioredis` only in the production queue and fan-out adapters. Tests use Vitest and `app.inject`.
- **All domain maths and state transitions come from `@bloomshock/engine`.** Server code loads rows, maps them to engine state, calls the engine, writes the result and ledger. Never re-derive a formula, cap, odds table, timer or price that the engine exports as a function or constant.
- Time comes only from an injected `Clock`, ids from an injected `IdSource`, randomness from an injected `RandomSource` (production: `node:crypto`). No direct `Date.now`/`Math.random` in domain code.
- Every emitted telemetry event goes through `@bloomshock/telemetry` validation and is written in the same transaction as the change.

## 2. Layout
- `src/app.ts` `buildApp(deps)`; `src/index.ts` process entry and graceful shutdown; `src/config.ts` validated env. Production requires `DATABASE_URL`, `JWT_SECRET`, `SERVER_SECRET`, `REVENUECAT_WEBHOOK_AUTH`, `ADMOB_AD_UNIT_MAP`, `ADMOB_SSV_VERIFY_SIGNATURE=true`, and an HTTPS `PUBLIC_BASE_URL` origin. The in-memory store is refused in production.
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
  - `ADMOB_AD_UNIT_MAP` binds verified callbacks to the placement by the segment after the last slash. Production requires a non-empty binding for all six placements with no ID shared between placements. Omitted or mismatched receipt units are ignored when binding is configured. A blank map leaves binding disabled in development and tests.
- **S-16 Client telemetry.** Accept `tutorial_step`, `share_artifact_exported`, `replay_render_failed`, `offer_impression`, `offer_dismissed` and `purchase_started` with empty balance deltas. The server supplies the cohort and deduplicates by account and canonical event hash. Authenticated `POST /v1/attribution/install` accepts `cohortId` (or `cohort_id`) and optional `channel`. Labels start with an ASCII letter or digit and may contain letters, digits, dots, underscores and hyphens up to 64 characters. Only the first change from `organic` emits `install_attributed`. Later calls return the saved cohort with `attributed: false`.
- **S-17 Garden move.** The destination is the anchor for every piece. A Titan can overlap its own footprint. The target bed supplies Overnight Risk Hold and applies the Black Lantern effect when eligible. The account and ordered bed, plant and raid locks serialize the move. An outstanding offline strike prevents changing cells.
- **S-18 Sync.** Return the current bottled weather until its expiry. Return non-retired preserved specimens, the Heirloom and auction purchases as Dome trophies. Reaction IDs are the engine's consecutive-pair matches.
  - `garden.firstFront` and `GET /v1/garden/first-front` expose the current hand, revision, remaining jar count and server timestamps. The GET response wraps the state in `firstFront`. The state is null before a grant. The starter occupies one of four beds during First Front. Unplanted Sprint Seeds leave playable inventory when the hand ends or expires.
  - `garden.stormRacks` lists the current UTC day's unspent racks. Each rack contains `day`, `rackNumber`, `handRevision` and remaining `jars`. The server reserves missed epochs before offline replay and retains consumed racks for the daily cap.
  - `POST /v1/garden/first-front/fire` accepts `jarIndex` (zero-based in the current hand), `handRevision` and `wind`. `POST /v1/garden/storm-rack/fire` also requires `day` and `rackNumber`. Both require an idempotency key and return the updated `firstFront` or `stormRack` alongside `storm`. Deduplicate the response and private `garden.storm` event by `stormId`. The event uses engine payload version 2. Exact plant weight appears in the owner's garden and strike events after two accepted strikes.
- **S-19 Raid responses.** Both sides receive the reserve and positive lantern escrow from commitment onward. The defender also sees them before commitment and on cancellation. A final cut includes the attacker's game view, the outcome and `RESOLVED` status. Resolved views list cut outcomes in order. Cut retries return the stored response.
- **S-20 Season free track.** Needs product confirmation. Count Daily Contracts completed during the current season, capped at the engine's 50 tiers. The Season Pass offer becomes eligible at the engine's Free Tier 5 threshold for a player who does not own the active season's pass.
- **S-21 Replay export.** Decode and replay the V1 strike log with the engine before accepting it. Use the original log's SHA-256 for account-scoped deduplication. Requeuing a failed export uses a UTC-day slot. Share codes are 12 base64url characters from a server-keyed job HMAC. A code collision advances the HMAC counter. If another share claims the code during rendering, the job requeues with a new code and leaves the original share intact. The worker probes FFmpeg with a two-second timeout and checks storage write access, caching the result for 30 seconds. It sweeps every five seconds and claims a two-minute lease with a 90-second renderer deadline. Three expired claims exhaust a job.
  - Feature the first shatter in the final cue when it contains one. Otherwise pick the surviving struck flora with the highest final appraisal, with ties going to the lowest anchor cell. Fall back to the last resolved specimen, then the first surviving flora in board order.
  - Encode portrait H.264/AAC at 720 x 1280 and 30 fps for six seconds through three cues and eight seconds for four or more. Draw antialiased specimen shapes at output resolution. Ease the appraisal from the previous value to the next engine value over 15 frames, including a countdown to zero on shatter. Publish by renaming a temporary MP4 in the storage directory. A ready job and its public share row commit together under the HMAC share code. The job includes an HTTPS download URL. The public replay uses a same-origin media path for local exports, and the OG path aliases the same handler. Both media paths honor a single byte range and HEAD, enforce privacy and ejection before opening a file, and send immutable caching headers for successful responses.

- **S-22 Championship.** Entry begins at account age four elapsed days. Ranked attempts share one forecast per UTC day and attempt number in a Championship-only HMAC domain. Use the standardized Daily Storm tray and baseline ranked storm rules. Rank by the sum of the best five scores per UTC day inside the season. A mid-day reset splits scoring by season and preserves the UTC-day attempt budget.
- **S-23 Guild Cup.** Needs product confirmation. Use the identical virtual Daily Storm tray and a separate HMAC domain, with three attempts per account per UTC day across guilds. Award the floored integer percent of par as Cup points. Contributions stay with the guild that received them. Divide by the larger of the engine guild minimum and distinct accounts whose membership intervals overlap the elapsed portion of the season. Departures leave the denominator intact and new members can lower the score. Milestones at 25, 50 and 100 normalized points latch on first qualifying contribution and grant no rewards.

## 6. Shared seams
Other services must go through these rather than reimplement them.
- `plants.ts`: `loadBoard(tx, accountId, { forUpdate })` returns rows plus an engine `Board`; `plantFromRow(row): Plant`; `savePlant(tx, row, plant, extra?)`; `resolveDueWeather(tx, deps, accountId)`, the only place weather is applied.
- `raid-state.ts`: `loadRaidSlice(tx, deps, accountIds, fruitIds)` and `saveRaidSlice(tx, before, after)`; `advanceRaids(tx, deps, accountIds)` applies due `T0` and timeouts; `settleFruitTerminal(tx, deps, { plantRow, terminal, fee })` is the only way Harvest, Shatter, Preserve or Graft credits a player. It handles LOCKED cancellation and refund, transfer repayment and lantern escrow through the engine, and applies the postings. `noteBeacon(tx, deps, plantRow)` runs after any accepted strike.
- `progress.ts`: `recordHarvest`, `recordActiveDay`, `recordContractSet`, `recordVoluntaryHold`. These update counters used by auction eligibility and referral milestones.
- `moderation.ts`: `isBlocked(tx, a, b)` and `publicHandle(tx, accountId, viewerId?)`, which respect blocks, ejection and the privacy toggle.

## 7. Competitive modes

All six routes require a bearer session. All GETs take no query parameters. Both POSTs require `Content-Type: application/json` and an `Idempotency-Key` header (1–128 printable non-space ASCII characters, excluding comma). A committed retry returns the original 200 response, including after midnight or a guild switch. The schemas below describe JSON. `int` denotes a JSON integer, `number` a finite JSON number, and `?` an optional key. All other keys are required. All request objects reject additional properties.

```ts
Season = { id: string, startsAtMs: int, endsAtMs: int }
Wind = "N" | "S" | "E" | "W"
Weather = "rain" | "frost" | "lightning" | "blood_moon" | "aurora"
Choice = "harvest" | "hold"
Kind = "flora" | "titan" | "copper_reed" | "mist_fern" | "canopy"
Piece = { virtualId: string, kind: Kind }
Next = { attemptNumber: int, forecast: { weather: Weather, wind: Wind }[], par: number }
Request = {
  day: int, attemptNumber: int,
  placements: { pieceId: string, cell: int, redirect?: Wind }[],
  decisions?: { cell: int, choice: Choice }[][]
}
Clock = { season: Season, day: int, nextResetAtMs: int, remainingAttempts: int, next: Next | null }
Plant = {
  id: string, rarity: "common" | "rare" | "epic" | "mythic" | "prismatic",
  baseValue: int, weightGrams: int, strikes: Weather[], checksUsed: int, goodReactions: int,
  glassShell: boolean, overloadUsed: boolean, releasedTransfers: int,
  escrowClaim?: int, noFractureDrop?: boolean, fracturePending?: boolean, eclipseFrame?: boolean,
  beaconCloakedUntilMs?: int, readyAtMs?: int, harvestDisabled?: boolean, weatherFrozen?: boolean,
  terminal?: "harvest" | "shatter" | "preserve" | "graft"
}
Board = { rows: 3, columns: 4, pieces: (
  { kind: "flora" | "titan", cells: int[], plant: Plant } |
  { kind: "copper_reed", cell: int, redirect: Wind } |
  { kind: "mist_fern" | "canopy", cell: int }
)[] }
Reaction = "conducted" | "glasswort" | "overload" | "eclipse" | "black_ice" | "fracture" | "short_circuit"
Event =
  { phase: 1 | 2, kind: "fern" | "shield", cell: int, from: int } |
  { phase: 3, kind: "bolt", cell: int, redirect: int | null, outcome: "hit" | "absorbed" | "fizzle" } |
  { phase: int, kind: "strike" | "skip" | "queue" | "reaction" | "resolution", cell: int,
    from: int | null, source: "fern" | "weather" | "arc", weather: Weather, depth: int,
    reaction: Reaction | null, outcome: "accepted" | "intercepted" | "shattered" | null }
RealizedStorm = {
  board: Board, events: Event[], harvested: int[], appraisal: int,
  presented: { [cell: string]: Choice }
}
Result = {
  season: Season, day: int, attemptNumber: int, remainingAttempts: int,
  score: number, par: number, storms: RealizedStorm[], board: Board, realizedAppraisal: int
}
ChampionshipEntry = { handle: string, seasonScore: number, rank: int }
GuildEntry = {
  guildId: string, name: string | null, total: int, memberCount: int,
  normalizedPerMember: number, rank: int
}
```

`day` is the nonnegative UTC epoch-day index. `attemptNumber` is 1–12 for Championship and 1–3 for Guild Cup. Each `Next` has five forecast entries. A submission contains 1–12 placements, with cell indices 0–11 and piece IDs of 1–40 characters from the status inventory. A Copper Reed needs a redirect. The outer decisions array has up to five entries, indexed by storm starting with storm 1. Each inner array has up to 12 decisions for distinct plant anchors. A duplicate cell in one storm returns 422 INVALID_DECISION. Omitted storms and beds hold. A decision for a plant that already shattered is ignored. A plant explicitly harvested earlier cannot receive another decision. `storms` has five entries. The final storm includes the automatic harvest. Event arrays are in engine order. `presented` uses decimal cell indices as JSON object keys. The response never contains a roll seed.

| Route | HTTP 200 JSON |
|---|---|
| `GET /v1/championship/status` | `Clock & { unlocked: boolean, unlocksAtMs: int, pool: Piece[], bestDailyScores: number[], dailyTotal: number, seasonScore: number, seasonRank: int | null }` |
| `POST /v1/championship/attempt` | `Result & { bestDailyScores: number[], dailyTotal: number, seasonScore: number }` |
| `GET /v1/championship/leaderboard` | `{ season: Season, entries: ChampionshipEntry[], viewer: ChampionshipEntry | null }` |
| `GET /v1/guild-cup/status` | `Clock & { virtualInventory: Piece[], guild: { guildId: string, name: string | null, total: int, memberCount: int, normalizedPerMember: number, milestones: { target: int, progress: number, reachedAtMs: int | null }[], contributions: { handle: string, points: int }[] } | null }` |
| `POST /v1/guild-cup/contribute` | `Result & { guildId: string, points: int, total: int, memberCount: int, normalizedPerMember: number, milestones: { target: int, progress: number, reachedAtMs: int | null }[] }` |
| `GET /v1/guild-cup/leaderboard` | `{ season: Season, entries: GuildEntry[], viewer: GuildEntry | null }` |

Both POSTs take `Request`. Championship best scores are descending, at most five, and include the whole UTC day. Each season receives its own best five per UTC day using attempts recorded in that season. A locked Championship status includes the normal attempt budget and sets `next` to null. A Cup account without a guild receives its virtual inventory and account-wide budget, with both `guild` and `next` null. Exhaustion also makes `next` null. Milestone progress is the current normalized score and can decrease after joining. Its reached timestamp remains permanent for the season.

Leaderboards return up to 100 entries. Equal scores share competition rank (1, 1, 3). Stable tie order uses account ID or guild ID ascending. Championship rank is one plus the number of non-ejected accounts with a strictly higher season score. Private and blocked accounts occupy their global ranks and are omitted from the entries shown to that viewer. The viewer entry and status rank are null if the viewer has no visible score. Cup ranks use exact ratios. Cup entries contain guild data only and its status contribution list omits unavailable public handles.

Errors use `{ "error": { "code": string, "message": string } }`.

| HTTP | Codes |
|---|---|
| 400 | `INVALID_REQUEST`, `INVALID_IDEMPOTENCY_KEY` |
| 401 | `AUTH_REQUIRED`, `INVALID_SESSION` |
| 403 | `ACCOUNT_EJECTED` |
| 409 | `CHAMPIONSHIP_LOCKED`, `GUILD_REQUIRED`, `HANDLE_REQUIRED`, `SEASON_UNAVAILABLE`, `STALE_ATTEMPT`, `ATTEMPT_LIMIT`, `IDEMPOTENCY_CONFLICT`, `MISSING_REDIRECT` |
| 422 | `INVALID_DECISION`, `INVALID_TRAY_PIECE`, `INVALID_CELL`, `INVALID_TITAN` |
| 413 / 415 / 429 / 500 | `BODY_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `RATE_LIMITED`, `INTERNAL_ERROR` |

## Wave 2A launch endpoints

Apply migration 010 before starting the API or workers. It seeds 40 counters, adds the server-managed `accounts.internal_test` flag, and creates Ghost Dare records for existing completed Daily Storm shares. Mark test accounts before playing. The AdMob map now requires distinct units for `restock_peek` and `shatter_seed` alongside the original four placements.

### Discoveries

Authenticated `GET /v1/almanac` returns `foundingDiscovery`, `discoveries` and at most three `hints`. Each discovery includes its opaque recipe ID, family, integer serial, label such as `#0001`, and discovery time. A hint names an owned plant and family with one strike remaining. There is no lookup by recipe ID. Signature and Stormline resolve on accepted strikes, Perfect on voluntary harvest, and Disaster on a real shatter. A matching First Front plant earns the separate badge once. Internal and test accounts, tutorial fixtures, experiments, exhibitions and automatic rollover harvests cannot earn serials.

A transaction gathers all matches before locking the seeded counters in ascending ID order. Both the explicit sync flush and the store commit hook allocate serials before the event sequence lock. The owner's event stream carries `garden.discovery` or `garden.founding-discovery`.

### Dares

- The sender receives a `garden.dare` event with `plantId` and `code` for an ordinary strike with at least 25% actual shatter risk. A charged Glasswort shell makes this risk zero.
- Public `GET /v1/public/dare/:code` returns the plant name, art ID, appraisal, bankable Suncoins, shatter percentage and weather. `GET /v1/public/og/dare/:code.svg` renders the same preview. Both hide the result and weight.
- Public `POST /v1/public/dare/:code` accepts `{ choice, anonWebId? }`. Choice is `harvest` or `hold`. The response includes the actual outcome, the resulting net Suncoins and the value of the recipient's choice. No money moves. The first choice is final. Matching retries return the same result. Dedupe uses a per-code HMAC of the signed-in account, anonymous web ID or fallback IP and user agent. Anonymous counts are approximate.
- Authenticated `GET /v1/garden/dares` returns `dares` with `heldCount`, `cashedCount` and `survivedCount`. Survivors are recipients who held on an accepted strike.
- Public `GET /v1/public/daily/:code` uses a completed Daily Storm share code. It returns 409 `ARCHIVE_PENDING` until the archive gate opens, including while ranked runs span midnight. The unranked response includes the archived seed, forecast, tray, placement, presented decisions, decision score and par.

### Commerce

`POST /v1/commerce/epic-selector/redeem` takes `{ inventoryId, speciesId }` from the authenticated owner. Use the inventory ID of the purchased selector and a species from `sp_epic_01` through `sp_epic_12`. An unredeemed, unrevoked seed of the same species in playable inventory counts as a duplicate and yields 100 Dust. Otherwise the response contains the purchased seed ID. Redemption consumes the token once. Competing or repeated redemptions return 409. The purchase ID follows the seed or Dust grant through transfers and refunds.

Rewarded ads share six starts per UTC day with the existing expiry and receipt rules. Each new placement has a one-per-day limit. A verified `restock_peek` reveals the next five-minute restock at delivery through the reward payload and a private `shop.restock-peek` event. Live stock, previews, Bell Jar reconciliation and sweeps use the V1 UTC-hour schedule. Only Mythic and Prismatic bonus slots qualify for Bell Jar. A verified `shatter_seed` replaces one ordinary Common, Rare or Epic loss from the previous 24 hours with a matching bound seed that cannot generate fracture drops. Optional `plantId` selects the loss. A loss cannot be claimed twice.
