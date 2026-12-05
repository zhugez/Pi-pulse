import { inflateSync } from "node:zlib";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

export const isPng = (bytes: Buffer): boolean => {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return false;
  }

  let offset = 8;
  let hasHeader = false;
  const compressed: Buffer[] = [];

  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);

    if (length > bytes.length - offset - 12) {
      return false;
    }

    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const data = offset + 8;
    offset += length + 12;

    if (!hasHeader) {
      if (
        type !== "IHDR" ||
        length !== 13 ||
        bytes.readUInt32BE(data) === 0 ||
        bytes.readUInt32BE(data + 4) === 0
      ) {
        return false;
      }

      hasHeader = true;
    } else if (type === "IDAT") {
      compressed.push(bytes.subarray(data, data + length));
    } else if (type === "IEND") {
      if (length !== 0 || offset !== bytes.length || !compressed.length) {
        return false;
      }

      try {
        return (
          inflateSync(Buffer.concat(compressed), {
            maxOutputLength: 32 * 1024 * 1024,
          }).length > 0
        );
      } catch {
        return false;
      }
    } else if (type === "IHDR") {
      return false;
    }
  }

  return false;
};
