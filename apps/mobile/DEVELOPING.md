# Bloomshock mobile

## Commands

Run these from the repository root.

```powershell
pnpm install
pnpm exec tsc -p apps/mobile
pnpm exec vitest run apps/mobile
pnpm exec vitest run packages --testTimeout 30000
pnpm --dir apps/mobile exec expo export --platform android
node apps/mobile/tools/render-icons.mjs
node scripts/build-android.cjs --debug
```

The build script runs Expo prebuild when the native configuration changes. Pass `--clean` to regenerate `apps/mobile/android` from scratch. All supported outputs use the release variant, include Hermes bytecode and open without Metro.

`--debug` creates `dist/Bloomshock-Android-Debug.apk` with Expo's debug key and defaults to `arm64-v8a`. Set `BLOOMSHOCK_ANDROID_ARCHITECTURES` to override the ABI list, for example `x86_64` for the x86-64 emulator. Tester builds ignore release signing credentials. Store builds use the Gradle-configured ABIs by default.

On Windows the build script passes `scripts/short-cxx.gradle` to Gradle. It stages CMake builds under the generated Android directory's `.n` subtree. The Expo plugin handles the separate codegen source aliases under that directory's `node_modules/.j`, keeping package tests out of root Vitest discovery.

Release builds produce `dist/Bloomshock-Android.apk`, or `dist/Bloomshock-Android.aab` with `--aab`. Both require `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEYSTORE_ALIAS` in the environment, root `.env.local` or root `.env`. Set `ANDROID_KEY_PASSWORD` if the key has a separate password. Keep signing credentials outside the checkout. The version code lives in `android-version-code.txt`.

The distribution script accepts `--app`, `--groups`, `--testers`, `--notes`, `--debug`, `--skip-build` and `--bump`. It uses `FIREBASE_ANDROID_APP_ID` when `--app` is omitted and defaults to the `testers` group. `--bump` updates the source version code before building and requires a build.

## Store

`src/game/native-store.ts` exports `useGarden(selector)`, `gardenStore`, `api`, `serverClock` and `telemetry`. Import `createGardenStore({ deps, storage, api, openEvents? })` from `src/game/store.ts` in Node. Inject the clock, RNG and ID source through `GardenDeps`.

| State or action | Use |
| --- | --- |
| `mode`, `connection`, `pending`, `error`, `nowMs` | Source of truth, connectivity, mutation state and countdown time. |
| `selectOffline`, `selectFtue`, `selectFtueComplete` | Render the offline label and choose the FTUE step. |
| `selectGarden`, `selectSuncoins`, `selectSeeds` | Normalized garden geometry and disclosed plant facts, wallet and seed inventory. If an older sync response omits inventory, the client falls back to confirmed purchase receipts. A null inventory means its contents are unknown. |
| `selectForecast`, `selectShop`, `selectBellJar`, `selectPrompt` | Forecast, stock, reservations and the first actionable queued strike. |
| `demo.offline.board`, `demo.events`, `demo.trophies`, `demo.bottle` | Full local engine data for the renderer, replay, collection and bottle. |
| `server.snapshot`, `server.profile` | Server sync payload and player profile. Render the weight range the server discloses. |
| `dispatch(action, idempotencyKey?)` | Typed `GardenAction` union from `local-garden.ts`. Returns a server receipt or `undefined` for a demo action. Reuse the same key when retrying the same intent. |
| `sync()`, `setForeground(active)`, `tick()`, `clearError()` | Lifecycle and synchronization. The root layout owns foreground, ticking and recurring sync. |
| `setInviter(code)` | Set a referral before the tutorial finishes. The FTUE claim sends the code to the server. |
| `tutorialRaidView(demo)`, `localBeacon(demo, bed)` | Tutorial vine tells and local beacon eligibility. |

Primitive and stable state selections can go directly into `useGarden`. The derived selectors for garden, forecast, shop and prompt may construct new values. Call them on the returned store state or memoize them with their source fields.

Actions take one-based bed numbers and convert them to engine cells or server bed IDs. Dispatch `ftue`, `plant`, `move`, `harvest`, `resolvePrompt`, `buySeed`, `buyBellJar`, `captureBottle`, `unleashBottle`, `setOvernight`, `setLantern` and `setQuietHours` as discriminated objects. A queued decision can supply its displayed `promptId` to reject a stale tap.

All local balances, plants, trophies and shop stock are demo data. Use `src/ui`'s `OfflineLabel` for them. Sync sends the FTUE choice and optional referral, then plants the two server-issued welcome seeds in the beds chosen during FTUE. Restored server state replaces the active garden view. Offline store purchases, paid hatches, ranked Daily Storm, auctions and player raids need their respective server services.

## Transport and platform

- `ApiClient.request(path, decoder, options?)` validates successes through the supplied decoder. `ApiError` exposes HTTP status and server code, `ApiUnavailableError` is a transport failure before HTTP headers, and `ApiProtocolError` indicates invalid response data. `EXPO_PUBLIC_API_URL` overrides the production host.
- `ServerClock.now()` provides server-adjusted time and `clock_offset_ms` exposes its median offset. `connectEvents` handles stream framing, cursors and reconnection. Use `queryClient` for screen-owned requests.
- `telemetry.enqueue(event, mode)` validates server-mode telemetry and `telemetry.flush(send)` hands a batch to the screen or application transport. The current server exposes no client event ingestion route.
- Call `requestPushAfterFtue()` only from the accepted pre-prompt. Channel setup does not request Android runtime permission.
- Call `loadArtPaths()` for the bundled, decoded path descriptors. The renderer can pair these with `artRecipes` and the atlas manifest from `@bloomshock/art-pipeline`.

## MP4 replay worker

The authenticated adapter first sends `GET /v1/replays/export/capabilities`. A worker deployment should return `{ "available": true }` or `{ "available": false, "reason": "…" }`. The current server has no capability route, which the app displays as unavailable.

When enabled, the adapter posts `ReplayRenderRequest` to `POST /v1/replays/export` using the player's bearer session. The body contains `strikeLog`, `fps`, `width`, `height`, `frames`, `peakBytesExclusive`, `videoCodec` and `audioCodec`. The endpoint returns `{ "uri": "https://…", "width": 720, "height": 1280, "fps": 30 }` once the MP4 is ready. The client opens the returned HTTPS video URL.

## Screen handoff

The FTUE uses a fixed Conservatory stage with drag and tap controls. Deep-linked installs resume their saved route after the tutorial. The server snapshot exposes plant facts, bed IDs and inventory. The client shows the disclosed weight range and tracks bottles through events. Moving plants is available locally.

For Android profiling, `EXPO_PUBLIC_PROFILE_CANVAS=1` logs each React render of the Conservatory Canvas. Leave it unset in tester APKs.
