import { useRouter } from 'expo-router';
import { useGarden } from '../game/native-store';
import { selectOffline } from '../game/store';
import { Body, Button, Screen, Title } from './index';

export function RoutePlaceholder({ title, offlineText, back = false }: { title: string; offlineText?: string; back?: boolean }) {
  const offline = useGarden(selectOffline);
  const router = useRouter();
  return <Screen>
    <Title>{title}</Title>
    {offline && offlineText ? <Body muted>{offlineText}</Body> : null}
    {back && <Button label="Back to garden" variant="secondary" onPress={() => router.replace('/')} />}
  </Screen>;
}
