import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { antigravityHeaders, endpointCandidates, jsonOrTextError, parseApiKey } from "../client/client.js";
import { antigravityFetch } from "../utils/http.js";
import { safeError } from "../utils/security.js";
import { DEFAULT_IMAGE_MODEL, IMAGE_MODEL_FALLBACKS, MAX_PROMPT_CHARS, assertSafeAspectRatio, assertSafeImageModel, buildImageGenerateRequest, collectImagesFromSse, parseImageResponse, resolveImageSavePath } from "./parse.js";

export { DEFAULT_IMAGE_MODEL, IMAGE_ASPECT_RATIOS, assertSafeAspectRatio, assertSafeImageModel, buildImageGenerateRequest, collectImagesFromSse, parseImageCommandArgs, parseImageResponse, resolveImageSavePath } from "./parse.js";
export type { ImageAspectRatio } from "./parse.js";

export type GeneratedImage = { data: string; mimeType: string };

export type ImageGenerateRequest = {
  project: string;
  model: string;
  request: {
    contents: Array<{ role: "user"; parts: Array<{ text?: string; inlineData?: GeneratedImage }> }>;
    generationConfig: {
      imageConfig: { aspectRatio: string };
      candidateCount: number;
    };
  };
  requestType: "image_gen";
  userAgent: "antigravity";
  requestId: string;
};

export type ImageCommandArgs = {
  prompt: string;
  aspectRatio?: string;
  model?: string;
  path?: string;
};

export type GenerateImageOptions = ImageCommandArgs & {
  apiKey: string;
  cwd: string;
  signal?: AbortSignal;
};

export type GenerateImageResult = {
  images: GeneratedImage[];
  savedPaths: string[];
  text: string[];
  model: string;
};

export type ImageStreamChunk = {
  error?: { message?: string };
  response?: {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string } }>;
      };
    }>;
  };
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string } }>;
    };
  }>;
};

/** Uses the direct image endpoint; only a 404 enables the legacy SSE endpoint. */
export async function requestImageResponse(
  endpoint: string,
  init: RequestInit,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = antigravityFetch,
): Promise<{ response: Response; streaming: boolean }> {
  const response = await fetcher(`${endpoint}/v1internal:generateContent`, init);
  if (response.status !== 404) return { response, streaming: false };
  await response.text();
  return {
    response: await fetcher(`${endpoint}/v1internal:streamGenerateContent?alt=sse`, init),
    streaming: true,
  };
}

async function writeImage(filePath: string, image: GeneratedImage): Promise<string> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, Buffer.from(image.data, "base64"));
  return filePath;
}

/** Generates in-memory content shared by the native API and file-saving wrapper. */
export async function generateAntigravityImageContent(
  options: Omit<GenerateImageOptions, "cwd" | "path"> & { inputImages?: GeneratedImage[] },
): Promise<Omit<GenerateImageResult, "savedPaths">> {
  const prompt = options.prompt.trim();
  if (!prompt && !options.inputImages?.length)
    throw new Error("Image prompt or input image is required.");
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new Error(`Image prompt is too long (max ${MAX_PROMPT_CHARS} characters).`);
  }
  const aspectRatio = assertSafeAspectRatio(options.aspectRatio || "1:1");
  const preferred = assertSafeImageModel(options.model || DEFAULT_IMAGE_MODEL);
  const models = [preferred, ...IMAGE_MODEL_FALLBACKS.filter((id) => id !== preferred)];
  const creds = parseApiKey(options.apiKey);
  const headers = antigravityHeaders(creds.token);

  let lastError = "no endpoint available";
  for (const model of models) {
    const body = JSON.stringify(
      buildImageGenerateRequest(prompt, model, creds.projectId, aspectRatio, options.inputImages),
    );
    for (const endpoint of endpointCandidates()) {
      if (options.signal?.aborted) throw new Error("Request was aborted");
      try {
        const { response, streaming } = await requestImageResponse(endpoint, {
          method: "POST",
          headers,
          body,
          signal: options.signal,
        });
        if (!response.ok) {
          lastError = jsonOrTextError(await response.text()).slice(0, 400);
          if (response.status === 404 || [403, 429, 500, 502, 503, 504].includes(response.status)) {
            continue;
          }
          throw new Error(
            `Antigravity image request failed (${response.status}): ${safeError(lastError)}`,
          );
        }
        const parsed = streaming
          ? await collectImagesFromSse(response, options.signal)
          : parseImageResponse((await response.json()) as ImageStreamChunk);
        if (!parsed.images.length) {
          lastError = parsed.text.join(" ").trim() || "No image data returned.";
          continue;
        }
        return { images: parsed.images, text: parsed.text, model };
      } catch (error) {
        lastError = safeError(error);
        if (options.signal?.aborted) {
          throw new Error("Request was aborted", { cause: error });
        }
      }
    }
  }
  throw new Error(`Antigravity image generation failed: ${safeError(lastError)}`);
}

/** Saves generated images for the existing tool and slash command. */
export async function generateAntigravityImage(
  options: GenerateImageOptions,
): Promise<GenerateImageResult> {
  const result = await generateAntigravityImageContent(options);
  const savedPaths: string[] = [];
  for (const [index, image] of result.images.entries()) {
    savedPaths.push(
      await writeImage(
        resolveImageSavePath(
          options.cwd,
          options.path,
          image.mimeType,
          result.images.length > 1 ? index : undefined,
        ),
        image,
      ),
    );
  }
  return { ...result, savedPaths };
}
