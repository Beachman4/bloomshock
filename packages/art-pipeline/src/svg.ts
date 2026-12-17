import { bakePath, identity, multiplyTransform, parseNumbers, parsePath, parseTransform, pathBounds, transformPoint } from './path.js';
import type { PathCommand, Transform } from './path.js';
import { reactionIds } from './overlays.js';
import type { AnchorMetadata, ArtCategory, Bounds, DrawOp, GradientStop, OverlayAnchor, PaintSource, Point, Rarity, ReactionId } from './types.js';

export const artCategories = ['architecture', 'pieces', 'flora', 'overlays', 'pets', 'raid'] as const;
const rarities = ['common', 'rare', 'epic', 'mythic', 'prismatic'] as const;
const overlayAnchors = ['crown', 'stem', 'core'] as const;
const layerIds = ['layer-0-base', 'layer-1-veins', 'layer-2-specular'] as const;
const xmlSpace = /^[\t\n\r ]*$/;
const idPattern = /^[A-Za-z_][\w.-]*$/;

interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: readonly XmlElement[];
  readonly text: string;
  readonly line: number;
}

class XmlParser {
  private index = 0;
  private readonly names = /[A-Za-z_][\w:.-]*/y;
  private readonly whitespace = /[\t\n\r ]*/y;
  private readonly source: string;

  constructor(private readonly file: string, source: string) {
    this.source = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  }

  parse(): XmlElement {
    const invalid = /[^\t\n\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.exec(this.source);
    if (invalid) {
      this.index = invalid.index;
      this.fail('svg', 'Invalid XML character');
    }
    if (this.starts('<?xml') && /[\t\n ]/.test(this.source[5] ?? '')) {
      const declaration = this.until('?>', 'xml');
      if (!/^<\?xml\s+version\s*=\s*(["'])1\.0\1(?:\s+encoding\s*=\s*(["'])UTF-8\2)?(?:\s+standalone\s*=\s*(["'])(?:yes|no)\3)?\s*$/i.test(declaration)) {
        this.fail('xml', 'Expected an XML 1.0 declaration with optional UTF-8 encoding');
      }
    }
    this.misc();
    const root = this.element('svg');
    this.misc();
    if (this.index !== this.source.length) this.fail(root.name, 'Unexpected content after the root element');
    return root;
  }

  private element(parent: string): XmlElement {
    const line = this.line();
    if (!this.take('<')) this.fail(parent, 'Expected an element');
    const name = this.token(this.names) ?? this.fail(parent, 'Invalid XML element');
    const attributes = new Map<string, string>();
    const children: XmlElement[] = [];
    let text = '';
    while (true) {
      const spaced = this.space();
      if (this.take('/>')) return { name, attributes, children, text, line };
      if (this.take('>')) break;
      if (!spaced) this.fail(name, 'Expected whitespace before an attribute');
      const attribute = this.token(this.names) ?? this.fail(name, 'Invalid XML attribute');
      if (attributes.has(attribute)) this.fail(name, `Duplicate ${attribute} attribute`);
      this.space();
      if (!this.take('=')) this.fail(name, `Expected = after ${attribute}`);
      this.space();
      const quote = this.source[this.index];
      if (quote !== '"' && quote !== "'") this.fail(name, `Expected quotes around ${attribute}`);
      this.index++;
      const value = this.until(quote, name);
      if (value.includes('<')) this.fail(name, `Unescaped < in ${attribute}`);
      attributes.set(attribute, this.decode(value.replace(/[\t\n]/g, ' '), name));
    }
    while (this.index < this.source.length) {
      if (this.take('</')) {
        if (this.token(this.names) !== name) this.fail(name, `Expected closing </${name}>`);
        this.space();
        if (!this.take('>')) this.fail(name, 'Expected > after closing tag');
        return { name, attributes, children, text, line };
      }
      if (this.comment()) continue;
      if (this.take('<![CDATA[')) {
        text += this.until(']]>', name);
      } else if (this.starts('<')) {
        children.push(this.element(name));
      } else {
        const next = this.source.indexOf('<', this.index);
        const end = next === -1 ? this.source.length : next;
        const value = this.source.slice(this.index, end);
        if (value.includes(']]>')) this.fail(name, 'Unexpected CDATA terminator');
        text += this.decode(value, name);
        this.index = end;
      }
    }
    this.fail(name, `Missing closing </${name}>`);
  }

