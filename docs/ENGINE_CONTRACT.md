# Milestone 1 engine contract

`GAME_DESIGN_DOCUMENT.md` v4.3 is the authority. This file sets module architecture and records how the engine reads places where the GDD is silent or ambiguous. It may never override the GDD. If the two conflict, stop and report.

## 1. Conventions
- pnpm workspace, ESM, TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Vitest. Packages export from `src/index.ts`. Tests live in `packages/*/test/*.test.ts`.
- `@bloomshock/engine` is pure: no I/O, `Date.now`, `Math.random`, Node built-ins or mutable module state. Callers pass time (`nowMs`), RNG and ids. Functions never mutate inputs. They return new state, or throw `EngineError(code, message)` for illegal transitions.
- Imports inside `src` use explicit `.js` extensions. No `any`.
- Money is a non-negative safe integer; validate it. Percentages of money use integer arithmetic (`floor(S*35/100)`, `floor(B*9/10)`, `ceil(r/50)`), never `0.35*S`.
- `SpendableSuncoins` and `DisplayAppraisal` are float products. Floor them with the shared `floorStable(x) = floor(x + max(1,|x|)*1e-12)`, so an exact integer represented as 1121.9999999999998 is not underpaid.
- Plants have an immutable `weightGrams` integer. `WeightKg = grams / 1000`.
- Every state-changing economy function returns ledger postings that balance, so conservation can be tested.

## 2. Modules
Wave 1: root, `errors.ts`, `types.ts`, `constants.ts`, `prng.ts`, `math.ts`.
Wave 2: A `chemistry.ts`, `grid.ts`, `offline.ts`, `daily-storm.ts`; B `raid.ts`, `auction.ts`, `rollover.ts`; C `gacha.ts`, `ua.ts`, `isolation.ts`, and the telemetry package.
Wave 3: golden suite, parity suite, conservation fuzz, Monte Carlo.

`grid.ts` exposes one storm resolver with injected hooks: a shatter-roll decider, and a strike gate returning `apply | skip | queue`. Offline replay, Bottled Storm, login resolution and Daily Storm all reuse it. There is no second implementation of chemistry or targeting anywhere.

## 3. Interpretations (GDD silent or ambiguous)
- **I-01 Board orientation.** `3×4` = 3 rows × 4 columns, so the step to `4×4` adds a row and leaves row-major cell ids unchanged. Adjacency is orthogonal.
- **I-02 Wind.** Wind names the origin ("Frost from N"). Wind N: windward edge = row 0, downwind = south, lanes = columns.
- **I-03 Frost.** Hits living flora on the windward edge. Each edge plant hit passes it one cell downwind. An empty or support edge cell does not spread. (If spread ignored occupancy, Season 2's diagonal rule would change nothing.) S2 replaces the orthogonal spread with the two downwind diagonals.
- **I-04 Lightning.** Support pieces are plants, so a Fern or Canopy that is first in a lane absorbs the bolt and a Reed redirects it. S3 targets the highest-stack exposed plant in the lane; ties go to the first one downwind. A Titan struck through two lanes takes one strike.
- **I-05 Clear.** A Clear epoch resolves nothing, including Mist Fern, because Clear consumes 0 checks.
- **I-06 Phases.** The 7 steps are global phases, each run in row-major order. All direct strikes land before any arc. A shell intercept rolls back only its own plant's strike, never an arc already sent.
- **I-07 Reaction cap.** A 4th good reaction is wholly neutral: no multiplier, shatter delta or side effect.
- **I-08 Super-Eclipse.** Inversion flips one reaction's class (multipliers and shatter delta). Its side effect is unchanged; Fracture still drops exactly 2 seeds.
- **I-09 Dormant Canopy.** Offline, a Bad-Order 2nd strike is skipped whole: no strike, no check, no queue entry.
- **I-10 Offline queue.** The queue records eligible epochs in order. At login, eligibility is rechecked per entry, so duplicates are dropped, and prompts never exceed remaining checks.
- **I-11 Weight.** Grams = `floor(1000 × lower × (upper/lower)^U)`.
- **I-12 Live preview.** Transfers already released are subtracted from every ☀ outcome and from the harvest-now denominator; `q = 0` once the fruit has been successfully raided. With a live Glass Shell, the failure branch keeps the current value. Overload uses the expectation over `max(w, w2)`.
- **I-13 Daily Storm forecast.** Five distinct non-Clear types, drawn without replacement using the base odds as weights. Wind is uniform. Both use a PRNG stream separate from shatter rolls.
- **I-14 Daily Storm flora.** Every flora piece has `BaseValue = 120`, the GDD's reference state; the Titan is `5×`. Par is a ratio, so a uniform base cancels apart from floors.
- **I-15 Reference placement** (cell: piece). 0 F, 1 F, 2 F, 3 F, 4 Fern, 7 Reed facing W, 8 F, 11 F, Titan on 5/6/9/10. Must be calibrated against the §10 gate (Storm medal for 10–20% of entrants).
- **I-16 Reference Policy.** Compare the plant's expected ✦ after the next storm, with all other plants held, against harvesting now. A storm that misses gives ratio 1, so Hold.
- **I-17 Decision Score.** Exact expectation by enumerating shatter branches and merging identical boards, not sampling. It uses nominal displayed odds. Realized rolls use `PRNG(day_seed, cell_id, strike_depth)` literally, where a Titan's `cell_id` is its lowest cell.
- **I-18 Share delta.** `floor(score/par × 100) − 100`, so 99.6% never displays as Par. The minus sign is U+2212. Below Bronze the label is `No Medal`.
- **I-19 Retarget.** The lowest `pet_id` among incomplete Mythics.
- **I-20 Pull funding.** Each pull records its own funding (a pull may mix Promo and Purchased). Refunds return exactly that funding.
- **I-21 Ordinary seed rollover.** If more than 5 remain, the 5 with the highest buy price convert; ties by seed id. `floor(50%)` per seed.
- **I-22 Roster ids.** The GDD names no pets, so ids are neutral: `pet_c_01`…, `pet_r_01`…, `pet_e_01`…, `pet_m_01`….
- **I-23 Growth gate.** Weather strikes and harvest both start once growth completes, so every Harvest-or-Hold prompt really offers Harvest. The FTUE is scripted and sets no gate. Needs product confirmation: the FTUE's pre-planted "`Wet` Sprout" can be read the other way.
- **I-24 Treasury at the 5% cap.** Post the exact §4.3 fee split, then post any Treasury excess over the cap to Burn as a separate entry. Listings, settlement and rollover never block on the cap.
- **I-25 Revenge window.** Valid for 24h. If the attacker shows no beacon in that time, it stays valid until their next beacon (within 7 days) and can be used against that beacon's fruit while it is exposed.
- **I-26 Loss Receipt.** Issued only when the raid took something (`immediate + EscrowClaim > 0`).
- **I-27 Queue bound.** Keep at most two entries per weather type per plant (the second matters only after a shell intercept). The remaining-check limit applies to prompts.
- **I-28 Daily Storm rules.** Seasonal twists and Super-Eclipse inversions do not apply to the Daily Storm.
- **I-29 Bottled Storm.** It is a strike, not an epoch, so it does not trigger Mist Fern.
- **I-30 Auction limits.** Weekly caps are rolling 7-day windows, and a leading bid reserves a win slot.
- **I-31 Bounty.** The GDD names no recipient or claim trigger for the Bounty Hunter medal. The engine records the bound entitlement on the Wanted Poster only.
