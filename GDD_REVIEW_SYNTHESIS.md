# Bloomshock GDD — Multi-Round Hardening Synthesis Log

This document tracks every round of the 4-reviewer parallel audit panel (**Codex `gpt-6.3-astra`**, **Claude Opus 5.5**, **Claude Fable 5.2**, and **Gemini 4 Neon**) against `GAME_DESIGN_DOCUMENT.md` until all production-lock gates pass:
- **Monetization:** `10 / 10`
- **Hook:** `10 / 10`
- **Retention:** `10 / 10`
- **Virality:** Target `10 / 10` (minimum floor `7–8 / 10`)

---

## Round 1 Audit (Target: `v1.0` — 104-line pitch outline)

### Scorecard
| Pillar | Reviewer & Model | R1 Score | Gate Status |
|---|---|---:|---|
| **Monetization & Economy** | Reviewer 1 — Codex (`gpt-6.3-astra`) | **2.5 / 10** | BLOCKED |
| **Hook & Competitive Separation** | Reviewer 2 — Claude Opus 5.5 | **3.5 / 10** | BLOCKED |
| **Virality & Social Drama** | Reviewer 3 — Claude Fable 5.2 | **4.0 / 10** | BLOCKED |
| **Retention, Push-FOMO & RN/Skia** | Reviewer 4 — Gemini 4 Neon | **3.0 / 10** | BLOCKED |

### Key Cross-Panel Blockers Exposed in v1.0
1. **Broken Unit Economics & Cash-Flow Math (R1):** At `$2` CPI and 5% conversion, `$200` yields ~100 installs / 5 payers; even buying all three advertised early offers yields 35.4% D7 ROAS, and Apple (~45d) / Google (~15th next month) payout lag prevents D7 revenue from funding D8 UA. Offer ladder had contradictory prices (`$0.99`/`$2.99`), missing SKUs, and no Dewdrop exchange rate.
2. **Broken Multiplier Cap & Economy Duplication (R1, R2, R3):** `2×3×10×25×50 = 75,000×` contradicted the `10,000×` cap, and Ad 1's `$5 → $12.4M` (`2,480,000×`) was unreachable and used `$` (ad-policy risk). Unconserved raids minted infinite coins.
3. **Solved Core Decision & Zero Player Agency (R2):** With only a 15% raid skim and up to 50× next-strike upside, "hold or harvest" was mathematically solved (`always hold`). Beds had no spatial rules, mutation order didn't matter, and *Grow a Garden 2* (June 2026) already has night stealing—so raids alone weren't a wedge.
4. **Dead First Session & Missing FTUE (R2, R3, R4):** Landing a new paid-UA install on the global 5-min shop / 10–15 min weather clock meant ~60%+ landed in Clear weather with Common seeds and bounced.
5. **Fake Ad Climax & Weak Share Artifacts (R3):** `"RIVAL RAIDING IN 10s"` was not a real mechanic; static PNG appraisal cards don't convert in 2026; Raid Dare asked friends to steal from you; install-triggered referrals invited farming.
6. **Cold-Start Collapse of Social Features (R1, R2, R3):** 30-player Guilds, 1-hour Live Auctions, and an opt-in Black Market tier would be empty ghost towns at 100–2,000 DAU.
7. **Hostile Push-FOMO & Paywalled Alert Filters (R4):** Locking `Custom Weather Alert Filters` inside `$9.99/mo` Greenhouse Pass + raw FCM/APNs topics without Quiet Hours caused 48-hour OS notification revocation and 3 AM Prismatic uninstall rage.
8. **Unshippable RN/Skia Spec & Backend Races (R4):** Runtime SVG path tessellation, overlapping per-plant SkSL shaders, and synchronous `makeImageSnapshot()` would tank Galaxy A54 / Pixel 6a frame rates and OOM; offline mutation replay, clock skew, and harvest/raid locking were unspecified.

