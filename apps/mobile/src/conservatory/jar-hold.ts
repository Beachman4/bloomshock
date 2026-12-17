export const jarHoldMs = 600;

/** One jar can be held at a time. Letting go before the ring fills puts it back. */
export function createJarHold({ onArm, onCancel, onRelease }: {
  onArm: (jar: number) => void; onCancel: () => void; onRelease: (jar: number) => void;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    onCancel();
  };
  return {
    press(jar: number) {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        onRelease(jar);
      }, jarHoldMs);
      onArm(jar);
    },
    cancel,
  };
}
