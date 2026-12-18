# Bloomshock audio manifest

- **GM** is the licensed Gamemaster Audio Pro Sound Collection v1.3 (16-bit, 48 kHz).
- **KN** is [Kenney](https://kenney.nl/) Game Assets All-in-1 3.8.0. The Interface Sounds, Impact Sounds and RPG Audio packs are licensed under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Kenney created and distributed `glass_002.ogg`, `impactGlass_medium_001.ogg`, `impactGlass_medium_002.ogg` and `handleCoins.ogg`.

Source paths are relative to each library root. `GM/` and `KN/` identify the license for each source layer. Each filename matches its cue ID, and `raid_shatter` also uses `plant_shatter.wav`.

All WAVs are 48 kHz, 16-bit PCM. The [bake script](../../tools/bake-audio.py) trims and mixes layers, resamples sources as needed, and applies a 30 Hz high-pass filter, cosine fades, peak normalization and TPDF dither. The bake copies the existing rain loop. The cascade layers are tuned and transposed into A minor pentatonic.

| WAV | Source layers | Channels | Duration (s) | Peak (dBFS) | Bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| `ambience_rain_glass.wav` | `GM/Animals_Nature_Ambiences/rain_medium_loop_02.wav` (existing loop with +7 dB gain) | 2 | 7.346 | -1.0 | 1,410,492 |
| `weather_thunder.wav` | `GM/Animals_Nature_Ambiences/thunder_lightning_strike_rumble_04.wav` | 2 | 4.400 | -1.0 | 844,844 |
| `weather_wet.wav` | `GM/Water/water_drops_drips_multiple_04.wav` | 1 | 0.700 | -3.8 | 67,244 |
| `weather_frost.wav` | `GM/Magic_Spells/ice_spell_freeze_small_03.wav` | 2 | 0.800 | -1.0 | 153,644 |
| `weather_blood_moon.wav` | `GM/Magic_Spells/dark_portal_wind_effect_02.wav` | 2 | 3.900 | -1.5 | 748,844 |
| `weather_aurora.wav` | `GM/Magic_Spells/twinkle_glitter_dark_spell_02.wav` | 2 | 1.800 | -3.1 | 345,644 |
| `storm_lightning.wav` | `GM/Magic_Spells/electric_lightning_blast_04.wav` | 2 | 1.100 | -1.0 | 211,244 |
| `reaction_conducted.wav` | `GM/Magic_Spells/elec_lightning_magic_spell_04.wav` | 2 | 1.000 | -2.0 | 192,044 |
| `reaction_generic.wav` | `KN/Impact Sounds/Audio/impactGlass_medium_001.ogg` + `GM/Magic_Spells/potion_bubble_effect_brew_05.wav` | 1 | 0.820 | -1.0 | 78,764 |
| `reaction_eclipse.wav` | `GM/Magic_Spells/magic_mirror_spell_tones_03.wav` | 2 | 1.350 | -1.0 | 259,244 |
| `jar_uncork.wav` | `GM/Magic_Spells/magic_pop_open_02.wav` | 1 | 0.800 | -1.0 | 76,844 |
| `multiplier_pop.wav` | `GM/Magic_Spells/vanish_spell_flash_potion_01.wav` | 1 | 0.620 | -1.8 | 59,564 |
| `garden_plant.wav` | `GM/Miscellaneous/Sprinkle Seeds Salt Pepper/shaker_sprinkle_seeds_cook_garden_03.wav` + `GM/Snow_Ice/snowball_pickup_scoop_05.wav` | 1 | 0.460 | -3.8 | 44,204 |
| `garden_move.wav` | `GM/Miscellaneous/Gravel Dirt Stones/stone_brick_block_small_pushing_dragging_02.wav` | 1 | 0.400 | -3.8 | 38,444 |
| `cloche_place.wav` | `KN/Impact Sounds/Audio/impactGlass_medium_002.ogg` | 1 | 0.500 | -3.8 | 48,044 |
| `raid_vine_snip.wav` | `GM/Miscellaneous/Scissors/scissors_cutting_low_chop_05.wav` | 1 | 0.480 | -3.8 | 46,124 |
| `raid_siren.wav` | `GM/Miscellaneous/Bell/bell_med_ringing_03.wav` + `GM/Magic_Spells/dark_wind_growls_06.wav` | 2 | 2.600 | -1.0 | 499,244 |
| `plant_shatter.wav` | `GM/Magic_Spells/ice_spell_impact_shatter_01.wav` | 2 | 1.345 | -1.0 | 258,284 |
| `raid_trap_alarm.wav` | `GM/Impacts_Smashable/rock_impact_spike_trap_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_03.wav` | 1 | 0.750 | -5.6 | 72,044 |
| `raid_flee.wav` | `GM/Magic_Spells/nature_spell_vines_whoosh_02.wav` | 2 | 0.850 | -1.3 | 163,244 |
| `shield_up.wav` | `GM/Magic_Spells/magic_deflect_spell_impact1.wav` | 2 | 1.341 | -1.3 | 257,516 |
| `ui_tap.wav` | `KN/Interface Sounds/Audio/glass_002.ogg` | 1 | 0.125 | -7.6 | 12,044 |
| `ui_tab.wav` | `GM/Switches_Buttons_Gears_Levers/switch_button_push_small_04.wav` | 1 | 0.130 | -7.6 | 12,524 |
| `ui_open.wav` | `GM/User_Interface_Menu/ui_menu_button_scroll_page_01.wav` | 1 | 0.137 | -7.6 | 13,196 |
| `ui_close.wav` | `GM/User_Interface_Menu/ui_menu_button_scroll_page_03.wav` | 1 | 0.180 | -7.6 | 17,324 |
| `shop_buy.wav` | `GM/Collectibles_Items_Powerup/coin_ring_gemstone_item_01.wav` | 1 | 0.477 | -1.0 | 45,850 |
| `harvest_coins.wav` | `KN/RPG Audio/Audio/handleCoins.ogg` | 1 | 0.710 | -1.0 | 68,204 |
| `hatch_crack.wav` | `GM/Snow_Ice/ice_cracking_melting_06.wav` | 1 | 0.550 | -3.8 | 52,844 |
| `hatch_fanfare.wav` | `GM/Magic_Spells/magic_shine_light_spell_03.wav` | 2 | 1.700 | -3.7 | 326,444 |
| `hatch_mythic.wav` | `GM/Miscellaneous/Bell/bell_large_ringing_01.wav` + `GM/Magic_Spells/light_in_dark_spell_03.wav` | 2 | 3.000 | -1.0 | 576,044 |
| `ftue_reveal.wav` | `GM/Magic_Spells/special_item_popup_01.wav` | 2 | 1.200 | -2.2 | 230,444 |
| `reward_comp.wav` | `GM/Collectibles_Items_Powerup/chime_bell_positive_ring_02.wav` | 2 | 1.000 | -3.5 | 192,044 |
| `cascade_01.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (A3) | 1 | 0.603 | -1.0 | 57,944 |
| `cascade_02.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (C4) | 1 | 0.507 | -1.0 | 48,732 |
| `cascade_03.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (D4) | 1 | 0.452 | -1.0 | 43,420 |
| `cascade_04.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (E4) | 1 | 0.403 | -1.0 | 38,688 |
| `cascade_05.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (G4) | 1 | 0.339 | -1.0 | 32,540 |
| `cascade_06.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (A4) | 1 | 0.302 | -1.0 | 28,994 |
| `cascade_07.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (C5) | 1 | 0.254 | -1.0 | 24,388 |
| `cascade_08.wav` | `GM/Miscellaneous/Bell/bell_small_muted_02.wav` + `GM/Miscellaneous/Bell/bell_small_ringing_01.wav` (D5) | 1 | 0.226 | -1.0 | 21,732 |

**Total** — 40 WAVs, 7,718,964 bytes, 0 clipped samples.
