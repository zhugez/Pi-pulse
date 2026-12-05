const isFrameMarker = (marker: number) =>
  [
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
  ].includes(marker);

const nextScanMarker = (bytes: Buffer, from: number): number => {
  let offset = from;

  while (offset < bytes.length - 1) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    let next = offset + 1;

    while (bytes[next] === 0xff) {
      next += 1;
    }

    if (bytes[next] !== 0x00 && (bytes[next] < 0xd0 || bytes[next] > 0xd7)) {
      return offset;
    }

    offset = next + 1;
  }

  return bytes.length;
};

interface JpegSegment {
  end: number;
  frame: boolean;
  marker: number;
  size: number;
}

const readJpegSegment = (
  bytes: Buffer,
  at: number
): JpegSegment | undefined => {
  if (bytes[at] !== 0xff) {
    return;
  }

  let offset = at;

  while (bytes[offset] === 0xff) {
    offset += 1;
  }

  const marker = bytes[offset];
  offset += 1;

  if (marker === 0xd9) {
    return { end: offset, frame: false, marker, size: 0 };
  }

  if (offset + 2 > bytes.length || marker === 0x00) {
    return;
  }

  const size = bytes.readUInt16BE(offset);

  if (size < 2 || offset + size > bytes.length) {
    return;
  }

  const frame =
    isFrameMarker(marker) &&
    size >= 11 &&
    bytes.readUInt16BE(offset + 3) > 0 &&
    bytes.readUInt16BE(offset + 5) > 0;

  return { end: offset + size, frame, marker, size };
};

const hasJpegEnvelope = (bytes: Buffer) =>
  bytes.length >= 24 &&
  bytes[0] === 0xff &&
  bytes[1] === 0xd8 &&
  bytes.at(-2) === 0xff &&
  bytes.at(-1) === 0xd9;

export const isJpeg = (bytes: Buffer): boolean => {
  if (!hasJpegEnvelope(bytes)) {
    return false;
  }

  let offset = 2;
  let frame = false;
  let scan = false;
  let quantization = false;
  let entropyTable = false;

  while (offset < bytes.length) {
    const segment = readJpegSegment(bytes, offset);

    if (!segment) {
      return false;
    }

    const { end, marker, size } = segment;

    if (marker === 0xd9) {
      return frame && scan && end === bytes.length;
    }

    frame ||= segment.frame;
    quantization ||= marker === 0xdb;
    entropyTable ||= marker === 0xc4 || marker === 0xcc;
    offset = end;

    if (marker === 0xda) {
      if (!(frame && quantization && entropyTable && size >= 6)) {
        return false;
      }

      const next = nextScanMarker(bytes, offset);

      if (next <= offset) {
        return false;
      }

      scan = true;
      offset = next;
    }
  }

  return false;
};
