import * as Clipboard from 'expo-clipboard';
import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  advanceDailyStorm, DAILY_STORM, dailyStormBoard, dailyStormClientView, dailyStormPar, dailyStormPhase,
  decideDailyStorm, isFlora, pieceCell, utcDay,
  type DailyStormAttempt, type StormDecision, type TrayPlacement, type Wind,
} from '@bloomshock/engine';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, Platform, Pressable, Share, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { stormCues, weatherCue } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { api, gardenStore, rankedDeviceProof, serverClock, useGarden } from '../game/native-store';
import { ApiError, record, type ApiPath } from '../net/api';
import { track } from '../net/track';
import { dailyEntryAfterTutorialKey } from '../links/routes';
import { storage } from '../platform/native-storage';
import type { CanvasDropPoint } from '../renderer/ConservatoryCanvas';
import { windTravelIcon } from '../renderer/storm-geometry';
import { HarvestHold } from '../conservatory/HarvestHold';
import { recordWingMilestone } from '../conservatory/useWings';
import type { CompetitionResult, CompetitionRound } from '../competition/client';
import {
  advanceCompetitionPlan, chooseCompetitionDecision, competitionRequest, createCompetitionPlan,
  type CompetitionRequest,
} from '../competition/controller';
import { colors, fonts, space } from '../theme';
import { Body, Button, CurrencyGlyph, formatCountdown, Icon, Label, Notice, Screen, Surface, Title } from '../ui';
import { surfaceFills } from '../ui/surface';
import { prepareStormImages, StormBoard, StormTray, useStormArtWarmup, weatherNames, windNames } from './Board';
import {
  beginPracticePlacement, chooseArchive, confirmedDailyShare, dailyShareCard, decodeArchived, decodeRankedStorm, decisionMs, effectiveThreats, forecastThreatSteps, placePractice, placementsFromBoard,
  nextTrayPiece, putPiece, restorePractice, revealPractice, rankedPhase, runOutcome, scorePractice, skipEmptyPractice, stormOutcome, stormTiming, tray,
  type ArchivedStorm, type RankedStormView, type StormResult,
} from './controller';

const practiceKey = 'daily.practice';
const rankedKey = 'daily.ranked';
const archiveKey = 'daily.archives.v1';
const howTo = [
  { icon: 'leaf', label: 'Place your plants' },
  { icon: 'lightning', label: 'Read the wind' },
  { icon: 'star', label: 'Harvest or hold' },
] as const;

const markStyles = {
  Shattered: ['alert', colors.crimson],
  Reaction: ['lightning', colors.rarity.epic],
  Harvested: ['star', colors.gold],
  Held: ['check', colors.emerald],
  'No specimens': [null, colors.muted],
} as const;

function StormMark({ label }: { label: ReturnType<typeof stormOutcome>['mark'] }) {
  const [icon, color] = markStyles[label];
  return <View accessible accessibilityLabel={label === 'No specimens' ? 'Empty' : label} style={[styles.mark, { borderColor: color }]}>
    {icon ? <Icon name={icon} color={color} size={15} /> : <View style={styles.neutralMark} />}
  </View>;
}
const winds: readonly Wind[] = ['N', 'E', 'S', 'W'];
const explain = (value: unknown) => value instanceof Error ? value.message : 'Daily Storm isn’t loading. Try again.';
function cachedArchives(): readonly ArchivedStorm[] {
  try {
    const value: unknown = JSON.parse(storage.getString(archiveKey) ?? '[]');
    return Array.isArray(value) ? value.map(decodeArchived) : [];
  } catch { return []; }
}

interface CompetitionPractice {
  title: string;
  storageKey: string;
  returnLabel: string;
  overview: (start: (round?: CompetitionRound) => void, starting: boolean) => ReactNode;
  submit: (request: CompetitionRequest) => Promise<CompetitionResult>;
}

