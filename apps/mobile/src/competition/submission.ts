import { useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { api, useGarden } from '../game/native-store';
import { ApiError } from '../net/api';
import { definitiveStatus } from '../net/intents';
import { storage } from '../platform/native-storage';
import { decodePendingSubmission, submitCompetition, type CompetitionKind, type CompetitionResult } from './client';
import type { CompetitionRequest } from './controller';

function readPending(key: string, kind: CompetitionKind) {
  try {
    const raw = storage.getString(key);
    return raw ? decodePendingSubmission(JSON.parse(raw), kind) : undefined;
  } catch {
    storage.delete(key);
    return undefined;
  }
}

export function useCompetitionSubmission(kind: CompetitionKind) {
  const accountId = useGarden(state => state.server?.accountId);
  const queryClient = useQueryClient();
  const key = `competition.pending.v1:${kind}:${accountId ?? ''}`;
  const [pending, setPending] = useState(() => readPending(key, kind));
  const [receipt, setReceipt] = useState<CompetitionResult>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    setPending(readPending(key, kind));
    setReceipt(undefined);
    setError(undefined);
  }, [key, kind]);

  async function submit(body: CompetitionRequest) {
    if (sending.current) throw new Error('Your attempt is already being submitted.');
    if (!accountId || api.authenticatedAccountId !== accountId) {
      throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in again to submit this attempt.');
    }
    const saved = readPending(key, kind);
    if (saved && JSON.stringify(saved.body) !== JSON.stringify(body)) {
      throw new Error('Retry your previous attempt before submitting a new one.');
    }

    const entry = saved ?? { body, key: randomUUID() };
    storage.set(key, JSON.stringify(entry));
    setPending(entry);
    sending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await submitCompetition(api, kind, entry.body, entry.key);
      storage.delete(key);
      setPending(undefined);
      return result;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status !== 404 && definitiveStatus(failure.status)) {
        storage.delete(key);
        setPending(undefined);
      }
      setError(failure);
      throw failure;
    } finally {
      sending.current = false;
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: [kind] });
    }
  }

  return {
    submit, pending, receipt, error, busy,
    retry: async () => {
      if (!pending || sending.current) return;
      try { setReceipt(await submit(pending.body)); }
      catch { /* The status card shows the retained submission error. */ }
    },
  };
}
