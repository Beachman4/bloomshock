import { useState } from 'react';
import DailyStorm from '../daily/DailyStorm';
import { SegmentedTabs } from '../ui';
import { Championship } from './Competition';

const sections = [
  { key: 'daily', label: 'Daily Storm', icon: 'daily' },
  { key: 'championship', label: 'Championship', icon: 'trophy' },
] as const;

export default function DailyTab() {
  const [pane, setPane] = useState<'daily' | 'championship'>('daily');
  const navigation = <SegmentedTabs items={sections} value={pane} onChange={setPane} />;
  return pane === 'daily' ? <DailyStorm navigation={navigation} /> : <Championship navigation={navigation} />;
}
