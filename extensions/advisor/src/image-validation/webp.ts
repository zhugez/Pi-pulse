const validWebpFrame = (
  bytes: Buffer,
  type: string,
  data: number,
  length: number
) => {
  if (type === "VP8 ") {
    return (
      length >= 10 &&
      bytes.toString("hex", data + 3, data + 6) === "9d012a" &&
      (bytes.readUInt16LE(data + 6) & 0x3fff) > 0 &&
      (bytes.readUInt16LE(data + 8) & 0x3fff) > 0
    );
  }

  if (type === "VP8L") {
    return length >= 5 && bytes[data] === 0x2f;
  }

  return type === "ANMF" && length >= 16;
};

export const isWebp = (bytes: Buffer): boolean => {
  if (
    bytes.length < 30 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WEBP" ||
    bytes.readUInt32LE(4) !== bytes.length - 8
  ) {
    return false;
  }

  let offset = 12;
  let frame = false;

  while (offset + 8 <= bytes.length) {
    const type = bytes.toString("ascii", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const data = offset + 8;
    const end = data + length + (length % 2);

    if (end > bytes.length) {
      return false;
    }

    frame ||= validWebpFrame(bytes, type, data, length);
    offset = end;
  }

  return frame && offset === bytes.length;
};
