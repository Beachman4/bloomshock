export class SnapshotBusyError extends Error {}

/** One shared running job and one waiting job across every native snapshot producer. */
export class SnapshotAdmission {
  private tail: Promise<unknown> = Promise.resolve();
  private admitted = 0;

  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.admitted >= 2) return Promise.reject(new SnapshotBusyError('Artwork snapshot queue is full.'));
    this.admitted++;
    const result = this.tail.then(job).finally(() => { this.admitted--; });
    this.tail = result.catch(() => undefined);
    return result;
  }
}
