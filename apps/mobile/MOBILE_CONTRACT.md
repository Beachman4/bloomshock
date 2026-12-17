# Milestone 4 mobile contract

Authority order: `GAME_DESIGN_DOCUMENT.md` v4.3, `docs/ENGINE_CONTRACT.md`, `packages/art-pipeline/ART_CONTRACT.md`, `apps/server/SERVER_CONTRACT.md`, then this file. This file fixes interfaces and records choices where the GDD is silent. If two conflict, stop and report.

## 1. Package rules
- Expo SDK 54 (native versions from `expo install`, not npm latest), Expo Router, strict TypeScript, no `any`, portrait only. `tsc -p apps/mobile` typechecks app, src and tests.
- **No rule, price, odds, timer, cap or formula is written here if `@bloomshock/engine` exports it.** Screens display engine results. Art, atlas, layout, shaders and raid tells come from `@bloomshock/art-pipeline`. Telemetry goes through `@bloomshock/telemetry` validation; invalid events are dropped. No SVG/XML parsing at runtime.
- Only `apps/mobile/**`, `scripts/build-android.cjs` and `scripts/distribute-android.cjs` may be edited. `pnpm-lock.yaml` changes only through `pnpm install`. Root `package.json`, tsconfig, `packages/*` and other apps are read-only. `google-services.json` is never changed.
- Pure logic (controllers, parsers, reducers) lives in `src/**` without React Native imports, so Vitest runs it in Node. Native modules sit behind small adapters. Time, randomness and ids are injected into logic.

## 2. Layout and ownership
| Path | Contents |
|---|---|
| `app/**` | Expo Router routes, thin |
| `src/theme/`, `src/ui/` | tokens, fonts, shared components |
| `src/platform/` | MMKV storage (memory fallback), haptics, push, app state |
| `src/net/` | API client, `clock_offset_ms`, idempotency keys, SSE, query client |
| `src/game/` | Zustand store, local offline engine, server sync |
| `src/renderer/` | Skia Canvas, atlas baking, shaders, tiering |
| `src/ftue/`, `src/raid/`, `src/daily/`, `src/shop/`, `src/hatchery/`, `src/social/` | controllers and screens |
| `src/replay/` | strike log, exporter |
| `src/links/` | deep links, cold start |

## 3. Interpretations
- **B-01 Offline play.** When the API is unreachable the app plays a local garden driven by the engine. Local state is marked `demo`, its ☀, 💧 and specimens are never uploaded as truth, and a persistent "Offline garden" label shows. Server state replaces it on sync. Only the FTUE entitlement reconciles, through the idempotent `/v1/ftue/claim`. A 4xx is a real answer, never a reason to enter demo mode.
- **B-02 Money offline.** Purchases, paid pulls, auctions and raids on real players are disabled offline with a plain reason. Hatchery practice offline uses demo tickets and says so. Never fake a purchase success.
- **B-03 Store billing.** Purchases go through a `BillingAdapter`. Without store products or a RevenueCat key the adapter reports `unavailable`, prices are shown as the USD reference price, and Buy is disabled with the reason.
- **B-04 Ranked Daily Storm** needs the server (seed reveal is server-stamped). Offline offers practice on past seeds, labelled unranked.
- **B-05 Share host.** Mobile share URLs and App Links use `EXPO_PUBLIC_WEB_BASE_URL`, which defaults to `https://bloomshock.the9grounds.com`. Daily Storm shares are four lines: title, storm marks, medal with percent of Par, and link. The medal comes from the engine.
- **B-06 Push payload.** Signature is Ed25519 (server S-11) with the public key from `EXPO_PUBLIC_PUSH_PUBLIC_KEY`. An unsigned, malformed or badly signed payload never opens a purchase or raid sheet; it goes to the home screen. Price in a payload is a hint; the server quote wins.
- **B-07 MP4 export.** The app uses `NativeReplayExporter` when available and falls back to the server worker. The worker returns a job ID and status. The app polls queued jobs and opens the HTTPS video only when ready.
- **B-08 Raid tells.** The client receives vine tells before a cut and the actual outcome for that cut in its receipt. Resolved raids can disclose their cut outcomes in the defender replay. The client generates the FTUE raid locally.
- **B-09 FTUE clock.** Beats advance on the player's action, with the GDD times as targets and gentle prompts. The 0:10 siren counts down immediately and defaults to Hold (first storm is protected). The tutorial raid's engine-defined countdown starts with the first cut. The player may run before cutting. Saved raids with an existing deadline keep that deadline.
- **B-10 Jars.** First Front and Storm Rack jars release after a 600 ms hold. Odds on the board come from a dry run of the engine's `unleashJar` with the same provenance, so a shelled plant reads as safe. A fire receipt's `storm` and its `garden.storm` event are one storm, matched by `stormId`.
- **B-11 Shatter card.** It opens after the cascade lands, only for plants that broke, and carries no paid offer. The share message always ends with the link. `modules/bloomshock-share` attaches the picture on Android. Builds without it share the text and link alone.
- **B-12 Hidden products.** `storefront` in `src/shop/catalog.ts` leaves out products the game can't show yet. Remove an ID from `unrendered` once its art ships.
- **B-13 Gauntlet.** Runs live on the device and never reach the server. Plants use `experiment` provenance, which pays no ☀ and earns no serial.
- **B-14 Companion perch.** The perched pet is saved per account on the device and has no effect on play. `petArtworks` maps every roster ID onto 12 artworks, three per animal.
- **B-15 Glasshouse wings.** Three looks for the arch, each earned by a skill or progress milestone and never by surviving a roll: clear a Gauntlet run, find 3 recipes, or score in ranked Daily Storms on 3 different days. Progress and the chosen wing are saved on the device. Wings are baked into the board image and never touch beds, odds or payouts.

