# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "soundfile", "soxr"]
# ///
"""Bloomshock audio re-cast bake (proposal, tested in scratch only).

Usage:
  uv run --no-project --with numpy --with soundfile --with soxr python -P bake_audio.py <GAMEMASTER_ROOT> <KENNEY_AUDIO_ROOT> <CURRENT_ASSETS_DIR> <OUT_DIR>

Every output: 48 kHz, 16-bit PCM, DC/rumble high-pass (2nd-order 30 Hz), cosine fade-in/out,
peak-normalised to PEAKS[name] (sample peak), TPDF-dithered to 16 bit. Mixing hierarchy lives in cues.ts gains.
"""
import os, sys, json
import numpy as np
import soundfile as sf
import soxr

SR = 48_000
PEAK_DBFS = -1.0

GM, KN, CUR, OUT = sys.argv[1:5]

def gm(*p): return os.path.join(GM, *p)
def kn(*p): return os.path.join(KN, *p)
def cur(name): return os.path.join(CUR, name)

def L(src, start=0.0, end=None, db=0.0, at=0.0, ratio=1.0):
    return dict(src=src, start=start, end=end, db=db, at=at, ratio=ratio)

# A minor pentatonic ladder from bell_small_muted_02 (A3 +9 c, so -9 c correction).
LADDER = [0, 3, 5, 7, 10, 12, 15, 17]          # A3 C4 D4 E4 G4 A4 C5 D5
BODY_FIX = 2 ** (-9 / 1200)
SPARK_FIX = 2 ** (-13 / 1200)                     # bell_small_ringing_01 is D6 +13 c

