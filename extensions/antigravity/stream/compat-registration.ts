import { ANTIGRAVITY_IMAGE_API, generateAntigravityImages } from "../image/native.js";
// Namespace import: Oh My Pi rewrites this specifier onto bundled pi-ai, which
// does not export registerApiProvider. A static named import fails plugin load.
import * as piAiCompat from "@earendil-works/pi-ai/compat";
import { ANTIGRAVITY_API, streamAntigravity } from "./stream.js";

type CompatApiProviderRegistrar = (provider: {
  api: typeof ANTIGRAVITY_API;
  stream: typeof streamAntigravity;
  streamSimple: typeof streamAntigravity;
}) => void;

type CompatImagesProviderRegistrar = (provider: {
  api: typeof ANTIGRAVITY_IMAGE_API;
  generateImages: typeof generateAntigravityImages;
}) => void;

/**
 * Pi dispatches custom APIs through the compat registry. Oh My Pi does not
 * export `registerApiProvider` and registers the stream inside `registerProvider`.
 */
export function registerCompatApiProvider(): void {
  const register = (piAiCompat as { registerApiProvider?: CompatApiProviderRegistrar })
    .registerApiProvider;
  if (typeof register === "function") {
    register({
      api: ANTIGRAVITY_API,
      stream: streamAntigravity,
      streamSimple: streamAntigravity,
    });
  }
  const registerImages = (
    piAiCompat as unknown as {
      registerImagesApiProvider?: CompatImagesProviderRegistrar;
    }
  ).registerImagesApiProvider;
  if (typeof registerImages === "function") {
    registerImages({
      api: ANTIGRAVITY_IMAGE_API,
      generateImages: generateAntigravityImages,
    });
  }
}
