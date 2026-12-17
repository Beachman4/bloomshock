import type { Bounds, Point } from './types.js';

export type PathCommand =
  | readonly [verb: 0 | 1, x: number, y: number]
  | readonly [verb: 2, x1: number, y1: number, x: number, y: number]
  | readonly [verb: 4, x1: number, y1: number, x2: number, y2: number, x: number, y: number]
  | readonly [verb: 5];

export type Transform = readonly [a: number, b: number, c: number, d: number, tx: number, ty: number];
export const identity: Transform = [1, 0, 0, 1, 0, 0];

class Scanner {
  index = 0;
  private readonly numberToken = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/y;
  private readonly nameToken = /[A-Za-z]+/y;

  constructor(readonly source: string) {}

  get char(): string {
    return this.source[this.index] ?? '';
  }

  space(): boolean {
    const start = this.index;
    while (/[\t\r\n ]/.test(this.char)) this.index++;
    return start !== this.index;
  }

  delimiter(comma: boolean): void {
    this.space();
    if (comma && this.char === ',') {
      this.index++;
      this.space();
    }
  }

  listSeparator(terminator = ''): boolean {
    const spaced = this.space();
    if (this.char === terminator) return false;
    if (this.take(',')) return true;
    if (!spaced) this.fail('Expected a comma or whitespace');
    return true;
  }

  read(token: RegExp): string | undefined {
    token.lastIndex = this.index;
    const match = token.exec(this.source);
    if (match) this.index = token.lastIndex;
    return match?.[0];
  }

  number(comma: boolean): number {
    this.delimiter(comma);
    const value = Number(this.read(this.numberToken));
    if (!Number.isFinite(value)) this.fail('Expected a finite number');
    return value;
  }

  flag(): boolean {
    this.delimiter(true);
    const flag = this.char;
    if (flag !== '0' && flag !== '1') this.fail('Expected arc flag 0 or 1');
    this.index++;
    return flag === '1';
  }

  name(): string | undefined {
    return this.read(this.nameToken);
  }

  take(char: string): boolean {
    if (this.char !== char) return false;
    this.index++;
    return true;
  }

  fail(message: string): never {
    throw new Error(`${message} at character ${this.index + 1}`);
  }
}

export function parseNumbers(source: string): number[] {
  const scanner = new Scanner(source);
  scanner.space();
  if (!scanner.char) return [];
  const values = [scanner.number(false)];
  while (scanner.listSeparator()) values.push(scanner.number(false));
  return values;
}

export function parsePath(source: string): PathCommand[] {
  const scanner = new Scanner(source);
  const path: PathCommand[] = [];
  let command = '';
  let current: Point = [0, 0];
  let start = current;
  let previous: PathCommand | undefined;

  while (true) {
    scanner.space();
    if (!scanner.char) break;
    const explicit = /[A-Za-z]/.test(scanner.char);
    if (explicit) {
      command = scanner.char;
      scanner.index++;
    }
    const upper = command.toUpperCase();
    if (path.length === 0 && upper !== 'M') scanner.fail('A path must start with a move');
    const relative = command !== upper;
    const x = relative ? current[0] : 0;
    const y = relative ? current[1] : 0;
    const point = (comma: boolean): Point => [scanner.number(comma) + x, scanner.number(true) + y];
    let next: PathCommand;
    switch (upper) {
      case 'M':
        current = start = point(!explicit);
        next = [0, ...current];
        command = relative ? 'l' : 'L';
        break;
      case 'L':
        current = point(!explicit);
        next = [1, ...current];
        break;
      case 'H':
        current = [scanner.number(!explicit) + x, current[1]];
        next = [1, ...current];
        break;
      case 'V':
        current = [current[0], scanner.number(!explicit) + y];
        next = [1, ...current];
        break;
      case 'C': {
        const first = point(!explicit);
        const second = point(true);
        current = point(true);
        next = [4, ...first, ...second, ...current];
        break;
      }
      case 'S': {
        const first = previous?.[0] === 4 ? reflect(current, previous[3], previous[4]) : current;
        const second = point(!explicit);
        current = point(true);
        next = [4, ...first, ...second, ...current];
        break;
      }
      case 'Q': {
        const control = point(!explicit);
        current = point(true);
        next = [2, ...control, ...current];
        break;
      }
      case 'T': {
        const control = previous?.[0] === 2 ? reflect(current, previous[1], previous[2]) : current;
        current = point(!explicit);
        next = [2, ...control, ...current];
        break;
      }
      case 'A': {
        const rx = Math.abs(scanner.number(!explicit));
        const ry = Math.abs(scanner.number(true));
        const angle = scanner.number(true);
        const large = scanner.flag();
        const sweep = scanner.flag();
        const end = point(true);
        path.push(...arcCommands(current, end, rx, ry, angle, large, sweep));
        current = end;
        previous = undefined;
        continue;
      }
      case 'Z':
        next = [5];
        current = start;
        command = '';
        break;
      default:
        return scanner.fail(command ? `Unsupported path command ${command}` : 'Expected a path command');
    }
    path.push(next);
    previous = next;
  }
  return path;
}