RECIPES = {
    # name: dict(layers=[...], fi=fade-in ms, fo=fade-out ms, mono=bool, loop=bool)
    'ambience_rain_glass': dict(copy=cur('ambience_rain_glass.wav')),
    'weather_thunder': dict(layers=[L(gm('Animals_Nature_Ambiences', 'thunder_lightning_strike_rumble_04.wav'), 0, 4.4)], fi=2, fo=900),
    'weather_wet': dict(layers=[L(gm('Water', 'water_drops_drips_multiple_04.wav'), 0, 0.70)], fi=3, fo=120, mono=True),
    'weather_frost': dict(layers=[L(gm('Magic_Spells', 'ice_spell_freeze_small_03.wav'), 0, 0.80)], fi=3, fo=150),
    'weather_blood_moon': dict(layers=[L(gm('Magic_Spells', 'dark_portal_wind_effect_02.wav'), 0, 3.9)], fi=150, fo=850),
    'weather_aurora': dict(layers=[L(gm('Magic_Spells', 'twinkle_glitter_dark_spell_02.wav'), 0, 1.8)], fi=5, fo=400),
    'storm_lightning': dict(layers=[L(gm('Magic_Spells', 'electric_lightning_blast_04.wav'), 0, 1.10)], fi=2, fo=75),
    'reaction_conducted': dict(layers=[L(gm('Magic_Spells', 'elec_lightning_magic_spell_04.wav'), 0, 1.00)], fi=5, fo=250),
    'reaction_generic': dict(layers=[
        L(kn('Impact Sounds', 'Audio', 'impactGlass_medium_001.ogg'), 0, 0.54),
        L(gm('Magic_Spells', 'potion_bubble_effect_brew_05.wav'), 0, 0.80, db=-12, at=0.02)], fi=2, fo=200, mono=True),
    'reaction_eclipse': dict(layers=[L(gm('Magic_Spells', 'magic_mirror_spell_tones_03.wav'), 0, 1.35)], fi=2, fo=110),
    'jar_uncork': dict(layers=[L(gm('Magic_Spells', 'magic_pop_open_02.wav'), 0, 0.80)], fi=2, fo=250, mono=True),
    'multiplier_pop': dict(layers=[L(gm('Magic_Spells', 'vanish_spell_flash_potion_01.wav'), 0, 0.62)], fi=2, fo=80, mono=True),
    'garden_plant': dict(layers=[
        L(gm('Miscellaneous', 'Sprinkle Seeds Salt Pepper', 'shaker_sprinkle_seeds_cook_garden_03.wav'), 0, 0.38),
        L(gm('Snow_Ice', 'snowball_pickup_scoop_05.wav'), 0, 0.40, db=-6, at=0.06)], fi=3, fo=80, mono=True),
    'garden_move': dict(layers=[L(gm('Miscellaneous', 'Gravel Dirt Stones', 'stone_brick_block_small_pushing_dragging_02.wav'), 0, 0.40)],
                        fi=3, fo=60, mono=True),
    'cloche_place': dict(layers=[L(kn('Impact Sounds', 'Audio', 'impactGlass_medium_002.ogg'), 0, 0.50)], fi=2, fo=120, mono=True),
    'raid_vine_snip': dict(layers=[L(gm('Miscellaneous', 'Scissors', 'scissors_cutting_low_chop_05.wav'), 0, 0.48)], fi=2, fo=60, mono=True),
    'raid_siren': dict(layers=[
        L(gm('Miscellaneous', 'Bell', 'bell_med_ringing_03.wav'), 0, 2.60, db=-1.5),
        L(gm('Magic_Spells', 'dark_wind_growls_06.wav'), 0, 2.60, db=-9)], fi=3, fo=500),
    'plant_shatter': dict(layers=[L(gm('Magic_Spells', 'ice_spell_impact_shatter_01.wav'), 0, 1.345)], fi=2, fo=150),
    'raid_trap_alarm': dict(layers=[
        L(gm('Impacts_Smashable', 'rock_impact_spike_trap_02.wav'), 0, 0.75),
        L(gm('Miscellaneous', 'Bell', 'bell_small_ringing_03.wav'), 0, 0.60, db=-10, at=0.05)], fi=2, fo=150, mono=True),
    'raid_flee': dict(layers=[L(gm('Magic_Spells', 'nature_spell_vines_whoosh_02.wav'), 0, 0.85)], fi=3, fo=75),
    'shield_up': dict(layers=[L(gm('Magic_Spells', 'magic_deflect_spell_impact1.wav'), 0, 1.341)], fi=3, fo=150),
    'ui_tap': dict(layers=[L(kn('Interface Sounds', 'Audio', 'glass_002.ogg'), 0, 0.125)], fi=1, fo=30, mono=True),
    'ui_tab': dict(layers=[L(gm('Switches_Buttons_Gears_Levers', 'switch_button_push_small_04.wav'), 0, 0.13)], fi=1, fo=40, mono=True),
    'ui_open': dict(layers=[L(gm('User_Interface_Menu', 'ui_menu_button_scroll_page_01.wav'), 0, 0.137)], fi=1, fo=30, mono=True),
    'ui_close': dict(layers=[L(gm('User_Interface_Menu', 'ui_menu_button_scroll_page_03.wav'), 0, 0.180)], fi=1, fo=30, mono=True),
    'shop_buy': dict(layers=[L(gm('Collectibles_Items_Powerup', 'coin_ring_gemstone_item_01.wav'), 0, 0.60)], fi=2, fo=150, mono=True),
    'harvest_coins': dict(layers=[L(kn('RPG Audio', 'Audio', 'handleCoins.ogg'), 0.04, 0.75)], fi=3, fo=120, mono=True),
    'harvest_mythic': dict(layers=[
        L(gm('Collectibles_Items_Powerup', 'coin_bag_ring_gemstone_item_03.wav'), 0, 0.43, db=-1.5),
        L(gm('Miscellaneous', 'Bell', 'bell_med_ringing_01.wav'), 0, 1.72, db=-4.5, at=0.02),
        L(gm('Collectibles_Items_Powerup', 'chime_bell_positive_ring_01.wav'), 0, 1.00, db=-3.5, at=0.07)], fi=2, fo=280),
    'harvest_prismatic': dict(layers=[
        L(gm('Collectibles_Items_Powerup', 'coin_bag_ring_gemstone_item_08.wav'), 0, 0.30, db=-1.0),
        L(gm('Miscellaneous', 'Bell', 'bell_large_ringing_01.wav'), 0, 2.35, db=-4.0, at=0.01),
        L(gm('Magic_Spells', 'chimes_magical_bells_05.wav'), 0, 2.20, db=-1.5, at=0.06, ratio=2 ** (2 / 12)),
        L(gm('Magic_Spells', 'chimes_magic_bell_ding_4.wav'), 0, 1.27, db=-2.0, at=0.22),
        L(gm('Magic_Spells', 'magic_shine_light_spell_03.wav'), 0, 1.80, db=-5.5, at=0.14)], fi=2, fo=380),
    'hatch_crack': dict(layers=[L(gm('Snow_Ice', 'ice_cracking_melting_06.wav'), 0, 0.55)], fi=3, fo=120, mono=True),
    'hatch_fanfare': dict(layers=[L(gm('Magic_Spells', 'magic_shine_light_spell_03.wav'), 0, 1.70)], fi=3, fo=300),
    'hatch_mythic': dict(layers=[
        L(gm('Miscellaneous', 'Bell', 'bell_large_ringing_01.wav'), 0, 2.90, db=-4),
        L(gm('Magic_Spells', 'light_in_dark_spell_03.wav'), 0, 3.00, db=-2)], fi=3, fo=500),
    'hatch_prismatic': dict(layers=[
        L(gm('Miscellaneous', 'Bell', 'bell_large_ringing_01.wav'), 0, 2.90, db=-3.5),
        L(gm('Magic_Spells', 'light_in_dark_spell_03.wav'), 0, 3.15, db=-1.5),
        L(gm('Miscellaneous', 'Bell', 'bell_large_ringing_01.wav'), 0, 2.60, db=-9.5, at=0.06, ratio=2.0),
        L(gm('Magic_Spells', 'chimes_magical_bells_05.wav'), 0, 2.70, db=-9.5, at=0.18, ratio=2 ** (5 / 12)),
        L(gm('Magic_Spells', 'twinkle_glitter_dark_spell_02.wav'), 0, 2.65, db=-4.5, at=0.35)], fi=3, fo=480),
    'ftue_reveal': dict(layers=[L(gm('Magic_Spells', 'special_item_popup_01.wav'), 0, 1.20)], fi=2, fo=150),
    'reward_comp': dict(layers=[L(gm('Collectibles_Items_Powerup', 'chime_bell_positive_ring_02.wav'), 0, 1.00)], fi=2, fo=120),
}
for i, semi in enumerate(LADDER, 1):
    r = 2 ** (semi / 12)
    RECIPES[f'cascade_{i:02d}'] = dict(layers=[
        L(gm('Miscellaneous', 'Bell', 'bell_small_muted_02.wav'), 0, 0.60, ratio=r * BODY_FIX),
        L(gm('Miscellaneous', 'Bell', 'bell_small_ringing_01.wav'), 0, 0.25, db=-14, ratio=r * SPARK_FIX)],
        fi=1, fo=120, mono=True)

