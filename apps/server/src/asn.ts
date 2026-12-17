import maxmind from 'maxmind';
import type { AsnResponse } from 'maxmind';
import type { AsnResolver } from './runtime.js';

export async function openAsnResolver(path: string | undefined, warn: (message: string) => void): Promise<AsnResolver> {
  if (path) {
    try {
      const reader = await maxmind.open<AsnResponse>(path);
      if (!['GeoLite2-ASN', 'GeoIP2-ASN'].includes(reader.metadata.databaseType)) throw new Error('Expected an ASN database');
      return {
        async resolve(ip) {
          if (!maxmind.validate(ip)) return null;
          return reader.get(ip)?.autonomous_system_number ?? null;
        },
      };
    } catch {
      warn('ASN_DB_PATH could not be opened as a MaxMind ASN database. Web SOS verification is unavailable.');
    }
  } else {
    warn('ASN_DB_PATH is unset. Web SOS verification is unavailable.');
  }
  return { async resolve() { return null; } };
}
