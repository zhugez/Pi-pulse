import { isGif } from "./image-validation/gif.ts";
import { isJpeg } from "./image-validation/jpeg.ts";
import { isPng } from "./image-validation/png.ts";
import { isWebp } from "./image-validation/webp.ts";

export const detectImageFormat = (bytes: Buffer): string | undefined => {
  if (isPng(bytes)) {
    return "image/png";
  }

  if (isJpeg(bytes)) {
    return "image/jpeg";
  }

  if (isGif(bytes)) {
    return "image/gif";
  }

  if (isWebp(bytes)) {
    return "image/webp";
  }
};