function reflect([x, y]: Point, controlX: number, controlY: number): Point {
  return [x + (x - controlX), y + (y - controlY)];
}

function arcCommands(
  from: Point, to: Point, rx: number, ry: number, degrees: number, large: boolean, sweep: boolean,
): PathCommand[] {
  if (from[0] === to[0] && from[1] === to[1]) return [];
  if (rx === 0 || ry === 0) return [[1, ...to]];

  const rotation = (degrees % 360) * Math.PI / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const dx = from[0] / 2 - to[0] / 2;
  const dy = from[1] / 2 - to[1] / 2;
  const x = (cos * dx + sin * dy) / rx;
  const y = (-sin * dx + cos * dy) / ry;
  const distance = Math.hypot(x, y);
  if (!Number.isFinite(distance) || distance === 0) throw new Error('Arc radii exceed representable precision');
  const radiusScale = Math.max(1, distance);
  rx *= radiusScale;
  ry *= radiusScale;

  // The center in the unrotated, unit ellipse. Use a unit perpendicular
  // to avoid squaring very small endpoint distances.
  const offset = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 - (distance / radiusScale) ** 2));
  const cx = offset * (y / distance);
  const cy = -offset * (x / distance);
  const ux = x / radiusScale - cx;
  const uy = y / radiusScale - cy;
  const start = Math.atan2(uy, ux);
  const smallAngle = 2 * Math.asin(distance / radiusScale);
  const delta = (sweep ? 1 : -1) * (large ? 2 * Math.PI - smallAngle : smallAngle);
  const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2)));
  const step = delta / count;
  const handle = 4 / 3 * Math.tan(step / 4);
  const tangent = (theta: number): Point => [
    -rx * cos * Math.sin(theta) - ry * sin * Math.cos(theta),
    -rx * sin * Math.sin(theta) + ry * cos * Math.cos(theta),
  ];
  const midX = from[0] / 2 + to[0] / 2;
  const midY = from[1] / 2 + to[1] / 2;

  const segments: PathCommand[] = [];
  let current = from;
  for (let index = 0; index < count; index++) {
    const a = start + index * step;
    const b = a + step;
    const ta = tangent(a);
    const tb = tangent(b);
    const localX = rx * (Math.cos(b) + cx);
    const localY = ry * (Math.sin(b) + cy);
    const end: Point = index === count - 1 ? to : [
      midX + cos * localX - sin * localY, midY + sin * localX + cos * localY,
    ];
    segments.push([
      4, current[0] + handle * ta[0], current[1] + handle * ta[1],
      end[0] - handle * tb[0], end[1] - handle * tb[1], ...end,
    ]);
    current = end;
  }
  return segments;
}

export function multiplyTransform([a, b, c, d, tx, ty]: Transform, [e, f, g, h, ux, uy]: Transform): Transform {
  return [a * e + c * f, b * e + d * f, a * g + c * h, b * g + d * h, a * ux + c * uy + tx, b * ux + d * uy + ty];
}

export function transformPoint([a, b, c, d, tx, ty]: Transform, [x, y]: Point): Point {
  return [a * x + c * y + tx, b * x + d * y + ty];
}