  private decode(value: string, name: string): string {
    return value.replace(/&(?:#[0-9]+|#x[\da-fA-F]+|[\w]+);|&/g, (entity) => {
      switch (entity) {
        case '&amp;': return '&';
        case '&lt;': return '<';
        case '&gt;': return '>';
        case '&apos;': return "'";
        case '&quot;': return '"';
      }
      const point = entity.startsWith('&#x')
        ? Number.parseInt(entity.slice(3, -1), 16)
        : entity.startsWith('&#') ? Number(entity.slice(2, -1)) : NaN;
      if (point === 9 || point === 10 || point === 13 || (point >= 32 && point <= 0xd7ff)
        || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff)) {
        return String.fromCodePoint(point);
      }
      this.fail(name, `Invalid XML entity ${entity}`);
    });
  }

  private comment(): boolean {
    if (!this.take('<!--')) return false;
    const value = this.until('-->', 'comment');
    if (value.includes('--') || value.endsWith('-')) this.fail('comment', 'Invalid XML comment');
    return true;
  }

  private misc(): void {
    this.space();
    while (this.comment()) this.space();
  }

  private starts(value: string): boolean {
    return this.source.startsWith(value, this.index);
  }

  private take(value: string): boolean {
    if (!this.starts(value)) return false;
    this.index += value.length;
    return true;
  }

  private until(delimiter: string, name: string): string {
    const end = this.source.indexOf(delimiter, this.index);
    if (end === -1) this.fail(name, `Expected ${delimiter}`);
    const value = this.source.slice(this.index, end);
    this.index = end + delimiter.length;
    return value;
  }

  private token(token: RegExp): string | undefined {
    token.lastIndex = this.index;
    const match = token.exec(this.source);
    if (match) this.index = token.lastIndex;
    return match?.[0];
  }

  private space(): boolean {
    return Boolean(this.token(this.whitespace));
  }

  private line(): number {
    return this.source.slice(0, this.index).split('\n').length;
  }

  private fail(name: string, message: string): never {
    throw new Error(`${this.file}:${this.line()} <${name}>: ${message}`);
  }
}

type Stroke = NonNullable<DrawOp['stroke']>;
type Paint = PaintSource | { readonly kind: 'reference'; readonly id: string };
type Style = {
  readonly fill: Paint | undefined;
  readonly fillRule: NonNullable<DrawOp['fillRule']>;
  readonly fillOpacity: number;
  readonly stroke: Paint | undefined;
  readonly strokeOpacity: number;
  readonly strokeStyle: Stroke;
  readonly opacity: number;
  readonly blend: DrawOp['blend'];
};

const presentation = [
  'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-opacity', 'opacity', 'data-blend',
];
const defaultStyle: Style = {
  fill: { kind: 'solid', color: 0xff000000 }, fillRule: 'nonzero', fillOpacity: 1,
  stroke: undefined, strokeOpacity: 1, strokeStyle: { width: 1, cap: 'butt', join: 'miter', miter: 4 },
  opacity: 1, blend: 'normal',
};

export interface SvgAssetSource {
  readonly file: string;
  readonly source: string;
  readonly category: ArtCategory;
  readonly id: string;
}

export interface SvgPath {
  readonly commands: readonly PathCommand[];
  readonly bounds: Bounds;
  readonly ops: readonly Omit<DrawOp, 'path'>[];
}

export interface SvgLayer {
  readonly id: string;
  readonly layer: 0 | 1 | 2;
  readonly anchor?: OverlayAnchor;
  readonly paths: readonly SvgPath[];
}