# Per-file sample-peak targets (dBFS). The level hierarchy is split between these and cues.ts gains,
# so every gain stays inside the ranges test/audio.test.ts enforces (ui .30-.45, gameplay .55-.80, fanfare .75-.90).
PEAKS = {name: -1.0 for name in RECIPES}
PEAKS.update({
    'ui_tap': -7.6, 'ui_tab': -7.6, 'ui_open': -7.6, 'ui_close': -7.6,
    'weather_wet': -3.8, 'garden_plant': -3.8, 'garden_move': -3.8, 'cloche_place': -3.8, 'raid_vine_snip': -3.8,
    'hatch_crack': -3.8, 'weather_aurora': -3.1, 'reaction_conducted': -2.0, 'multiplier_pop': -1.8,
    'weather_blood_moon': -1.5, 'raid_flee': -1.3, 'shield_up': -1.3, 'ftue_reveal': -2.2,
    'raid_trap_alarm': -5.6, 'hatch_fanfare': -3.7, 'reward_comp': -3.5,
    'harvest_mythic': -1.4, 'harvest_prismatic': -0.8, 'hatch_prismatic': -0.7,
})
if os.environ.get('SHARED_MOVE') == '1':   # keep the current test contract: garden_move reuses cloche_place.wav
    RECIPES.pop('garden_move')

