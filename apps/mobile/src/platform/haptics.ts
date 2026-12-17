import * as Haptics from 'expo-haptics';

const notificationType = {
  success: Haptics.NotificationFeedbackType.Success,
  warning: Haptics.NotificationFeedbackType.Warning,
  error: Haptics.NotificationFeedbackType.Error,
};

export function haptic(kind: 'select' | 'strike' | keyof typeof notificationType): void {
  const effect = kind === 'select' ? Haptics.selectionAsync()
    : kind === 'strike' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    : Haptics.notificationAsync(notificationType[kind]);
  void effect.catch(() => undefined);
}