### Concrete Architectural Upgrades Shipped in `v2.0`
- **Unified Economy & Math:** Decoupled `DisplayAppraisal` (visual/exhibition score using `☀`, never `$`) from bounded `SpendableSuncoins` (capped at `100× BaseValue`); introduced smooth hyperbolic soft-cap `M ∈ [1, 10,000)` and stratified log-uniform `WeightKg` (integer grams).
- **Real Push-Your-Luck & Player Agency:** Replaced fixed weather multipliers with **depth-based strike scaling + visible Shatter risk**, **6 ordered Mutation Chemistry reactions** (`Conducted`, `Glasswort`, `Fracture`, `Overload`, `Eclipse`, `Black Ice`), **3×4 Spatial Bed rules** (`Copper Reed`, `Mist Fern`, `Canopy`, `2×2 Titans`), and **1/day Storm Bottling**.
- **Headline Kill-Shot Ritual:** Added **The Daily Storm** (globally seeded 90-second skill run, zero paid advantages, works at 20 DAU via par scores, outputs spoiler-free share string `Daily Storm #41 · ⚡❄️🌑💥 · Top 8%`).
- **90-Second Zero-Wall FTUE:** Client-local scripted 4-minute First Storm, real Hold-or-Harvest choice at 30–40s, labelled NPC raid, Welcome Consignment shop flip, and value-framed OS push pre-prompt at 86–90s.
- **Truthful Raid Countdown, Mini-Game & Conservation:** Added real 10-minute `Raid Inbound` window (final 10s red siren), 20-second 3-of-6 vine press-your-luck raid mini-game with traps/decoys, **conserved `RaidReserve` (25% unbanked value)**, max 2 hits/8h + 6h Immunity Shield, 24h Revenge recovery, and **Pacts & Oathbreakers**. Replaced separate Black Market with **Black Lantern** cosmetic/staked toggle (gated behind population & legal review).
- **Low-DAU Social Ladder:** Auto-matched 5–8 player **Conservatory Rows** scaling to 30-player Guilds, **Weekly Nemesis**, clearly labelled `[NPC]` rival botanists, and **24–48h Async Proxy Auctions** with NPC floor bids, 10% burn, escrow, and anti-collusion gates.
- **Production-Lock Monetization & Compliance:** Rewrote `$200` UA plan as a settlement-aware experiment preceded by organic 1.5s hook testing; fixed 100 Dewdrops ≈ `$1` catalog, D0–D7 contextual offer funnel, max-6/day rewarded ads, 3 separated leaderboards (Normalized Ranked vs. Open Exhibition vs. Guild Cup), exact `n=61..79` soft / `n=80` hard pity math (`E[T] ≈ 49.71`), `$25,377` theoretical primary catalog capacity (32 pets + `$5,799` permanent prestige catalog), Apple 3.1.1 / Google Play pre-purchase disclosure checklist, atomic SQL gacha transaction, and bounded Guild Storm Totems.
- **Anti-Burnout Retention & 60fps RN/Skia Spec:** Made all weather/rarity alert filters & Local Quiet Hours **100% free**; added **3 Daily Prime Storm Windows** and **Conservatory Bell Jar** missed-drop catch-up; defined full D1→D90+ progression roadmap, server-side segmented multicast push governance, `<1.5s` cold-start deep-link budget, build-time SVG → binary paths/`SkPicture` + `drawAtlas` + 1-pass composite weather SkSL + async `makeImageSnapshotAsync` LRU memory cap, SplitMix64 deterministic offline replay, NTP-lite clock sync + 5s shop grace window, and `SELECT ... FOR UPDATE` locking.
- **Virality & Store Spec:** Added 3 truthful 15s storyboards, 6–8s H.264/AAC MP4 **Strike Replay**, zero-install **Web Specimen & SOS Shield Page**, qualified-activation referral loop, store listing/icon/CPP spec, and mandatory pre-lock validation & telemetry gates.

---

## Round 2 Audit (Target: `v2.0` — Production-Hardened Spec)

### Scorecard
| Pillar | Reviewer & Model | R1 Score | R2 Score | Delta | Gate Status |
|---|---|---:|---:|---:|---|
| **Monetization & Economy** | Reviewer 1 — Codex (`gpt-6.3-astra`) | 2.5 / 10 | **6.5 / 10** | `+4.0` | BLOCKED |
| **Hook & Competitive Separation** | Reviewer 2 — Claude Opus 5.5 | 3.5 / 10 | **6.5 / 10** | `+3.0` | BLOCKED |
| **Virality & Social Drama** | Reviewer 3 — Claude Fable 5.2 | 4.0 / 10 | **6.5 / 10** | `+2.5` | BLOCKED |
| **Retention, Push-FOMO & RN/Skia** | Reviewer 4 — Gemini 4 Neon | 3.0 / 10 | **8.0 / 10** | `+5.0` | BLOCKED |