## 4. Look
Use the theme tokens for obsidian surfaces, brass hairlines and restrained bioluminescent accents. IM Fell Double Pica for titles, Barlow Semi Condensed for UI, tabular figures for every number. Touch targets at least 44 pt, text scales, motion respects the system setting, and state uses labels alongside colour. Never `$` for `✦` or `☀`.

## 5. Live service handoff

- Guest sign-in sends the device's current `utcOffsetMinutes` independently of notification permission.
- The sync snapshot exposes `bottledStorm`, `ownedTrophies` and `pendingAdCompensations`. Use `selectBottledStorm` and `selectOwnedTrophies` across server and demo play. Move actions take numbered beds in both modes. Server moves resolve the destination bed ID and journal the mutation.
- `track(event, properties, { once?, txId? })` validates client telemetry, supplies its authenticated account and server-adjusted timestamp, and persists optional once keys per account. The queue holds at most 200 pending events. At capacity it evicts only the sending account's oldest pending event, or declines the new event if that account has no evictable entries.
- The layout flushes on foreground, background, 20 queued events or 15 seconds. `POST /v1/telemetry` receives up to 100 entries for the active account. Both `accepted` and `rejected` counts resolve that request. HTTP 400, 413 and 422 are isolated by splitting the batch. Other transport failures back off, and the server deduplicates retries by canonical event content.
- Tutorial checkpoints are stored locally before sign-in and transferred after the bound guest's FTUE claim succeeds. The server owns `tutorial_completed`, `first_mutation`, `first_harvest`, `daily_storm_completed` and `daily_storm_shared`. It drops the client copies at ingestion.
- Season Pass offers require the current season window, the free-track tier and the server's `offerEligibility.seasonPass` flag.

### Rewarded ads

`useRewardedAd(placement, plantId?)` exposes availability, status, errors, test unit status and `show()`. Supply the plant ID for an Incubator boost or a Shatter seed. The adapter starts the SDK lazily and requests non-personalized ads. It forwards the server's SSV data verbatim and persists earned completions before submitting them. The server grants rewards after verification. Compensation acknowledgements are queued after the toast appears.

Set `ADMOB_ANDROID_APP_ID` or `EXPO_PUBLIC_ADMOB_ANDROID_APP_ID`, and `EXPO_PUBLIC_ADMOB_IOS_APP_ID` for the config plugin. Configure a separate rewarded unit per placement and platform using the variables in DEVELOPING.md. Each unit must have the format `ca-app-pub-<16 digits>/<10 digits>`. The server's `ADMOB_AD_UNIT_MAP` must list the same six units under their placements, using arrays when both platforms are configured.

The hook reports `testUnits` for its requested placement. Developer builds and the official Android tester APK may use Google's official platform-specific sample unit for an unconfigured, invalid or duplicated slot. Store builds require real app IDs and distinct production rewarded unit IDs. UMP must allow ad requests before the SDK initializes. Reward delivery requires a server-configured SSV callback and a matching AdMob unit.

### Replay worker

The authenticated adapter checks `GET /v1/replays/export/capabilities` for availability and quota, then sends `ReplayRenderRequest` to `POST /v1/replays/export` to start or resume a job. Poll `GET /v1/replays/export/:jobId` until the job is ready or failed. The status route accepts `?code=…` for shared access. Retrying posts the same strike log so the server can resume an existing job or requeue a failure.
