import { describe, expect, it } from 'vitest';
import { decodeArtBin, encodeArtBin, toSkiaCmds } from '../src/binary.js';

const path = {
  verbs: Uint8Array.of(0, 2, 4, 5),
  coords: Float32Array.of(0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10),
};

describe('art.bin', () => {
  it('uses the specified byte layout and exposes views on aligned data', () => {
    const encoded = encodeArtBin([path]);
    const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    expect([...encoded.subarray(0, 4)]).toEqual([66, 83, 65, 80]);
    expect(Array.from({ length: 8 }, (_, index) => view.getUint32(4 + index * 4, true)))
      .toEqual([1, 1, 4, 12, 0, 4, 0, 12]);
    expect([...encoded.subarray(36, 40)]).toEqual([0, 0, 128, 62]);
    expect([...encoded.subarray(84)]).toEqual([0, 2, 4, 5]);
    const padded = new Uint8Array(encoded.length + 8);
    padded.set(encoded, 4);
    const [decoded] = decodeArtBin(padded.subarray(4, 4 + encoded.length));
    expect(decoded).toEqual(path);
    expect(decoded?.verbs.buffer).toBe(padded.buffer);
    expect(decoded?.coords.buffer).toBe(padded.buffer);
    expect(decoded?.coords.byteOffset).toBe(40);
    expect(toSkiaCmds(decoded!)).toEqual([0, 0.25, 0.5, 2, 1, 2, 3, 4, 4, 5, 6, 7, 8, 9, 10, 5]);
  });

  it('accepts an empty file and copies misaligned input', () => {
    expect(decodeArtBin(encodeArtBin([]))).toEqual([]);
    const encoded = encodeArtBin([path]);
    const padded = new Uint8Array(encoded.length + 1);
    padded.set(encoded, 1);
    const [decoded] = decodeArtBin(padded.subarray(1));
    expect(decoded).toEqual(path);
    expect(decoded?.coords.buffer).not.toBe(padded.buffer);
    expect(decoded!.coords.byteOffset % 4).toBe(0);
  });

  it.each([
    [0, 0, /magic/], [4, 7, /version/], [8, 0xffffffff, /length/],
    [12, 3, /length/], [16, 13, /length/], [20, 1, /range/],
    [24, 5, /range/], [28, 1, /range/], [32, 11, /coordinate count/],
    [36, 0x7fc00000, /finite/],
  ])('rejects corrupted u32 at byte %d', (offset, value, message) => {
    const encoded = encodeArtBin([path]);
    new DataView(encoded.buffer).setUint32(offset, value, true);
    expect(() => decodeArtBin(encoded)).toThrow(message);
  });

  it('rejects truncated files, unknown verbs, and invalid descriptors', () => {
    const encoded = encodeArtBin([path]);
    expect(() => decodeArtBin(encoded.subarray(0, 19))).toThrow(/header/);
    expect(() => decodeArtBin(encoded.subarray(0, -1))).toThrow(/length/);
    encoded[86] = 3;
    expect(() => decodeArtBin(encoded)).toThrow(/verb/);
    expect(() => encodeArtBin([{ verbs: Uint8Array.of(1), coords: Float32Array.of(1, 2) }])).toThrow(/Move/);
  });
});
