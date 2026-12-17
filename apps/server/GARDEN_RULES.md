# Garden, weather, and seed shop

## Weather and presence

The forecast returns the current weather, the next three exact epochs, and probability bands for epochs four through six. Prime Storm windows mark ordinary global epochs that guarantee a non-Clear storm. Their storm type is drawn from the engine’s non-Clear odds after normalization, with a direction drawn from the engine’s four winds. The storm uses the normal targeting, checks, and shatter rules. A Prime window lasts one epoch and includes the local start time using the account’s stored UTC offset.

The three Prime starts are eight hours apart within each UTC day. Their phase rotates by two hours every UTC day and repeats after four days. Changing phase makes the gap across midnight two or ten hours, so the third upcoming window can fall up to two hours beyond the nominal 24-hour horizon, and the first upcoming window can be up to ten hours away. GDD §§3.1 and 6 call for exact eight-hour spacing, daily rotation, and a first window within eight hours. Those guarantees cannot all hold across day boundaries with three shared global starts per day. This implementation preserves the daily rotation and makes the forecast match the storms that will actually occur.

Sync and event connections renew a 90-second foreground lease. Weather uses the lease that covered the epoch opening. Offline weather uses the engine’s two-stack clamp, Dormant Canopy, and login queue. The per-bed Overnight Risk Hold setting applies to the anchor bed of a Titan. Sync can advance up to 240 pending epochs per request and exposes `catchingUp` until the server reaches the present. The client should continue servicing its event cursor and wait for `catchingUp` to clear before showing a login decision. Each prompt ID identifies exactly one decision and submits with `choice` set to `harvest` or `hold`.

## Plants and trophies

Beds open at the beginning of each roadmap range after the tutorial entitlement is present. Days are measured from account creation. Bed numbers stay stable when the board grows, including the initial four-bed Titan footprint. The change from two to four columns waits for pending login decisions because the engine keys a strike roll to its anchor cell. Planting an accelerated sprout uses its seed’s timer. Speed-Grow Fertilizer applies to a normal growth timer. Weight is withheld while growing and before the first accepted strike. The first strike reveals a broad band, the second narrows it to the engine weight tier, and a terminal harvest or preservation reveals the weight.

Preserve records an exhibition trophy and settles fees and outstanding raid transfers under GDD §4.2. Grafting takes two mature specimens, settles both terminals, charges the provisional S-02 fee once, and returns a hybrid seed. The same sorted pair of species always produces the same hybrid species ID. Its rarity is the lower parent rarity, and both parents pass through purchase, exhibition, binding, and Fracture restrictions. The GDD defines the settlement and calls for deterministic grafting. The recipe, resulting rarity, and inheritance are provisional.

Black Lantern applies to one bed. A qualifying specimen earns its frame after a two-stack strike with the Lantern armed, or when the Lantern is armed on an already qualifying specimen. Eclipse takes precedence on a trophy that qualifies for both, with the Lantern frame also granted to inventory. The engine’s raid settlement and hazard appraisal apply independently of those cosmetic choices.

## Shop and Bell Jar

Shop inventory is global and deterministic per five-minute epoch. The live and Bell Jar endpoints share a purchase receipt keyed by account, epoch, and slot. Live grace accepts the previous epoch through the 5,000 ms boundary. When a Mythic or Prismatic offer rolls outside the account’s presence lease or during Quiet Hours, Bell Jar reserves it at the recorded base price and uses the engine to price the claim. A Guild Voucher is a consumable `guild_voucher` inventory item. The oldest active reservation is replaced when an incoming offer exceeds capacity. Lapse preserves the existing expiration times.

Unspecified stock details use neutral `sp_<rarity>_<nn>` IDs. The S-01 mixed slot selects Epic or Titan with equal probability, and the support slot selects one of the three support pieces uniformly.
