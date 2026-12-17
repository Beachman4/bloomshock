import { memo, useRef, useState } from 'react';
import { StyleSheet, View, type ScrollViewProps } from 'react-native';
import { colors } from '../theme';

type ScrollEdges = { top: boolean; bottom: boolean };

// Set top/bottom when content extends past that edge and color to the surrounding surface.
export const ScrollFade = memo(function ScrollFade({ top = false, bottom = false, color = colors.deep, statusBarInset = 0 }: {
  top?: boolean; bottom?: boolean; color?: string; statusBarInset?: number;
}) {
  return <>
    {top && statusBarInset > 0 && <View pointerEvents="none" style={[styles.edge, {
      top: -statusBarInset, height: statusBarInset, backgroundColor: color,
    }]} />}
    {top && <View pointerEvents="none" style={[styles.edge, styles.top, {
      experimental_backgroundImage: `linear-gradient(180deg, ${color}, transparent)`,
    }]} />}
    {bottom && <View pointerEvents="none" style={[styles.edge, styles.bottom, {
      experimental_backgroundImage: `linear-gradient(0deg, ${color}, transparent)`,
    }]} />}
  </>;
});

export function useScrollEdges(expectOverflow = false) {
  const metrics = useRef({ offset: 0, viewport: 0, content: 0 });
  const [edges, setEdges] = useState<ScrollEdges>({ top: false, bottom: expectOverflow });
  const last = useRef(edges);
  const update = () => {
    const { offset, viewport, content } = metrics.current;
    const top = offset > 2;
    const bottom = viewport > 0 && content > 0 ? content - viewport - offset > 2 : expectOverflow;
    if (last.current.top === top && last.current.bottom === bottom) return;
    last.current = { top, bottom };
    setEdges(last.current);
  };
  const scrollProps: Pick<ScrollViewProps, 'onLayout' | 'onContentSizeChange' | 'onScroll' | 'scrollEventThrottle'> = {
    onLayout: event => { metrics.current.viewport = event.nativeEvent.layout.height; update(); },
    onContentSizeChange: (_, height) => { metrics.current.content = height; update(); },
    onScroll: ({ nativeEvent }) => {
      metrics.current = {
        offset: nativeEvent.contentOffset.y,
        viewport: nativeEvent.layoutMeasurement.height || metrics.current.viewport,
        content: nativeEvent.contentSize?.height || metrics.current.content,
      };
      update();
    },
    scrollEventThrottle: 16,
  };
  return { edges, scrollProps };
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', left: 0, right: 0, height: 20 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
