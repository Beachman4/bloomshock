import { expect, it, vi } from 'vitest';
import { SnapshotAdmission, SnapshotBusyError } from '../src/renderer/snapshot-admission';

it('admits one active and one waiting snapshot before building any additional picture', async () => {
  const admission = new SnapshotAdmission();
  let release!: () => void;
  const first = admission.run(() => new Promise<void>(resolve => { release = resolve; }));
  const second = vi.fn(async () => 'second');
  const third = vi.fn(async () => 'third');
  const queued = admission.run(second);
  await expect(admission.run(third)).rejects.toBeInstanceOf(SnapshotBusyError);
  expect(second).not.toHaveBeenCalled();
  expect(third).not.toHaveBeenCalled();
  release();
  await first;
  await expect(queued).resolves.toBe('second');
  await expect(admission.run(third)).resolves.toBe('third');
});
