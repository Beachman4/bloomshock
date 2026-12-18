import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { productionEnv } from './support.js';

const script = readFileSync(new URL('../../../scripts/deploy-swarm.sh', import.meta.url), 'utf8');
const placements = JSON.parse(productionEnv.ADMOB_AD_UNIT_MAP) as Record<string, string>;

function validateDeploy(adUnitMap: string) {
  const python = /^python3 - <<'PY'\r?\n([\s\S]*?)^PY\r?$/m.exec(script)?.[1];
  if (!python) throw new Error('Could not find the embedded Python validator in deploy-swarm.sh');
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-'], {
    input: python,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ADMOB_ANDROID_APP_ID: 'ca-app-pub-1111222233334444~1111222233',
      ADMOB_IOS_APP_ID: 'ca-app-pub-1111222233334444~1111222244',
      ADMOB_AD_UNIT_MAP: adUnitMap,
    },
  });
  if (result.error) throw result.error;
  return result;
}

it('accepts the same production AdMob placement map in deploy and server config', () => {
  const deploy = validateDeploy(productionEnv.ADMOB_AD_UNIT_MAP);
  expect(deploy.status, deploy.stderr).toBe(0);
  expect([...loadConfig(productionEnv).admobAdUnitMap!.keys()].sort()).toEqual(Object.keys(placements).sort());
});

it.each([...Object.keys(placements), 'unexpected_placement'])('rejects production AdMob placement drift for %s', placement => {
  const units = { ...placements };
  if (Object.hasOwn(units, placement)) delete units[placement];
  else units[placement] = 'ca-app-pub-1111222233334444/1111222299';
  const ADMOB_AD_UNIT_MAP = JSON.stringify(units);
  const deploy = validateDeploy(ADMOB_AD_UNIT_MAP);
  expect(deploy.status).toBe(1);
  expect(deploy.stderr).toContain('ADMOB_AD_UNIT_MAP');
  expect(() => loadConfig({ ...productionEnv, ADMOB_AD_UNIT_MAP })).toThrow('Invalid ADMOB_AD_UNIT_MAP');
});
