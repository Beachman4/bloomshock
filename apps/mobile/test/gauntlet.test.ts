import { isFlora, pieceCell, plantAppraisal, type Plant, type StrikeWeather } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import {
  bankPlant, bankValue, bosses, chooseInstrument, currentBoss, fireGauntletJar, GAUNTLET, gauntletOdds, instrumentIds, restoreGauntlet,
  startGauntlet, target, type GauntletRun, type InstrumentId,
} from '../src/gauntlet/engine';

const begin = (seed = 'seed') => { const run = startGauntlet(seed); return chooseInstrument(run, run.offers[0]!); };
const flora = (run: GauntletRun) => run.board.pieces.filter(isFlora);
/** Puts known plants, jars and instruments in front of one rule. */
function setup(strikes: readonly StrikeWeather[], hand: readonly StrikeWeather[], ids: readonly InstrumentId[], extra: Partial<GauntletRun> = {}): GauntletRun {
  const run = begin();
  return { ...run, hand, instruments: ids, ...extra, board: { ...run.board, pieces: flora(run).map(piece => ({ ...piece,
    plant: { ...piece.plant, strikes, checksUsed: strikes.length } satisfies Plant })) } };
}
const outcomes = (run: GauntletRun, jar = 0) => fireGauntletJar(run, jar, 'N').events
  .flatMap(event => event.kind === 'resolution' ? [event.result.outcome] : []);
const held = ['rain', 'frost', 'aurora'] as const;

