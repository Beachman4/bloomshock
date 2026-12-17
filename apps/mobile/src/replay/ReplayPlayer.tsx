import { randomUUID } from 'expo-crypto';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, View } from 'react-native';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { useGpuBenchmark } from '../renderer/gpu';
import { Button, Notice } from '../ui';
import { occupantsFromBoard } from '../conservatory/occupants';
import { authenticatedReplayWorker, exportStrikeReplay, type ReplayExportProgress } from './exporter';
import { api, gardenStore, telemetry } from '../game/native-store';
import { decodeStrikeLog } from './log';
import { nativeReplayExporter } from './native';
import { replayTimeline } from './timeline';

const replayWorker = authenticatedReplayWorker(api);
const progressLabels: Record<ReplayExportProgress, string> = {
  checking: 'Checking export…', rendering: 'Rendering MP4…', submitting: 'Submitting replay…', queued: 'Waiting for MP4…',
};

export const ReplayPlayer = memo(function ReplayPlayer({ encoded, width, height, reducedMotion }: {
  readonly encoded: string; readonly width: number; readonly height: number; readonly reducedMotion: boolean;
}) {
  const [cueIndex, setCue] = useState(-1);
  const [run, setRun] = useState(0);
  const [progress, setProgress] = useState<ReplayExportProgress | null>(null);
  const [message, setMessage] = useState('');
  const exportFlight = useRef<AbortController | null>(null);
  const gpu = useGpuBenchmark(state => state.tier);
  const decoded = useMemo(() => {
    try {
      const log = decodeStrikeLog(encoded);
      return { log, timeline: replayTimeline(log) };
    } catch { return null; }
  }, [encoded]);
  const cue = decoded?.timeline.cues[cueIndex];
  const board = cue?.result.board ?? decoded?.log.initial;
  const occupants = useMemo(() => board && decoded ? occupantsFromBoard(board, decoded.log.species) : [], [board, decoded]);
  const [strike, setStrike] = useState<readonly { atMs: number; weather: NonNullable<typeof cue>['weather']; events: NonNullable<typeof cue>['result']['events'] }[]>([]);
  useEffect(() => {
    setProgress(null);
    setMessage('');
    return () => {
      exportFlight.current?.abort();
      exportFlight.current = null;
    };
  }, [encoded]);
  useEffect(() => {
    if (!decoded) return;
    setCue(-1);
    setStrike([]);
    const timers = decoded.timeline.cues.map((next, index) => setTimeout(() => {
      setCue(index);
      setStrike([{ atMs: Date.now(), weather: next.weather, events: next.result.events }]);
    }, next.frame * 1000 / decoded.timeline.fps));
    return () => timers.forEach(clearTimeout);
  }, [decoded, run]);
  if (!decoded || !board) return <Notice>Replay data could not be opened.</Notice>;
  return <View style={{ gap: 10 }}>
    <ConservatoryCanvas boardSize={board.rows === 2 ? '2x2' : board.rows === 3 ? '3x4' : '4x4'}
      occupants={occupants} weather={cue?.weather} wind={cue?.wind} strikeEvents={strike}
      width={width} height={height} reducedMotion={reducedMotion} />
    <Button label="Play again" onPress={() => setRun(value => value + 1)} variant="secondary" />
    <Button label={progress ? progressLabels[progress] : message ? 'Retry MP4 export' : 'Export MP4'} disabled={progress !== null} onPress={() => {
      if (exportFlight.current) return;
      const flight = new AbortController();
      exportFlight.current = flight;
      const account = api.authenticatedAccountId;
      const startedAt = api.clock.wallTime();
      setMessage('');
      void exportStrikeReplay(encoded, gpu, nativeReplayExporter, replayWorker, {
        signal: flight.signal,
        onProgress: value => { if (!flight.signal.aborted) setProgress(value); },
      }).then(result => {
        if (flight.signal.aborted) return;
        const state = gardenStore.getState();
        if (state.mode === 'server' && account && account === api.authenticatedAccountId && account === state.server?.accountId &&
            result.status !== 'unavailable') {
          const event = result.status === 'ready' ? {
            event: 'share_artifact_exported',
            properties: { artifact_type: 'mp4', duration_ms: Math.max(0, api.clock.wallTime() - startedAt) },
          } : { event: 'replay_render_failed', properties: { error_code: 'MP4_EXPORT_FAILED' } };
          telemetry.enqueue({ ...event, account_id: account, cohort_id: 'mobile', config_version: '4.3',
            ts_ms: api.clock.now(), tx_id: randomUUID(), balance_delta: [] }, state.mode);
        }
        if (result.status === 'ready') return Linking.openURL(result.video.uri);
        setMessage(result.reason);
      }).catch(error => {
        if (!flight.signal.aborted) setMessage(error instanceof Error ? error.message : 'MP4 export failed.');
      }).finally(() => {
        if (exportFlight.current === flight) {
          exportFlight.current = null;
          setProgress(null);
        }
      });
    }} variant="quiet" />
    {message ? <Notice>{message}</Notice> : null}
  </View>;
});
