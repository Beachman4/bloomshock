# BLOOMSHOCK — Comprehensive Game Design Document (v4.3 — Final Production Lock)

> **App Store Title:** `Bloomshock: Grow Mutant Garden` (30 chars — *trademark clearance required prior to submission; fallback: `Bloomshock: Storm Botanica`*)  
> **App Store Subtitle:** `Grow storm giants. Raid rivals` (30 chars exact — Apple limit ≤30)  
> **Genre:** Tactical Mutation-Botany Strategy, Pet Collection & Social Raid Tycoon  
> **Platform:** iOS & Android (Portrait-First Mobile Native — React Native / Expo SDK 54+ + `@shopify/react-native-skia`)  
> **Business Model:** Free-to-Play Hybrid (Deterministic Dewdrop Packs `$0.99–$199.99`, `$9.99/mo` Greenhouse Pass, `$14.99` Season Pass, Permanent Prestige Catalog, Transparent Pity Pet Hatchery, Optional Rewarded Ads ≤6/day — **Zero Crypto / Zero Cash-Out**)  
> **Growth Model:** `$0` Organic 1.5s Hook Testing → `$200` Settlement-Aware Seed Paid-UA Experiment → Compounding Reinvestment gated by Ordinary (`≥120%`) AND Top-Payer-Excluded (`≥100%`) Net ROAS + organic K-factor loops.

---

## 1. Executive Vision, Positioning Wedge & Units

### 1.1 The One-Sentence Pitch
**"Read the storm. Build the chain. Harvest before it shatters—or before rivals skim the prize."**

*Bloomshock* is an adult, tactile, portrait-first mobile botanical strategy game where players arrange flora on a spatial conservatory grid to engineer ordered weather-mutation reactions, weigh rising shatter odds and live raid countdowns, and compete in a zero-P2W **Daily Storm** skill ritual—rendered in dark-botanical editorial vector art with GPU Skia shaders at locked 60fps.

### 1.2 Competitive Separation & Target Audience
- **Primary Audience:** Mid-core adult mobile players (22–42) who enjoy tactile optimization & collection (*Hay Day*, *Balatro*, *Wordle*-style daily rituals) paired with bounded, dramatic social rivalry (*Coin Master* / *Clash* revenge stories)—without kid voxel aesthetics, 3D joystick friction, or P2W ranked ladders.
- **Our Kill-Shot Wedge vs. *Grow a Garden 1 & 2*, *Hay Day*, and Mobile Clones:** *Grow a Garden makes you wait for weather. Bloomshock lets you outsmart it.*
  1. **Ordered Mutation Chemistry + Wind-Directional Spatial Grid:** Weather strike order triggers 7 distinct vector-changing reactions, and wind-directional targeting (`Copper Reed`, `Mist Fern`, `Canopy`, `2×2 Titans`) makes players adapt layouts as forecasts shift.
  2. **Mathematically Live Push-Your-Luck:** Strikes 3–5 carry explicit Shatter risk AND emit Raid Beacons, engineered so Hold-vs-Harvest is a genuine, non-solved decision in **both** Spendable Suncoins (`☀`) and Trophy Appraisal (`✦`).
  3. **The Daily Storm:** A 90-second daily seeded puzzle scored by roll-blind Decision EV (zero paid advantages, zero outcome scouting) with a spoiler-free share string and yesterday-seed web demo—working identically at 20 DAU or 2M DAU.

### 1.3 Strict Unit & Currency Glyphs (Zero Ambiguity)
| Glyph | Name | Role | Season Reset? | Tradable? |
|---|---|---|---|---|
| **`✦`** | **Trophy Appraisal** | Prestige/exhibition specimen rating (never spendable, never `$`) | Permanent in Dome | Provenance-locked |
| **`☀`** | **Suncoins** | Seasonal spendable soft currency | Resets (bounded conversion) | Auction escrow only |
| **`💧`** | **Dewdrops** | Permanent premium currency (`100 💧 ≈ $1.00`; Purchased & Promo sub-ledgers; spend Promo first) | **Never** (Purchased never expires) | No |
| **`🏛`** | **Legacy Tokens** | Permanent cross-season prestige currency | Never | No |
| **`✧`** | **Mythic Essence** | Excess **Mythic-only** overflow currency (`400 ✧` = 1 targeted Mythic) | Never | No |
| **`❀`** | **Botanical Dust** | Excess Common/Rare/Epic overflow currency (Cosmetic furniture only — **never** crafts Mythics) | Never | No |

---

## 2. First 90 Seconds (FTUE) — Zero-Wall, Ad-Truthful Onboarding