export default function DailyStorm({ sharedDay, navigation, competition }: {
  sharedDay?: number;
  navigation?: ReactNode;
  competition?: CompetitionPractice;
}) {
  const router = useRouter();
  const audible = useAudioFocus();
  const sound = useScreenAudio();
  const params = useLocalSearchParams<{ entryTicket?: string; fromArchive?: string }>();
  const mode = useGarden(state => state.mode);
  const step = useGarden(state => state.demo.ftue.step);
  const profile = useGarden(state => state.server?.profile);
  const { width, height, fontScale } = useWindowDimensions();
  const boardWidth = Math.min(520, Math.floor(width - 24));
  const targetBoardHeight = Math.floor(height * (height < 710 || fontScale > 1.15 ? 0.37 : 0.54));
  const [boardFrame, setBoardFrame] = useState<{ width: number; target: number; available: number }>();
  const [scrollBoard, setScrollBoard] = useState(false);
  const boardHeight = !scrollBoard && boardFrame?.target === targetBoardHeight && boardFrame.width === boardWidth
    ? Math.min(targetBoardHeight, boardFrame.available) : targetBoardHeight;
  const [now, setNow] = useState(Date.now);
  const localKey = competition?.storageKey ?? practiceKey;
  const [practice, setPractice] = useState(() => {
    const restored = restorePractice(storage.getString(localKey), Date.now());
    return sharedDay === undefined || restored?.day === chooseArchive(cachedArchives(), sharedDay)?.day ? restored : undefined;
  });
  const [practiceWaitingForBoard, setPracticeWaitingForBoard] = useState(false);
  const [plan, setPlan] = useState<CompetitionRound>();
  const [submitBlocked, setSubmitBlocked] = useState(false);
  const [competitionResult, setCompetitionResult] = useState<CompetitionResult>();
  const [ranked, setRanked] = useState<RankedStormView>();
  const [result, setResult] = useState<StormResult>();
  const [archives, setArchives] = useState(cachedArchives);
  const [practicePlacements, setPlacements] = useState<readonly TrayPlacement[]>([]);
  const [placementUncertain, setPlacementUncertain] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [selectedCell, setSelectedCell] = useState<number>();
  const [forecastIndex, setForecastIndex] = useState(0);
  const [redirect, setRedirect] = useState<Wind>('N');
  const [landing, setLanding] = useState<CanvasDropPoint>();
  const [busy, setBusy] = useState(false);
  const [preparingRanked, setPreparingRanked] = useState(false);
  const [startingPractice, setStartingPractice] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [handle, setHandle] = useState('');
  const op = useRef(false);
  const reading = useRef(false);
  const edits = useRef(0);
  const restored = useRef(false);
  const queuedDrop = useRef<string | undefined>(undefined);
  const chooseCellRef = useRef<(cell: number) => void>(() => undefined);
  const onCell = useCallback((cell: number) => chooseCellRef.current(cell), []);
  const onDrop = useCallback((cell: number) => { setLanding(undefined); chooseCellRef.current(cell); }, []);
  const latestPractice = useRef(practice);
  const preparedPractice = useRef<DailyStormAttempt | undefined>(undefined);
  const preparedPar = useRef<{ forecast: DailyStormAttempt['forecast']; value: number } | undefined>(undefined);
  const startMark = useRef<number | undefined>(undefined);
  const { image: warmedArchitecture, atlas: warmAtlas } = useStormArtWarmup(boardWidth, targetBoardHeight,
    !practice && !ranked, (busy && !practice) || !!ranked);
  const architectureReady = useRef<((uri: string) => void) | undefined>(undefined);
  const atlasReady = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (warmedArchitecture) architectureReady.current?.(warmedArchitecture);
  }, [warmedArchitecture]);
  useEffect(() => {
    if (warmAtlas?.image) atlasReady.current?.();
  }, [warmAtlas?.image]);

  const savePractice = useCallback((next: DailyStormAttempt) => {
    latestPractice.current = next;
    if (!plan) storage.set(localKey, JSON.stringify(next));
    setPractice(next);
  }, [localKey, plan]);
  const startPracticeClock = useCallback(() => {
    const pending = latestPractice.current;
    if (!pending || !practiceWaitingForBoard) return;
    if (startMark.current !== undefined) {
      console.info('Bloomshock Daily Storm tap to board ' + Math.round(performance.now() - startMark.current) + ' ms');
      startMark.current = undefined;
    }
    const started = beginPracticePlacement(pending, Date.now());
    savePractice(started);
    setNow(started.updatedAtMs);
    setPracticeWaitingForBoard(false);
  }, [practiceWaitingForBoard, savePractice]);
  const liveNow = ranked ? serverClock.now() : practiceWaitingForBoard && practice ? practice.revealedAtMs : Math.max(now, practice?.updatedAtMs ?? now);
  const active = ranked ? { ...ranked, phase: rankedPhase(ranked, liveNow) }
    : practice && dailyStormPhase(practice, liveNow) === 'placement'
      ? { ...practice, phase: 'placement' as const, threats: [] }
      : practice ? dailyStormClientView(plan ? advanceCompetitionPlan(practice, liveNow) : practice, liveNow) : undefined;
  const revealedAt = ranked?.revealedAtMs ?? practice?.revealedAtMs;
  const timing = revealedAt === undefined ? undefined : stormTiming(revealedAt, liveNow);
  const phase = active?.phase;
  const archived = competition ? undefined : chooseArchive(archives, sharedDay);
  const practiceDay = practice && archives.find(item => item.day === practice.day && item.seed === practice.seed)?.dayNumber;
  const placements = useMemo(() => ranked && phase === 'placement' ? placementsFromBoard(ranked.board) : practicePlacements,
    [ranked?.board, phase, practicePlacements]);
  const storm = timing && active?.forecast[timing.index];
  const currentResult = phase === 'resolution' && timing ? active?.storms[timing.index] : undefined;
  const audioRun = ranked?.attemptId ?? (practice ? [practice.seed, practice.revealedAtMs].join(':') : undefined);
  const audioFrame = useRef<{ run: typeof audioRun; audible: boolean; index: number | undefined; phase: typeof phase;
    resolved: boolean; live: boolean; result: boolean }>(undefined);
  useEffect(() => {
    const previous = audioFrame.current;
    const same = Boolean(audible && previous?.audible && audioRun && previous.run === audioRun);
    const live = audible && phase !== undefined && phase !== 'complete';
    audioFrame.current = { run: audioRun, audible, index: timing?.index, phase, resolved: !!currentResult,
      live: live || Boolean(same && previous?.live), result: !!result };
    if (!same || !previous || !timing) return;
    if (phase === 'decision' && (previous.index !== timing.index || previous.phase !== 'decision') &&
        liveNow >= timing.decisionEnds - decisionMs && liveNow - (timing.decisionEnds - decisionMs) < 1500) {
      const cue = weatherCue(storm?.weather);
      if (cue) playCue(cue);
    }
    if (currentResult && (!previous.resolved || timing.index !== previous.index) &&
        liveNow - timing.decisionEnds < 1800) {
      const cues = stormCues(currentResult.events);
      if (currentResult.harvested.length) cues.push('harvest_coins');
      sound(cues, 0, 230);
    }
    if (phase === 'complete' && result && !previous.result && previous.live) {
      sound([result.medal === 'No Medal' ? 'ui_open' : 'reward_comp'], 120);
    }
  }, [audioRun, audible, phase, timing?.index, currentResult, result, storm?.weather, sound]);
  const placementBoard = phase === 'placement' ? practice?.placement ?? ranked?.board : undefined;
  const forecast = active?.forecast;
  const [preview, setPreview] = useState<{ board: typeof placementBoard; forecast: typeof forecast;
    risks: Array<ReturnType<typeof effectiveThreats>> }>();
  const odds = placementBoard?.pieces.length === 0 ? forecast?.map(() => [])
    : preview?.board === placementBoard && preview?.forecast === forecast ? preview?.risks : undefined;
  const used = useMemo(() => new Set(placements.map(piece => piece.pieceId)), [placements]);
  const liveBeds = active?.board.pieces.filter(piece => isFlora(piece) && !piece.plant.terminal) ?? [];
  const bed = liveBeds.find(piece => pieceCell(piece) === selectedCell) ?? liveBeds[0];
  const decisionCell = bed ? pieceCell(bed) : undefined;
  const threats = active && effectiveThreats(active.threats);
  const currentRisks = phase === 'decision' ? threats
    : phase === 'placement' ? odds?.[forecastIndex] : undefined;

  useEffect(() => {
    if (!placementBoard?.pieces.length || !forecast) return;
    const steps = forecastThreatSteps(placementBoard, forecast);
    const risks: Array<ReturnType<typeof effectiveThreats>> = [];
    let timer = setTimeout(step, 24);
    function step() {
      const mark = performance.now();
      const next = steps.next();
      if (next.done) return;
      risks.push(next.value);
      if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') {
        console.info('Bloomshock Daily Storm preview ' + risks.length + ' ' + Math.round(performance.now() - mark) + ' ms');
      }
      setPreview({ board: placementBoard, forecast, risks: [...risks] });
      timer = setTimeout(step, 16);
    }
    return () => clearTimeout(timer);
  }, [placementBoard, forecast]);

  useEffect(() => {
    if (active || startingPractice) return;
    const timer = setTimeout(() => {
      const mark = performance.now();
      try {
        preparedPractice.current = revealPractice(archived?.day ?? 0, archived?.seed ?? randomUUID(), Date.now());
        console.info('Bloomshock Daily Storm forecast ' + Math.round(performance.now() - mark) + ' ms');
      } catch { /* Start reports an invalid archive through the normal error path. */ }
    }, 80);
    return () => { clearTimeout(timer); preparedPractice.current = undefined; };
  }, [!!active, archived?.day, archived?.seed, startingPractice]);

  useEffect(() => {
    if (plan || phase !== 'placement' || !practice || practiceWaitingForBoard) return;
    const forecast = practice.forecast;
    if (preparedPar.current?.forecast === forecast) return;
    const timer = setTimeout(() => {
      const mark = performance.now();
      preparedPar.current = { forecast, value: dailyStormPar(forecast) };
      console.info('Bloomshock Daily Storm par ' + Math.round(performance.now() - mark) + ' ms');
    }, 250);
    return () => clearTimeout(timer);
  }, [phase, practice?.forecast, practiceWaitingForBoard, plan]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200);
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'active') setNow(Date.now());
    });
    return () => { clearInterval(timer); subscription.remove(); };
  }, []);

  useEffect(() => {
    if (competition) return;
    if (mode !== 'server' && sharedDay === undefined && params.fromArchive !== '1') return;
    const abort = new AbortController();
    void api.request('/v1/daily-storm/yesterday', decodeArchived, { signal: abort.signal }).then(latest => {
      if (abort.signal.aborted) return;
      const next = [latest, ...cachedArchives().filter(item => item.day !== latest.day)].slice(0, 30);
      storage.set(archiveKey, JSON.stringify(next.map(item => ({ ...item, utcDay: item.day }))));
      setArchives(next);
    }).catch(() => undefined);
    return () => abort.abort();
  }, [!!competition, mode, params.fromArchive, sharedDay]);

  useEffect(() => {
    const current = latestPractice.current;
    if (!current || practiceWaitingForBoard || current.finishedAtMs !== undefined) return;
    const advance = plan ? advanceCompetitionPlan : advanceDailyStorm;
    const next = advance(current, Math.max(now, current.updatedAtMs));
    if (current.submittedAtMs !== next.submittedAtMs || current.storms.length !== next.storms.length || next.finishedAtMs !== undefined) {
      savePractice(next);
    }
  }, [now, practiceWaitingForBoard, savePractice, plan]);

  useEffect(() => {
    if (plan || practice?.finishedAtMs === undefined) return;
    // Paint the finished board and score placeholder before entering the engine.
    const timer = setTimeout(() => {
      const mark = performance.now();
      setResult(scorePractice(practice, undefined, preparedPar.current));
      console.info('Bloomshock Daily Storm practice scoring ' + Math.round(performance.now() - mark) + ' ms');
    }, 80);
    return () => clearTimeout(timer);
  }, [practice, plan]);

  const rankedRequest = async (action: 'placement' | 'submit' | 'decide' | 'attempt', body: Record<string, unknown> = {}) => {
    const poll = action === 'attempt';
    if (op.current || (poll && reading.current)) return;
    if (poll) reading.current = true;
    else {
      edits.current++;
      op.current = true;
      setBusy(true);
    }
    const version = edits.current;
    try {
      const id = ranked?.attemptId;
      const next = await api.request(action === 'attempt' && id
        ? '/v1/daily-storm/attempt?attemptId=' + encodeURIComponent(id) as ApiPath
        : ('/v1/daily-storm/' + action) as ApiPath, decodeRankedStorm, action === 'attempt' ? {}
        : { method: 'POST', body: { attemptId: id, ...body } });
      if (poll && version !== edits.current) return;
      setRanked(next);
      setPlacementUncertain(false);
      if (next.result) setResult(next.result);
      setError('');
      return next;
    } catch (failure) {
      if (action === 'placement') setPlacementUncertain(true);
      if (!poll || version === edits.current) setError(explain(failure));
    } finally {
      if (poll) reading.current = false;
      else { op.current = false; setBusy(false); }
    }
  };

  useEffect(() => {
    if (competition || mode !== 'server' || sharedDay !== undefined || practice || ranked || restored.current) return;
    restored.current = true;
    const accountKey = `${rankedKey}:${profile?.id}`;
    const saved = storage.getString(accountKey);
    let active = true;
    const endpoint: ApiPath = saved ? `/v1/daily-storm/attempt?attemptId=${encodeURIComponent(saved)}` : '/v1/daily-storm/attempt';
    void api.request(endpoint, decodeRankedStorm).then(async view => {
      if (!active) return;
      storage.set(accountKey, view.attemptId);
      setRanked(view);
      if (view.result) setResult(view.result);
      if (view.phase === 'placement') {
        op.current = true;
        setPlacementUncertain(true);
        try {
          const submitted = await api.request('/v1/daily-storm/submit', decodeRankedStorm,
            { method: 'POST', body: { attemptId: view.attemptId } });
          if (active) setRanked(submitted);
        } finally { op.current = false; }
      }
    }).catch(failure => {
      if (active && !(failure instanceof ApiError && failure.status === 404)) setError(explain(failure));
    });
    return () => { active = false; };
    // This is a process-recovery path. Polling supplies every subsequent authoritative board.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!competition, mode, practice, sharedDay, profile?.id]);

  useEffect(() => {
    if (!ranked || ranked.result) return;
    const timer = setInterval(() => { void rankedRequest('attempt'); }, 850);
    return () => clearInterval(timer);
    // Poll the current attempt independently of display ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ranked?.attemptId, ranked?.result]);

  useEffect(() => {
    if (mode !== 'server' || !ranked?.result || competition) return;
    const { day, attemptId, result } = ranked;
    if (profile?.id) recordWingMilestone(profile.id, { storm: { day, score: result.score } });
    track('daily_storm_completed', { day, score: result.score, medal: result.medal }, {
      once: `daily_storm_completed:${attemptId}`, txId: attemptId,
    });
  }, [mode, profile?.id, ranked?.attemptId, ranked?.day, ranked?.result, !!competition]);

  const startPractice = (round?: CompetitionRound) => {
    if (op.current) return;
    op.current = true;
    startMark.current = performance.now();
    const prepared = preparedPractice.current;
    preparedPractice.current = undefined;
    setStartingPractice(true);
    setError('');
    requestAnimationFrame(() => {
      try {
        setRanked(undefined);
        setResult(undefined);
        setCompetitionResult(undefined);
        setSubmitBlocked(false);
        setPlan(round);
        setPlacements([]);
        setBoardFrame(undefined);
        setScrollBoard(false);
        setSelected(undefined);
        setSelectedCell(undefined);
        setCopied(false);
        setForecastIndex(0);
        const mark = performance.now();
        const pending = round ? createCompetitionPlan(round.day, round.forecast, Date.now()) : prepared
          ? beginPracticePlacement(prepared, Date.now())
          : revealPractice(archived?.day ?? 0, archived?.seed ?? randomUUID(), Date.now());
        console.info('Bloomshock Daily Storm start engine ' + Math.round(performance.now() - mark) + ' ms');
        latestPractice.current = pending;
        setPracticeWaitingForBoard(true);
        setPractice(pending);
      } catch (failure) { setError(explain(failure)); }
      finally { op.current = false; setStartingPractice(false); }
    });
  };

  const revealRanked = async () => {
    if (op.current) return;
    const account = api.authenticatedAccountId;
    op.current = true;
    setBusy(true);
    setPreparingRanked(true);
    setError('');
    try {
      let warmTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const architecture = warmedArchitecture ? Promise.resolve(warmedArchitecture)
          : new Promise<string>(resolve => { architectureReady.current = resolve; });
        const atlas = warmAtlas?.image ? Promise.resolve()
          : new Promise<void>(resolve => { atlasReady.current = resolve; });
        await Promise.race([
          Promise.all([prepareStormImages(), architecture.then(uri => prepareStormImages(uri)), atlas]),
          new Promise<void>(resolve => { warmTimeout = setTimeout(resolve, 1500); }),
        ]);
      } finally {
        clearTimeout(warmTimeout);
        architectureReady.current = undefined;
        atlasReady.current = undefined;
      }
      if (api.authenticatedAccountId !== account) throw new ApiError(401, 'ACCOUNT_CHANGED', 'Sign in to reveal the storm.');
      if (!profile?.handle && handle.trim()) {
        await api.request('/v1/profile/handle', record, { method: 'POST', body: { handle: handle.trim() } });
        void gardenStore.getState().sync();
      }
      const attestation = await rankedDeviceProof();
      if (api.authenticatedAccountId !== account) throw new ApiError(401, 'ACCOUNT_CHANGED', 'Sign in to reveal the storm.');
      const entryTicket = params.entryTicket ?? archived?.entryTicket;
      const next = await api.request('/v1/daily-storm/reveal', decodeRankedStorm, {
        method: 'POST', body: { mode: 'ranked',
          ...(attestation ? { attestation } : {}),
          ...(entryTicket && (sharedDay !== undefined || params.entryTicket || params.fromArchive === '1') ? { entryTicket } : {}) },
      });
      storage.delete(practiceKey);
      latestPractice.current = undefined;
      setPractice(undefined);
      setPlacements([]);
      setBoardFrame(undefined);
      setScrollBoard(false);
      setSelected(undefined);
      setCopied(false);
      setSelectedCell(undefined);
      setResult(undefined);
      setRanked(next);
      setForecastIndex(0);
      storage.set(`${rankedKey}:${profile?.id}`, next.attemptId);
    } catch (failure) {
      if (!(failure instanceof ApiError) || failure.code === 'ATTEMPT_UNAVAILABLE') {
        const existing = await api.request('/v1/daily-storm/attempt', decodeRankedStorm).catch(() => undefined);
        if (existing) {
          setRanked(existing);
          setResult(existing.result ?? undefined);
          storage.set(`${rankedKey}:${profile?.id}`, existing.attemptId);
          return;
        }
      }
      setError(explain(failure));
    } finally {
      setPreparingRanked(false);
      setBusy(false);
      op.current = false;
    }
  };

  const chooseCell = (cell: number) => {
    const piece = queuedDrop.current ?? selected;
    queuedDrop.current = undefined;
    if (phase !== 'placement' || !piece) {
      const hit = active?.board.pieces.find(item => isFlora(item) && item.cells.includes(cell));
      setSelectedCell(hit ? pieceCell(hit) : cell);
      return;
    }
    if (op.current || placementUncertain) return;
    const prior = placements.find(item => item.pieceId === piece);
    const cue = prior ? 'garden_move' : 'garden_plant';
    const changed = !prior || prior.cell !== cell || (prior.redirect !== undefined && prior.redirect !== redirect);
    const next = putPiece(placements, piece, cell, redirect);
    try {
      dailyStormBoard(next);
      if (ranked) void rankedRequest('placement', { placements: next }).then(view => {
        if (view?.phase === 'placement') {
          setSelected(nextTrayPiece(placementsFromBoard(view.board)));
          if (changed) sound([cue]);
        }
      });
      else if (practice) {
        const time = Date.now();
        const started = practiceWaitingForBoard ? beginPracticePlacement(practice, time) : practice;
        if (practiceWaitingForBoard) { setPracticeWaitingForBoard(false); setNow(time); }
        savePractice(placePractice(started, next, time));
        setPlacements(next);
        setSelected(nextTrayPiece(next));
        if (changed) sound([cue]);
      }
      setError('');
    } catch (failure) { setError(explain(failure)); }
  };

  const choose = (choice: StormDecision) => {
    if (decisionCell === undefined) return;
    if (ranked) void rankedRequest('decide', { cell: decisionCell, choice });
    else if (practice) {
      try {
        const decide = plan ? chooseCompetitionDecision : decideDailyStorm;
        savePractice(decide(practice, decisionCell, choice, Math.max(Date.now(), practice.updatedAtMs)));
      }
      catch (failure) { setError(explain(failure)); }
    }
  };

  const rankedCode = ranked?.result?.shareCode;
  const share = (ranked?.result && rankedCode ? dailyShareCard({ dayNumber: ranked.dayNumber, code: rankedCode, storms: ranked.storms,
    score: ranked.result.score, par: ranked.result.par }) : null) ?? result?.share;

  const copy = async (share: string, external: boolean) => {
    try {
      if (!external) {
        await Clipboard.setStringAsync(share);
        setCopied(true);
        return;
      }
      const { action } = await Share.share({ message: share });
      if (ranked && rankedCode && confirmedDailyShare(Platform.OS, action)) {
        track('daily_storm_shared', { day: ranked.day, share_code: rankedCode });
        // The server records this event through the share endpoint, outside its client-ingestion allowlist.
        void api.request('/v1/daily-storm/share', record, { method: 'POST', body: { attemptId: ranked.attemptId } }).catch(() => undefined);
      }
    } catch (failure) { setError(explain(failure)); }
  };

  const replay = () => {
    storage.delete(localKey);
    latestPractice.current = undefined;
    setPractice(undefined); setRanked(undefined); setResult(undefined); setError('');
    setPlan(undefined); setCompetitionResult(undefined); setSubmitBlocked(false);
  };
  const submitPlan = async () => {
    const attempt = latestPractice.current;
    if (!plan || !competition || !attempt || op.current) return;
    op.current = true;
    setBusy(true);
    setError('');
    try {
      const finished = advanceCompetitionPlan(attempt, Math.max(Date.now(), attempt.updatedAtMs));
      const receipt = await competition.submit(competitionRequest(finished, plan.attemptNumber, placements));
      setCompetitionResult(receipt);
      setResult(receipt);
    } catch (failure) {
      setError(explain(failure));
      if (failure instanceof ApiError && ['CHAMPIONSHIP_LOCKED', 'GUILD_REQUIRED', 'ATTEMPT_LIMIT',
        'STALE_ATTEMPT', 'SEASON_UNAVAILABLE'].includes(failure.code)) setSubmitBlocked(true);
    } finally {
      op.current = false;
      setBusy(false);
    }
  };
  const overview = !active;
  useLayoutEffect(() => { chooseCellRef.current = chooseCell; });

  const timed = !!active && phase !== 'complete';
  const scroll = !timed || scrollBoard;
  const runLabel = ranked ? 'Daily Storm' : plan ? 'Ranked' : 'Practice';
  const countdown = timing && formatCountdown(phase === 'placement' || phase === 'submitted' ? timing.placementEnds
    : phase === 'decision' ? timing.decisionEnds : timing.resolutionEnds, liveNow);
  const removedSpecimens = active?.storms.some(result => result.harvested.length ||
    result.events.some(event => event.kind === 'resolution' && event.result.outcome === 'shattered'));
  const emptyBoardCopy = removedSpecimens ? 'No plants left' : 'Nothing planted';
  const resolution = currentResult && stormOutcome(currentResult);
  const totals = phase === 'complete' && active ? plan ? competitionResult : runOutcome(active.storms) : undefined;
  const parFill = result && result.par > 0 ? Math.max(0, Math.min(100, result.score / result.par * 100)) : 0;
  return <Screen gutter={overview ? space.md : 12} compact scroll={scroll} scrollFade={scroll} statusBarScrim={!!competition}>
    {overview && navigation}
    {(!overview || !competition) && (
    <View style={styles.heading} onLayout={phase === 'placement' ? () => {
      if (startMark.current !== undefined) console.info('Bloomshock Daily Storm tap to placement layout ' +
        Math.round(performance.now() - startMark.current) + ' ms');
    } : undefined}>
      {timed && timing ? <View style={styles.row}>
        <Title numberOfLines={1} adjustsFontSizeToFit style={styles.runTitle}>{phase === 'placement' ? runLabel + ' · Place'
          : phase === 'submitted' ? runLabel + ' · Locked'
          : 'Storm ' + (timing.index + 1) + '/' + DAILY_STORM.stormCount + (phase === 'decision' ? ' · Decide' : ' · Strike')}</Title>
        <Label accessibilityLabel={'Time remaining, ' + countdown} style={styles.timer}>{countdown}</Label>
      </View> : <>
        <Label>{ranked || plan ? 'Ranked' : active ? 'Practice' : 'Daily challenge'}</Label>
        <Title>{overview ? 'Daily Storm' : competition ? competition.title : ranked || practiceDay
          ? 'Daily Storm' + ((ranked?.dayNumber ?? practiceDay) ? ' #' + (ranked?.dayNumber ?? practiceDay) : '') : 'Practice storm'}</Title>
      </>}
    </View>)}
    {error ? timed
      ? <Body accessibilityLiveRegion="polite" numberOfLines={2} style={styles.error}>{error}</Body>
      : <Notice tone="danger">{error}</Notice> : null}
    {overview && (competition ? competition.overview(startPractice, startingPractice) : <>
      <Surface tone="raised" style={styles.preview}>
        <Label>Today’s storm</Label>
        <View style={styles.forecast} accessible accessibilityLabel="Five hidden storms">
          {Array.from({ length: DAILY_STORM.stormCount }, (_, index) =>
            <View key={index} style={styles.previewChip}><Icon name="daily" size={22} color={colors.trace} />
              <Body style={styles.hiddenWeather}>?</Body></View>)}
        </View>
        <View style={styles.forecast}>{howTo.map(step => <View key={step.icon} style={styles.step}>
          <Icon name={step.icon} size={18} /><Body style={styles.stepText}>{step.label}</Body>
        </View>)}</View>
      </Surface>
      <View style={styles.section}>
        <Label>Ranked storm</Label>
        <Body>Once a day. After the reveal, you get {DAILY_STORM.placementSeconds} seconds to place your plants.</Body>
        {mode === 'server' && !profile?.handle && <TextInput accessibilityLabel="Player handle" placeholder="Pick a handle"
          placeholderTextColor={colors.muted} value={handle} autoCapitalize="none" onChangeText={setHandle} style={styles.input} />}
        {mode !== 'server' && step === 'complete' && <Body muted>Go online to play ranked.</Body>}
        <Button label={preparingRanked ? 'Getting ready…' : step !== 'complete' ? 'Finish the tutorial' : 'Reveal storm'}
          disabled={busy || (step === 'complete' && (mode !== 'server' || (!profile?.handle && !handle.trim())))}
          onPress={() => {
            if (step !== 'complete') {
              if (params.entryTicket || sharedDay !== undefined) {
                storage.set(dailyEntryAfterTutorialKey, params.entryTicket ?? archived?.entryTicket ?? 'archive');
              }
              router.push('/ftue');
              return;
            }
            Alert.alert('Play today’s ranked storm?', 'You get one try. The timer starts right away, and leaving locks your board as it is.',
              [{ text: 'Cancel', style: 'cancel' }, { text: 'Reveal', onPress: () => { void revealRanked(); } }]);
          }} />
      </View>
      <View style={styles.section}>
        <Label>{archived ? 'Past storm' : 'Practice storm'}</Label>
        <Body muted>{archived ? 'Play a past storm as often as you like. Scores don’t count.' : 'Play a random storm as often as you like. Scores don’t count.'}</Body>
        <Button variant="secondary" label={startingPractice ? 'Starting storm…' : archived ? 'Play past storm' : 'Play practice storm'}
          disabled={startingPractice || busy} onPress={() => startPractice()} />
      </View>
      <Button variant="quiet" label="Raids" onPress={() => router.push('/raid/targets')} />
    </>)}
    {active && phase !== 'complete' && <>
      {phase === 'decision' && storm && <Body>{weatherNames[storm.weather]} from {windNames[storm.wind]}</Body>}
      {forecast && <View style={styles.forecast}>
        {forecast.map((item, index) => {
          const risks = odds?.[index] ?? (index === timing?.index ? threats : undefined);
          const maxRisk = risks ? Math.max(0, ...risks.map(entry => entry.shatterPercent)) : undefined;
          const highlighted = phase === 'placement' ? index === (forecastIndex) : index === timing?.index;
          const detail = risks?.map(entry => 'Bed ' + (entry.cell + 1) + ', ' + entry.shatterPercent + '% shatter' +
            (entry.interceptPercent ? ', ' + entry.interceptPercent + '% chance your shell takes the hit' : '')).join('; ');
          const chip = <Surface tone={highlighted ? 'raised' : 'panel'} style={[styles.chipFace, highlighted && styles.current]}>
            <Icon name={item.weather} size={18} />
            <Body numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={styles.weatherName}>{weatherNames[item.weather]}</Body>
            <View style={styles.windRisk}>
              <Icon name={windTravelIcon(item.wind)} size={12} />
              <Label numberOfLines={1} adjustsFontSizeToFit style={[styles.probability, styles.windLabel]}>from {item.wind}</Label>
            </View>
            <Label style={styles.probability}>{maxRisk === undefined ? '—' : maxRisk + '%'}</Label>
          </Surface>;
          const label = 'Storm ' + (index + 1) + ', ' + weatherNames[item.weather] + ' from ' + windNames[item.wind] + (maxRisk === undefined ? '' : ', up to ' + maxRisk + '% shatter') + (detail ? '. ' + detail : '');
          if (phase !== 'placement') return <View key={index} style={styles.chip} accessible accessibilityLabel={label}>{chip}</View>;
          return <Pressable key={index} accessibilityRole="button" accessibilityState={{ selected: highlighted }}
            accessibilityLabel={label}
            onPress={() => setForecastIndex(index)} style={styles.chip}>
            {chip}
          </Pressable>;
        })}
      </View>}
      <View style={[styles.boardFrame, scrollBoard && { flex: 0, minHeight: targetBoardHeight }]} onLayout={scrollBoard ? undefined : event => {
        const available = Math.max(1, Math.floor(event.nativeEvent.layout.height));
        // Keep the rows far enough apart for the canvas's 44-point touch targets.
        if (available < 172) setScrollBoard(true);
        setBoardFrame(prior => prior?.width === boardWidth && prior.target === targetBoardHeight && prior.available === available
          ? prior : { width: boardWidth, target: targetBoardHeight, available });
      }}>
        <StormBoard board={currentResult?.board ?? active.board}
          width={boardWidth} height={boardHeight} warmAtlas={warmAtlas} placing={phase === 'placement'}
          onBoardPaint={practiceWaitingForBoard ? startPracticeClock : undefined}
          selected={phase === 'decision' ? decisionCell : selectedCell} onCell={onCell}
          onDrop={onDrop} dropPoint={landing} risks={currentRisks} decisions={phase === 'decision' ? active.pending : undefined}
          weather={phase === 'placement' ? forecast?.[forecastIndex]?.weather : storm?.weather}
          wind={phase === 'placement' ? forecast?.[forecastIndex]?.wind : storm?.wind}
          events={currentResult?.events} harvested={currentResult?.harvested}
          resolutionId={currentResult && timing ? String(revealedAt) + ':' + timing.index : undefined} />
      </View>
      {phase === 'placement' && <>
        <StormTray selected={selected} placed={used} onSelect={id => setSelected(id === selected ? undefined : id)}
          onDrop={(id, point) => { queuedDrop.current = id; setSelected(id); setLanding(point); }} />
        {selected && tray.find(piece => piece.id === selected)?.kind === 'copper_reed' &&
          <View style={styles.row}>{winds.map(wind => <Pressable accessibilityRole="button" accessibilityState={{ selected: wind === redirect }}
            key={wind} style={[styles.windButton, wind === redirect && styles.current]} onPress={() => setRedirect(wind)}>
            <Label>{windNames[wind]}</Label>
          </Pressable>)}</View>}
        {selected && used.has(selected) && <Button label="Remove piece" variant="quiet" disabled={busy || placementUncertain} onPress={() => {
            const next = placements.filter(piece => piece.pieceId !== selected);
            if (ranked) void rankedRequest('placement', { placements: next });
            else if (practice) { savePractice(placePractice(practice, next, Date.now())); setPlacements(next); }
        }} />}
      </>}
      {phase === 'submitted' && <Notice>Your board is set. Storm 1 is about to hit.</Notice>}
      {phase === 'decision' && <>
        <Body muted>{decisionCell === undefined ? emptyBoardCopy
          : 'Bed ' + (decisionCell + 1) + ' selected. Beds you skip will hold.'}</Body>
        {decisionCell !== undefined && <HarvestHold bed={decisionCell + 1} harvestDisabled={busy} holdDisabled={busy}
          onHarvest={() => choose('harvest')} onHold={() => choose('hold')} />}
      </>}
      {phase === 'resolution' && (resolution
        ? <Surface style={styles.resolved}>
          <StormMark label={resolution.mark} />
          <Body style={styles.resolvedCopy} accessibilityLiveRegion="polite">
            {plan ? 'Choices locked. Submit at the end to see what survived.' :
              `${weatherNames[storm?.weather ?? 'clear']} passed · ${resolution.shattered} shattered · ${resolution.survived} survived`}
          </Body>
        </Surface> : <Notice>Storm hitting…</Notice>)}
      {!ranked && !plan && practice && (phase === 'decision' || phase === 'resolution') && liveBeds.length === 0 &&
        <Button label="Skip to result" compact variant="secondary" onPress={() => {
          if (latestPractice.current) savePractice(skipEmptyPractice(latestPractice.current, Date.now()));
        }} />}
    </>}
    {phase === 'complete' && <>
      {!result && (plan ? <>
        {!submitBlocked && <>
          <Notice>{placements.length ? 'Submit your run to see your score.' : 'You didn’t place anything, so there’s no score to submit.'}</Notice>
          <Button label={busy ? 'Submitting…' : error ? 'Try again' : 'Submit run'}
            disabled={busy || placements.length === 0} onPress={() => { void submitPlan(); }} />
        </>}
      </> : <Notice>Adding up your score…</Notice>)}
      {result && <View style={styles.section}>
        <Surface tone="raised" style={styles.scoreHero}>
          <View style={styles.medallion}>
            <View style={[styles.medallionFace, result.medal !== 'No Medal' && surfaceFills.primary]}>
              <Icon name={result.medal === 'No Medal' ? 'shield' : 'trophy'}
                color={result.medal === 'No Medal' ? colors.brass : colors.deep} size={34} />
            </View>
          </View>
          <Title style={styles.medal}>{result.medal}</Title>
          <Label style={styles.scoreLabel}>Your score</Label>
          <Body muted style={styles.scoreLabel}>Scored on your choices, not your luck.</Body>
          <Body numberOfLines={1} adjustsFontSizeToFit style={styles.score}
            accessibilityLabel={Math.floor(result.score).toLocaleString() + ' trophy value'}>
            <CurrencyGlyph kind="appraisal" /> {Math.floor(result.score).toLocaleString()}
          </Body>
          <View style={styles.par}>
            <Body>Par {Math.floor(result.par).toLocaleString()} <CurrencyGlyph kind="appraisal" /> · {result.parDelta >= 0 ? '+' : '−'}{Math.abs(result.parDelta)}%</Body>
            <View style={styles.parTrack}>
              <View style={[surfaceFills.primary, styles.parFill, { width: `${parFill}%` }]} />
            </View>
          </View>
          <Body muted>Harvest value {result.realizedAppraisal.toLocaleString()} <CurrencyGlyph kind="appraisal" /></Body>
        </Surface>
        <View style={styles.forecast}>{forecast?.map((item, index) => {
          const mark = competitionResult?.marks[index] ?? stormOutcome(active?.storms[index]).mark;
          return <View key={index} style={styles.scoreStorm} accessible
            accessibilityLabel={`Storm ${index + 1}, ${weatherNames[item.weather]}, ${mark === 'No specimens' ? 'Empty' : mark}`}>
            <Icon name={item.weather} size={24} />
            <StormMark label={mark} />
          </View>;
        })}</View>
        {totals && <View style={styles.totals}>
          <Body style={styles.total}>{totals.survived} survived</Body>
          <Body style={styles.total}>{totals.shattered} shattered</Body>
        </View>}
        {ranked && <Body>{ranked.streak}-day ranked streak{result.percentile === null ? '' : ' · Tied or beat ' + result.percentile + '% of players'}</Body>}
        {competitionResult?.points !== undefined && <Body>{competitionResult.points.toLocaleString()} points for your guild</Body>}
        {!ranked && !plan && <Button label={startingPractice ? 'Starting storm…' : 'Play another storm'}
          disabled={startingPractice} onPress={() => startPractice()} />}
        {share && ranked && <Body muted>{utcDay(liveNow) === ranked.day
          ? 'Until the next Daily Storm resets, your link lets friends race the Par Ghost on yesterday’s storm. After that, they can race your run.'
          : 'Your link lets friends race your run on this storm.'}</Body>}
        {share && <View style={styles.actions}>
          <View style={styles.action}><Button label={copied ? 'Copied' : 'Copy result'} variant="secondary" onPress={() => { void copy(share, false); }} /></View>
          <View style={styles.action}><Button label="Share result" onPress={() => { void copy(share, true); }} /></View>
        </View>}
      </View>}
      <Button label={competition?.returnLabel ?? 'Back to Daily Storm'} variant="quiet" disabled={busy} onPress={replay} />
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  heading: { gap: 4 },
  section: { gap: space.sm },
  scoreHero: { alignItems: 'center', padding: space.md, gap: space.xs, borderWidth: 1, borderColor: colors.trace },
  medallion: { width: 86, height: 86, borderRadius: 43, borderWidth: 2, borderColor: colors.brass,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.deep },
  medallionFace: { width: 72, height: 72, borderRadius: 36, borderWidth: 1, borderColor: colors.trace,
    alignItems: 'center', justifyContent: 'center' },
  medal: { fontSize: 32, textAlign: 'center' },
  scoreLabel: { textAlign: 'center' },
  score: { fontSize: 52, lineHeight: 58, fontFamily: fonts.label, color: colors.gold, width: '100%', textAlign: 'center' },
  par: { alignSelf: 'stretch', gap: space.xs, marginBottom: space.xs },
  parTrack: { height: 9, borderRadius: 5, borderWidth: 1, borderColor: colors.trace, backgroundColor: colors.deep, overflow: 'hidden' },
  parFill: { height: '100%', borderRadius: 4 },
  scoreStorm: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: 8, borderWidth: 1, borderColor: colors.trace,
    borderTopLeftRadius: 20, borderTopRightRadius: 20, borderBottomLeftRadius: 6, borderBottomRightRadius: 6,
    backgroundColor: colors.panel },
  totals: { flexDirection: 'row', gap: space.sm },
  total: { flex: 1, textAlign: 'center', paddingVertical: space.sm, backgroundColor: colors.panel, borderRadius: 6 },
  runTitle: { fontSize: 26, flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  actions: { flexDirection: 'row', gap: space.sm }, action: { flex: 1 },
  timer: { color: colors.gold, fontSize: 19, fontVariant: ['tabular-nums'] },
  input: { minHeight: 44, color: colors.text, paddingHorizontal: 10, fontFamily: fonts.body, fontSize: 17,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  forecast: { flexDirection: 'row', gap: 4 },
  chip: { flex: 1, minWidth: 44 },
  chipFace: { minHeight: 50, padding: 3, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: colors.trace },
  current: { borderColor: colors.brass },
  weatherName: { fontSize: 11, lineHeight: 13, textAlign: 'center' },
  windRisk: { flexDirection: 'row', alignItems: 'center', gap: 2, maxWidth: '100%' },
  windLabel: { flexShrink: 1 },
  probability: { fontSize: 12, letterSpacing: 0, textAlign: 'center' },
  preview: { padding: 12, gap: 12 },
  previewChip: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center',
    borderColor: colors.trace, borderWidth: 1, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  hiddenWeather: { position: 'absolute', color: colors.gold, fontSize: 20 },
  step: { flex: 1, alignItems: 'center', gap: 4 },
  stepText: { textAlign: 'center', fontSize: 15 },
  mark: { width: 24, height: 24, borderRadius: 6, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  neutralMark: { width: 9, height: 1, backgroundColor: colors.muted },
  resolved: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8 },
  resolvedCopy: { flex: 1 },
  boardFrame: { flex: 1, minHeight: 0, alignItems: 'center', overflow: 'hidden' },
  error: { color: colors.crimson },
  windButton: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.trace },
});