export function parseTransform(source: string): Transform {
  const scanner = new Scanner(source);
  let result = identity;
  scanner.space();
  while (scanner.char) {
    const name = scanner.name();
    scanner.space();
    if (!scanner.take('(')) scanner.fail('Expected a transform followed by (');
    const args = [scanner.number(false)];
    while (scanner.listSeparator(')')) args.push(scanner.number(false));
    scanner.index++;
    const [x = 0, y = 0, z = 0] = args;
    let transform: Transform;
    switch (name) {
      case 'translate':
        if (args.length > 2) scanner.fail('translate requires one or two arguments');
        transform = [1, 0, 0, 1, x, y];
        break;
      case 'scale': {
        const sy = args[1] ?? x;
        if (args.length > 2 || x === 0 || Math.abs(x) !== Math.abs(sy)) {
          scanner.fail('scale must be a nonzero similarity transform');
        }
        transform = [x, 0, 0, sy, 0, 0];
        break;
      }
      case 'rotate': {
        if (args.length !== 1 && args.length !== 3) scanner.fail('rotate requires one or three arguments');
        const angle = (x % 360) * Math.PI / 180;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        transform = [cos, sin, -sin, cos, y - cos * y + sin * z, z - sin * y - cos * z];
        break;
      }
      default:
        return scanner.fail(`Unsupported transform ${name ?? ''}`);
    }
    result = multiplyTransform(result, transform);
    if (scanner.listSeparator()) {
      scanner.space();
      if (!scanner.char) scanner.fail('Expected a transform after comma');
    }
  }
  if (!result.every(Number.isFinite)) scanner.fail('Transform is not finite');
  return result;
}

export function bakePath(path: readonly PathCommand[], matrix: Transform): PathCommand[] {
  return path.map((command) => {
    const [verb, x, y, x2, y2, x3, y3] = command;
    switch (verb) {
      case 0:
      case 1:
        return [verb, ...transformPoint(matrix, [x, y])];
      case 2:
        return [verb, ...transformPoint(matrix, [x, y]), ...transformPoint(matrix, [x2, y2])];
      case 4:
        return [verb, ...transformPoint(matrix, [x, y]), ...transformPoint(matrix, [x2, y2]), ...transformPoint(matrix, [x3, y3])];
      case 5:
        return command;
    }
  });
}

function extrema(values: readonly [number, number, number] | readonly [number, number, number, number]): number[] {
  const [p0, p1, p2, p3] = values;
  const first = p1 - p0;
  const second = p2 - p1;
  let t: number[];
  if (p3 === undefined) {
    t = [first / (first - second)];
  } else {
    const third = p3 - p2;
    const a = first - 2 * second + third;
    const b = 2 * (second - first);
    const discriminant = b * b - 4 * a * first;
    if (a === 0) t = [-first / b];
    else if (discriminant < 0) t = [];
    else {
      const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(discriminant));
      t = q === 0 ? [0] : [q / a, first / q];
    }
  }
  return t.filter((value) => value > 0 && value < 1).map((value) => {
    const u = 1 - value;
    return p3 === undefined
      ? u ** 2 * p0 + 2 * u * value * p1 + value ** 2 * p2
      : u ** 3 * p0 + 3 * u ** 2 * value * p1 + 3 * u * value ** 2 * p2 + value ** 3 * p3;
  });
}

export function pathBounds(path: readonly PathCommand[], conservative = false): Bounds {
  const min = [Infinity, Infinity];
  const max = [-Infinity, -Infinity];
  let current: Point = [0, 0];
  let start = current;
  let hasSegment = false;
  const include = (axis: 0 | 1, value: number) => {
    min[axis] = Math.min(min[axis]!, value);
    max[axis] = Math.max(max[axis]!, value);
  };
  const includePoint = ([x, y]: Point) => {
    include(0, x);
    include(1, y);
  };

  for (const [verb, x, y, x2, y2, x3, y3] of path) {
    if (verb === 0) {
      current = start = [x, y];
      hasSegment = false;
      if (conservative) includePoint(current);
      continue;
    }
    if (verb === 5 && !hasSegment) continue;
    includePoint(current);
    if (verb === 2 || verb === 4) {
      if (conservative) {
        includePoint([x, y]);
        if (verb === 4) includePoint([x2, y2]);
      } else {
        const xs = verb === 2 ? extrema([current[0], x, x2]) : extrema([current[0], x, x2, x3]);
        const ys = verb === 2 ? extrema([current[1], y, y2]) : extrema([current[1], y, y2, y3]);
        for (const value of xs) include(0, value);
        for (const value of ys) include(1, value);
      }
    }
    if (verb === 5) current = start;
    else if (verb === 1) current = [x, y];
    else if (verb === 2) current = [x2, y2];
    else if (verb === 4) current = [x3, y3];
    includePoint(current);
    hasSegment = true;
  }
  const [left = Infinity, top = Infinity] = min;
  return left === Infinity ? [0, 0, 0, 0] : [left, top, max[0]! - left, max[1]! - top];
}
