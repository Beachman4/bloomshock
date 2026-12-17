/** A rejected engine operation with a machine-readable reason. */
export class EngineError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'EngineError';
  }
}

/** Check an amount before posting or calculating with it. */
export function assertMoney(amount: number): void {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new EngineError('INVALID_MONEY', 'Expected a non-negative safe integer amount.');
  }
}