interface Subject {
  readonly rarity?: Rarity;
  readonly footprint?: 1 | 2;
  readonly anchors: AnchorMetadata;
}

export interface SvgAsset {
  readonly width: number;
  readonly height: number;
  readonly subject?: Subject;
  readonly layers: readonly SvgLayer[];
}

export function isArtCategory(category: string): category is ArtCategory {
  return artCategories.some((value) => value === category);
}

export function isAssetId(id: string): boolean {
  return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(id);
}

function isReactionId(id: string): id is ReactionId {
  return reactionIds.some((value) => value === id);
}

export function parseSvgAsset(asset: SvgAssetSource): SvgAsset {
  return new SvgValidator(asset).parse();
}

class SvgValidator {
  private readonly gradients = new Map<string, PaintSource>();
  private readonly ids = new Set<string>();

  constructor(private readonly asset: SvgAssetSource) {}

  parse(): SvgAsset {
    const { file, source, category, id } = this.asset;
    const root = new XmlParser(file, source).parse();
    if (root.name !== 'svg') this.fail(root, 'Root element must be svg');
    if (!isArtCategory(category)) this.fail(root, `Unknown asset category ${category}`);
    if (!isAssetId(id)) this.fail(root, `Asset id must be snake_case: ${id}`);
    if (category === 'overlays' && !isReactionId(id)) this.fail(root, `Unknown overlay id ${id}`);
    this.attributes(root, ['xmlns', 'viewBox']);
    const xmlns = root.attributes.get('xmlns');
    if (xmlns !== undefined && xmlns !== 'http://www.w3.org/2000/svg') this.fail(root, 'Invalid SVG namespace');
    const values = this.numbers(root, this.required(root, 'viewBox'));
    const [left, top, width, height] = values;
    if (values.length !== 4 || left !== 0 || top !== 0 || width === undefined || height === undefined || width <= 0 || height <= 0) {
      this.fail(root, 'Expected viewBox with origin 0 0 and positive width and height');
    }
    const standardSize = width === 1000 && height === 1000;
    if (category !== 'architecture' && !standardSize) this.fail(root, 'Expected viewBox="0 0 1000 1000"');
    this.noText(root);

    const groups: XmlElement[] = [];
    let subject: Subject | undefined;
    let hasTitle = false;
    for (const child of root.children) {
      switch (child.name) {
        case 'title':
          if (hasTitle) this.fail(child, 'Expected at most one title');
          hasTitle = true;
          this.attributes(child, []);
          this.noChildren(child);
          break;
        case 'metadata':
          if (category === 'overlays') this.fail(child, 'Overlays cannot have subject metadata');
          if (subject) this.fail(child, 'Expected at most one metadata element');
          subject = this.subject(child);
          break;
        case 'defs':
          this.defs(child);
          break;
        case 'g':
          groups.push(child);
          break;
        default:
          this.fail(child, 'Unsupported child of svg');
      }
    }
    if (!subject && (category === 'flora' || category === 'pieces' || category === 'pets')) {
      this.fail(root, `Subject metadata is required for ${category}`);
    }

    const layers = category === 'overlays'
      ? this.overlayLayers(root, groups)
      : this.subjectLayers(root, groups, standardSize);
    return { width, height, layers, ...(subject ? { subject } : {}) };
  }

  private subjectLayers(root: XmlElement, groups: readonly XmlElement[], gutter: boolean): SvgLayer[] {
    if (groups.length !== layerIds.length) this.fail(root, 'Expected three direct layer groups');
    return ([0, 1, 2] as const).map((layer) => {
      const group = groups[layer]!;
      const id = this.required(group, 'id');
      if (id !== layerIds[layer]) this.fail(group, `Expected layer id ${layerIds[layer]}`);
      return { id, layer, paths: this.layerPaths(group, gutter ? [10, 990] : undefined) };
    });
  }