### Cross-Panel Blockers Exposed in v2.0
1. **Spendable EV vs. Appraisal Mismatch (R1 P0-02, R2 B2):** Logarithmic `SpendableSuncoins` compression made pushing past Strike 3 negative EV (`< 1.0`) even on a Good-Order setup, while raids didn't affect Appraisal.
2. **FTUE Math, Reaction Count & Shared Glyph (R1 P0-01, R2 B1/B3, R3):** `1,181,250` skipped the `M` soft-cap; consecutive-pair chemistry caps at **3** reactions (`R = 885.94`, `M = 813.99`), not 4; Appraisal and Spendable Suncoins shared `☀`.
3. **Missing Spatial Targeting, Weather & Offline Shatter Bug (R2 B4/B5, R4 Blocker 1):** No base targeting/wind direction rules; offline 3-stack cap allowed players to shatter in their sleep or light 3 AM Raid Beacons; Clear weather consumed checks.
4. **Raid State Machine, Conservation Across Shatter & Quiet Hours Hole (R1 P0-04/P0-05, R2 B6, R3, R4 Blocker 2):** Raid reserve wasn't conserved on Shatter; attacker/defender 10-minute timeline was undefined; Quiet Hours push suppression conflicted with live raids.
5. **Unbuildable Daily Storm Spec (R2 B7, R3, R1 P0-14):** Missing tray, 90s timing, PRNG isolation, Par solver, UTC reset, decision emojis, and web-playable seed.
6. **Unfunded NPC Auction Bids & Incomplete SKU/Rollover/Pity Contracts (R1 P0-06–P0-13, R4 Blocker 4):** Guaranteed NPC floor bids minted unlimited coins; D0/D1 Hatchery and D4–D7/D7 Auction unlock timings contradicted; Beds 13–16 carryover and `+2 Exhibition Plot Rows` were ambiguous; Gacha roster counts and within-rarity weights were omitted.
7. **Ad Truthfulness, Synchronous SOS, Referral Cap & Store/Moderation Gaps (R3, R4 Blocker 3):** Concept 1 had nothing left to hold for and showed `4,280 kg`; Concept 2 used an NPC Pact and raiding pet; 10-minute SOS was too tight; referral had 5-vs-10 cap contradiction; Apple subtitle was 32 chars (limit 30); MP4 replay pipeline, dynamic sprite atlas, and Apple 1.2 moderation were unspecified.

