import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { RAID } from '@bloomshock/engine';

const holdMs = RAID.sos.holdMs;
type FinishHold = () => void;
type Input = { kind: 'pointer'; id: number } | { kind: 'key'; key: string };
interface Press {
  input: Input;
  controller: AbortController;
  timing?: {
    start: number;
    finish: FinishHold;
    timer: ReturnType<typeof setTimeout>;
    frame: number;
  };
}

export function HoldButton({ disabled, onStart, children }: {
  disabled: boolean;
  onStart: (signal: AbortSignal) => FinishHold | undefined | Promise<FinishHold | undefined>;
  children: string;
}) {
  const active = useRef<Press | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [progress, setProgress] = useState(0);
  const [announcement, setAnnouncement] = useState('');

  function stop() {
    const press = active.current;
    if (!press) return;
    active.current = null;
    press.controller.abort();
    if (press.timing) {
      clearTimeout(press.timing.timer);
      cancelAnimationFrame(press.timing.frame);
    }
    const element = button.current;
    if (press.input.kind === 'pointer' && element?.hasPointerCapture?.(press.input.id)) {
      element.releasePointerCapture(press.input.id);
    }
    return press;
  }

  function cancel() {
    if (!stop()) return;
    setProgress(0);
    setAnnouncement('You let go too soon. Try again.');
  }

  function finish() {
    const timing = active.current?.timing;
    if (!timing) return;
    const elapsed = performance.now() - timing.start;
    if (elapsed < holdMs) {
      timing.timer = setTimeout(finish, Math.ceil(holdMs - elapsed));
      return;
    }
    stop();
    setProgress(0);
    setAnnouncement('Done.');
    timing.finish();
  }

  function start(input: Input) {
    if (disabled || active.current) return;
    const press: Press = { input, controller: new AbortController() };
    active.current = press;

    function acknowledged(complete: FinishHold | undefined) {
      if (active.current !== press) return;
      if (!complete) {
        stop();
        setAnnouncement('');
        return;
      }
      const start = performance.now();
      function paint() {
        if (active.current !== press || !press.timing) return;
        setProgress(Math.min(1, (performance.now() - start) / holdMs));
        press.timing.frame = requestAnimationFrame(paint);
      }
      press.timing = { start, finish: complete, timer: setTimeout(finish, holdMs), frame: requestAnimationFrame(paint) };
      setAnnouncement('Keep holding for two seconds.');
    }

    const result = onStart(press.controller.signal);
    if (result instanceof Promise) {
      setAnnouncement('Keep holding while we connect.');
      void result.then(acknowledged);
    } else acknowledged(result);
    return true;
  }

  function release() {
    const timing = active.current?.timing;
    if (timing && performance.now() - timing.start >= holdMs) finish();
    else cancel();
  }

  function key(event: KeyboardEvent<HTMLButtonElement>, down: boolean) {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (down && !event.repeat) start({ kind: 'key', key: event.key });
    if (!down && active.current?.input.kind === 'key' && active.current.input.key === event.key) release();
  }

  useEffect(() => () => { stop(); }, []);

  return <>
    <button type="button" className="hold-button" disabled={disabled} ref={button}
      onPointerDown={event => {
        if (event.button === 0 && start({ kind: 'pointer', id: event.pointerId })) {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        }
      }}
      onPointerUp={event => {
        if (active.current?.input.kind === 'pointer' && active.current.input.id === event.pointerId) release();
      }}
      onPointerMove={event => {
        if (active.current?.input.kind !== 'pointer' || active.current.input.id !== event.pointerId) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) cancel();
      }}
      onPointerCancel={event => { if (active.current?.input.kind === 'pointer' && active.current.input.id === event.pointerId) cancel(); }}
      onLostPointerCapture={event => { if (active.current?.input.kind === 'pointer' && active.current.input.id === event.pointerId) cancel(); }}
      onPointerLeave={event => { if (active.current?.input.kind === 'pointer' && active.current.input.id === event.pointerId) cancel(); }}
      onKeyDown={event => key(event, true)} onKeyUp={event => key(event, false)} onBlur={cancel}
      onContextMenu={event => event.preventDefault()}>
      <svg viewBox="0 0 44 44" width="38" height="38" aria-hidden="true">
        <circle cx="22" cy="22" r="18" className="hold-track" />
        <circle cx="22" cy="22" r="18" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - progress}
          transform="rotate(-90 22 22)" className="hold-arc" />
        <path d="m22 13 2.5 6.5L31 22l-6.5 2.5L22 31l-2.5-6.5L13 22l6.5-2.5Z" fill="currentColor" />
      </svg>
      <span>{children}<small>Press and hold for 2 seconds</small></span>
    </button>
    <span className="sr-only" role="status">{announcement}</span>
  </>;
}