  private overlayLayers(root: XmlElement, groups: readonly XmlElement[]): SvgLayer[] {
    if (groups.length < 1 || groups.length > 3) this.fail(root, 'Expected one to three overlay anchor groups');
    const seen = new Set<OverlayAnchor>();
    return groups.map((group) => {
      const anchor = this.choice(group, 'data-anchor', this.required(group, 'data-anchor'), overlayAnchors);
      const id = this.required(group, 'id');
      if (id !== `anchor-${anchor}`) this.fail(group, `Expected id anchor-${anchor}`);
      if (seen.has(anchor)) this.fail(group, `Duplicate overlay anchor ${anchor}`);
      seen.add(anchor);
      return { id, layer: 2, anchor, paths: this.layerPaths(group, anchor === 'core' ? [-300, 1300] : [0, 1000], true) };
    });
  }

  private layerPaths(group: XmlElement, limits?: readonly [number, number], overlay = false): SvgPath[] {
    const paths: SvgPath[] = [];
    this.group(group, defaultStyle, identity, paths, limits, overlay);
    if (paths.length === 0) this.fail(group, 'Expected at least one path');
    return paths;
  }

  private group(
    group: XmlElement, inherited: Style, parent: Transform, paths: SvgPath[],
    limits: readonly [number, number] | undefined, overlay = false,
  ): void {
    this.attributes(group, ['id', 'transform', ...presentation, ...(overlay ? ['data-anchor'] : [])]);
    this.noText(group);
    this.registerId(group);
    const style = this.style(group, inherited);
    const matrix = this.matrix(group, parent);
    for (const child of group.children) {
      if (child.name === 'g') this.group(child, style, matrix, paths, limits);
      else if (child.name === 'path') paths.push(this.path(child, style, matrix, limits));
      else this.fail(child, 'Only g and path can appear in a group');
    }
  }

  private path(element: XmlElement, inherited: Style, parent: Transform, limits?: readonly [number, number]): SvgPath {
    this.attributes(element, ['id', 'd', 'transform', ...presentation]);
    this.noText(element);
    this.noChildren(element);
    this.registerId(element);
    const style = this.style(element, inherited);
    const matrix = this.matrix(element, parent);
    const d = element.attributes.get('d');
    if (d === undefined) this.fail(element, 'Missing d attribute');
    const commands = this.context(element, () => bakePath(parsePath(d), matrix));
    if (!commands.every((command) => command.every(Number.isFinite))) this.fail(element, 'Non-finite path geometry');
    const ops: Omit<DrawOp, 'path'>[] = [];
    const { blend } = style;
    const scale = Math.hypot(matrix[0], matrix[1]);
    const width = style.strokeStyle.width * scale;
    if (!Number.isFinite(width)) this.fail(element, 'Transformed stroke width is not finite');
    if (style.fill) {
      ops.push({
        style: 'fill', paint: this.paint(element, style.fill, matrix, scale),
        opacity: style.opacity * style.fillOpacity, blend, fillRule: style.fillRule,
      });
    }
    if (style.stroke && width > 0) {
      ops.push({
        style: 'stroke', paint: this.paint(element, style.stroke, matrix, scale),
        opacity: style.opacity * style.strokeOpacity, blend, stroke: { ...style.strokeStyle, width },
      });
    }
    const halfStroke = ops.some((op) => op.style === 'stroke') ? width / 2 : 0;
    if (limits && ops.some((op) => op.opacity > 0) && commands.some(([verb]) => verb === 1 || verb === 2 || verb === 4)) {
      const [x, y, w, h] = pathBounds(commands);
      const stroke = ops.some((op) => op.style === 'stroke' && op.opacity > 0) ? halfStroke : 0;
      if (!inside([x - stroke, y - stroke, w + 2 * stroke, h + 2 * stroke], ...limits, 1e-9)) {
        this.fail(element, `Drawn geometry including stroke half-width must stay within ${limits[0]}..${limits[1]}`);
      }
    }
    const [x, y, w, h] = pathBounds(commands, true);
    const bounds: Bounds = [x - halfStroke, y - halfStroke, w + 2 * halfStroke, h + 2 * halfStroke];
    if (!bounds.every(Number.isFinite)) this.fail(element, 'Non-finite path bounds');
    return { commands, bounds, ops };
  }