### Surgical Upgrades Shipped in `v3.0`
- **Unified Dual-Currency EV & Exact Math:** Split glyphs (`✦` Trophy Appraisal vs. `☀` Spendable Suncoins vs. `💧` Dewdrops vs. `🏛` Legacy Tokens). Replaced log compression with explicit Spendable depth table `D = [3, 6, 8.5, 15.5, 37]` (`100×` cap retained), producing genuine push-your-luck EV (`1.35/1.01/0.86`, `1.40/1.00/0.79`, `1.46/0.99/0.71`). Fixed FTUE to `Frost → Wet → Shock (Conducted) → Blood (Overload) → Aurora (Eclipse)` with exact `M = 813.99` → **`1,627,972 ✦`** + deterministic server-idempotent tutorial grants.
- **Complete Chemistry, Spatial Targeting & Offline Auto-Pause:** Defined consecutive-pair matching (max 3 reactions, `Shock → Wet` Short Circuit added, exact Glasswort/Overload/Fracture transitions), wind-directional targeting + deterministic 7-step resolution order, Clear-weather check exemption, 15–60m growth timers, and **Offline Auto-Pause at 2 Safe Stacks (0% offline shatter, 0 accidental 3 AM beacons)**.
- **Conserved 4-State Raid Machine & Quiet Hours:** Defined `LOCKED → COMMITTED → RESOLVED` with `TerminalGross >= cumulative_transfers` across Harvest AND Shatter, 1-trap-per-defender with probabilistic tells, 6s replays for both wins and traps, Quiet Hours dark beacons (max 8.5h/24h, 7d edit cooldown) + opt-in Overnight Risk Hold Auto-Trap, 7-day Revenge lock, Black Lantern risk (`2-stack beacon, 35% harvest reserve`), and funded NPC Raid Pool.
- **Full 90-Second Daily Storm Spec:** Isolated `PRNG(day_seed, cell_id, depth)`, 15-piece tray for `3×4` grid, 30s placement + 5×12s storms, Par Score solver (Bronze/Silver/Gold/Storm), 00:00 UTC reset + streaks, decision-outcome share emojis + link, and web-playable seed.
- **Closed Economy, Treasury-Funded Auctions, Complete SKU/Rollover/Pity Contracts:** Funded NPC Auction Collector Treasury strictly from 50% of auction fees/burns; closed auctions `72h 10m` pre-reset; eliminated secondary resales; added versioned species economy table, D1/D3/D7 acquisition projections + binding Top-Payer-Excluded ROAS gate, complete SKU registry (fixed D0 Hatchery / D7 Auction timing; clarified Exhibition Rows as display-only Trophy Dome shelves), 10h/14h Bell Jar + complete 14-class Rollover Matrix (Beds 1–16 preserved forever), 68-pet roster (`12C/12R/12E/32M`) + exact pity/overflow/multipull contract, cosmetic-only Guild Storms, and 4-column Competitive Isolation Matrix.
- **Truthful Ad Cuts, Async SOS, Two-Tier Referrals, Zero-Bridge MP4 & Store/Moderation:** Re-cut Concepts 1–3 to 100% match §3–4; made SOS asynchronous (+15m once, late tap → Revenge Assist, Standing Guard, 4 web states, signed token, AppsFlyer OneLink); fixed two-tier Day-0/Day-3 referral (1/3/5 cap); added Zero-Bridge `MediaCodec`/`AVAssetWriter` + Tier-3 server Skia/FFmpeg MP4 replay pipeline, modular 6-reaction overlays + 16MB dynamic atlas, shader-free Tier-3 raid tells, expired deep-link recovery, 30-char Apple subtitle, full ASO/CPP/Play/age-rating spec, Apple 1.2 moderation, and 7 viral telemetry events.

---

## Round 3 Audit (Target: `v3.0` — Production Lock Candidate)

### Scorecard
| Pillar | Reviewer & Model | R1 | R2 | R3 | Delta (R2→R3) | Gate Status |
|---|---|---:|---:|---:|---:|---|
| **Monetization & Economy** | Reviewer 1 — Codex (`gpt-6.3-astra`) | 2.5 | 6.5 | **8.0 / 10** | `+1.5` | BLOCKED (13 surgical fixes) |
| **Hook & Competitive Separation** | Reviewer 2 — Claude Opus 5.5 | 3.5 | 6.5 | **8.5 / 10** | `+2.0` | BLOCKED (6 surgical fixes) |
| **Virality & Social Drama** | Reviewer 3 — Claude Fable 5.2 | 4.0 | 6.5 | **8.0 / 10** | `+1.5` | FLOOR PASSED; 5 blockers for 9–10 |
| **Retention, Push-FOMO & RN/Skia** | Reviewer 4 — Gemini 4 Neon | 3.0 | 8.0 | **9.5 / 10** | `+1.5` | BLOCKED (1 loophole + 2 nits) |

