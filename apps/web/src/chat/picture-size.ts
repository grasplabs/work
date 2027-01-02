import { imageEnded, imageHeaderOf } from "@grasp-os/shared/image-header";

// A photo goes to a model at the size that model reads it at. Claude scales
// a picture down to at most 2,576 pixels a side and 4,784 patches of 28
// pixels (its older models to less), and Mistral to 1,540 a side. Scaled
// here instead, a photo goes, is kept and is shown at a fraction of its
// bytes, and the newest ones that fit in a request (core's `withPictures`)
// are more. Every other model gets the photo as it is: OpenAI's read one
// whole, or nearly, and Gemini doesn't say. So does any photo that can't be
// scaled. Only a JPEG: a screenshot's letters stay exactly as they are.
// Scaled, it has lost what else the camera wrote in it, its place included.

/** The models that read a picture at {@link readingSize} or smaller, by Grasp's name for them. */
const scalingModels = /^(?:openrouter\/)?(?:anthropic|mistral|mistralai)\//u;

/** Whether `model` reads a large photo at {@link readingSize} or smaller. */
export const scalesForModel = (model?: string): boolean =>
  model !== undefined && scalingModels.test(model);

const mostPixels = 2576;
const patchPixels = 28;
const mostPatches = 4784;
/** High enough that small letters outlast being compressed a second time. */
const quality = 0.9;

const patchesOf = (pixels: number): number => Math.ceil(pixels / patchPixels);

/** The largest size of a picture of `width` by `height` that Claude reads without scaling it. */
export const readingSize = (
  width: number,
  height: number
): { width: number; height: number } => {
  const longest = Math.max(width, height);
  for (let side = Math.min(longest, mostPixels); side > 1; side -= 1) {
    const size = {
      width: Math.max(1, Math.round((width * side) / longest)),
      height: Math.max(1, Math.round((height * side) / longest)),
    };
    if (patchesOf(size.width) * patchesOf(size.height) <= mostPatches) {
      return size;
    }
  }
  return { width: 1, height: 1 };
};

/** The JPEG `bytes` at its reading size, upright; `undefined` where it is no larger. */
const scaled = async (
  bytes: Uint8Array<ArrayBuffer>
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const header = imageHeaderOf(bytes);
  // One cut short goes as it is, for core to refuse.
  if (header?.type !== "image/jpeg" || !imageEnded(bytes, header.type)) {
    return undefined;
  }
  const fit = readingSize(header.width, header.height);
  if (fit.width === header.width && fit.height === header.height) {
    return undefined;
  }
  // Turned as its camera was held, which its header's size isn't.
  const whole = await createImageBitmap(
    new Blob([bytes], { type: header.type })
  );
  try {
    const { width, height } = readingSize(whole.width, whole.height);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (context === null) {
      return undefined;
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(whole, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: header.type, quality });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    whole.close();
  }
};

/** A file's `bytes` as `model` is sent them: a large photo scaled to what it reads, where that is fewer. */
export const asRead = async (
  bytes: Uint8Array<ArrayBuffer>,
  model?: string
): Promise<Uint8Array<ArrayBuffer>> => {
  if (!scalesForModel(model)) {
    return bytes;
  }
  try {
    const smaller = await scaled(bytes);
    return smaller !== undefined && smaller.byteLength < bytes.byteLength
      ? smaller
      : bytes;
  } catch {
    // This browser can't decode it, or has no memory or canvas for it.
    return bytes;
  }
};
