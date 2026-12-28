/**
 * An object's own work reaches the object in process, never through a
 * stub of it (platform/durable-objects.ts `objectEnv`, `withOwnObject`). A call
 * into an object from inside itself is a request of its own into the
 * object, and workerd crashes the whole process when it resets an object
 * while such a call is open and a newer request into it is too
 * ("Promise callback destroyed itself", December 2026). The onboarding's
 * deck and regions read the onboarding back as they are made
 * (opportunity-map.test.ts, brain-team-groups.test.ts run them): within
 * its own work, `onboardingStore` is the object itself.
 */
import { appIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { clock } from "../src/clock/start.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  appObject,
  inJurisdiction,
  withOwnObject,
} from "../src/platform/durable-objects.ts";
import { objectIn } from "./loaded-object.ts";

/** The words an object's env refuses a stub of the object itself with. */
const refused = "An object's own work reached the object through a stub.";

/** `instance`'s env, as the runtime made the object with it. */
const envOf = (instance: object): Env => {
  const own: unknown = Reflect.get(objectIn(instance), "env");
  if (typeof own !== "object" || own === null) {
    throw new TypeError("Expected the object's env");
  }
  // SAFETY: every object of core's is made with core's env (`CoreObject`).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return own as Env;
};

/** What `make` gives, or the words it threw with. */
const outcome = (make: () => unknown): unknown => {
  try {
    make();
    return "made";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

describe("an object's own work", () => {
  it("is refused a stub of its object, by name or by ID, in every class, while other objects' stubs are made", async () => {
    const app = appIdSchema.parse(crypto.randomUUID());
    const onboarding = await runInDurableObject(
      onboardingStore(env),
      (instance, state) => {
        const own = envOf(instance);
        return {
          byName: outcome(() => onboardingStore(own)),
          byId: outcome(() =>
            inJurisdiction(own, own.ONBOARDING).get(state.id)
          ),
          other: outcome(() => clock(own)),
        };
      }
    );
    const host = await runInDurableObject(
      appObject(env, app),
      (instance, state) => {
        const own = envOf(instance);
        return {
          byName: outcome(() => appObject(own, app)),
          byId: outcome(() => inJurisdiction(own, own.APPS).get(state.id)),
          other: outcome(() => onboardingStore(own)),
        };
      }
    );

    expect({ onboarding, host }).toStrictEqual({
      onboarding: { byName: refused, byId: refused, other: "made" },
      host: { byName: refused, byId: refused, other: "made" },
    });
  });

  it("is given the object itself where it asks for its object, as the onboarding's hooks are", async () => {
    const itself = await runInDurableObject(
      onboardingStore(env),
      (instance, state) =>
        Object.is(
          onboardingStore(
            withOwnObject(envOf(instance), state, objectIn(instance))
          ),
          objectIn(instance)
        )
    );

    expect(itself).toBeTruthy();
  });
});
