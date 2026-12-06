/**
 * The tiny test models in fixtures/ (scripts/make-fixture.py) as data:
 * each one's name and files. Apart from their bytes (test-models.ts), so
 * a test config in Node can name them too (core's, which ships the int8
 * one in its tests: apps/core/vite.config.ts).
 */
import type { EmbedModel, ShippedModel } from "../src/model-files.ts";
import files from "./fixtures/files.json" with { type: "json" };

export const floatModel: EmbedModel = {
  name: "fixture-float",
  tokenizer: files["tokenizer.bin"],
  encoder: files["encoder-float.bin"],
  tokens: files["tokens-float.bin"],
};

/**
 * Shipped by core's tests. Untrained, its scores mean nothing, so no floor
 * was measured for it and it has none (-1, the least a cosine can be):
 * core's tests find by meaning as without a floor. A floor is tested
 * where a test chooses the vectors (the Brain package's own tests) and
 * measured with the model core ships (`vp run brain:eval`).
 */
export const int8Model: ShippedModel = {
  name: "fixture-int8",
  tokenizer: files["tokenizer.bin"],
  encoder: files["encoder-int8.bin"],
  tokens: files["tokens-int8.bin"],
  meaningFloor: -1,
};
