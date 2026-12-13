/**
 * Minimal LZ4 frame decoder (https://github.com/lz4/lz4/blob/dev/doc/lz4_Frame_format.md), enough to read Hyperliquid's
 * daily builder-fills files (.csv.lz4). Decodes into one growing buffer, so linked and independent blocks both work.
 * Checksums are skipped (the files come over HTTPS); a malformed frame throws.
 */
export function lz4FrameDecode(input: Uint8Array): Uint8Array {
  let pos = 0;
  const u32 = () => { const v = input[pos] | (input[pos + 1] << 8) | (input[pos + 2] << 16) | (input[pos + 3] << 24); pos += 4; return v >>> 0; };
  const chunks: Uint8Array[] = [];
  let out = new Uint8Array(1 << 20);
  let outLen = 0;
  const ensure = (extra: number) => {
    if (outLen + extra <= out.length) return;
    let size = out.length * 2;
    while (size < outLen + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(out.subarray(0, outLen));
    out = next;
  };

  while (pos < input.length) {
    const magic = u32();
    if (magic >= 0x184d2a50 && magic <= 0x184d2a5f) { pos += u32(); continue; } // skippable frame
    if (magic !== 0x184d2204) throw new Error('Not an LZ4 frame.');
    const flg = input[pos++];
    pos++; // BD (block max size): not needed, the buffer grows
    if ((flg >> 6) !== 1) throw new Error('Unsupported LZ4 frame version.');
    const blockChecksum = Boolean(flg & 0x10);
    const contentChecksum = Boolean(flg & 0x04);
    if (flg & 0x08) pos += 8; // content size
    if (flg & 0x01) pos += 4; // dictionary id
    pos++; // header checksum

    for (;;) {
      const raw = u32();
      if (raw === 0) break;
      const size = raw & 0x7fffffff;
      const end = pos + size;
      if (end > input.length) throw new Error('Truncated LZ4 block.');
      if (raw & 0x80000000) { // stored uncompressed
        ensure(size); out.set(input.subarray(pos, end), outLen); outLen += size; pos = end;
      } else {
        while (pos < end) {
          const token = input[pos++];
          let literals = token >> 4;
          if (literals === 15) { let b; do { b = input[pos++]; literals += b; } while (b === 255); }
          ensure(literals); out.set(input.subarray(pos, pos + literals), outLen); outLen += literals; pos += literals;
          if (pos >= end) break; // the last sequence has literals only
          const offset = input[pos] | (input[pos + 1] << 8); pos += 2;
          if (!offset || offset > outLen) throw new Error('Bad LZ4 match offset.');
          let length = token & 15;
          if (length === 15) { let b; do { b = input[pos++]; length += b; } while (b === 255); }
          length += 4;
          ensure(length);
          // Byte by byte: a match may overlap the bytes it is producing.
          for (let i = 0; i < length; i++) out[outLen + i] = out[outLen - offset + i];
          outLen += length;
        }
      }
      if (blockChecksum) pos += 4;
    }
    if (contentChecksum) pos += 4;
  }
  chunks.push(out.subarray(0, outLen));
  return chunks[0];
}