  private paint(element: XmlElement, value: Paint, matrix: Transform, scale: number): PaintSource {
    if (value.kind !== 'reference') return value;
    const gradient = this.gradients.get(value.id);
    if (!gradient) this.fail(element, `Unknown paint reference #${value.id}`);
    if (gradient.kind === 'linear') {
      const from = transformPoint(matrix, gradient.from);
      const to = transformPoint(matrix, gradient.to);
      if (![...from, ...to].every(Number.isFinite)) this.fail(element, 'Non-finite linear gradient geometry');
      return { ...gradient, from, to };
    }
    if (gradient.kind === 'radial') {
      const center = transformPoint(matrix, gradient.center);
      const radius = gradient.radius * scale;
      if (![...center, radius].every(Number.isFinite)) this.fail(element, 'Non-finite radial gradient geometry');
      return { ...gradient, center, radius };
    }
    return gradient;
  }

  private style(element: XmlElement, inherited: Style): Style {
    const get = (name: string) => element.attributes.get(name)?.trim();
    const fill = get('fill');
    const stroke = get('stroke');
    const fillRule = get('fill-rule');
    const cap = get('stroke-linecap');
    const join = get('stroke-linejoin');
    const blend = get('data-blend');
    return {
      fill: fill === undefined ? inherited.fill : this.paintValue(element, fill),
      fillRule: fillRule === undefined ? inherited.fillRule : this.choice(element, 'fill-rule', fillRule, ['nonzero', 'evenodd']),
      fillOpacity: this.alpha(element, 'fill-opacity', inherited.fillOpacity),
      stroke: stroke === undefined ? inherited.stroke : this.paintValue(element, stroke),
      strokeOpacity: this.alpha(element, 'stroke-opacity', inherited.strokeOpacity),
      strokeStyle: {
        width: this.number(element, 'stroke-width', 0, inherited.strokeStyle.width),
        cap: cap === undefined ? inherited.strokeStyle.cap : this.choice(element, 'stroke-linecap', cap, ['butt', 'round', 'square']),
        join: join === undefined ? inherited.strokeStyle.join : this.choice(element, 'stroke-linejoin', join, ['miter', 'round', 'bevel']),
        miter: this.number(element, 'stroke-miterlimit', 1, inherited.strokeStyle.miter),
      },
      opacity: inherited.opacity * this.alpha(element, 'opacity', 1),
      blend: blend === undefined ? inherited.blend : this.choice(element, 'data-blend', blend, ['normal', 'screen', 'plus']),
    };
  }