### Surgical Upgrades Shipped in `v4.0` (Closing Every Remaining Round 3 Defect)
- **Exact Dual-Currency EV & Math (`P0-01`, `P0-02`, `P0-03`, `R3-1`, `R3 B1`):** Recomputed both EV tables from executable payout functions (`☀ 1.345/1.019/0.865`, `1.396/1.015/0.806`, `1.472/1.010/0.725`; `✦ 4.030/2.244/1.795`, `2.581/1.362/0.991`, `1.939/0.967/0.604`), renamed raid loss `L_raid`, stated non-cumulative strike-local shatter deltas, enforced a hard 3-reaction cap even during Super-Eclipse, defined atomic Glasswort rollback/check rules, fixed FTUE timing (1-time `3m` Accelerated Sprout Seed + `56–76s` 20s raid + `M = 813.98611486`), and fixed Concept 1 HUD to **`45% Shatter` vs. `×3.75 ✦ (Eclipse)`**.
- **Deterministic Spatial Resolution & Login Queue (`R3-3`, `R3-4`):** Locked row-major order, lowest `cell_id` Conducted tie-break, single-redirect Copper Reed cap, accepted/Glass-Shell-only check consumption, full-windward-coverage Titan Canopy rule, `1/UTC day` Bottled Storm with player-chosen wind direction, and **queued per-strike Harvest/Hold login prompts** for frozen offline checks.
- **Bulletproof Raid Conservation & Quiet Hours (`P0-04`, `P0-05`, `R3-2`, `R3 N1`, `R4`):** Removed `"or while P3 alerts are suppressed"` (only Quiet Hours darkens beacons; `P3` bypasses soft push cap/fatigue outside Quiet Hours), defined overnight `3 real / 1 decoy / 2 trap` board, Shield supply (`1/8h`, cap 2, 4h cooldown), `LOCKED` terminal cancellation, conditional escrow for Black Lantern's extra `10%`, `cumulative_transfers` repayment on Preserve/Graft, unordered 24h pairing cooldown, recipient-side Revenge cap, outside-Row Pact eligibility (`≤ 100 ☀/day` cap), and rival-Row Nemesis graph.
- **Daily Storm Anti-Scouting & Share Rules (`P0-14`, `R3-5`, `R3 B3`, `R3 B5`):** Locked 1 ranked attempt/account/UTC day, switched web Daily Storm to yesterday's archived unranked seed (`day − 1`), scored Ranked Medals/Percentiles via roll-blind Decision Score (neutralizing alt scouting), fixed medal example to `Storm · Par +12%`, locked per-storm emoji precedence (`💥 > 🟪 > 🟨 > 🟩`), and appended referrer `/{code}` to `/d/{day}/{code}`.
- **Complete Economy, Auction Treasury, SKU/Rollover & Gacha Dust Split (`P0-06`–`P0-14`):** Added double-entry Auction Treasury accounting (`50%` Treasury / `50%` Burn, bid escrow, trophy retirement), exact `3,500 ☀` seed sink math (`+2×100 ☀` Support Seeds), D1/D3/D7 cumulative UA projections + binding Ordinary 120% / Excluded 100% ROAS gate, complete SKU registry (all Dewdrop packs, Guild Storm atomic slot reservation, prestige SKUs, rollover-safe purchased seeds), exact **14-row** Rollover Matrix, **Botanical Dust vs. Mythic Essence** split (preserving the whale ceiling from Common/Rare/Epic saturation) + `active_roster_version` / deterministic retargeting, and identical virtual inventories for Guild Cup parity.
- **Async SOS, Referral Binding, Store/Moderation, RN/Skia Nits & Gates (`P0-15`, `R3 B2/B4/N2–N5`, `R4`):** Specified 2s hold-to-reinforce + IP/ASN/cookie verification, Standing Guard (`24h`, max 3 armed, shared 2/day SOS ledger), permanent 1-inviter binding, post-FTUE referral Row unlock + Guest Seat (`+2`), `/r/{code}` landing page, Apple `13+` / Play Teen / PEGI 12, non-repeating Apple keywords, literal Play short desc, 24h Apple 1.2 moderation SLA, `7` Reaction Overlays + `P1/P2/P3` channel map, anonymous web telemetry fields + 5 viral events, and Virality + `$0` Creative gates in §10.

---

## Round 4 Audit (Target: `v4.0` → `v4.1` Production Lock)

