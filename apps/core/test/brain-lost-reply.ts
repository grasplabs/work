import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { objectIn } from "./loaded-object.ts";

/** Drop just the reply, after the real store has committed the change. */
export const loseBrainReply = async (
  name: string,
  method: "addSource" | "eraseSource" | "addMemories" | "retireMemory",
  replies = 1
) => {
  const store = inJurisdiction(env, env.BRAIN_STORE).getByName(name);
  await runInDurableObject(store, (instance) => {
    const object = objectIn(instance);
    const original: unknown = Reflect.get(object, method);
    if (typeof original !== "function") {
      throw new TypeError(`Missing Brain method ${method}`);
    }
    let remaining = replies;
    Reflect.set(object, method, async (...args: unknown[]) => {
      remaining -= 1;
      if (remaining === 0) {
        Reflect.deleteProperty(object, method);
      }
      await Reflect.apply(original, object, args);
      throw new Error("The Brain reply was lost");
    });
  });
};
