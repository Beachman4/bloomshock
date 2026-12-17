export interface StringStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
  assertDurable?(): void;
}

export function memoryStorage(): StringStorage {
  const values = new Map<string, string>();
  return {
    getString: key => values.get(key),
    set: (key, value) => { values.set(key, value); },
    delete: key => { values.delete(key); },
  };
}

export function storageWithFallback(open: () => StringStorage): StringStorage {
  const memory = memoryStorage();
  let native: StringStorage | undefined;
  try { native = open(); } catch { /* A Node or Expo Go session can use memory. */ }
  return {
    assertDurable() {
      if (!native) throw new Error('Device storage is unavailable. Try again before spending or using a charge.');
    },
    getString(key) {
      try {
        const value = native?.getString(key);
        if (value !== undefined) {
          memory.set(key, value);
          return value;
        }
      } catch {
        native = undefined;
      }
      return memory.getString(key);
    },
    set(key, value) {
      memory.set(key, value);
      try { native?.set(key, value); } catch { native = undefined; }
    },
    delete(key) {
      memory.delete(key);
      try { native?.delete(key); } catch { native = undefined; }
    },
  };
}