describe('Gauntlet', () => {
  it('runs three Antes of 1 kg plants with one boss on each of the last two, and replays the same from one seed', () => {
    const play = (seed: string) => {
      let run = startGauntlet(seed);
      const faced = new Set<string | undefined>();
      const seen: string[] = [];
      for (let step = 0; run.phase === 'choose' || run.phase === 'play'; step++) {
        expect(step).toBeLessThan(200);
        expect(restoreGauntlet(JSON.stringify(run))).toEqual(run);
        if (run.phase === 'choose') {
          expect(run.offers).toHaveLength(GAUNTLET.offers);
          expect(run.offers.some(id => run.instruments.includes(id))).toBe(false);
          run = chooseInstrument(run, run.offers[0]!);
          faced.add(currentBoss(run));
          continue;
        }
        for (const { plant } of flora(run)) expect(plant).toMatchObject({ weightGrams: 1_000, provenance: 'experiment' });
        const done = flora(run).find(piece => piece.plant.strikes.length === 5);
        run = done ? bankPlant(run, pieceCell(done)) : fireGauntletJar(run, 0, 'N').run;
        seen.push(`${run.phase}:${run.score}`);
      }
      return { run, faced, seen };
    };
    const runs = Array.from({ length: 60 }, (_, index) => play(`run-${index}`));
    expect(new Set(runs.map(({ run }) => run.phase))).toEqual(new Set(['won', 'lost']));
    for (const { run, faced } of runs) if (run.phase === 'won') expect(faced).toEqual(new Set([undefined, ...Object.keys(bosses)]));
    expect(play('run-1').seen).toEqual(play('run-1').seen);
    expect(instrumentIds).toHaveLength(6);
  });

  it('never pays Suncoins', () => {
    const { events } = fireGauntletJar(setup(held, ['blood_moon'], []), 0, 'N');
    for (const event of events) if (event.kind === 'resolution') {
      expect(event.result).toMatchObject({ grossSuncoins: 0, defenderSuncoins: 0, postings: [] });
    }
  });

  it('Storm Capacitor saves exactly one plant an Ante', () => {
    for (let index = 0; index < 40; index++) {
      const run = setup(held, ['blood_moon'], [], { seed: `cap-${index}` });
      const lost = outcomes(run).filter(outcome => outcome === 'shattered').length;
      const saved = outcomes({ ...run, instruments: ['storm_capacitor'] }).filter(outcome => outcome === 'shattered').length;
      expect(saved).toBe(Math.max(0, lost - 1));
      const spent = outcomes({ ...run, instruments: ['storm_capacitor'], capacitorSpent: true }).filter(outcome => outcome === 'shattered').length;
      expect(spent).toBe(lost);
    }
  });

  it('Echo Coil returns the first jar that lands a good reaction', () => {
    const run = setup(['rain'], ['lightning', 'frost', 'aurora'], ['echo_coil']);
    const first = fireGauntletJar(run, 0, 'N');
    expect(first).toMatchObject({ echoed: true, run: { jarsLeft: run.jarsLeft, hand: run.hand, echoSpent: true } });
    const next = fireGauntletJar({ ...run, echoSpent: true }, 0, 'N');
    expect(next).toMatchObject({ echoed: false, run: { jarsLeft: run.jarsLeft - 1 } });
  });

  it('Alchemist’s Prism turns bad reactions good for both value and risk, and Iron Sky adds ten points to real risk only', () => {
    const weathers = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const;
    let turned = 0;
    for (const last of weathers) for (const jar of weathers) {
      if (jar === last) continue;
      const prior = [...weathers.filter(weather => weather !== last && weather !== jar).slice(0, 2), last];
      const run = setup(prior, [jar], []);
      const resolution = fireGauntletJar(run, 0, 'N').events.find(event => event.kind === 'resolution');
      if (resolution?.kind !== 'resolution') continue;
      const plain = gauntletOdds(run, jar, 'N')[0]!.shatterPercent;
      const iron = gauntletOdds({ ...run, ante: 1, bosses: ['iron_sky', 'barren_soil'] }, jar, 'N')[0]!.shatterPercent;
      expect(iron).toBe(plain && Math.min(95, plain + 10));
      if (resolution.candidate.plan.reaction.class !== 'bad') continue;
      turned++;
      const prism = { ...run, instruments: ['alchemists_prism'] as const };
      expect(gauntletOdds(prism, jar, 'N')[0]!.shatterPercent).toBeLessThan(plain);
      const after = fireGauntletJar(prism, 0, 'N').landed;
      for (const piece of flora(after).filter(piece => piece.plant.strikes.includes(jar))) expect(piece.plant.goodReactions).toBeGreaterThan(0);
    }
    expect(turned).toBeGreaterThan(0);
  });

  it('Barometer, Loupe and Gale Vane do what their cards say', () => {
    const run = setup(['rain', 'frost', 'lightning', 'blood_moon', 'aurora'], ['rain'], []);
    const { plant } = flora(run)[0]!;
    const base = plantAppraisal(plant);
    expect(bankValue(run, plant)).toBe(base);
    expect(bankValue({ ...run, instruments: ['prismatic_loupe'] }, plant)).toBe(base * 2);
    expect(bankValue({ ...run, instruments: ['barometer_of_greed'], greed: 2 }, plant)).toBe(Math.floor(base * 1.3));
    expect(bankValue({ ...run, instruments: ['barometer_of_greed'], greed: 20 }, plant)).toBe(Math.floor(base * 1.75));
    const vane = setup([], ['lightning'], ['gale_vane']);
    for (const wind of ['N', 'E', 'S', 'W'] as const) expect(gauntletOdds(vane, 'lightning', wind)).toHaveLength(4);
    expect(outcomes(vane)).toEqual(Array(4).fill('accepted'));
  });

  it('shows the odds the roll uses', () => {
    const total = 1_500;
    const run = setup(held, ['blood_moon'], [], { ante: 1, bosses: ['iron_sky', 'barren_soil'] });
    const { shatterPercent } = gauntletOdds(run, 'blood_moon', 'N')[0]!;
    let lost = 0;
    for (let index = 0; index < total; index++) lost += Number(outcomes({ ...run, seed: `roll-${index}` })[0] === 'shattered');
    expect(Math.abs(lost / total * 100 - shatterPercent)).toBeLessThan(5);
  });

  it('ends a barren Ante as soon as nothing is left to score, and banks leftovers when the jars run out', () => {
    const barren: Partial<GauntletRun> = { ante: 1, bosses: ['barren_soil', 'iron_sky'] };
    let run = setup([], ['rain'], [], barren);
    for (const cell of [0, 1, 2, 3]) run = bankPlant(run, cell);
    expect(run).toMatchObject({ phase: 'lost', jarsLeft: 6 });
    const last = fireGauntletJar(setup([], ['rain'], [], { jarsLeft: 1 }), 0, 'N');
    expect(last.landed.board.pieces).toHaveLength(4);
    expect(last.run).toMatchObject({ phase: 'lost', jarsLeft: 0 });
    expect(last.run.score).toBeGreaterThan(0);
    expect(last.run.score).toBeLessThan(target(last.run));
  });

  it('refuses moves out of turn and discards a damaged save', () => {
    const run = startGauntlet('x');
    expect(() => bankPlant(run, 0)).toThrow();
    expect(() => fireGauntletJar(begin(), 9, 'N')).toThrow('gone');
    const missing = instrumentIds.find(id => !run.offers.includes(id))!;
    expect(() => chooseInstrument(run, missing)).toThrow();
    for (const bad of [undefined, 'nope', '{}', JSON.stringify({ ...run, version: 2 }), JSON.stringify({ ...run, hand: ['hail'] }),
      JSON.stringify({ ...run, score: -1 })]) expect(restoreGauntlet(bad)).toBeUndefined();
  });
});
