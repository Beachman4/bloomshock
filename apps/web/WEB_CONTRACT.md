# Milestone 5 web contract

`GAME_DESIGN_DOCUMENT.md` v4.3 (§5.1, §8.2, §8.3, §9.1 #5, §10) is the authority. This file fixes interfaces and records choices where the GDD is silent. If the two conflict, stop and report.

## 1. Package rules
- `@bloomshock/web`: Vite + React 19 + strict TypeScript, portrait-first. `tsconfig.json` extends `../../tsconfig.base.json`, overriding `module: ESNext`, `moduleResolution: Bundler`, DOM libs and `jsx: react-jsx`. No `any`.
- Game rules come from `@bloomshock/engine` (`workspace:*`): forecast, tray, board validation, timing, odds, decisions, score, Par, medal, emoji, share string, SOS minutes and limits, SOS page type. The web app holds no copy of a game constant or formula.
- Every event goes through `validateAnonymousWebEvent` from `@bloomshock/telemetry` before it is sent. Invalid events are dropped, never sent.
- Art: import SVGs from `packages/art-pipeline/assets/svg/**` as URLs. Never copy or edit them.
- No router or state library. Fonts are self-hosted. No third-party requests at runtime.

## 2. Server interface (same origin by default; `VITE_API_BASE_URL` overrides)
All requests use `credentials: 'include'`. Responses are parsed defensively; an HTML or malformed body counts as unreachable.

```ts
interface SosView {
  page: RaidSosPage;            // engine type: armed | live | saved | raided | expired
  serverNowMs: number;
  expiresAtMs: number;          // token expiry
  commitAtMs?: number;          // sent only while the raid is LOCKED, on both live and saved
  defenderName?: string; specimenName?: string;
  guardArmed?: boolean;         // armed page: this visitor already armed the guard
  revengeAssist?: boolean;      // raided page: assist already attached
}
// GET  /v1/raid/sos/:token   -> SosView
// POST /v1/raid/sos/tap      { token, phase: 'start' } -> { nonce: string; startedAtMs: number }
//                           The response sets an HttpOnly first-party cookie.
// POST /v1/raid/sos/tap      { token, phase: 'finish', nonce } -> SosView & { verified: boolean }
// 4xx JSON { error: { code: string; message: string } }
// code: SOS_RATE_LIMITED | SOS_ALREADY_EXTENDED | SOS_UNAVAILABLE | ...
// Legacy codes include RATE_LIMITED | SAME_NETWORK | TOKEN_EXPIRED | SOS_LIMIT_REACHED.
// Legacy responses may send the code as { error: string }.

// GET  /v1/daily-storm/yesterday -> { day: number; seed: string | number; dayNumber?: number; ... }
// day is the archived UTC epoch day. dayNumber is the season's display number when positive.
// GET  /v1/public/daily/:code -> { day, dayNumber, ranked: false, seed, placement, score, handle?, ... }
// 409 ARCHIVE_PENDING means the archived layout and seed cannot yet be played.
// GET  /v1/public/dare/:code -> DarePreview with kind 'hold'
// POST /v1/public/dare/:code { choice: 'harvest' | 'hold', anonWebId? }
//   -> { code, choice, outcome, netSuncoins, choiceSuncoins, heldCount?, cashedCount? }

interface ReplayView {
  code: string; speciesId: string; speciesName: string; ownerName?: string;
  outcome: 'harvest' | 'shatter' | 'trap' | 'raid';
  appraisal: number; weightGrams: number; strikes: StrikeWeather[]; reactions: ReactionId[];
  rank?: { position: number; entrants: number; scope: string };
  videoUrl?: string; posterUrl?: string;
}
// GET  /v1/replays/:code     -> ReplayView
// POST /v1/telemetry/web     AnonymousWebEvent (sendBeacon, fetch keepalive fallback)
```

A `saved` view with a commit time is an extended raid awaiting its new deadline. A `saved` view without a commit time represents a cancelled raid.

The engine derives the forecast from the archived seed. A shared ghost must have a past UTC day, match the link's UTC or season day, and supply a valid tray layout and decision score. When the ghost is unavailable, the page requests yesterday's archive and checks its UTC day. The Par Ghost uses the engine reference board and Par score. An unavailable archive or a three-second loading timeout starts a labelled offline demo. Late responses are ignored.

## 3. Interpretations
- **W-01 The server verifies the hold.** The browser starts a hold on press and counts two seconds of continued holding from receipt of the start response. Releasing early discards the attempt. The server measures the interval using its own clock, checks the cookie, distinct IP/ASN and rate limits, and determines verification.
- **W-02 Local demo is always labelled.** When the API is unreachable (network error, 5xx, non-JSON) the page offers the demo with a persistent notice that no real raid has changed, plus Retry. A 4xx is a real answer and is shown as an error, never as a demo. Demo taps emit `web_reinforce_tap` with `verified: false`. Tokens `demo-armed`, `demo-live`, `demo-saved`, `demo-raided`, `demo-expired` always use the demo.
- **W-03 Day numbers.** `/d/N` uses UTC epoch days and plays `N − 1`. Older uncoded links use the local engine demo. `/d/N/code` also accepts season numbers starting at 1. Future UTC days are refused.
- **W-04 Share number.** Results and the copied string name the storm actually played. A server-supplied season day number names the archived storm when available. Local practice uses its played UTC epoch day (`N − 1`).
- **W-05 Timing.** Ghost Dare begins with the layout placed and runs the engine clock at double speed for five rounds of 4 seconds to choose and 2 seconds to resolve. Full practice uses 30 seconds for placement and five 12-second rounds.
- **W-06 Projected odds.** From second 0 all five storms show their shatter % per bed, assuming that bed is held and survives until then.
- **W-07 OneLink.** `VITE_ONELINK_URL` sets the AppsFlyer template. There is no template yet, so when unset the CTA opens `/get`, which says the store links are not live. No domain is invented.
- **W-08 `install_from_share`** fires when a visitor follows the install CTA. The web cannot observe the install itself; AppsFlyer attributes it.
- **W-09 Link previews.** The build emits a separate HTML entry per route family and nginx fills in the path and code. Hold dares use a spoiler-free SVG card from the public API. Replays use a static PNG card.
- **W-10 No install reward** is ever promised on SOS pages (§8.2). The `/r` page may state the paired cosmetic frame for the first voluntary 3-stack harvest.
- **W-11 Hold dare.** The five-second window expires without voting. An explicit choice locks the buttons, plays a heartbeat and requests the sender's outcome. A retry submits the same choice. Show the crowd split only for at least 50 combined votes. Demo and offline examples resolve locally and never vote.
