import { GENE_ART, GENE_LABELS, geneTone, halfMoonClipPolygon, halfMoonPaleSide, paleTone, type GenePattern,
  type GeneVariant } from '@bloomshock/engine';

/**
 * Genes own one visual channel: foliage pigment. The web uses the engine's shared palette so
 * a Half-Moon or Ghost reads identically to the mobile atlas and the server MP4 renderer.
 */
export function applyGenePixels(ctx: CanvasRenderingContext2D, width: number, height: number, gene: GeneVariant, pattern: GenePattern = 0) {
  if (typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') return false;
  let image: ImageData;
  try { image = ctx.getImageData(0, 0, width, height); } catch { return false; }
  const data = image.data;
  const cache = new Map<number, readonly [number, number, number]>();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4;
    if (!data[offset + 3]) continue;
    const pale = gene === 'ghost' || halfMoonPaleSide(pattern, x / width, y / height);
    const key = (data[offset]! << 17) | (data[offset + 1]! << 9) | (data[offset + 2]! << 1) | Number(pale);
    let tone = cache.get(key);
    if (!tone) {
      tone = geneTone(gene, [data[offset]!, data[offset + 1]!, data[offset + 2]!], pale);
      cache.set(key, tone);
    }
    data[offset] = tone[0]; data[offset + 1] = tone[1]; data[offset + 2] = tone[2];
  }
  ctx.putImageData(image, 0, 0);
  return true;
}

const samples = Array.from({ length: 17 }, (_, index) => index / 16);
const channel = (light: number, index: 0 | 1 | 2) => samples.map(l => (paleTone(l, light)[index] / 255).toFixed(4)).join(' ');
const green = [(GENE_ART.halfMoonDeepGreen >>> 16) & 255, (GENE_ART.halfMoonDeepGreen >>> 8) & 255, GENE_ART.halfMoonDeepGreen & 255];

/** SVG filters reproducing `geneTone` for `<image>` elements (luminance table → pale ramp; affine deep tone). */
export function GeneSvgDefs({ id, gene, pattern = 0, x = 0, y = 0, size = 1 }: {
  id: string; gene: GeneVariant; pattern?: GenePattern | undefined; x?: number; y?: number; size?: number;
}) {
  const light = gene === 'ghost' ? GENE_ART.ghostLight : GENE_ART.halfMoonBone;
  const points = halfMoonClipPolygon(pattern).map(([px, py]) => `${x + px * size},${y + py * size}`).join(' ');
  return <defs>
    <filter id={id + '-pale'} colorInterpolationFilters="sRGB">
      <feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0 0 0 1 0" />
      <feComponentTransfer>
        <feFuncR type="table" tableValues={channel(light, 0)} />
        <feFuncG type="table" tableValues={channel(light, 1)} />
        <feFuncB type="table" tableValues={channel(light, 2)} />
      </feComponentTransfer>
    </filter>
    <filter id={id + '-deep'} colorInterpolationFilters="sRGB">
      <feColorMatrix type="matrix" values={[0, 1, 2].map(row => [0, 1, 2].map(col => row === col ? 0.572 : 0).join(' ') +
        ` 0 ${(0.308 * green[row]! / 255).toFixed(4)}`).join('  ') + '  0 0 0 1 0'} />
    </filter>
    {gene === 'half_moon' && <clipPath id={id + '-clip'}><polygon points={points} /></clipPath>}
  </defs>;
}

/** Renders a specimen `<image>` with its gene pigment: Ghost is one pale pass, Half-Moon a deep base with a clipped pale half. */
export function GeneSvgImage({ id, href, gene, pattern, x, y, size }: {
  id: string; href: string | undefined; gene?: GeneVariant | undefined; pattern?: GenePattern | undefined; x: number; y: number; size: number;
}) {
  if (!gene) return <image href={href} x={x} y={y} width={size} height={size} />;
  return <>
    <GeneSvgDefs id={id} gene={gene} pattern={pattern} x={x} y={y} size={size} />
    {gene === 'ghost'
      ? <image href={href} x={x} y={y} width={size} height={size} filter={`url(#${id}-pale)`} data-gene="ghost" />
      : <>
        <image href={href} x={x} y={y} width={size} height={size} filter={`url(#${id}-deep)`} data-gene="half_moon-deep" />
        <image href={href} x={x} y={y} width={size} height={size} filter={`url(#${id}-pale)`} clipPath={`url(#${id}-clip)`}
          data-gene="half_moon-pale" />
      </>}
  </>;
}

export function GeneBadge({ gene }: { gene?: GeneVariant | undefined }) {
  if (!gene) return null;
  const label = GENE_LABELS[gene];
  return <p className={'gene-badge gene-' + gene}>
    <strong>{label.badge}</strong>{gene === 'ghost' && <span> · {GENE_LABELS.ghost.fragility}</span>}
    <small> {label.latin}</small>
  </p>;
}
