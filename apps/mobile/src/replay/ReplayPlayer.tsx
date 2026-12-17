import { memo, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { Button, Notice } from '../ui';
import { occupantsFromBoard } from '../conservatory/occupants';
import { decodeStrikeLog } from './log';
import { replayTimeline } from './timeline';

export const ReplayPlayer = memo(function ReplayPlayer({ encoded, width, height, reducedMotion }: {
  readonly encoded: string; readonly width: number; readonly height: number; readonly reducedMotion: boolean;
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
  </View>;
});
