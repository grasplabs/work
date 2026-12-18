import { modelFileKey, shippedModel } from "@grasp-os/embed/model-files";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { putTestModel } from "../../../packages/embed/test/test-models.ts";
import {
  anticipateQuestion,
  questionEmbedderOf,
  questionVectorOf,
  warmQuestionEmbedder,
} from "../src/embedder.ts";

const evict = async (change: string): Promise<void> => {
  await runInDurableObject(questionEmbedderOf(env), (_, state) => {
    state.storage.sql.exec(change);
  });
  await runInDurableObject(questionEmbedderOf(env), (_, state) => {
    state.abort("evicted");
  }).catch(() => "evicted");
};

describe("warming the question embedder on activity", () => {
  // Each test starts beyond any previous activity cooldown in this isolate.
  let start = Date.UTC(2030, 0, 1);
  beforeEach(async () => {
    start += 10 * 60_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    await warmQuestionEmbedder(env);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Once evicted without a record, only a new warm-up can restore it. */
  const loadedAfterActivity = async (elapsed: number): Promise<boolean> => {
    vi.setSystemTime(start + elapsed);
    await anticipateQuestion(env);
    return await runInDurableObject(
      questionEmbedderOf(env),
      (_, state) =>
        state.storage.sql.exec("SELECT id FROM loaded_model").toArray().length >
        0
    );
  };

  it("still answers from the cached model when the clock finds an empty bucket", async () => {
    await env.MODEL_FILES.delete(modelFileKey(shippedModel.tokens));
    try {
      await warmQuestionEmbedder(env);
      await expect(questionVectorOf(env, "Hallo")).resolves.toMatchObject({
        kind: "vector",
      });
    } finally {
      await putTestModel(env.MODEL_FILES, shippedModel);
    }
  });

  it.each(["clock", "activity"])(
    "leaves a missing model asleep after %s discovers it until the clock finds the files",
    async (source) => {
      await evict("DELETE FROM loaded_model");
      await env.MODEL_FILES.delete(modelFileKey(shippedModel.tokens));
      await (source === "clock"
        ? warmQuestionEmbedder(env)
        : anticipateQuestion(env));
      await putTestModel(env.MODEL_FILES, shippedModel);
      await expect(loadedAfterActivity(6 * 60_000)).resolves.toBeFalsy();
      await warmQuestionEmbedder(env);
      await evict("DELETE FROM loaded_model");
      await expect(loadedAfterActivity(8 * 60_000)).resolves.toBeTruthy();
    }
  );

  it("waits five minutes after a failed reload before activity copies the model again", async () => {
    await evict(
      "UPDATE model_part SET bytes = substr(bytes, 2) WHERE file = 'encoder'"
    );
    await expect(loadedAfterActivity(0)).resolves.toBeFalsy();
    await expect(loadedAfterActivity(5000)).resolves.toBeFalsy();
    await expect(loadedAfterActivity(299_999)).resolves.toBeFalsy();
    await expect(loadedAfterActivity(300_000)).resolves.toBeTruthy();
  });

  it("coalesces healthy activity for one minute", async () => {
    await evict("DELETE FROM loaded_model");
    await expect(loadedAfterActivity(0)).resolves.toBeTruthy();
    await evict("DELETE FROM loaded_model");
    await expect(loadedAfterActivity(59_999)).resolves.toBeFalsy();
    await expect(loadedAfterActivity(60_000)).resolves.toBeTruthy();
  });
});
