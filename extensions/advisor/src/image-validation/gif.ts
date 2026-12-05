const skipGifBlocks = (bytes: Buffer, at: number): number | undefined => {
  let offset = at;

  while (offset < bytes.length) {
    const length = bytes[offset];
    offset += 1;

    if (length === 0) {
      return offset;
    }

    if (offset + length > bytes.length) {
      return;
    }

    offset += length;
  }
};

const gifColorTableEnd = (bytes: Buffer, at: number, packed: number) =>
  at + ((packed & 0x80) === 0 ? 0 : 3 * 2 ** ((packed & 7) + 1));

const gifFrameEnd = (bytes: Buffer, at: number): number | undefined => {
  if (
    at + 9 > bytes.length ||
    bytes.readUInt16LE(at + 4) === 0 ||
    bytes.readUInt16LE(at + 6) === 0
  ) {
    return;
  }

  const data = gifColorTableEnd(bytes, at + 9, bytes[at + 8]);

  if (
    data + 2 >= bytes.length ||
    bytes[data] < 2 ||
    bytes[data] > 12 ||
    bytes[data + 1] === 0
  ) {
    return;
  }

  return skipGifBlocks(bytes, data + 1);
};

export const isGif = (bytes: Buffer): boolean => {
  if (
    bytes.length < 20 ||
    !["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6)) ||
    bytes.readUInt16LE(6) === 0 ||
    bytes.readUInt16LE(8) === 0
  ) {
    return false;
  }

  let offset = gifColorTableEnd(bytes, 13, bytes[10]);
  let frame = false;

  while (offset < bytes.length) {
    const block = bytes[offset];
    offset += 1;

    if (block === 0x3b) {
      return frame && offset === bytes.length;
    }

    if (block === 0x21 && offset < bytes.length) {
      offset = skipGifBlocks(bytes, offset + 1) ?? bytes.length;
    } else if (block === 0x2c) {
      const end = gifFrameEnd(bytes, offset);

      if (end === undefined) {
        return false;
      }

      frame = true;
      offset = end;
    } else {
      return false;
    }
  }

  return false;
};
