import { ClipOp, Skia, type SkCanvas } from '@shopify/react-native-skia';
import { colors } from '../theme';
import { loadArtPaths } from '../platform/art';
import { drawRecipe } from './artwork';
import { breakageArt } from './breakage';
import { archTransform, archViewBox } from './glass-mask';
import { drawClosedBed, drawIvy, drawShelf, drawTierSupports, scenery } from './scenery';
import type { BoardScene } from './scene';
import { artRecipe } from './species';
import { drawWing, drawWingTrim } from './wing-art';

export function drawArchitecture(canvas: SkCanvas, width: number, height: number, layout: BoardScene,
  descriptors: Awaited<ReturnType<typeof loadArtPaths>>) {
  const damage = layout.breakage.flatMap(item => {
    const art = breakageArt(item, layout, width, height);
    return art ? [{ art, cell: item.cell, mended: item.mended, scale: Math.max(1, layout.trays[item.cell]!.width * 0.013) }] : [];
  }).sort((a, b) => Number(b.mended) - Number(a.mended));
  const roofDamage = new Map(damage.filter(item => item.art.roof).map(item => [item.cell % layout.columns, item]));
  // A popped pane only shows where no roof has burst in that column.
  const paneDamage = new Map(damage.filter(item => item.art.pane && !item.mended && !roofDamage.has(item.cell % layout.columns))
    .map(item => [item.cell % layout.columns, item]));
  const drawAt = (id: string, tx: number, ty: number, sx: number, sy = sx) => {
    canvas.save();
    canvas.translate(tx, ty);
    canvas.scale(sx, sy);
    drawRecipe(canvas, artRecipe(id)!, descriptors);
    canvas.restore();
  };
  canvas.drawColor(Skia.Color('#0a1012'));
  const backdropWidth = artRecipe('conservatory_backdrop')!.width;
  drawAt('conservatory_backdrop', 0, 0, width / backdropWidth, height);
  scenery(canvas, ({ path, oval }) => {
    const horizon = height * 0.49;
    path(`M0 ${height}L${width * 0.39} ${horizon}H${width * 0.61}L${width} ${height}Z`,
      '#ffffff', 0, [horizon, height, ['#101b1c', '#242a28', '#101819']]);
    for (let tile = 1; tile < 9; tile++) {
      const y = horizon + (height - horizon) * (tile / 8) ** 1.65;
      const edge = width * 0.39 * (height - y) / (height - horizon);
      path(`M${edge} ${y}H${width - edge}`, '#a4a78b27', 0.9);
    }
    for (let tile = 1; tile < 8; tile++) {
      path(`M${width * (0.39 + 0.22 * tile / 8)} ${horizon}L${width * tile / 8} ${height}`, '#a4a78b24', 0.8);
    }
    if (layout.wing) drawWing(canvas, width, height, layout.archScale, layout.wing);
    oval(width / 2, height * 0.73, width * 0.54, height * 0.43,
      [layout.close ? '#e5a45654' : '#bea36d28', '#b58c4c1b', '#b58c4c00']);
    const mx = width / 2;
    const lamp = height * 0.145;
    if (layout.close) {
      oval(mx, lamp + 25, width * 0.46, height * 0.28, ['#eebc6869', '#b4803a22', '#b4803a00']);
    }
    for (const { art: { roof }, mended, scale } of roofDamage.values()) {
      if (!roof) continue;
      const { opening, edges, seams, shards, top, bottom, mouth } = roof;
      if (mended) {
        path(opening, '#91b8b71c', 0, [top, bottom, ['#779e9a2f', '#263a431b']]);
        path(seams, '#49311f', scale * 1.55);
        path(seams, '#c99852', scale * 0.85);
        path(seams, '#ffdd9b9e', scale * 0.33);
        continue;
      }
      path(opening, '#0b1622', 0, [top, bottom, ['#0b1622', '#1a2d3d']]);
      const aperture = Skia.Path.MakeFromSVGString(opening)!;
      canvas.save();
      canvas.clipPath(aperture, ClipOp.Intersect, true);
      const x = (mouth.left + mouth.right) / 2;
      const y = top + (bottom - top) * 0.6;
      oval(x, y, width * 0.17, (bottom - top) * 0.23, ['#769fbe72', '#4b75983d', '#4b759800']);
      oval(x - width * 0.045, y - (bottom - top) * 0.12, width * 0.18, (bottom - top) * 0.10,
        ['#0b1420d9', '#0b142073', '#0b142000']);
      oval(x + width * 0.06, y + (bottom - top) * 0.17, width * 0.16, (bottom - top) * 0.12,
        ['#101d2bb5', '#101d2b64', '#101d2b00']);
      for (const shard of shards) {
        path(shard, '#7ea4b754', 0, [top, bottom, ['#98bbcb8e', '#46667542', '#98bbcb38']]);
        path(shard, '#a9d1e28f', scale * 0.55);
      }
      canvas.restore();
      aperture.dispose();
      path(edges, '#c2e3ee9c', scale * 0.68);
    }
    for (const { art: { pane }, scale } of paneDamage.values()) {
      if (!pane) continue;
      // The empty glazing slot glows from the brass light below; the pane itself is gone.
      path(pane.shard, '#0b1622', 0, [pane.y - 20, pane.y + 20, ['#2a2214', '#0b1622']]);
      path(pane.shard, '#ffd98a55', scale * 2.6, undefined, scale * 1.2);
      path(pane.shard, '#e2ab48', scale * 0.7);
      oval(pane.x, pane.y, width * 0.07, height * 0.018, ['#ffd98a70', '#e9a04530', '#e9a04500']);
    }
    if (layout.close) {
      oval(mx, lamp, 45, 52, ['#ffc874b0', '#e9a04527', '#e9a04500']);
      path(`M${mx} ${height * 0.07}V${lamp - 13}m-12 6 12-7 12 7-3 17h-18Z`, '#594437', 1.6);
      path(`M${mx - 8} ${lamp - 6}h16l-2 14h-12Z`, '#ffe4a4', 0, [lamp - 6, lamp + 8, ['#ffedb4', '#c46a2b']]);
      path(`M${mx} ${lamp - 7}v16m-11 2h22`, colors.brass, 1.5);
      drawIvy(canvas, width * 0.19, height * 0.115, Math.min(width, height) * 0.17, -1);
      drawIvy(canvas, width * 0.79, height * 0.105, Math.min(width, height) * 0.22, 1);
    }
    oval(width / 2, height * 0.53, width * 0.60, height * 0.68, ['#030b0a00', '#030b0a00', '#030b0aad']);
    if (layout.columns === 4) drawTierSupports(canvas, layout.benches);
    for (const bench of layout.benches) {
      const { x, right, lip, floor, depth, apron: slab, size: s } = bench;
      const w = right - x;
      const rear = lip - s * 0.51;
      const taper = s * 0.20;
      const brass = ['#3d2b21', '#b68950', '#705033', '#251c19'];
      oval((x + right) / 2, floor - s * 0.04, w * 0.59, s * 0.24, ['#000000b8', '#00000060', '#00000000']);
      for (const leg of layout.columns === 4 ? [] : [x + w * 0.15, right - w * 0.15]) {
        const foot = s * 0.10;
        path(`M${leg - foot} ${lip}H${leg + foot}L${leg + foot * 0.58} ${floor - 3}H${leg - foot * 0.58}Z`,
          '#ffffff', 0, [lip, floor, brass]);
        path(`M${leg - foot * 0.38} ${lip + slab}L${leg - foot * 0.25} ${floor - 3}`, '#d2a66874', 0.9);
        path(`M${leg - foot} ${floor - 4}H${leg + foot}V${floor}H${leg - foot}Z`, '#574835');
      }
      if (layout.close) drawShelf(canvas, x + w * 0.12, right - w * 0.12, lip, floor);
      path(`M${x} ${lip}L${x + taper} ${rear}H${right - taper}L${right} ${lip}Z`,
        '#ffffff', 0, [rear, lip, depth ? ['#394741', '#606b60'] : ['#484f43', '#7b7661']]);
      path(`M${x} ${lip}H${right}V${lip + slab}H${x}Z`, '#ffffff', 0, [lip, lip + slab, ['#3a4039', '#1c2322']]);
      path(`M${x} ${lip}H${right}`, depth ? '#98794c' : colors.brass, Math.max(1, s * 0.022));
      path(`M${x + 1} ${lip + slab * 0.64}H${right - 1}`, '#8b704a88', 0.75);
      path(`M${x + w * 0.28} ${lip + slab * 0.32}h${w * 0.09}m${w * 0.21} 0h${w * 0.11}`, '#dfc08a58', 0.55);
      for (const cell of bench.cells) {
        const tray = layout.trays[cell]!;
        oval(tray.x + s / 2, tray.y + s * 0.84, s * 0.54, s * 0.14, ['#000000', '#000000ad', '#00000000']);
        const stretch = layout.columns === 4 ? 1.13 : 1;
        const trayTop = tray.y - s * (stretch - 1) * 0.69;
        drawAt('bed_frame', tray.x, trayTop, s, s * stretch);
        if (layout.active[cell]) drawAt('soil_bed', tray.x, trayTop, s, s * stretch);
        else drawClosedBed(canvas, tray.x, trayTop, s, s * stretch);
        if (depth) oval(tray.x + s / 2, tray.y + s * 0.54, s * 0.52, s * 0.36,
          [depth > 1 ? '#102c4160' : '#102c413e', '#102c4130', '#102c4100']);
      }
    }
    // Roof-Breaker: warm brass light bursts upward out of every bed a giant is still cracking.
    for (const { art: { burst }, mended } of damage) {
      if (mended) continue;
      const alpha = (value: number) => Math.round(value * burst.strength * 255).toString(16).padStart(2, '0');
      path(burst.path, '#ffffff', 0, [burst.top, burst.bottom, ['#ffe6a000', '#f6c66a' + alpha(0.22), '#e9a045' + alpha(0.42)]]);
    }
    const line = (data: string, mended: boolean, scale: number) => {
      if (mended) {
        path(data, '#ffd98a66', scale * 3.4, undefined, scale * 1.4);
        path(data, '#e2ab48', scale * 1.5);
        path(data, '#fff0bd', scale * 0.5);
      } else {
        path(data, '#070908', scale * 1.8);
        path(data, '#e8dcc070', scale * 0.45);
      }
    };
    for (const { art, mended, scale } of damage) {
      line(art.tray, mended, scale);
      if (art.bench) {
        const { x, y, width, height } = art.bench.bounds;
        canvas.save();
        canvas.clipRect(Skia.XYWHRect(x, y, width, height), ClipOp.Intersect, true);
        if (!mended) path(art.bench.gap, '#050706');
        line(art.bench.cracks, mended, scale * 1.25);
        canvas.restore();
      }
    }
  });
  const { left, sx, sy } = archTransform(width, height, layout.archScale);
  drawAt('conservatory_arch', left, 0, sx * archViewBox.height, sy * archViewBox.height);
  if (layout.wing) drawWingTrim(canvas, width, height, layout.archScale, layout.wing);
}
