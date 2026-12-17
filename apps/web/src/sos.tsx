import { useEffect, useRef, useState } from 'react';
import { extendRaid, RAID, raidSosPage, type Raid, type RaidSosPage } from '@bloomshock/engine';
import { beginSosHold, getSos, tapSos, type ApiResult, type SosView } from './api';
import { dailyLink } from './links';
import { emit, useOpenEvent } from './telemetry';
import { HoldButton } from './hold';
import { Header, Invite, PageMessage, PlantPlate } from './ui';

const states = {
  'demo-armed': 'armed', 'demo-live': 'live', 'demo-saved': 'saved', 'demo-raided': 'raided', 'demo-expired': 'expired',
} as const satisfies Record<string, RaidSosPage>;
const extension = RAID.sos;
const minute = 60_000;
type Snapshot = { kind: 'ready'; view: SosView; demo: boolean; receivedAt: number }
  | { kind: 'loading' } | { kind: 'error'; error: string };

const demoRaid = (commitAt: number) => ({
  id: 'demo', defender: 'demo', attacker: 'demo-rival', fruitId: 'demo-specimen',
  baseReserve: 0, lanternEscrow: 0, window: null, randomMatch: false,
  commitAt, extended: false, status: 'LOCKED',
} as const);

function extendDemo(commitAt: number, now: number) {
  const raid = demoRaid(commitAt);
  return extendRaid({ accounts: {}, fruits: {}, raids: { demo: raid }, daily: {}, receipts: {} }, raid.id, now, true).raids.demo!;
}

function demoView(page: RaidSosPage, now: number, named: boolean): SosView {
  const commitAt = now + RAID.lockedMinutes * minute;
  const expiresAtMs = page === 'expired' ? now : now + extension.guardHours * 60 * minute;
  const raid: Raid | undefined = page === 'armed' || page === 'expired' ? undefined
    : page === 'saved' ? extendDemo(commitAt, now)
    : page === 'raided' ? { ...demoRaid(commitAt), status: 'COMMITTED' } : demoRaid(commitAt);
  return {
    page: raidSosPage(raid, expiresAtMs, now), serverNowMs: now, expiresAtMs,
    ...(raid?.status === 'LOCKED' ? { commitAtMs: raid.commitAt } : {}),
    ...(named ? { defenderName: 'Aster', specimenName: 'Stormvein Orchid' } : {}),
  };
}

function demoTap(view: SosView, now: number): SosView {
  if (view.page === 'armed') return { ...view, guardArmed: true };
  if (view.page === 'raided') return { ...view, revengeAssist: true };
  if (view.page === 'live' && view.commitAtMs !== undefined && now < view.commitAtMs && now < view.expiresAtMs) {
    const raid = extendDemo(view.commitAtMs, now);
    return { ...view, page: raidSosPage(raid, view.expiresAtMs, now), commitAtMs: raid.commitAt };
  }
  return view;
}

const rateLimited = 'Too many attempts. Wait a moment, then try again.';
const messages: Readonly<Record<string, string>> = {
  RATE_LIMITED: rateLimited,
  SOS_RATE_LIMITED: rateLimited,
  SAME_NETWORK: 'You need to be on a different network from your friend. Try mobile data.',
  TOKEN_EXPIRED: 'This SOS link has expired.',
  SOS_LIMIT_REACHED: 'No more SOS help for this raid or garden today.',
  SOS_ALREADY_EXTENDED: 'This raid has already been delayed.',
  SOS_UNAVAILABLE: 'That tap didn’t count. Try again.',
};
const errorMessage = (code: string, fallback: string) =>
  (Object.hasOwn(messages, code) ? messages[code] : undefined) ?? fallback;

const headings: Record<RaidSosPage, string> = {
  armed: 'Standing Guard', live: 'Raid inbound', saved: 'Plant saved', raided: 'A raid got through', expired: 'This SOS has expired',
};

function clock(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1_000));
  return Math.floor(seconds / 60).toString().padStart(2, '0') + ':' + (seconds % 60).toString().padStart(2, '0');
}

export function Sos({ token }: { token: string }) {
  return <SosSignal key={token} token={token} />;
}