### Scorecard
| Pillar | Reviewer & Model | R1 | R2 | R3 | R4 | Gate Status |
|---|---|---:|---:|---:|---:|---|
| **Monetization & Economy** | Reviewer 1 — Codex (`gpt-6.3-astra`) | 2.5 | 6.5 | 8.0 | *Provider Error* | All 13 R3 fixes implemented in v4.0/v4.1; `codex/gpt-6.3-astra` returned ChatGPT-account unsupported error |
| **Hook & Competitive Separation** | Reviewer 2 — Claude Opus 5.5 | 3.5 | 6.5 | 8.5 | **9.5 / 10** | 2 text fixes applied in v4.1 → R5 lock check |
| **Virality & Social Drama** | Reviewer 3 — Claude Fable 5.2 | 4.0 | 6.5 | 8.0 | **8.5 / 10** | **FLOOR PASSED**; 3 + 5 cleanups applied in v4.1 → R5 lock check |
| **Retention, Push-FOMO & RN/Skia** | Reviewer 4 — Gemini 4 Neon | 3.0 | 8.0 | 9.5 | **10 / 10** | **PRODUCTION LOCKED** |

### Surgical Lock Fixes Applied in `v4.1`
1. **Exact Soft-Capped Concept 1 HUD (§8.1):** Updated `×3.75 ✦` (raw `R`) → **`×3.53 ✦ (Eclipse)`** (exact soft-capped `M` ratio `230.84 → 813.99` after `Conducted` + `Overload`).
2. **Complete Daily Storm Decision Score & Heuristic Par (§5.1):** Defined Decision Score in `✦` (fixed `1 kg`, no raids; unpresented post-shatter nodes completed via published **Reference Policy**: *"Hold iff next-strike `EV✦ ≥ 1`"*), defined **Par (`100%`)** as the Reference Policy's `EV✦` on a fixed heuristic reference placement (making `Storm · Par +12%` mathematically reachable), and softened alt-scouting claim to *"eliminates outcome scouting (with device attestation deterring alt-account placement rehearsal)"*.
3. **Apple Keyword Limit (§8.3):** Trimmed keywords from 104 chars to **99 chars exact** (dropped `,seed`).
4. **Referral Row Unlock, Sister Row Exclusion & Standing Guard Clarification (§4.2, §4.3, §8.2):** Clarified referral Row unlock happens immediately post-FTUE (distinct from Day-0 3-stack cosmetic), updated §4.3 heading (`D2–D3 / Post-FTUE Referral` vs. `Day 7` Auctions), excluded linked sister-Row invitees from raids/Nemesis, and clarified Standing Guard push/replay delivery for installed app guards vs. web-only guards at `RESOLVED`.

---

## Round 5 Audit (Target: `v4.1` → `v4.2` Final Production Lock)

### Scorecard
| Pillar | Reviewer & Model | R1 | R2 | R3 | R4 | R5 | Gate Status |
|---|---|---:|---:|---:|---:|---:|---|
| **Monetization & Economy** | Reviewer 1 — Codex P (`gpt-6.3-astra`) | 2.5 | 6.5 | 8.0 | — | **9.0 / 10** | 5 surgical 1-line fixes applied in v4.2 → R6 lock check |
| **Hook & Competitive Separation** | Reviewer 2 — Claude Opus 5.5 | 3.5 | 6.5 | 8.5 | 9.5 | **10 / 10** | **PRODUCTION LOCKED** |
| **Virality & Social Drama** | Reviewer 3 — Claude Fable 5.2 | 4.0 | 6.5 | 8.0 | 8.5 | **9.5 / 10** | **FLOOR CLEARED**; 6 one-line cleanups applied in v4.2 → R6 lock check |
| **Retention, Push-FOMO & RN/Skia** | Reviewer 4 — Gemini 4 Neon | 3.0 | 8.0 | 9.5 | **10 / 10** | **10 / 10** | **PRODUCTION LOCKED** |

