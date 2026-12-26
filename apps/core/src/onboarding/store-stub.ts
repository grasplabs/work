import { objectNamed } from "../platform/durable-objects.ts";

// The onboarding's one Durable Object (store.ts), by its name: apart from
// its class, so what only reaches it (sign-in's checks, a session's gate)
// doesn't load the store's code, which reaches most of core's (the Brain
// through brain-bridge.ts, documents, the directory).

/** The name of the onboarding's one Durable Object. */
export const onboardingStoreName = "onboarding";

/**
 * The onboarding's object: within its own work (its hooks,
 * `OnboardingHooks`), the object itself, in process (platform/durable-objects.ts
 * `objectNamed`).
 */
export const onboardingStore = (
  env: Pick<Env, "ONBOARDING" | "DURABLE_OBJECT_JURISDICTION">
) => objectNamed(env, env.ONBOARDING, onboardingStoreName);