def read(path):
    x, sr = sf.read(path, always_2d=True, dtype='float64')
    if sr != SR:
        x = soxr.resample(x, sr, SR, quality='VHQ')
    return x

def highpass(x, fc=30.0):
    # 2nd-order Butterworth (RBJ biquad), forward only: minimal transient smear.
    w0 = 2 * np.pi * fc / SR
    alpha = np.sin(w0) / (2 * 0.7071)
    c = np.cos(w0)
    b0, b1, b2 = (1 + c) / 2, -(1 + c), (1 + c) / 2
    a0, a1, a2 = 1 + alpha, -2 * c, 1 - alpha
    b = np.array([b0, b1, b2]) / a0
    a = np.array([1, a1 / a0, a2 / a0])
    y = np.zeros_like(x)
    for ch in range(x.shape[1]):
        xs, ys = x[:, ch], y[:, ch]
        x1 = x2 = y1 = y2 = 0.0
        for n in range(len(xs)):
            v = b[0] * xs[n] + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2
            x2, x1, y2, y1 = x1, xs[n], y1, v
            ys[n] = v
    return y

def cosfade(n):
    return 0.5 - 0.5 * np.cos(np.pi * np.arange(n) / max(n, 1))

def render(name, spec):
    parts = []
    for layer in spec['layers']:
        x = read(layer['src'])
        a = int(layer['start'] * SR)
        b = int(layer['end'] * SR) if layer['end'] else len(x)
        x = x[a:b]
        if layer['ratio'] != 1.0:   # pitch up/down by resampling (duration scales by 1/ratio)
            x = soxr.resample(x, SR, SR / layer['ratio'], quality='VHQ')
        x = x * 10 ** (layer['db'] / 20)
        parts.append((int(layer['at'] * SR), x))
    n = max(off + len(x) for off, x in parts)
    chans = 1 if spec.get('mono') else 2
    mix = np.zeros((n, chans))
    for off, x in parts:
        if chans == 1:
            x = x.mean(axis=1, keepdims=True)
        elif x.shape[1] == 1:
            x = np.repeat(x, 2, axis=1)
        mix[off:off + len(x)] += x
    mix = highpass(mix)
    fi, fo = int(spec['fi'] * SR / 1000), int(spec['fo'] * SR / 1000)
    if fi:
        mix[:fi] *= cosfade(fi)[:, None]
    if fo:
        mix[-fo:] *= cosfade(fo)[::-1][:, None]
    mix[-1] = 0.0
    peak = np.abs(mix).max()
    mix *= 10 ** (PEAKS[name] / 20) / peak
    return mix

def write(name, x):
    rng = np.random.default_rng(7)
    d = (rng.random(x.shape) - rng.random(x.shape))  # TPDF, +-1 LSB
    q = np.clip(np.round(x * 32767 + d), -32768, 32767).astype('<i2')
    sf.write(os.path.join(OUT, name + '.wav'), q, SR, subtype='PCM_16')

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    report = {}
    for name, spec in RECIPES.items():
        if 'copy' in spec:
            import shutil
            shutil.copyfile(spec['copy'], os.path.join(OUT, name + '.wav'))
        else:
            write(name, render(name, spec))
        report[name] = os.path.getsize(os.path.join(OUT, name + '.wav'))
    total = sum(report.values())
    print(json.dumps(report, indent=0))
    print('TOTAL BYTES', total, f'{total / 1e6:.3f} MB', len(report), 'files')
