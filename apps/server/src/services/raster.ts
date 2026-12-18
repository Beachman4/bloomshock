import { geneTone, halfMoonPaleSide, type GenePattern, type GeneVariant } from '@bloomshock/engine';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { botanicalSprites, cardFonts } from './raster-assets.js';

const genePaletteCache = new Map<string, Uint8Array>();

export type Color = readonly [number, number, number];
type Glyph = readonly [offset: number, width: number, height: number, left: number, top: number, advance: number];
type FontName = keyof typeof cardFonts;
const fontPixels = new Map<FontName, Buffer>();
const spritePixels = new Map<string, Buffer>();

export class Raster {
  readonly pixels: Buffer;

  constructor(readonly width: number, readonly height: number) {
    this.pixels = Buffer.alloc(width * height * 3);
  }

  blend(x: number, y: number, red: number, green: number, blue: number, opacity = 255) {
    if (opacity <= 0 || x < 0 || x >= this.width || y < 0 || y >= this.height) return;
    const i = (y * this.width + x) * 3;
    const keep = 1 - opacity / 255;
    this.pixels[i] = red + (this.pixels[i]! - red) * keep;
    this.pixels[i + 1] = green + (this.pixels[i + 1]! - green) * keep;
    this.pixels[i + 2] = blue + (this.pixels[i + 2]! - blue) * keep;
  }

  rect(x: number, y: number, width: number, height: number, color: Color) {
    for (let row = y; row < y + height; row++) for (let col = x; col < x + width; col++) this.blend(col, row, ...color);
  }

  text(font: FontName, text: string, x: number, baseline: number, color: Color, spacing = 0) {
    const { glyphs, pixels } = cardFonts[font];
    const mask = fontPixels.get(font) ?? inflateSync(Buffer.from(pixels, 'base64'));
    fontPixels.set(font, mask);
    const metrics: Readonly<Partial<Record<string, Glyph>>> = glyphs;
    for (const character of text) {
      const glyph = metrics[character];
      if (!glyph) continue;
      const [offset, width, height, left, top, advance] = glyph;
      for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
        this.blend(x + left + col, baseline + top + row, ...color, mask[offset + row * width + col]);
      }
      x += advance + spacing;
    }
  }

  sprite(name: string, left: number, top: number, size: number, options: {
    opacity?: number; disperse?: number; tint?: Color; gene?: GeneVariant; genePattern?: GenePattern;
  } = {}) {
    const sprite = botanicalSprites[name];
    if (!sprite) return;
    const [width, height, source] = sprite;
    const decoded = spritePixels.get(name) ?? inflateSync(Buffer.from(source, 'base64'));
    spritePixels.set(name, decoded);
    const opacity = options.opacity ?? 1;
    const disperse = options.disperse ?? 0;
    const tint = options.tint;
    const gene = options.gene;
    const genePalettes = gene && !name.startsWith('reaction:') ? [true, false].map(pale => {
      const key = name + ':' + gene + ':' + pale;
      let palette = genePaletteCache.get(key);
      if (!palette) {
        palette = new Uint8Array(1024);
        for (let index = 0; index < 256; index++) {
          const [r, g, b] = geneTone(gene, [decoded[index * 4]!, decoded[index * 4 + 1]!, decoded[index * 4 + 2]!], pale);
          palette.set([r, g, b, decoded[index * 4 + 3]!], index * 4);
        }
        genePaletteCache.set(key, palette);
      }
      return palette;
    }) : undefined;
    const wedges = 13;
    const segments = Array.from({ length: wedges }, (_, index) => {
      const angle = (index + 0.5) * Math.PI * 2 / wedges;
      const distance = disperse * (1 + index % 4 / 3);
      return [Math.round(Math.cos(angle) * distance), Math.round(Math.sin(angle) * distance + disperse / 4)] as const;
    });
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const offset = 4 * decoded[1024 + Math.floor(y * height / size) * width + Math.floor(x * width / size)]!;
      const alpha = decoded[offset + 3]! * opacity;
      if (!alpha) continue;
      const wedge = disperse ? Math.floor(Math.atan2(y - size * 0.48, x - size * 0.5) * wedges / (2 * Math.PI)) : 0;
      const [dx, dy] = disperse ? segments[(wedge + wedges) % wedges]! : [0, 0];
      let red = decoded[offset]!, green = decoded[offset + 1]!, blue = decoded[offset + 2]!;
      if (genePalettes) {
        // Same pigment math as the mobile recipe transform and the web filter: foliage only, beneath overlays.
        const pale = options.gene === 'ghost' || halfMoonPaleSide(options.genePattern ?? 0, x / size, y / size);
        const toned = genePalettes[pale ? 0 : 1]!;
        red = toned[offset]!; green = toned[offset + 1]!; blue = toned[offset + 2]!;
      }
      this.blend(left + x + dx, top + y + dy, tint ? 0.7 * red + 0.3 * tint[0] : red,
        tint ? 0.7 * green + 0.3 * tint[1] : green, tint ? 0.7 * blue + 0.3 * tint[2] : blue, alpha);
    }
  }

  png() {
    function chunk(type: string, data: Buffer) {
      const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
      const result = Buffer.allocUnsafe(body.length + 8);
      result.writeUInt32BE(data.length);
      body.copy(result, 4);
      result.writeUInt32BE(crc32(body), result.length - 4);
      return result;
    }
    const header = Buffer.alloc(13);
    header.writeUInt32BE(this.width);
    header.writeUInt32BE(this.height, 4);
    header[8] = 8;
    header[9] = 2;
    const rowSize = this.width * 3;
    const scanlines = Buffer.allocUnsafe((rowSize + 1) * this.height);
    for (let y = 0; y < this.height; y++) {
      const offset = y * (rowSize + 1);
      scanlines[offset] = 1;
      for (let x = 0; x < rowSize; x++) {
        scanlines[offset + x + 1] = this.pixels[y * rowSize + x]! - (x >= 3 ? this.pixels[y * rowSize + x - 3]! : 0);
      }
    }
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
      chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
  }
}
