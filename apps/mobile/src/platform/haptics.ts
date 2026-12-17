import * as Haptics from 'expo-haptics';

const notificationType = {
  success: Haptics.NotificationFeedbackType.Success,
  warning: Haptics.NotificationFeedbackType.Warning,
  error: Haptics.NotificationFeedbackType.Error,
};

const shatterEchoMs = 80;

function play(effect: Promise<void>): void {
  void effect.catch(() => undefined);
}

export function haptic(kind: 'select' | 'strike' | keyof typeof notificationType): void {
  play(kind === 'select' ? Haptics.selectionAsync()
    : kind === 'strike' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    : Haptics.notificationAsync(notificationType[kind]));
}

/** `pop` counts accepted strikes in this cascade, from 1. */
export function cascadeHaptic(pop: number): void {
  const { Light, Medium, Heavy } = Haptics.ImpactFeedbackStyle;
  play(Haptics.impactAsync(pop <= 2 ? Light : pop <= 4 ? Medium : Heavy));
}

/** Returns a function that cancels the echo. */
export function shatterHaptic(): () => void {
  play(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy));
  const echo = setTimeout(() => haptic('error'), shatterEchoMs);
  return () => clearTimeout(echo);
}

export function heartbeatHaptic(): () => void {
  const { Light, Medium } = Haptics.ImpactFeedbackStyle;
  play(Haptics.impactAsync(Light));
  const second = setTimeout(() => play(Haptics.impactAsync(Medium)), 250);
  return () => clearTimeout(second);
}