Zero login wall, zero username modal (display name/`@handle` is created on the player's first social action: joining a Row, sharing a replay, or entering Daily Storm), zero OS permission popup, and **zero dependency on the global weather clock**. All FTUE assets are bundled in the app binary so Minute 0–10 runs offline at 60fps and reconciles server-idempotently on first sync.

- **Starting Board:** Beds **1 & 2** unlocked. Bed 2 is pre-planted with a `Wet` Sprout (so `Conducted` visibly arcs on screen).
- **Scripted Sequence:** `Frost → Wet → Shock (Conducted) → Blood (Overload) → Aurora (Eclipse)` = **3 consecutive good reactions** (`R = 262.5 × 1.5³ = 885.9375`, `M = 813.98611486`, tutorial-only `BaseValue = 400`, scripted `WeightKg = 5`).

| Time | Beat | Player Action | On-Screen HUD |
|---|---|---|---|
| **0–4s** | Cold open on rain-streaked obsidian conservatory; pulsing Starfruit seed hovers over Bed 1. | Drag seed to Bed 1 | *"Plant it."* |
| **4–10s** | Client-local **Scripted First Storm**: Frost strikes Bed 1 (`1st`), then Rain hits (`2nd: Wet`). | Tap Storm Jar | `❄️ FROST → 💧 WET` |
| **10–18s** | Lightning hits Bed 1 → **`CONDUCTED` (`×1.5`, arcs to Wet sprout in Bed 2!)**. | Drag Lightning Jar | *"Order & layout matter."* |
| **18–30s** | Blood Moon strikes → **`OVERLOAD` (`×1.5`, giant swell, loud Raid Beacon)**! Camera pulls back. | Tap Blood Jar | Live `✦` Appraisal ticker |
| **30–40s** | Red siren flashes: **`RAID INBOUND 0:10`** (`[NPC] Baroness Mara`). Real choice: *"First storm protected: 0% shatter."* | **HARVEST** or **HOLD FOR AURORA** | Two crisp buttons |
| **40–50s** | Aurora strikes → **`ECLIPSE` (`×1.5`, halo rings)**. Haptic thump, 0.5s silence, luminous bloom! *(If Harvest chosen at 30–40s: grants identical tutorial entitlement + plays an 8s "What If" Aurora preview—zero duplicate currency.)* | Tap Harvest | **`1,627,972 ✦` Heirloom Trophy** + **North Wing Key** + `500 ☀` |
| **50–56s** | Tap North Wing Key to unlock **Beds 3 & 4** (`2×2` grid complete). | One tap | *"Bigger house. Bigger storms."* |
| **56–76s** | First Raid vs. `[NPC] Baroness Mara`: exact **20s** mini-game inspecting 6 glowing vines (readable tells); pick up to 3 cuts. | 3 taps | *"Cut deeper or run?"* |
| **76–86s** | Private **"Welcome Consignment"** counts down `0:04 → 0:00` and flips live; player grabs **Welcome Mythic Seed** + **1× Accelerated Sprout Seed (`3m` growth)**. | One-tap grab | *"Yours."* |
| **86–90s** | Plant both and reveal live Forecast template: `"{next_storm} from {wind_dir} in {mins}m"`. Value-framed push pre-prompt (*"Free Quiet Hours included"*). | Confirm / Skip | Native OS push prompt |

**FTUE Invariants & Post-Tutorial Pacing:**
- Both Hold and Early-Harvest paths grant one **server-idempotent Tutorial Entitlement Ledger**: `1,627,972 ✦` Heirloom Trophy (untradeable, excluded from auctions/ladders), North Wing Key (Beds 3–4), `500 ☀`, tutorial raid payout (`100 ☀`), Welcome Mythic Seed, and 1× **Accelerated Sprout Seed (`3m` growth)**—so the player's **first voluntary post-FTUE harvest** completes cleanly at **Minute 5–6**, unlocking the `$0.99` Starter offer with zero timing gap.
- **Acceptance Gates:** Median `≤ 90s`, p80 `≤ 120s`, `≥ 85%` see 5-stack, `≥ 70%` complete, `≥ 60%` OS push opt-in.

---

## 3. Core Gameplay Systems & Verified Mathematics

### 3.1 Weather Director, Growth Timers & Offline Auto-Pause
- **Global Synchronized Weather:** **12-minute epochs** (`120/day`). Each epoch broadcasts **`weather_type + wind_direction (N/S/E/W)`**.
  - **Base Weather Odds (Sum = 100%):** Clear `25%` *(consumes 0 checks)*, Rain `22%`, Frost `18%`, Lightning `16%`, Blood Moon `12%`, Aurora `7%`.
  - **Rolling Forecast Visibility:** Next **3 epochs exact** (`36m` ahead: type + wind) + next **3 epochs as probability bands** (`72m` ahead) + **3 Daily Prime Storm Windows** (`24h` ahead in local time).
- **Growth Duration & Check Budget:** Common `15m`, Rare `30m`, Epic `45m`, Mythic/Prismatic `60m` (Speed-Grow Fertilizer `-15m`; `2×2 Titan` unlocks D1 and in Daily Storm from D0 Session 2). **Only an accepted strike or a Glass Shell intercept consumes one of a plant's 6 checks** (Clear epochs, misses, shielded cells, and duplicate weather types consume `0` checks; unique weather types strike at most once, max 5 strikes).
- **Offline Auto-Pause & Queued Login Prompts:**
  - *"Online"* means app foregrounded & active. Offline SplitMix64 replay **strictly clamps at `total_stacks <= 2`**, skips any Bad-Order Strike-2 shatter roll (*Dormant Canopy*), and **queues** subsequent eligible weather epochs (up to remaining checks) without resolving them.
  - On login, queued strikes present **one at a time** showing weather type, reaction, and exact shatter `%`, with **Harvest** or **Hold** before each roll—**zero surprise offline shatters and zero accidental 3 AM beacons**. Strikes 3–5 auto-resolve offline ONLY if the player explicitly arms per-bed *"Overnight Risk Hold"*.
- **Daily Storm Bottling:** Max **1 bottle per UTC day** (storage cap `1` jar, `24h` expiry). Bottles any active non-Clear global weather; player selects wind direction (`N/S/E/W`) when unleashing on their personal conservatory (counts as 1 strike & 1 check; disabled in Daily Storm & Championship).

### 3.2 Ordered Mutation Chemistry (Consecutive-Pair Rules)
- **Matching & Reaction Cap:** Reactions check **ONLY the immediately preceding accepted strike**. Unlisted pairs are **Neutral** (`×1.0`, `0` shatter delta). Reaction shatter deltas (`−15 pts` / `+15 pts`) apply **only to the strike that triggers them** (non-cumulative, clamped `[0%, 95%]`). A specimen can receive **at most 3 reaction bonuses** even during seasonal rule inversions (`R <= 885.9375`, `M <= 813.98611486`).

| Consecutive Pair | Reaction | Class | Exact Atomic State Transition | Vector Silhouette Mutation |
|---|---|---|---|---|
| `Wet → Shock` | **Conducted** | Good (`×1.5✦`, `×1.15☀`, `−15 pts`) | Arcs Lightning to 1 adjacent `Wet` plant (lowest `cell_id` whose last accepted strike was `Wet` and lacks `Shock`). Target resolves its own reaction/shatter but **cannot arc again**. | Crystalline copper-vein tendrils |
| `Wet → Frost` | **Glasswort** | Good (`×1.5✦`, `×1.15☀`, `−15 pts`) | Grants 1-use **Glass Shell**: on a subsequent failed shatter roll, the shell breaks instead—strike is negated (`0` gain, `0` stack increment, provisional reaction bonuses rolled back, weather type **not** added to applied set so it may strike again, weather check **is** consumed). | Faceted blown-glass carapace |
| `Shock → Blood` | **Overload** | Good (`×1.5✦`, `×1.15☀`, `−15 pts`) | Grants **1 additional independent Weight draw**, keeping `max(w1, w2)` (once/specimen; top-class `0.001% → ~0.002%`); louder Raid Beacon. | Crowned crimson plasma spires |
| `Blood → Aurora` | **Eclipse** | Good (`×1.5✦`, `×1.15☀`, `−15 pts`) | Grants exclusive **Eclipse Trophy Frame** & halo silhouette. | Orbiting prismatic halo rings |
| `Frost → Blood` | **Black Ice** | Good (`×1.5✦`, `×1.15☀`, `−15 pts`) | Cloaks plant from Raid Beacons for **60 min**. | Obsidian frost-lattice petals |
| `Frost → Shock` | **Fracture** | Bad (`×1.0`, **`+15 pts`**) | If harvested alive, drops **2 bound Rare Seeds** (`no_fracture_drop=true`, max 4 bonus seeds/account/day). | Jagged glowing fault lines |
| `Shock → Wet` | **Short Circuit** | Bad (`×1.0`, **`+15 pts`**) | No bonus drop; pure layout hazard to route around. | Charred steam-crackle petals |

### 3.3 Wind-Directional Spatial Grid & Deterministic Resolution Order
- **Board Sizes:** Standard competitive board (Daily Storm & Championship) = **`3×4` (12 cells)**. Personal Conservatory expands `2×2 → 3×4 → 4×4` (**Beds 1–16**, all persisted forever).
- **Base Targeting:** `Rain`, `Blood Moon`, `Aurora` hit all exposed beds; `Lightning` hits the first exposed plant in each wind-aligned lane; `Frost` hits the windward edge and spreads 1 cell orthogonally downwind.
- **4 Spatial Pieces:** **Copper Reed** (redirects Lightning hitting it to 1 player-chosen orthogonal neighbor; **max 1 redirect per bolt**—redirecting into another Reed, empty cell, or shielded cell fizzles); **Mist Fern** (applies `Wet` to orthogonally adjacent **0-stack plants only** at epoch start; counts as 1 strike & 1 check); **Canopy** (shields 1 leeward cell downwind; a `2×2` Titan is shielded only if **all** its exposed windward cells are covered); **2×2 Titan** (occupies 4 cells, `5× BaseValue`, 1 shared shatter roll, counts as 1 plant). Support plants (Reed/Fern/Canopy) occupy 1 cell and yield `0`.
- **Deterministic 7-Step Resolution Order (Row-Major `cell_id 0..N−1`):**
  `1. Mist Fern → 2. Canopy Shield → 3. Copper Reed Redirect (max 1/bolt) → 4. Weather Strike → 5. Reaction Check → 6. Conducted Arc (lowest eligible cell_id; target runs steps 5 & 7, no re-arc) → 7. Shatter Roll (or Glasswort intercept)`.

### 3.4 Verified Dual-Currency Math & Executable EV Tables
**Weight Roll (`WeightKg`, integer grams):** Rolled server-side at planting (revealed progressively). Uniform tier + log-uniform `lower × (upper / lower)^U`: `1–3 kg` (`75%`), `3–10 kg` (`20%`), `10–50 kg` (`4%`), `50–250 kg` (`0.9%`), `250–1,000 kg` (`0.099%`), `1,000–4,500 kg` (`0.001%`).

- **Trophy Appraisal (`✦`):** `R = product(g_1…g_k) × 1.5^(good_reactions)` (capped at 3 reactions, `R <= 885.9375`); `M = 1 + 9,999 × (R − 1) / (9,999 + R − 1)`; **`DisplayAppraisal = floor(BaseValue × M × WeightKg)`**. Shatter = **`0 ✦`**.
- **Spendable Suncoins (`☀`):** **`SpendableSuncoins = floor(BaseValue × min(100, D_k × 1.15^(good_reactions) × (1 + 0.10 × log2(WeightKg))))`** (`D_0 = 1.0`). Shatter = **`floor(0.25 × PreStrikeSpendableSuncoins)`** (`☀`).
- **Normalized EV Equations** *(reference state: `BaseValue = 120`, `2 kg`, prior reactions `0/1/2` for strikes `3/4/5`, no prior transfers, no Glass Shell, no Overload reroll, `q = 40%` chance of full `25%` skim `L_raid = floor(0.25 × S)`, integer payout floors)*:
  - `EV☀ = ((1 − p) × (S − q · L_raid) + p × floor(0.25 · H)) / H`
  - `EV✦ = (1 − p) × (M_next / M_now)` *(0 ✦ on shatter; raids never reduce ✦)*

| Strike `k` | `g_k` | `D_k` | `p_base` | Verified Spendable EV `☀` *(Good / Neutral / Bad)* | Verified Appraisal EV `✦` *(Good / Neutral / Bad)* |
|---:|---:|---:|---:|---|---|
| **1st** | `×4.0` | `3.0` | `0%` | Always safe | Always safe |
| **2nd** | `×3.5` | `6.0` | `0%` (`15%` Bad) | Safe (unless Bad) | Safe (unless Bad) |
| **3rd** | `×3.0` | `8.5` | `25%` | **`1.345` / `1.019` / `0.865`** | **`4.030` / `2.244` / `1.795`** |
| **4th** | `×2.5` | `15.5` | `45%` | **`1.396` / `1.015` / `0.806`** | **`2.581` / `1.362` / `0.991`** |
| **5th** | `×2.5` | `37.0` | `60%` | **`1.472` / `1.010` / `0.725`** | **`1.939` / `0.967` / `0.604`** |

*(In-client preview computes conditional EV dynamically from live state, branching for active Glass Shell, existing transfers, Overload rerolls, and the `100×` cap. Every plant enters exactly one irreversible terminal state: `Harvest`, `Shatter`, `Preserve`, or `Graft`.)*

---

## 4. Conserved 4-State Raid Machine, Pacts & Treasury-Funded Auctions

### 4.1 4-State Raid Machine, Quiet Hours & Shield Economy
- **Exposure & Quiet Hours Rule:** Only **3-stack+** plants emit a Raid Beacon (new players immune until first voluntary 3-stack hold). **ONLY Local Quiet Hours (`max 8.5h/24h`, `7-day` edit cooldown) darkens Raid Beacons**—muting `P3`/OS push or hitting fatigue outside Quiet Hours **never** grants raid immunity (in-session players always see the live in-app banner). If a player explicitly arms per-bed *"Overnight Risk Hold"* during Quiet Hours, **Auto-Trap Defense** activates (**3 real vines, 1 decoy, 2 traps** = 6 vines total; max **1 hit per Quiet Hours window**).
- **Shield Supply:** Earned free at **1 charge / 8 hours** via Daily Contracts (max **2 charges stored**, **4-hour cooldown** between activations; never sold for Dewdrops).

| State | Exact Transition Rules |
|---|---|
| **`LOCKED` (`T−10:00`)** | Attacker queues raid & leaves; beacon reserved; `BaseReserve = floor(0.25 × SpendableSuncoins)` snapshotted (does not grow on later strikes). Defender may **Harvest**, **Shield**, fire **SOS** (`+15m` once/raid, max 2/day), or **Hold**. |
| *Cancelled Pre-`T0`* | **Any terminal state during `LOCKED` (Harvest, Shatter, Preserve, Graft) or Shield activation** atomically cancels the raid and refunds the attacker's raid charge. |
| **`COMMITTED` (`T0`)** | Plant locks (`harvest_disabled = true`, weather checks frozen max `10m 20s`). Attacker has `10m` to play the **20s 6-Vine Mini-Game** (standard: 4 real, 1 decoy [consumes 1 cut, `0` payout], 1 free defender-placed trap [forfeits haul, releases reserve]; probabilistic `70%` tells). Timeout expires with no bonus. |
| **`RESOLVED`** | Cuts `1 / 2 / 3` transfer **`30% / 60% / 100%`** of `BaseReserve` (capped by attacker daily allowance). Plant unlocks. Both wins & trap triggers generate a **6s Defender Replay**. |

### 4.2 Airtight Conservation Proof Across ALL Terminal States
- **Conservation Invariant (`NetSystemIssuance <= TerminalGross`):**
  - Immediate attacker transfers are strictly bounded by `released_transfers <= BaseReserve <= floor(0.25 × PreStrikeSpendableSuncoins)`.
  - On **Harvest** or **Shatter**: `DefenderCredit = TerminalGross − released_transfers >= 0` (exact even on Shatter!).
  - On **Preserve** or **Graft** (which yield `0 ☀`): If `released_transfers > 0`, the defender **must repay `released_transfers` in `☀` on top of the Preserve/Graft fee** (blocked if unaffordable), closing the zero-gross conservation hole completely.
  - **Black Lantern Toggle:** Optional toggle on 1 personal bed—emits a beacon at **2 stacks** in exchange for exclusive Trophy Frames. At `LOCKED`, server snapshots `BaseReserve = floor(0.25 × SpendableSuncoins)` and `LanternEscrow = floor(0.35 × SpendableSuncoins) − BaseReserve`. Cuts `1 / 2 / 3` reserve `EscrowClaim = floor(cut_pct × LanternEscrow)` (`30% / 60% / 100%`), counted against the attacker's daily raid allowance at `RESOLVED` (capped so immediate + escrow never exceeds the daily cap). On **Harvest**, `DefenderCredit = TerminalGross − released_transfers − EscrowClaim >= 0` and `EscrowClaim` releases to the attacker; on **Shatter / Preserve / Graft**, `EscrowClaim` is voided (`0` released; same-day allowance reservation released). Earned-only PvP trophy staking stays disabled until `median match < 30s` AND regional legal sign-off (below threshold, matches `[NPC]` Collector Houses with zero permanent loss).
- **Pairing, Revenge, Pacts & Eligibility Graph:**
  - **Raid Eligibility Graph:** Row-mates, **linked sister-Row invitees**, guildmates, and ex-guildmates (`<72h`) are excluded from raids. Weekly Nemesis is always drawn from an unrelated **rival Row**.
  - **24-Hour Unordered Pairing Cooldown:** Any unordered account pair `{A, B}` can complete at most **1 ordinary raid per 24h**.
  - **Revenge Exception:** 1 immutable Loss Receipt per raid grants 1 reverse-direction Revenge exception (`B → A`, exempt from 24h pairing limit, valid **24h** or until `A`'s next beacon up to **7d**, consumed on resolution/expiry, governed by **recipient `B`'s** atomic daily raid allowance `≤ 1,000 ☀/day`, cannot recursively spawn Revenge).
  - **Pacts & Oathbreakers:** Restricted to raid-eligible players **outside the Row**; max 1 active 7-day No-Raid Pact (`+5%` contract bonus snapshotted at completion, capped at **`≤ 100 ☀/day`**, 7d cooldown, no retroactive payout). Breaking a Pact obeys all ordinary caps, brands the betrayer **`OATHBREAKER`** for 7d, and publishes a Wanted Poster awarding a **bound cosmetic Bounty Hunter medal/fragment**.
  - **Anti-Griefing & Hazard:** Max 1 successful raid/fruit, max 2 hits/defender/8h, automatic 6h Immunity Shield post-raid, max 5 rewarded raids/day/attacker. `+15%` Appraisal Hazard Bonus applies once/fruit only on a randomly matched attacker who attempts ≥1 cut and hits a trap.

### 4.3 Conservatory Rows (D2–D3 / Post-FTUE Referral) & Double-Entry Treasury Auctions (Day 7)
1. **Conservatory Rows → Guilds:** Auto-matched **5–8 player Rows** (by timezone & install week; referral installs unlock immediately post-FTUE via a **Guest Seat `Row cap +2`**, overflow to linked sister Row—or if the D0 inviter has no Row yet, creates a **Starter Row expandable up to 6 seats (`1 inviter + up to 5 D0 referrals`)** that merges into a full Row on D2–D3) → seamlessly merge into **20–30 player Guild Conservatories**. Labelled `[NPC]` Rivals draw from a budgeted **`500 ☀/account/day`** NPC Raid Pool.
2. **24–48h Async Proxy Auctions (Earned Trophies Only — No Secondary Resales):**
   - **Atomic Escrow & Double-Entry Settlement:** Both player and NPC proxy bids atomically reserve their maximum bid in escrow on placement; outbid bidders receive immediate atomic refunds; winning bidders receive immediate refund of `max_bid − clearing_price_B`; seller receives `floor(0.90 × B)`.
     - Sale Fee: `Fee = B − floor(0.90 × B)`, `TreasuryCredit = floor(Fee / 2)`, `ActualBurn = Fee − TreasuryCredit`.
     - Listing Fee: `ListingFee = max(1, ceil(0.02 × reserve))` (non-refundable), `ListingTreasury = floor(ListingFee / 2)`, `ListingBurn = ListingFee − ListingTreasury` (so a `1 ☀` fee produces `0 ☀` Treasury / `1 ☀` Burn).
   - **NPC Collector Treasury:** NPC bids draw strictly from `NPC Collector Treasury` (capped at `5%` of seasonal supply, priced strictly by server species/appraisal bands). NPC-won trophies are **permanently retired** (removed from circulation). Unsold listings above available bids return to seller.
   - **Rollover & Anti-Collusion:** New listings close **`72h 10m` before Season Reset** (all 48h auctions + 10m anti-snipe settle ≥24h pre-reset; frozen old-season disputes adjudicating after rollover settle cumulatively against the original season's balance cap via **`DisputeCredit = LegacyFromBalance(original_balance + cumulative_released_disputes) − previously_credited_legacy`**, never exceeding the 100 `🏛` balance cap or injecting old-season `☀` into the new season). Account gate: age `≥ 7d`, `≥ 5` active days, `≥ 50` harvests, `≥ 10` contracts; max 3 listings / 5 wins per week; anonymous bidders; min `5%` increment; `2m` anti-snipe (`10m` max).

---

## 5. The Daily Storm, Competitive Isolation & 30-Day Seasons

### 5.1 The Daily Storm — Complete Anti-Scout Spec
- **Tagline:** *"Same storm. Same odds. Same luck."*
- **Access & Anti-Scouting Rules:**
  - **1 Ranked Attempt per Account per UTC Day** (resets `00:00 UTC`, **locked at seed reveal with a server-stamped 30s placement window**, immutable on submit), with streak tracking + unlimited unranked practice on past seeds. Unlocks D0 Session 2 (immediately post-FTUE for deep-linked installs).
  - **Zero Outcome-Scouting Guarantee:** (1) The **web-playable demo (`bloomshock.app/d/{day}/{code}`)** always serves **yesterday's archived unranked seed (`day − 1`)** with a 1-tap *"Play Today's Ranked Storm in App"* handoff. (2) Ranked Medals & Percentiles are scored by a **roll-blind Decision Score** (`expected total ✦` of the player's placement and submitted decisions, with no raids and fixed `1 kg` per tray piece; decisions never presented because a bed shattered are completed using the published **Reference Policy**: *"Hold iff next-strike `EV✦ ≥ 1`"*), eliminating outcome scouting (with device attestation deterring alt-account placement rehearsal)—while the deterministic realized shatter outcome (`PRNG(day_seed, cell_id, depth)`) drives the visual drama, replay, and share grid!
- **Standardized `3×4` Tray (15 pieces for 12 cells):** 8 flora, 1 Titan (`2×2`), 2 Copper Reeds, 2 Mist Ferns, 2 Canopies.
- **90-Second Flow:** `0–30s` placement (all 5 storms + wind directions + exact shatter `%` visible from second 0; at `30s` or app kill post-reveal, current placed board auto-submits, unplaced pieces are discarded, and the attempt is consumed) → `30–90s` **5 Storms × 12s** (`8s` Harvest/Hold per bed, timeout = Hold; `4s` resolve). Survivors auto-harvest after Storm 5.
- **Heuristic Par, Medals & Share String:** **Par (`100%`)** = the **Reference Policy's** `EV✦` on a fixed heuristic reference placement (not global optimum, so superior player layouts cleanly exceed `100%`!). Medals: **Bronze `40%`**, **Silver `65%`**, **Gold `85%`**, **Storm `100%`**. Below 200 entrants: Medal + Par delta included in UI and parenthesized in the share string (e.g., **`Storm (Par +12%)`** or **`Gold (Par −12%)`**); ≥200 entrants: add Percentile after `00:00 UTC` close.
  - **Per-Storm Emoji Precedence:** `💥` (any shatter) `>` `🟪` (any reaction) `>` `🟨` (any harvest) `>` `🟩` (held clean), optional count suffix (`💥2`): `Bloomshock Daily Storm #41 · 🟩🟩🟨💥🟪 · Storm (Par +12%) · bloomshock.app/d/41/{code}`.

### 5.2 Server-Authoritative Competitive Isolation Matrix (4 Contexts)
| System | 1. Daily Storm (`3×4`) | 2. Botanical Championship (`3×4`, 12/day) | 3. Guild Conservation Cup (`3×4`) | 4. Open Exhibition (`4×4`) |
|---|---|---|---|---|
| Inventory & Bell Jar | Disabled (Virtual Tray) | Disabled (Standardized Pool) | **Disabled (Identical Virtual Inventory)** | Enabled |
| Paid Pet Stats & Procs | Disabled | Disabled | Disabled | Enabled |
| Extra Beds / Exhibition Rows | Disabled | Disabled | Disabled | Display-only shelves |
| Paid Guild / Bottled Storms | Disabled | Disabled | Cosmetic only | Cosmetic / Personal |
| Legacy Crates / Fertilizers | Disabled | Disabled | Disabled | Enabled |
| Purchased Specimens | Ineligible | Ineligible | Ineligible | Provenance-marked |

*Mandatory CI Parity Test:* Automated test proving identical actions on a fresh F2P account and a max-spend account produce bit-identical state, score, and eligibility in Contexts 1–3.

### 5.3 30-Day Seasonal Rule-Twists & Exact 14-Row Season Rollover Matrix
Every 30-day season adds 12 species + 3 anomalies AND alters **one core base rule** (S1 *Stormglass*: standard; S2 *Crimson Eclipse*: Frost spreads diagonally; S3 *Frostfire*: Lightning targets highest-stack plant in lane). **Week 3 (Day 14, 72h Super-Eclipse)** temporarily inverts one reaction (respecting the hard 3-reaction cap; never doubles Fracture seed drops).

| # | Asset / State Class | Exact Rollover Contract |
|---:|---|---|
| **1** | **Core Beds 1–16 (All Unlocked)** | **100% Preserved Forever** |
| **2** | **Dewdrops (`💧` Purchased & Promo)** | **100% Preserved Forever** (never expire) |
| **3** | **Pets (`★1–★5`), Pity `c`, Essence (`✧`), Dust (`❀`)** | **100% Preserved Forever** |
| **4** | **Trophy Dome, Skins, Galleries, Guild** | **100% Preserved Forever** |
| **5** | **Suncoins (`☀`)** | Reset after bounded conversion: `LegacyFromBalance = min(100, floor(50 × log10(1 + Suncoins / 2,000)))` (`100 🏛` at `~200k ☀`; max 10% of 1,000-pt Legacy cap). |
| **6** | **Active Growing Plants** | Auto-harvested & settled (after resolving any raid escrow) into old-season `☀` prior to conversion. |
| **7** | **Purchased Unredeemed Seeds & Selector Tokens** | **`purchased_entitlement=true` — 100% Preserved Forever** until redeemed (never wiped on rollover!). |
| **8** | **Seasonal Ordinary Seeds, Fertilizers, Bottled Storms** | Cleared at reset (up to 5 ordinary seeds auto-convert to old-season `☀` at 50% buy price pre-conversion). |
| **9** | **Hatch Tickets & Guild Vouchers** | **100% Preserved Forever** |
| **10** | **Legacy Tokens (`🏛`) & Head-Start Crates** | **100% Preserved Forever** (Head-Start Crates yield Exhibition-only seeds + frames; excluded from Contexts 1–3). |
| **11** | **Bell Jar Reservations** | Unclaimed reservations expire cleanly at reset. |
| **12** | **Undelivered Mailbox Entitlements** | **100% Preserved** (auto-claimed Season Pass / purchased entitlements persist in mailbox for 90d). |
| **13** | **Auctions, Treasury & Disputed Escrow** | Listings close `72h 10m` pre-reset; normal escrow settles ≥24h pre-reset; NPC Treasury carries over (≤5% cap); disputed fraud holds remain in frozen escrow until adjudicated. |
| **14** | **Raid Receipts, Revenge Locks & Active Paid Events** | Old-season Raid Receipts/Revenge expire cleanly; any active paid Guild Storm finishes its 10m timer normally. |

---

## 6. Anti-Burnout FOMO, Retention Roadmap & Push Governance

### 6.1 Anti-Burnout Guarantees
1. **100% Free Alert Granularity & Mandatory Local Quiet Hours:** All rarity/weather toggles and Local Quiet Hours (`default 23:00–07:30`, max `8.5h/24h`, `7d` edit cooldown) are **100% free**.
2. **3 Daily Timezone-Fair Prime Storm Windows:** Spaced 8h apart, rotating `+2h` daily, published 24h ahead in local time.
3. **Conservatory Bell Jar:** Auto-locks 1 missed Mythic/Prismatic seed rolled offline or during Quiet Hours for **`10h` F2P** (cleanly spans 8.5h Quiet Hours) or **`2 slots × 14h`** with Greenhouse Pass. `BellJarPrice = ceil(1.25 × locked_base_price)` (`1.0×` with Guild Voucher). Shared idempotency `(account_id, shop_epoch_id, slot_id)` across live shop, 5s grace window, and Bell Jar; overflow replaces oldest slot; sub lapse preserves active slot until timer expiry.

### 6.2 D1 → D90+ Progression Roadmap
| Phase | Unlocks & Systems | Anti-Wall Hook | Target KPI |
|---|---|---|---|
| **FTUE (Min 0–10)** | Scripted First Storm, Beds 1–4, Heirloom `1,627,972 ✦`, 20s NPC Raid, Welcome Consignment + `3m` Accelerated Sprout, Push pre-prompt. | First voluntary harvest at Min 5–6 → `$0.99` Starter offer; referral installs unlock Row + Daily Storm immediately. | ≥85% 5-stack; ≥60% push opt-in |
| **D0 (Session 2–3)** | **Pet Hatchery** (1 free Rare Egg + Slot #1), **The Daily Storm**, Beds 5–6, Bell Jar tutorial. | Aligns with D0–D1 Hatchery offer & instant Daily Storm viral hook. | First 3-stack & Daily Storm medal |
| **D1** | **`2×2 Titan` Unlock**, Daily Contracts (3/day), Forecast Calendar, first guaranteed Prime Storm within 8h. | Establishes 3–5×/day intentional check-in rhythm. | **D1 ≥ 45%** |
| **D2–D3** | Tier 2 Beds (7–9), Pet Slot #2, Speed-Grow Fertilizers, **Conservatory Row / Guild Unlock**, Storm Bottling. | Kills "Waiting Wall" via fertilizers + Row/Guild camaraderie. | **D3 ≥ 30%**; ≥60% Row join |
| **D4–D6** | Tier 3 Beds (10–12, `3×4`), **Hybrid Grafting Bench**, Pet Fusion (`★1→★3`), **Botanical Championship** entry. | Deterministic grafting + normalized ranked depth. | First ★2+ Pet & Hybrid |
| **D7** | **Async Proxy Auctions Unlock** (matches 7-day account-age anti-collusion gate). | Major Week-1 milestone + trophy economy opens cleanly. | **D7 ≥ 20%** |
| **D8–D21** | Tier 4 Beds (13–16, `4×4`), Pet Slot #3, **Black Lantern** toggle, **Day 14 Super-Eclipse (72h)** reaction inversion. | Mid-season rule twist re-ignites layouts. | **D14 ≥ 14%** |
| **D22–D30** | Harvest Cup Finale (Days 25–30), Day-27 Season 2 teaser, Championship Auction. | Finale spectacle + Season 2 hype. | **D30 ≥ 10%** |
| **D31–D90+** | 14-Row Rollover Contract, new seasonal rule twist, Multi-Season Herbarium, Bi-Weekly Guild Wars. | Zero reset resentment; fresh meta every 30 days. | **D60 ≥ 5%+, D90 ≥ 3.5%+** |

### 6.3 Segmented Push Governance & `<1.5s` Cold-Start Deep Links
- **OS Priming & Channel Priority Map:** iOS Provisional Push on launch; custom pre-prompt at `86–90s`. Android 13+ registers 5 `NotificationChannel`s mapped to priorities: **`P1`** = `prismatic_drops`, `bell_jar_catchup`; **`P2`** = `weather_storms`, `guild_totems`; **`P3`** = `raids_revenge`.
- **Dispatch & Anti-Immunity Rule:** BullMQ + Redis bitmaps partitioned by `utc_offset_bucket × user_prefs × fatigue_state` via `sendEachForMulticast` (500-token batches). Global soft cap **5 pushes/24h** (8/24h hardcore opt-in); 4 consecutive ignored pushes halves frequency for 48h. **`P3` (`raids_revenge`) bypasses the 5/24h soft cap and 4-ignore throttle outside Quiet Hours** (subject only to explicit OS/channel mute) so active players are never silently raided due to fatigue throttling.
- **Cold-Start Budget (`< 1,500ms`) & Expired Deep-Link Recovery:** Signed push micro-payload (`shop_epoch_id`, `seed_id`, `price`, `expires_at_ms`). At `350ms`, client checks `expires_at_ms` against `Date.now() + clock_offset_ms`: if live, mounts `ShopSheet`/`RaidInboundModal` directly (`350–700ms`); if expired, routes `P1/P2` to **"Drop Expired → Open Bell Jar"** and `P3` to **"Raid Settled → Watch 6s Replay & Revenge"**.

---

## 7. Monetization, Acquisition Economics & Whale Architecture

### 7.1 Settlement-Aware `$200` Seed-UA Experiment & Cumulative D1/D3/D7 Projections
Apple settles `~45d` post-fiscal-month; Google settles `~15th` of the following month.
- `NetRevenue = GrossIAP × 0.85 × (1 − refund_rate) + NetAdRev − ($0.04 × installs)`
- `TargetGrossARPPU = (1.20 × CPI + $0.04 − net_ad_ARPU) / (payer_conv × 0.85 × (1 − refund_rate))`
- `NextUA_Budget = max(0, settled_cash − liabilities − operating_reserve)`

| Scenario (`$200` Seed, `$0.04/inst` var cost, `85%` net receipt, `2%` refund) | CPI | Inst | D1 Conv / ARPPU / Ad ARPU / Net ROAS | D3 Conv / ARPPU / Ad ARPU / Net ROAS | D7 Conv / ARPPU / Ad ARPU / Net ROAS |
|---|---:|---:|---|---|---|
| **Downside** | `$2.50` | 80 | `1.5%` / `$4.50` / `$0.010` / **`1.0%`** | `2.5%` / `$10.00` / `$0.030` / **`7.9%`** | `3.5%` / `$18.00` / `$0.050` / **`21.4%`** |
| **Base** | `$1.50` | 133 | `2.5%` / `$6.00` / `$0.015` / **`6.7%`** | `4.0%` / `$14.50` / `$0.040` / **`32.2%`** | `5.5%` / `$24.00` / `$0.070` / **`75.3%`** |
| **Scale Gate** | `$1.00` | 200 | `3.0%` / `$7.50` / `$0.020` / **`16.7%`** | `4.5%` / `$16.00` / `$0.050` / **`61.0%`** | `6.0%` / `$24.50` / `$0.080` / **`126.5%`** |

- **Binding Scale Gate:** Require **Ordinary D7 Net Contribution ROAS ≥ 120%** AND **Top-Payer-Excluded D7 Net ROAS ≥ 100%** (computed per independent cohort by removing the single highest spender's net revenue while keeping 100% of cohort acquisition spend, replicated across `≥ 2` independent cohorts of `N ≥ 300` installs) + **D1 ≥ 45%, D7 ≥ 20%, D7 Conv ≥ 6%**.

### 7.2 Complete Immutable SKU Registry
- **Deterministic Dewdrop Packs (`100 💧 ≈ $1.00`; Purchased `💧`, never expire, repeatable):** `bs_dew_099` (`$0.99` / `100`), `bs_dew_499` (`$4.99` / `520`), `bs_dew_999` (`$9.99` / `1,100`), `bs_dew_1999` (`$19.99` / `2,300`), `bs_dew_4999` (`$49.99` / `6,000`), `bs_dew_9999` (`$99.99` / `12,500`), `bs_dew_19999` (`$199.99` / `26,000`).
- **Guild Storm Totems (Atomic Pre-Charge Slot Reservation; identical bounded cosmetic crafting reward across all 3 tiers; if post-charge fulfillment fails, auto-credits exact pack-equivalent Purchased `💧`: `2,300` for `$19.99`, `6,000` for `$49.99`, `12,500` for `$99.99`):** `bs_totem_1999` (`$19.99` Blood Moon + Plaque), `bs_totem_4999` (`$49.99` Aurora + Animated Emblem), `bs_totem_9999` (`$99.99` Prismatic + Permanent Monument; repeat `$99.99` purchases permanently upgrade the guild Monument `Tier I → Tier X` and engrave the sponsor's name on the donor plaque; **once a guild's Monument reaches Tier X, further `$99.99` purchases are clearly disclosed pre-purchase—and enforced during atomic pre-charge reservation—as sponsorship-only commemorative Prismatic Storms that add a dated engraving to the Tier X Honor Roll with no further monument tier change**).
- **Permanent Prestige Catalog (`1× / item_id`, permanent & restorable, zero overlap with contextual bundles):** `bs_arch_9999` (12 Conservatories `$99.99`), `bs_gal_4999` (24 Galleries `$49.99`), `bs_petevo_4999` (32 Pet Evolutions `$49.99`), `bs_wx_9999` (12 Weather Presentations `$99.99`), `bs_set_4999` (12 Collector Sets `$49.99`).

| Contextual / Pass SKU | Price | Cap / Type | Trigger | Exact Entitlement | Rollover / Restore |
|---|---:|---|---|---|---|
| `bs_starter_099` | `$0.99` | 1× / acct | Min 5–6 post-FTUE harvest | 1 Epic Selector Token (12 launch Epics; dupe→`100 ❀`), `100` Purchased `💧`, 2 Purchased Rare Seeds. | Seeds & Token rollover-safe until redeemed. |
| `bs_starter_299` | `$2.99` | 1× (A/B excl.) | Mutually excl. A/B | 1 Epic Selector Token, `300` Purchased `💧`, 2 Hatch Tickets, Starter Plaque. | Mutually excl. with `bs_starter_099`. |
| `bs_hatch_499` | `$4.99` | 1× / acct | D0–D1 Hatchery visit | `500` Purchased `💧`, 5 Hatch Tickets (pity-eligible, never expire), Perm Incubator Skin. | Permanent & restorable. |
| `bs_gh_pass_999` | `$9.99/mo` | Auto-renew 30d | D1 Contract set | **+2 Exhibition Plot Rows (display-only Trophy Dome shelves; Vault return on lapse)**, +1 Bell Jar Slot (`14h` both), `60` Promo `💧`/day (24h claim, no bank), 2× Appraisal animation speed, Cosmetic Filters. *(Alerts 100% free!)* | Standard App Store/Play sub restore & cancel terms. |
| `bs_season_1499` | `$14.99` | 1× / season | Free Tier 5 reached | Fixed-season 50-tier premium track: `600` Promo `💧`, 10 Hatch Tickets, Exclusive Architecture Set, Seasonal Skins. Earned unclaimed auto-deliver to mailbox at reset. | Season-end date shown pre-purchase. |
| `bs_petset_1999` | `$19.99` | 1× / acct | Own ≥1 of all 4 Archetypes | `2,300` Purchased `💧`, 10 Hatch Tickets, Perm Animated Display Plinth. | Permanent & restorable. |
| `bs_gallery_4999` | `$49.99` | 1× / theme | First 6-trophy Dome shelf | `6,000` Purchased `💧`, 1 Exclusive Themed Gallery (distinct from `bs_gal_4999`) + Animated Trophy Treatment. | Permanent & restorable. |

- **Offer Governance & Rewarded Ads:** Max 2 unsolicited offers/24h; ≥15m cooldown; declined suppressed 48h; zero fake timers; never interrupt harvest. Rewarded Ads ≤6/day (zero interstitials): Ordinary Harvest bonus (`2/d`, bounded base), Incubator `-15m` (`2/d`), Contract cosmetic fragment (`1/d`), Post-raid 2h shield (`1/d`).

### 7.3 Reproducible Daily Suncoin Economy (`econ_v4.0`)
| Seed Class | Cost (`☀`) | BaseValue | Growth | Daily Harvests (12–16 Beds) | Daily Seed Spend (`☀`) | Avg Expected Payout (`☀`) |
|---|---:|---:|---:|---:|---:|---:|
| Common | `50` | `25` | `15m` | `~24` | `1,200` | `125` (`3,000/d`) |
| Rare | `150` | `60` | `30m` | `~8` | `1,200` | `325` (`2,600/d`) |
| Epic / Titan (`500☀`) | `400` | `120` | `45m` | `~2` | `800` | `650` (`1,300/d`) |
| Mythic / Prismatic | `1,000` | `250` | `60m` | `~0.1` | `100` | `1,000` (`100/d`) |
| Support (Reed/Fern/Canopy) | `100` | `0` | Instant | `~2` | `200` | `0` (`0/d`) |
| **Total** | — | — | — | **~36.1** | **`3,500 ☀` exact** | **`7,000 ☀/d` exact** |

*(Parameters: 0-stack harvest = `1.0× BaseValue`; free-seed displacement `≤10%`; pet duplicate proc `≤5%` chance / `1×` ordinary base; `NPC Raid Pool = 500 ☀/account/day` cap.)*
- **Mature Cohort Budget (`10,000 ☀` Mint / `9,500 ☀` Burn = `95.0%` Operating SinkRatio):** Faucets = Harvests (`7,000`), Contracts (`1,750`), Objectives (`500`), Per-Account NPC Raid Pool (`500`), Rewarded Ads (`250`). Sinks (excl. Auction burn) = Seeds (`3,500`), Bed care/Fertilizer (`1,500`), Seasonal Upgrades (`2,500`), Preservation & Grafting (`1,200`), Cosmetics (`800`). Monitor Operating SinkRatio separately from Seasonal Wipe; alert if `< 85%` (inflation), `> 98%` (liquidity crunch), or top-1% wealth `> 40%`.

### 7.4 Companion Gacha, Exact Pity & Botanical Dust / Mythic Essence Split
- **Active Roster & Base Rarity Odds (`active_roster_version`):** `12 Common` (**`55%` base**, `4.583%/item`), `12 Rare` (**`32%` base**, `2.667%/item`), `12 Epic` (**`12%` base**, `1.000%/item`), plus **`16` Launch Mythics** expanding to **`32` Mythics** over Year 1 (`+4/season`, **`1%` base**, `100%` to selected target).
- **Exact Pity State Machine (`100 💧` / pull; `$0.7692` at `$199.99` pack):** `c` = consecutive non-Mythic pulls (`n = c + 1`; `pulls_to_guarantee = 80 − c`). `P(Mythic | n) = 0.01` (`n=1..60`), `0.01 + 0.02×(n−60)` (`n=61..79`), `1.00` (`n=80`). Non-Mythic rarities: `P(rarity | n) = (1 − P(Mythic | n)) × base / 0.99`. **Verified Expectation:** `E[T] = 49.711 pulls / Mythic`.
- **Target Precedence, Dust vs. Essence Split & Overflow:**
  - Player selects 1 incomplete Mythic target (**100% target delivery** overrides uniform Mythic roll). Fusion (**cumulative copies required**): `★1 = 1, ★2 = 2, ★3 = 4, ★4 = 8, ★5 = 16`.
  - **Overflow Isolation (Zero Whale-Ceiling Collapse):** Excess Common/Rare/Epic copies beyond `★5` convert to **Botanical Dust (`❀`: `5 / 15 / 40 ❀`)** for Conservatory/Pet cosmetic furniture—**NEVER** Mythic crafting. Only excess Mythic copies convert to **Mythic Essence (`✧`: `100 ✧`; `400 ✧` crafts 1 selected Mythic)**.
  - **Multipull & Completion Rules:** Mid-batch target completion deterministically auto-retargets the next incomplete Mythic in ascending `pet_id` order. When all Mythics in `active_roster_version` reach `★5`, the banner locks immediately and any unused pulls in a multipull refund to their **original ledger** (Tickets → Promo `💧` → Purchased `💧`).
- **No-Crafting Gross Draw Benchmark (Max-Pack Rate, Before Free Grants/Tickets):** Launch 16 `★5` Mythics = `$9,789` expected (`$15,753` hard pity); Year-1 32 `★5` Mythics = `$19,578` expected (`$31,506` hard pity) + Permanent Prestige Catalog (`$5,799.08`) = **`$25,377` Year-1 Gross Draw Benchmark** *(actual net spend validated via live cohort telemetry)*.
- **Apple 3.1.1 / Google Play & Atomic Transaction:** Every randomized purchase surface displays item-level & rarity probabilities, selected target, `c`/`n`, next-pull `%`, `80 − c` guarantee, Dust/Essence/retarget/refund rules, carryover, localized price, and `prob_table_version`. Server validates target, balance, tickets, and version inside one row-locked SQL transaction keyed by `(account_id, idempotency_key)` with server-side receipt verification, idempotent RevenueCat webhooks, refund reconciliation, spend limits, and regional legal gating.

---

## 8. Viral Growth, Truthful 15s Ads, Async SOS & Store Spec

### 8.1 Ad-Truthful 15-Second Storyboards (9:16, Sound-On, Burned-In Captions)
Captured 100% from shipping build (HUD values generated directly from production preview math; uses `✦`/`☀`, **never `$`**; **never imitates OS notification UI**).
1. **Concept 1 — "Hold or Harvest" (Lead):** `0.0–1.5s` Lightning arcs across dark glass onto a 3-stack `Conducted` titan (`"I should have harvested."`); `1.5–5.0s` Blood Moon hits (`Overload = 2nd good reaction`, `140 kg` realistic class, 4-stack `✦` climbs); `5.0–8.5s` Live HUD shows **Aurora Incoming (5th Strike): `45% Shatter` vs. `×3.53 ✦ (Eclipse)`** (exact soft-capped `M` preview: `230.84 → 813.99`) + real **`RAID INBOUND 0:10`** siren; `8.5–12.5s` Thumb hovers between **HARVEST** and **HOLD FOR AURORA**; `12.5–14.0s` Aurora bolt flashes—cut to black mid-strike; `14.0–15.0s` Icon + *"Would you hold?"*
2. **Concept 2 — "Oathbreaker" (Revenge):** `0.0–1.5s` `"PACT BROKEN BY @KiraVane"` wax seal shatters; `1.5–6.0s` 6s Defender-Side Raid Replay of her 20s vine cut; `6.0–12.0s` Your 24h Revenge Raid reclaiming your conserved reserve; `12.0–15.0s` **`OATHBREAKER`** Wanted Poster + end card.
3. **Concept 3 — "Same Storm" (Daily Storm):** `0.0–2.0s` Split-screen of 3 identical `3×4` trays; `2.0–9.0s` Same 5 storms hit all 3—Player A shatters, Player B harvests early, Player C routes `Copper Reed → Eclipse`; `9.0–13.0s` Storm medal + share grid `🟩🟩🟨💥🟪`; `13.0–15.0s` Caption: *"Everyone gets the same storm. Not the same nerve."*

### 8.2 Verified Async SOS, Standing Guard, Two-Tier Referrals & Share Artifacts
- **6–8s Strike & Shatter Replay MP4 (`720×1280`, 30fps H.264/AAC):** Triggers on 4+/5-stack harvests, dramatic shatters, and Trap/Raid replays. Burns in short attribution code + link (`bloomshock.app/r/{code}`) resolving to a web replay page (`og:video`, `og:image`, AppsFlyer OneLink, post-FTUE referral binding).
- **Verified Async SOS & Standing Guard (`bloomshock.app/s/{token}`):**
  - **Verified Tap Definition:** Either (a) signed-in app account ≠ defender or linked accounts, OR (b) web tap requiring a **2-second hold-to-reinforce**, first-party cookie, distinct IP/ASN from defender's last 24h, and per-token rate limit.
  - **1 Shared SOS Extension Ledger:** Max **1 extension (`+15m`) per raid** and **2 extensions per UTC day** across both live SOS taps and Standing Guard activations.
  - **5 Explicit Page States:** `armed` (pre-raid Standing Guard confirmation), `live` (1st verified tap extends `Raid Inbound` `+15m`), `saved` (celebration + invite), `raided` (late tap converts to a **Revenge Assist** cosmetic flair on 24h Revenge), `expired` (routes to yesterday's web-playable Daily Storm).
  - **Standing Guard:** Friend pre-taps a Standing Guard link to arm 1 automatic `+15m` extension on the defender's next raid (`24h` validity, max 3 armed guards, counts against defender's 2/day SOS cap; **installed app guards** receive a push when the extension fires, a *"Guard Saved the Vine!"* notice if cancelled pre-`T0` via Harvest/Shield/Preserve/Graft [never on Shatter], and the 6s Defender Replay if `RESOLVED`; web-only guards see the outcome on the link page). Zero install-triggered economic bonus.
- **Two-Tier Referral Loop (Permanent Binding, 1/3/5 Cap):**
  - Permanent 1-inviter binding on install/FTUE, server-side deduplication, self/linked-account/reinstall rejection, atomic seasonal milestone claims, and in-app progress tracker. Referral installs **immediately unlock Conservatory Rows post-FTUE** via a **Guest Seat (`Row cap +2`, overflow to linked sister Row—or a Starter Row expandable up to 6 seats if the D0 inviter has no Row yet)**.
  - **Day 0 (Invitee's first voluntary 3-stack harvest):** Bound paired cosmetic frame for both players.
  - **Day 3 (Qualified Activation: ≥3 active days, ≥20 harvests, 1 contract set):** Economy reward capped at **5 rewarded invites/season** (**1** = Bound Seed Pack, **3** = Exclusive Pet Skin, **5** = Permanent Conservatory Crest).

### 8.3 Store Identity, ASO & Apple 1.2 Moderation
- **iOS Metadata:** Title `Bloomshock: Grow Mutant Garden` (30), Subtitle `Grow storm giants. Raid rivals` (30), Keywords (99 chars, zero duplicates): `plant,weather,mutation,harvest,idle,strategy,botany,pet,puzzle,farm,tycoon,collect,daily,pvp,flower`.
- **Google Play:** Short Description (78 chars): `Grow storm-mutated giant flora, chain weather combos & raid rival greenhouses.` + full description + Custom Store Listings matching iOS CPPs.
- **Visual Assets:** Icon = glowing neon-veined fruit split by lightning on near-black glass (no text); 15–30s App Preview video (Shot 1: 3×4 placement → Shot 2: Conducted/Overload chain → Shot 3: 45% Shatter/Raid decision → Shot 4: Daily Storm medal); **6–8 captioned screenshots** (Chemistry Chain → Giant Titan → Live Raid Countdown → The Daily Storm → 3×4 Spatial Grid → Trophy Dome). Rating prompt fires post-first Gold/Storm Daily Storm or 5-stack harvest.
- **Age Rating & Apple 1.2 Moderation:** Apple **`13+`** (post-2025 tier), Google Play **Teen**, **PEGI 12** + explicit loot-box/random-item disclosure. All player-visible strings (Discovery Names, Wanted Posters, World Records) enforce server profanity filtering, 1-tap Report/Block, opt-out Privacy Toggle, **24-hour report-action SLA**, repeat-offender ejection, and published contact (`moderation@bloomshock.app`).

---

## 9. Production-Lock Technical Architecture (RN/Skia 60fps & Backend)

### 9.1 Editorial Vector SVG + Skia 60fps & Zero-Bridge Video Pipeline (Galaxy A54 / Pixel 6a)
1. **Build-Time SVG Compilation:** CI compiles `gpt-6.3-astra` SVGs into binary path descriptors + layered `SkPicture` recipes (Layer 0 Base, Layer 1 Bioluminescent Veins, Layer 2 Specular/Reaction) + mipmapped Texture Atlases.
2. **Modular 7-Reaction Silhouettes + 1 Shared Dynamic Atlas:** All **7 Reaction Overlays** are authored as shared normalized-space `SkPicture`s anchored to per-species metadata (`crown_anchor`, `stem_anchor`, `core_bounds` — O(1) binary cost across seasons). Mutated bed composites bake into **1 shared dynamic Sprite Atlas (`2048×2048 RGBA8888 = 16MB` on Tier 2; 16 slots × `512×512`)** so all 16 beds render in **1 `drawAtlas` call** via GPU matrix transforms (zero per-frame Bezier tessellation).
3. **Z-Sort, Hit-Testing & Shader-Free Raid Tells:** Strict back-to-front row Z-sorting (`row 0 → row 3`) with unclipped canopy overflow and logical grid-cell hit-testing. All 20s Raid mini-game tells use **shader-independent vector/transform animations** (thorn jitter + atlas sparkle sprites) for 100% parity on Tier-3 Android.
4. **Shader & Memory Governance:** **1 Full-Screen Composite Weather SkSL Shader** + max **2 RuntimeEffects** on Tier-2 (`biolum_pulse.sksl`, `lightning_arc.sksl`). 3-tier startup GPU benchmark (Tier 1 Flagship 60fps; Tier 2 Galaxy A54/Pixel 6a 60fps `0.5×` glow; Tier 3 `<4GB` RAM 30fps baked glow sprites). Ban sync `makeImageSnapshot()`; use `makeImageSnapshotAsync()` serial queue (max 2 jobs), WebP disk cache, immediate `.dispose()`, **32MB (Tier 2) / 64MB (Tier 1) LRU cap** with `AppState` flush, and 100% `react-native-reanimated` SharedValues (0 React re-renders/frame).
5. **Zero-Bridge MP4 Strike Replay Pipeline:** Record only a `~2 KB` deterministic Strike Event Log during play. On share, render offline at **30fps `720×1280`** directly to a native GPU surface (`MediaCodec.createInputSurface()` / `AVAssetWriter` + `CVPixelBuffer`) bound to a headless Skia `GrDirectContext`, muxing bundled AAC stingers (`0` JS bridge copies, `<16MB` peak RAM, `<3s` on Galaxy A54). On Tier-3 Android and for `bloomshock.app` OG unfurls, render the `2 KB` log on a **server-side headless Skia/FFmpeg worker** (rate-limited 3/day/user, cached on R2/S3).

### 9.2 Backend Determinism, Clock Sync & Scale (Node.js / Fastify + Postgres + Redis)
- **Deterministic Offline Replay:** Append-only epoch log (`epoch_seed = SHA256(server_secret || epoch_id)`). Lazy login replay in `<2ms` via **SplitMix64(epoch_seed, user_id, bed_id, plant_id)** clamped at `total_stacks <= 2` (0% offline shatter) with queued Strikes 3–5 presented interactively on login.
- **Server-Authoritative Timers & Clock Sync:** NTP-lite `X-Server-Time-Ms` (`±150ms` rolling median) validates **5-minute Shop (+5s grace window)**, **Bell Jar (10h/14h expiry)**, **Daily Storm (90s window)**, and **Raid `LOCKED → COMMITTED` transitions**.
- **Scale & Concurrency:** Edge/CDN JSON (`max-age=5, swr=10`) + Redis replicas absorb 50k-user Prismatic spikes; SSE/WS full-jitter backoff (`200ms → 15s`) + `Last-Event-ID`; PostgreSQL `SELECT ... FOR UPDATE` on `plant_id` + explicit state-machine guard (`state != COMMITTED`) enforces atomic Harvest vs. Raid locking.

---

## 10. Mandatory Pre-Lock Validation Gates & Telemetry Schema

| Gate | Acceptance Criterion |
|---|---|
| **Math & Incentive Proof** | Every FTUE, Ad, EV, and Payout example reproduces via production formulas; paper/gray-box Hold vs. Harvest split stays `30/70–70/30` on Strikes 4–5 |
| **Spatial & Daily Storm Playtest** | Players adapt `3×4` layouts to wind/forecast; 7-day unprompted return to Daily Storm; Par calibration yields Storm medal for `10–20%` of entrants |
| **Conservation & Economy Sim** | ≥100,000 simulated accounts × 90 days (incl. exploit profiles); zero unauthorized minting across Harvest/Shatter/Preserve/Graft/Raid/Revenge/Auction/Rollover; Operating `SinkRatio ∈ [85%, 98%]` |
| **Gacha & Competitive Parity** | Analytical + Monte Carlo pity/Dust/Essence/retarget verification; automated CI test proving bit-identical F2P vs. Max-Spend outcomes in Daily Storm, Championship & Guild Cup |
| **Virality & `$0` Creative Gate** | `$0` organic test: `3s thumb-stop ≥ 35%`, `15s hold ≥ 12%`, `IPM ≥ 12`; Live virality: Daily Storm share rate `≥ 15%`, click-to-install `≥ 12%`, organic `K ≥ 0.15` |
| **Skia 60fps & MP4 Replay Spike** | Verified 60fps on Galaxy A54 / Pixel 6a (`≤32MB` LRU) + `<3s` `720×1280` H.264 MP4 export (`<16MB` peak RAM) |
| **Store, Legal & Moderation** | Audited Apple 3.1.1 / 1.2 (24h SLA) & Google Play disclosures, trademark read, regional legal sign-off, receipt/refund ledger |

**Telemetry Event Schema:**
- *In-App Events* (`account_id`, `cohort_id`, `ts_ms`, `config_version`, `tx_id`, `balance_delta`): `install_attributed`, `tutorial_step`, `tutorial_completed`, `first_mutation`, `first_harvest`, `daily_storm_completed`, `daily_storm_shared`, `share_artifact_exported`, `replay_render_failed`, `sos_fired`, `standing_guard_armed`, `standing_guard_fired`, `pact_broken`, `revenge_completed`, `referral_day0`, `referral_qualified`, `offer_eligible`, `offer_impression`, `offer_dismissed`, `purchase_started`, `purchase_verified`, `purchase_refunded`, `rewarded_ad_completed`, `currency_minted`, `currency_burned`, `hatch_resolved`, `pity_updated`, `pet_fused`, `raid_inbound_triggered`, `raid_settled`, `auction_escrowed`, `auction_settled`, `guild_storm_activated`, `season_settled`.
- *Anonymous Web Events* (`anon_web_id`, `ts_ms`, `share_code`, `artifact_type`, `channel`): `share_link_clicked`, `sos_link_opened`, `web_reinforce_tap`, `daily_storm_web_played`, `install_from_share`.
