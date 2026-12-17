export type StoreErrorCode = 'unique' | 'constraint' | 'foreign_key' | 'missing' | 'read_only';

export class StoreError extends Error {
  constructor(readonly code: StoreErrorCode, options?: ErrorOptions) {
    super(`Storage operation failed (${code}).`, options);
    this.name = 'StoreError';
  }
}
