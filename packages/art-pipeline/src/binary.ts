export interface PathDescriptor {
  readonly verbs: Uint8Array;
  readonly coords: Float32Array;
}

const magic = 0x50415342; // BSAP in little-endian byte order
const version = 1;
const headerBytes = 20;
const recordBytes = 16;
const coordCounts = [2, 2, 4, undefined, 6, 0] as const;
const nativeLittleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;

function arity(verb: number): number {
  const count = coordCounts[verb];
  if (count === undefined) throw new Error(`Invalid art.bin path verb ${verb}`);
  return count;
}

function validatePath({ verbs, coords }: PathDescriptor): void {
  if (verbs.length > 0 && verbs[0] !== 0) throw new Error('Art path must start with Move');
  let count = 0;
  for (const verb of verbs) count += arity(verb);
  if (coords.length !== count) throw new Error('Invalid art.bin path coordinate count');
  for (const coord of coords) {
    if (!Number.isFinite(coord)) throw new Error('Art path coordinates must be finite');
  }
}

export function encodeArtBin(paths: readonly PathDescriptor[]): Uint8Array<ArrayBuffer> {
  let verbLength = 0;
  let coordLength = 0;
  for (const path of paths) {
    validatePath(path);
    verbLength += path.verbs.length;
    coordLength += path.coords.length;
  }
  if (Math.max(paths.length, verbLength, coordLength) > 0xffffffff) throw new Error('Art binary exceeds its u32 format limits');
  const coordStart = headerBytes + paths.length * recordBytes;
  const verbStart = coordStart + coordLength * 4;
  const bytes = new Uint8Array(verbStart + verbLength);
  const data = new DataView(bytes.buffer);
  data.setUint32(0, magic, true);
  data.setUint32(4, version, true);
  data.setUint32(8, paths.length, true);
  data.setUint32(12, verbLength, true);
  data.setUint32(16, coordLength, true);
  let verbOffset = 0;
  let coordOffset = 0;
  for (const [index, { verbs, coords }] of paths.entries()) {
    const record = headerBytes + index * recordBytes;
    data.setUint32(record, verbOffset, true);
    data.setUint32(record + 4, verbs.length, true);
    data.setUint32(record + 8, coordOffset, true);
    data.setUint32(record + 12, coords.length, true);
    bytes.set(verbs, verbStart + verbOffset);
    for (const coord of coords) {
      data.setFloat32(coordStart + 4 * coordOffset, coord, true);
      coordOffset++;
    }
    verbOffset += verbs.length;
  }
  return bytes;
}

export function decodeArtBin(input: ArrayBufferLike | ArrayBufferView): PathDescriptor[] {
  let bytes = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
  if (bytes.byteLength < headerBytes) throw new Error('Truncated art.bin header');
  if (bytes.byteOffset % 4 !== 0) bytes = Uint8Array.from(bytes);

  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.getUint32(0, true) !== magic) throw new Error('Invalid art.bin magic');
  if (data.getUint32(4, true) !== version) throw new Error('Unsupported art.bin version');
  const count = data.getUint32(8, true);
  const verbLength = data.getUint32(12, true);
  const coordLength = data.getUint32(16, true);
  const coordStart = headerBytes + count * recordBytes;
  const verbStart = coordStart + 4 * coordLength;
  if (verbStart + verbLength !== bytes.byteLength) throw new Error('Invalid art.bin section length');

  const coords = nativeLittleEndian
    ? new Float32Array(bytes.buffer, bytes.byteOffset + coordStart, coordLength)
    : Float32Array.from({ length: coordLength }, (_, i) => data.getFloat32(coordStart + 4 * i, true));
  const verbs = bytes.subarray(verbStart);
  const paths: PathDescriptor[] = [];
  for (let index = 0; index < count; index++) {
    const record = headerBytes + index * recordBytes;
    const verbOffset = data.getUint32(record, true);
    const verbCount = data.getUint32(record + 4, true);
    const coordOffset = data.getUint32(record + 8, true);
    const coordCount = data.getUint32(record + 12, true);
    if (verbOffset + verbCount > verbLength || coordOffset + coordCount > coordLength) {
      throw new Error(`Invalid art.bin path range at index ${index}`);
    }
    const path: PathDescriptor = {
      verbs: verbs.subarray(verbOffset, verbOffset + verbCount),
      coords: coords.subarray(coordOffset, coordOffset + coordCount),
    };
    validatePath(path);
    paths.push(path);
  }
  return paths;
}

export function toSkiaCmds(path: PathDescriptor): number[] {
  const commands: number[] = [];
  let offset = 0;
  for (const verb of path.verbs) {
    commands.push(verb);
    const end = offset + arity(verb);
    while (offset < end) commands.push(path.coords[offset++]!);
  }
  return commands;
}
