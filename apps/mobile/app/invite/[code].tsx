import { Redirect, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { gardenStore } from '../../src/game/native-store';
import { publicInviter } from '../../src/links/routes';

export default function Invite() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  useEffect(() => {
    const inviter = publicInviter(code);
    if (inviter) gardenStore.getState().setInviter(inviter);
  }, [code]);
  return <Redirect href="/" />;
}
