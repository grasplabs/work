import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { shippedModel } from "@grasp-os/embed/model-files";

import { cachedModelFile, isCached } from "../../scripts/model-files.ts";
import { coreProject } from "./vite.config.ts";

// The Brain evaluation (GRA-1726), on request only: it is in no project the
// root runs, so neither `vp test` nor CI runs it. Run it from the
// repository root with `vp run brain:eval` (scripts/brain-eval.ts), which
// runs this project, scores what it printed and keeps the result.
//
// By default it runs the shipped model from the local cache. To compare
// another model, `BRAIN_EVAL_MODEL` names a directory outside the
// repository holding a model's three files as scripts/export.py in
// packages/embed writes them (tokenizer.bin, encoder-int8.bin,
// tokens-int8.bin), such as the files of the model core ships. Core runs
// that model as the one it ships (test/shipped-model-plugin.ts), the files
// served to core as on-prem's release directory serves them
// (`MODEL_SOURCE`, by SHA-256), and the run embeds every passage before it
// asks. Without it the run stops before it starts: core's other projects
// run the embed package's untrained test model, whose recall by meaning
// would mean nothing. The files are never committed.

/** The three files of a model, by the name export.py gives each. */
const modelFileNames = {
  tokenizer: "tokenizer.bin",
  encoder: "encoder-int8.bin",
  tokens: "tokens-int8.bin",
} as const;

const modelDirectory = process.env.BRAIN_EVAL_MODEL ?? "";

/** A model file: its SHA-256, size and bytes. */
const fileOf = async (which: keyof typeof modelFileNames) => {
  if (modelDirectory === "") {
    const file = shippedModel[which];
    if (!(await isCached(file))) {
      throw new Error(
        `Missing or invalid ${shippedModel.name} ${which}. Run vp run model-files or set BRAIN_EVAL_MODEL to a model directory.`
      );
    }
    return { ...file, bytes: readFileSync(cachedModelFile(file)) };
  }
  const bytes = readFileSync(path.join(modelDirectory, modelFileNames[which]));
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.byteLength,
    bytes,
  };
};

/** A file as a model names it: its SHA-256 and size. */
const hashed = ({ sha256, size }: { sha256: string; size: number }) => ({
  sha256,
  size,
});

const files = {
  tokenizer: await fileOf("tokenizer"),
  encoder: await fileOf("encoder"),
  tokens: await fileOf("tokens"),
};

export default coreProject(
  {
    name: "@grasp-os/core:brain-eval",
    include: [
      "test/brain-eval.test.ts",
      // These relevance checks are specific to the shipped model.
      ...(modelDirectory === ""
        ? ["test/brain-eval-turns.test.ts", "test/brain-eval-journeys.test.ts"]
        : []),
    ],
    // It times each recall: nothing else runs beside it.
    fileParallelism: false,
    testTimeout: 10 * 60 * 1000,
  },
  {
    // As on-prem's release directory: each file by its SHA-256.
    services: {
      MODEL_SOURCE: (request) => {
        const sha256 = new URL(request.url).pathname.slice(1);
        const file = Object.values(files).find(
          (each) => each.sha256 === sha256
        );
        return file === undefined
          ? new Response(null, { status: 404 })
          : new Response(file.bytes);
      },
    },
    model: {
      name: modelDirectory === "" ? shippedModel.name : "local",
      tokenizer: hashed(files.tokenizer),
      encoder: hashed(files.encoder),
      tokens: hashed(files.tokens),
      // The floor recall runs now: what a run of another model measures is
      // how that model fares with it, and so what its own floor should be.
      meaningFloor: shippedModel.meaningFloor,
    },
  }
);
