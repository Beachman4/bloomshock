import type { GardenStormPayload } from '@bloomshock/engine';
import { memo, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { useCascade } from '../conservatory/useCascade';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { displayName } from '../renderer/species';
import { PeakShareButton } from '../share/PeakShareButton';
import { Button, Notice } from '../ui';
import { occupantsFromBoard } from '../conservatory/occupants';
import { decodeStrikeLog } from './log';
import { replayOccupants } from './latest';
import { replayTimeline } from './timeline';

interface ReplaySize { readonly width: number; readonly height: number; readonly reducedMotion: boolean }
type ReplayProps = ReplaySize & ({ readonly encoded: string; readonly shareUrl?: string } | { readonly storm: GardenStormPayload });

export const ReplayPlayer = memo(function ReplayPlayer(props: ReplayProps) {
  return 'storm' in props ? <ServerReplay {...props} /> : <LocalReplay {...props} />;
});

function LocalReplay({ encoded, shareUrl, width, height, reducedMotion }: ReplaySize & {
  readonly encoded: string; readonly shareUrl?: string;
}) {
  const [cueIndex, setCue] = useState(-1);
  const [run, setRun] = useState(0);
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
    if (!decoded) return;
    setCue(-1);
    setStrike([]);
    const timers = decoded.timeline.cues.map((next, index) => setTimeout(() => {
      setCue(index);
      setStrike([{ atMs: Date.now(), weather: next.weather, events: next.result.events }]);
    }, next.frame * 1000 / decoded.timeline.fps));
    return () => timers.forEach(clearTimeout);
  }, [decoded, run]);
  if (!decoded || !board) return <Notice>This replay won’t open.</Notice>;
  return <View style={{ gap: 10 }}>
    <ConservatoryCanvas boardSize={board.rows === 2 ? '2x2' : board.rows === 3 ? '3x4' : '4x4'}
      occupants={occupants} weather={cue?.weather} wind={cue?.wind} strikeEvents={strike}
      width={width} height={height} reducedMotion={reducedMotion} />
    <Button label="Play again" onPress={() => setRun(value => value + 1)} variant="secondary" />
    <PeakShareButton label="Share replay" peak={{ kind: 'replay', weather: displayName(decoded.log.steps.at(-1)?.weather ?? 'Storm'),
      strikes: decoded.timeline.cues.reduce((count, step) => count + step.result.events.filter(event => event.kind === 'resolution').length, 0),
      ...(occupants[0]?.speciesId ? { artId: occupants[0].speciesId } : {}), ...(shareUrl ? { url: shareUrl } : {}),
    }} />
  </View>;
}

const noShells = new Set<number>();
function ServerReplay({ storm, width, height, reducedMotion }: ReplaySize & { readonly storm: GardenStormPayload }) {
  const sound = useScreenAudio();
  const audible = useAudioFocus();
  const { start, skip, strikes, frame } = useCascade({ reducedMotion, audible, sound });
  const [run, setRun] = useState(0);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    setFinished(false);
    start(storm, noShells);
  }, [storm, run, start]);
  useEffect(() => { if (frame && !frame.playing) setFinished(true); }, [frame]);
  const resolutions = useMemo(() => storm.beats.filter(beat => beat.kind === 'resolution'), [storm]);
  const occupants = useMemo(() => replayOccupants(storm, frame?.resolutions ?? (finished ? resolutions : [])),
    [storm, frame, finished, resolutions]);
  const artId = (storm.preStormSnapshots ?? storm.preShatterSnapshots)[0]?.artId;
  return <View style={{ gap: 10 }}>
    <ConservatoryCanvas boardSize={storm.rows === 2 ? '2x2' : storm.rows === 3 ? '3x4' : '4x4'}
      occupants={occupants} weather={storm.weather} wind={storm.wind} strikeEvents={strikes}
      cascade={frame} pops={frame?.pops} onCascadeSkip={frame?.playing ? skip : undefined}
      width={width} height={height} reducedMotion={reducedMotion} />
    <Button label="Play again" onPress={() => setRun(value => value + 1)} variant="secondary" />
    <PeakShareButton label="Share replay card" peak={{ kind: 'replay', weather: displayName(storm.weather),
      strikes: resolutions.length, ...(artId ? { artId } : {}),
    }} />
  </View>;
}