function SosSignal({ token }: { token: string }) {
  useOpenEvent('sos', token);
  const explicitDemo = Object.hasOwn(states, token) ? states[token as keyof typeof states] : undefined;
  const [snapshot, setSnapshot] = useState<Snapshot>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [actionError, setActionError] = useState('');
  const submitting = useRef<AbortController>(undefined);
  const refreshed = useRef<number>(undefined);

  function retry() {
    setSnapshot({ kind: 'loading' });
    setActionError('');
    setStatus('');
    setRevision(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    function showDemo(page: RaidSosPage) {
      const time = Date.now();
      setSnapshot({ kind: 'ready', view: demoView(page, time, !!explicitDemo), receivedAt: time, demo: true });
      setNow(time);
    }
    if (explicitDemo) showDemo(explicitDemo);
    else void getSos(token, controller.signal).then(response => {
      if (controller.signal.aborted) return;
      const receivedAt = Date.now();
      setNow(receivedAt);
      if (response.kind === 'ok') setSnapshot({ kind: 'ready', view: response.data, receivedAt, demo: false });
      else if (response.kind === 'error') setSnapshot(response);
      else showDemo('live');
    });
    return () => controller.abort();
  }, [token, explicitDemo, revision]);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);

  useEffect(() => () => submitting.current?.abort(), []);

  const view = snapshot.kind === 'ready' ? snapshot.view : undefined;
  const serverNow = snapshot.kind === 'ready' ? snapshot.view.serverNowMs + Math.max(0, now - snapshot.receivedAt) : now;
  const expired = view && serverNow >= view.expiresAtMs;
  const commitAt = view?.page === 'live' || view?.page === 'saved' ? view.commitAtMs : undefined;
  const boundary = commitAt !== undefined && serverNow >= commitAt ? commitAt : undefined;
  useEffect(() => {
    if (boundary === undefined || expired || snapshot.kind !== 'ready' || busy) return;
    if (snapshot.demo) {
      const { commitAtMs: _commitAt, ...view } = snapshot.view;
      setSnapshot({ ...snapshot, view: { ...view, page: 'raided' } });
      return;
    }
    if (refreshed.current === boundary) return;
    refreshed.current = boundary;
    setRevision(value => value + 1);
  }, [boundary, expired, snapshot, busy]);

  function handleActionFailure(answer: Exclude<ApiResult<unknown>, { kind: 'ok' }>, ready: Extract<Snapshot, { kind: 'ready' }>) {
    if (answer.kind === 'error') {
      if (answer.error === 'TOKEN_EXPIRED') setSnapshot({ ...ready, view: { ...ready.view, page: 'expired' } });
      setActionError(errorMessage(answer.error, 'That didn’t go through. Try again.'));
    } else {
      const receivedAt = Date.now();
      setNow(receivedAt);
      setSnapshot({ kind: 'ready', view: demoView(ready.view.page, receivedAt, false), receivedAt, demo: true });
      setActionError('We couldn’t confirm your tap. Retry, or play the demo.');
    }
  }

  function startHold(signal: AbortSignal) {
    if (submitting.current || snapshot.kind !== 'ready') return;
    const ready = snapshot;
    setActionError('');
    setStatus('');
    if (ready.demo) return () => {
      const receivedAt = Date.now();
      const current = ready.view.serverNowMs + receivedAt - ready.receivedAt;
      const updated = demoTap(ready.view, current);
      setSnapshot({ kind: 'ready', view: { ...updated, serverNowMs: current }, receivedAt, demo: true });
      emit('sos', token, { event: 'web_reinforce_tap', properties: { verified: false } });
      setStatus('Nice. That’s how it works.');
    };

    return beginSosHold(token, signal).then(answer => {
      if (signal.aborted) return;
      if (answer.kind === 'ok') return () => { void finishHold(answer.data.nonce, ready); };
      handleActionFailure(answer, ready);
    });
  }

  async function finishHold(nonce: string, ready: Extract<Snapshot, { kind: 'ready' }>) {
    const controller = new AbortController();
    submitting.current = controller;
    setBusy(true);
    const answer = await tapSos(token, nonce, controller.signal);
    if (controller.signal.aborted) return;
    submitting.current = undefined;
    setBusy(false);
    emit('sos', token, { event: 'web_reinforce_tap', properties: { verified: answer.kind === 'ok' && answer.data.verified } });
    if (answer.kind !== 'ok') {
      handleActionFailure(answer, ready);
      return;
    }
    const receivedAt = Date.now();
    setNow(receivedAt);
    setSnapshot({ kind: 'ready', view: answer.data, receivedAt, demo: false });
    setStatus(answer.data.verified ? 'Your tap counted!' : 'Your tap didn’t count.');
  }

  if (snapshot.kind === 'loading') return <PageMessage title="Opening SOS"><p role="status">Checking the SOS link…</p></PageMessage>;
  if (snapshot.kind === 'error') return <PageMessage title="SOS unavailable">
    <p role="alert">{errorMessage(snapshot.error, 'We couldn’t open this SOS link.')}</p>
    {snapshot.error === 'TOKEN_EXPIRED' && <a className="button primary" href={dailyLink()}>Play Daily Storm</a>}
    <button className="button secondary" onClick={retry}>Retry</button>
  </PageMessage>;

  const info = snapshot.view;
  const page = expired ? 'expired' : info.page;
  const subject = info.specimenName ?? 'their plant';
  const defender = info.defenderName ?? 'your friend';
  const extended = page === 'saved' && commitAt !== undefined;
  const raidClock = commitAt !== undefined && !expired && <>
    <div className="raid-clock" role="timer" aria-label="Time until the raid starts">{clock(commitAt - serverNow)}</div>
    {boundary !== undefined && <button className="button secondary" onClick={retry}>Check raid</button>}
  </>;
  const action = page === 'armed' && !info.guardArmed ? 'Stand Guard'
    : page === 'live' && boundary === undefined ? 'Hold them off'
    : page === 'raided' && !info.revengeAssist ? 'Send Revenge Assist' : undefined;
  return <><Header /><main className={'wrap sos-layout sos-' + page}>
    <PlantPlate species="stormvein_orchid" {...(info.specimenName ? { caption: info.specimenName } : {})} className="sos-plate" />
    <section className="sos-copy" aria-labelledby="sos-title">
      <p className="kicker">{page === 'armed' || !info.defenderName ? 'Conservatory SOS' : 'SOS from ' + defender}</p>
      <h1 id="sos-title">{extended ? 'Raid delayed' : headings[page]}</h1>
      {page === 'armed' && <>
        <p>Stand guard for {defender}. If a raid comes in the next {extension.guardHours} hours, you’ll delay it by {extension.minutes} minutes.</p>
        <p className="subtle">Up to {extension.maxGuards} guards at once. {extension.perRaid} delay per raid, {extension.perDay} a day in total.</p>
        {info.guardArmed && <p className="confirmed" role="status">✦ You’re standing guard.</p>}
      </>}
      {page === 'live' && <>
        <p>A rival is closing in on {subject}. Hold the button to buy {defender} {extension.minutes} more minutes.</p>
        {raidClock}
      </>}
      {page === 'saved' && <>
        {extended ? <>
          <p>That bought {defender} {extension.minutes} more minutes.{' '}
            {boundary === undefined ? 'The raid is still coming.' : 'The raid is starting now.'}</p>
          {raidClock}
        </> : <>
          <p className="confirmed">✦ The garden held.</p>
          <p>The raid missed {subject}. Join {defender} in Bloomshock and grow your own garden.</p>
        </>}
        <Invite token={token} demo={!!explicitDemo} />
      </>}
      {page === 'raided' && <>
        <p>The raid already started. Send {defender} a Revenge Assist during their {RAID.revenge.validHours}-hour revenge window. It’s just for show.</p>
        {info.revengeAssist && <p className="confirmed" role="status">✦ Revenge Assist sent.</p>}
      </>}
      {page === 'expired' && <>
        <p>You can still practice on yesterday’s Daily Storm.</p>
        <a className="button primary" href={dailyLink()}>Play Daily Storm <span aria-hidden="true">↗</span></a>
      </>}
      {action && <HoldButton key={page} disabled={busy} onStart={startHold}>{action}</HoldButton>}
      <div role="status" className="action-status">{busy ? 'Checking your tap…' : status}</div>
      {actionError && <p role="alert" className="error">{actionError}</p>}
      {page === 'armed' && <div className="guard-invite">
        <Invite token={token} demo={!!explicitDemo} className="button secondary" />
        <p className="subtle">Get the app and we’ll tell you when your guard delays a raid.</p>
      </div>}
      {snapshot.demo && <aside className="notice demo-notice">
        <span>{!explicitDemo && <><strong>We couldn’t reach your friend’s garden.</strong>{' '}</>}
          <strong>{explicitDemo ? 'Demo.' : 'This is a demo.'}</strong> No real raid has changed.</span>
        <button className="text-button" disabled={busy} onClick={retry}>{explicitDemo ? 'Reset demo' : 'Retry'}</button>
      </aside>}
    </section>
  </main></>;
}