### Final Surgical Fixes Applied in `v4.2`
1. **Spendable EV Rounding (§3.4):** Updated `L_raid = floor(0.25 × S)` matching §4.1 (reproduces all 9 Spendable EV values to 3 decimals).
2. **Black Lantern Settlement (§4.2):** Defined exact `LanternEscrow = floor(0.35 × SpendableSuncoins) − BaseReserve`, `EscrowClaim = floor(cut_pct × LanternEscrow)` debited from defender on Harvest and counted against attacker daily cap at `RESOLVED` (voided on Shatter/Preserve/Graft).
3. **Auction Escrow, `1 ☀` Fee & Dispute Settlement (§4.3):** Required identical atomic player & NPC proxy bid escrow, integer `ListingTreasury/ListingBurn` rounding (`1 ☀` → `0 / 1`), and post-rollover dispute settlement into **Legacy Tokens (`🏛`)**.
4. **Reproducible D1/D3/D7 UA Projections (§7.1):** Included `(1 − refund_rate)` in `TargetGrossARPPU`, published explicit D1/D3/D7 cumulative NetAdARPU assumptions, and updated every ROAS cell to exact formula output (`Base D7 = 75.3%`, `Scale D7 = 126.5%`).
5. **Complete Paid Contracts (§7.2–7.4):** Specified exact Guild Storm failure Purchased `💧` compensation (`2,300 / 6,000 / 12,500`), resolved `$99.99` Monument repeat upgrades (`Tier I → Tier X`), added Hatchery base rarity probabilities (`55% C / 32% R / 12% E / 1% M`), and clarified fusion copy counts as cumulative totals (`1/2/4/8/16`).
6. **Virality & Daily Storm Polish (§1.2, §4.3, §5.1, §8.1–8.2, §10):** Changed §1.2 to `"zero outcome scouting"`, locked Daily Storm attempt **at seed reveal (server-stamped 30s placement window)**, fixed Concept 1 wording (`Overload = 2nd good reaction`), included Par delta in share string, added `armed` SOS page state + pre-`T0` saved guard notice + `standing_guard_fired` telemetry, defined D0 inviter 2-seat Starter Row, and added `10–20%` Storm medal Par calibration gate.

---

## Rounds 6–7 Final Sign-Off (Target: `v4.2` → `v4.3` — UNANIMOUS PRODUCTION LOCK)

### Final Progression Scorecard
| Pillar | Reviewer & Model | R1 (`v1.0`) | R2 (`v2.0`) | R3 (`v3.0`) | R4 (`v4.0`) | R5 (`v4.1`) | R6 (`v4.2`) | R7 (`v4.3`) | Final Status |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **Monetization & Economy** | Reviewer 1 — Codex P (`gpt-6.3-astra`) | 2.5 | 6.5 | 8.0 | — | 9.0 | 9.7 | **10 / 10** | **UNCONDITIONAL LOCK** |
| **Hook & Competitive Separation** | Reviewer 2 — Claude Opus 5.5 | 3.5 | 6.5 | 8.5 | 9.5 | **10 / 10** | — | **10 / 10** | **UNCONDITIONAL LOCK** |
| **Virality & Social Drama** | Reviewer 3 — Claude Fable 5.2 | 4.0 | 6.5 | 8.0 | 8.5 | 9.5 | **10 / 10** | **10 / 10** | **UNCONDITIONAL LOCK** |
| **Retention, Push-FOMO & RN/Skia** | Reviewer 4 — Gemini 4 Neon | 3.0 | 8.0 | 9.5 | **10 / 10** | — | — | **10 / 10** | **UNCONDITIONAL LOCK** |

### Final Edge-Case Fixes Sealed in `v4.3`
1. **Cumulative Post-Rollover Dispute Legacy Conversion (§4.3):** Defined `DisputeCredit = LegacyFromBalance(original_balance + cumulative_released_disputes) − previously_credited_legacy` so non-additive logarithmic payouts can never exceed the 100 `🏛` balance cap or inject old-season `☀` into a new season.
2. **Monument Tier X Saturation (§7.2):** Defined pre-purchase disclosure & atomic pre-charge enforcement for sponsorship-only commemorative Prismatic Storms once a guild Monument reaches Tier X (adding dated Honor Roll engravings with no further monument tier change).
3. **Final Polish (§4.3, §5.1, §8.2):** Standardized parenthesized share-string Par delta (`Storm (Par +12%)`), restricted *"Guard Saved the Vine!"* notice to Harvest/Shield/Preserve/Graft (never Shatter), made D0 Starter Row expandable up to 6 seats (`1 inviter + up to 5 D0 referrals`), and specified Daily Storm 30s placement timeout / app-kill auto-submit.

**PRODUCTION LOCK ACHIEVED:** `GAME_DESIGN_DOCUMENT.md` (`v4.3`) is unanimously locked at **`10 / 10`** across all four pillars and ready for engineering execution and §10 pre-launch validation gates.
