import { FIRST_FRONT, SPECIES_ART_V1 } from '@bloomshock/engine';
import type { Wind } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { FirstFrontRow, Transaction } from '../store/index.js';

export type JarInput = { jarIndex: number; wind: Wind; handRevision: number };
export type FirstFrontInput = JarInput & { discard?: boolean };

/** Called once from the locked FTUE claim, alongside the original entitlements. */
export async function grantFirstFront(tx: Transaction, deps: AppDeps, accountId: string, now: number) {
  const expires_at = now + FIRST_FRONT.expiryMs;
  await tx.insert('first_front', {
    account_id: accountId, started_at: now, expires_at, next_jar_at: now + FIRST_FRONT.fastIntervalMs,
    deck: FIRST_FRONT.deck, hand: FIRST_FRONT.deck.slice(0, FIRST_FRONT.handSize),
  });
  await tx.update('accounts', accountId, { onboarding_immunity_until: expires_at });
  const species = SPECIES_ART_V1.common;
  for (const [index, seed] of FIRST_FRONT.seeds.entries()) {
    await tx.insert('seed_inventory', {
      ...seed, id: deps.ids.next(), account_id: accountId, species_id: species[index % species.length]!,
      source: 'first_front', acquired_at: now,
    });
  }
}

export function firstFrontActive(row: FirstFrontRow | undefined, now: number): row is FirstFrontRow & { completed_at: null } {
  return row?.completed_at === null && now < row.expires_at;
}

export function firstFrontView(row: FirstFrontRow | undefined, now: number) {
  if (!row) return null;
  const active = firstFrontActive(row, now);
  return {
    active, startedAtMs: row.started_at, expiresAtMs: row.expires_at, completedAtMs: row.completed_at,
    nextJarAtMs: active ? row.next_jar_at : null, hand: active ? row.hand : [],
    handRevision: row.hand_revision, remaining: active ? row.deck.length - row.hand_revision : 0,
  };
}

export function checkJar(input: JarInput, revision: number, size: number) {
  if (input.handRevision !== revision) {
    throw new HttpError(409, 'STALE_HAND', 'Your hand changed. Refresh the garden.');
  }
  if (!Number.isInteger(input.jarIndex) || input.jarIndex < 0 || input.jarIndex >= size) {
    throw new HttpError(409, 'JAR_UNAVAILABLE', 'That jar is unavailable.');
  }
}

export async function drawFirstFront(tx: Transaction, accountId: string, input: JarInput, now: number) {
  const row = await tx.get('first_front', accountId, { forUpdate: true });
  if (!firstFrontActive(row, now)) throw new HttpError(409, 'FIRST_FRONT_ENDED', 'First Front is unavailable.');
  checkJar(input, row.hand_revision, row.hand.length);
  if (now < row.next_jar_at) throw new HttpError(409, 'JAR_COOLDOWN', 'Wait for the next jar.');
  const hand = [...row.hand];
  const weather = hand.splice(input.jarIndex, 1)[0]!;
  const drawn = row.deck[row.draw_index];
  if (drawn) hand.push(drawn);
  const revision = row.hand_revision + 1;
  const delay = revision < FIRST_FRONT.fastJars ? FIRST_FRONT.fastIntervalMs : FIRST_FRONT.slowIntervalMs;
  const updated = await tx.update('first_front', accountId, {
    hand, hand_revision: revision, draw_index: row.draw_index + (drawn ? 1 : 0),
    completed_at: hand.length ? null : now, next_jar_at: now + delay,
  });
  if (!hand.length) await tx.update('accounts', accountId, { onboarding_immunity_until: null });
  return {
    weather, provenance: 'first_front' as const, identity: ['first_front', row.started_at, row.hand_revision],
    view: { firstFront: firstFrontView(updated, now) },
  };
}