  private paintValue(element: XmlElement, value: string): Paint | undefined {
    if (value === 'none') return undefined;
    const reference = /^url\(#([A-Za-z_][\w.-]*)\)$/.exec(value);
    if (reference?.[1]) {
      if (!this.gradients.has(reference[1])) this.fail(element, `Unknown paint reference #${reference[1]}`);
      return { kind: 'reference', id: reference[1] };
    }
    return { kind: 'solid', color: this.color(element, value, 1) };
  }

  private matrix(element: XmlElement, parent: Transform): Transform {
    const value = element.attributes.get('transform');
    if (value === undefined) return parent;
    const transform = this.context(element, () => multiplyTransform(parent, parseTransform(value)));
    const scale = Math.hypot(transform[0], transform[1]);
    if (!transform.every(Number.isFinite) || !Number.isFinite(scale) || scale === 0) {
      this.fail(element, 'Transform must be a finite nonzero similarity');
    }
    return transform;
  }

  private defs(element: XmlElement): void {
    this.attributes(element, []);
    this.noText(element);
    for (const child of element.children) {
      if (child.name !== 'linearGradient' && child.name !== 'radialGradient') this.fail(child, 'Only gradients can appear in defs');
      const linear = child.name === 'linearGradient';
      this.attributes(child, ['id', 'gradientUnits', ...(linear ? ['x1', 'y1', 'x2', 'y2'] : ['cx', 'cy', 'r'])]);
      this.noText(child);
      const id = this.required(child, 'id');
      this.registerId(child);
      if (this.required(child, 'gradientUnits') !== 'userSpaceOnUse') {
        this.fail(child, 'Expected gradientUnits="userSpaceOnUse"');
      }
      const stops: GradientStop[] = [];
      for (const stop of child.children) {
        if (stop.name !== 'stop') this.fail(stop, 'Only stop can appear inside a gradient');
        this.attributes(stop, ['offset', 'stop-color', 'stop-opacity']);
        this.noText(stop);
        this.noChildren(stop);
        const offset = this.fraction(stop, 'offset', this.required(stop, 'offset'));
        const color = this.color(stop, stop.attributes.get('stop-color')?.trim() ?? '#000', this.alpha(stop, 'stop-opacity', 1));
        stops.push({ offset: Math.max(stops.at(-1)?.offset ?? 0, offset), color });
      }
      if (stops.length < 2) {
        const color = stops[0]?.color ?? 0;
        stops.splice(0, stops.length, { offset: 0, color }, { offset: 1, color });
      }
      const coord = (name: string) => this.number(child, name);
      const gradient: PaintSource = linear
        ? { kind: 'linear', from: [coord('x1'), coord('y1')], to: [coord('x2'), coord('y2')], stops }
        : { kind: 'radial', center: [coord('cx'), coord('cy')], radius: this.number(child, 'r', 0), stops };
      this.gradients.set(id, gradient);
    }
  }

  private subject(element: XmlElement): Subject {
    this.attributes(element, []);
    this.noChildren(element);
    const decoded: unknown = this.context(element, () => JSON.parse(element.text));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) this.fail(element, 'Metadata must be a JSON object');
    const properties: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(decoded));
    for (const key of Object.keys(properties)) {
      if (!['crown_anchor', 'stem_anchor', 'core_bounds', 'rarity', 'footprint'].includes(key)) {
        this.fail(element, `Unsupported metadata field ${key}`);
      }
    }
    const { crown_anchor: crown, stem_anchor: stem, core_bounds: core, rarity, footprint } = properties;
    const [cx, cy] = this.unitTuple(element, 'crown_anchor', crown, 2);
    const [sx, sy] = this.unitTuple(element, 'stem_anchor', stem, 2);
    const [x, y, width, height] = this.unitTuple(element, 'core_bounds', core, 4);
    const size = Math.max(width, height);
    if (width <= 0 || height <= 0 || size < 0.34 || size > 0.46) {
      this.fail(element, 'core_bounds must have positive dimensions and a maximum side of 0.34..0.46');
    }
    for (const [label, ax, ay] of [['crown_anchor', cx, cy], ['stem_anchor', sx, sy]] as const) {
      if (!inside([ax - size / 2, ay - size / 2, size, size], 0.01, 0.99, 1e-12)) {
        this.fail(element, `${label} box must stay inside 0.01..0.99`);
      }
    }
    if (!inside([x - 0.3 * width, y - 0.3 * height, 1.6 * width, 1.6 * height], 0.01, 0.99, 1e-12)) {
      this.fail(element, 'core_bounds with 30% expansion must stay inside 0.01..0.99');
    }
    if (this.asset.category === 'flora' || rarity !== undefined) {
      if (typeof rarity !== 'string' || !rarities.some((value) => value === rarity)) this.fail(element, 'Invalid or missing rarity');
    }
    if (footprint !== undefined && (this.asset.category !== 'flora' || footprint !== 2)) {
      this.fail(element, 'Only flora may declare footprint 2');
    }
    return {
      anchors: { crown_anchor: [cx, cy], stem_anchor: [sx, sy], core_bounds: [x, y, width, height] },
      ...(typeof rarity === 'string' ? { rarity: rarity as Rarity } : {}),
      ...(this.asset.category === 'flora' ? { footprint: footprint === 2 ? 2 : 1 } : {}),
    };
  }

  private unitTuple(element: XmlElement, name: string, value: unknown, length: 2): Point;
  private unitTuple(element: XmlElement, name: string, value: unknown, length: 4): Bounds;
  private unitTuple(element: XmlElement, name: string, value: unknown, length: 2 | 4): Point | Bounds {
    if (!Array.isArray(value) || value.length !== length || !value.every((n: unknown) => typeof n === 'number' && n >= 0 && n <= 1)) {
      this.fail(element, `${name} must contain ${length} unit-space numbers`);
    }
    return value as unknown as Point | Bounds;
  }

  private color(element: XmlElement, value: string, alpha: number): number {
    if (!/^#(?:[\da-fA-F]{3}|[\da-fA-F]{6})$/.test(value)) this.fail(element, `Unsupported colour ${value}`);
    let hex = value.slice(1);
    if (hex.length === 3) hex = [...hex].map((digit) => digit + digit).join('');
    return ((Math.round(alpha * 255) << 24) | Number.parseInt(hex, 16)) >>> 0;
  }

  private alpha(element: XmlElement, name: string, fallback: number): number {
    const value = element.attributes.get(name)?.trim();
    return value === undefined ? fallback : this.fraction(element, name, value);
  }

  private fraction(element: XmlElement, name: string, value: string): number {
    const percent = value.endsWith('%');
    const numbers = this.numbers(element, percent ? value.slice(0, -1) : value);
    const number = (numbers[0] ?? NaN) / (percent ? 100 : 1);
    if (numbers.length !== 1 || number < 0 || number > 1) this.fail(element, `${name} must be between 0 and 1`);
    return number;
  }

  private number(element: XmlElement, name: string, min = -Infinity, fallback?: number): number {
    const value = element.attributes.get(name);
    if (value === undefined && fallback !== undefined) return fallback;
    const numbers = this.numbers(element, this.required(element, name));
    const [number] = numbers;
    if (numbers.length !== 1 || number === undefined || number < min) this.fail(element, `Invalid number for ${name}`);
    return number;
  }

  private numbers(element: XmlElement, value: string): number[] {
    return this.context(element, () => parseNumbers(value));
  }

  private choice<T extends string>(element: XmlElement, name: string, value: string, options: readonly T[]): T {
    return options.find((option) => value === option) ?? this.fail(element, `${name} must be one of ${options.join(', ')}`);
  }

  private registerId(element: XmlElement): void {
    const id = element.attributes.get('id');
    if (id === undefined) return;
    if (!idPattern.test(id)) this.fail(element, `Invalid id ${id}`);
    if (this.ids.has(id)) this.fail(element, `Duplicate element id ${id}`);
    this.ids.add(id);
  }

  private attributes(element: XmlElement, allowed: readonly string[]): void {
    for (const name of element.attributes.keys()) {
      if (!allowed.includes(name)) this.fail(element, `Unsupported attribute ${name}`);
    }
  }

  private required(element: XmlElement, name: string): string {
    const value = element.attributes.get(name);
    if (!value?.trim()) this.fail(element, `Missing or empty ${name} attribute`);
    return value.trim();
  }

  private noText(element: XmlElement): void {
    if (!xmlSpace.test(element.text)) this.fail(element, 'Unexpected text');
  }

  private noChildren(element: XmlElement): void {
    const [child] = element.children;
    if (child) this.fail(child, `Unsupported child of ${element.name}`);
  }

  private context<T>(element: XmlElement, operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      this.fail(element, error instanceof Error ? error.message : String(error));
    }
  }

  private fail(element: XmlElement, message: string): never {
    const id = element.attributes.get('id');
    const name = id ? `${element.name} id="${id}"` : element.name;
    throw new Error(`${this.asset.file}:${element.line} <${name}>: ${message}`);
  }
}

function inside([x, y, width, height]: Bounds, min: number, max: number, tolerance: number): boolean {
  return x >= min - tolerance && y >= min - tolerance && x + width <= max + tolerance && y + height <= max + tolerance;
}
