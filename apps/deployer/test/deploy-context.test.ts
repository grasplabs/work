import { MissingStoreSecretError } from "@grasp-os/shared/deployer/secrets-store";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  deploySecrets,
  interviewLinkOpenOf,
  usualHostsOf,
} from "../src/deploy/context.ts";
import {
  emptyStoreSecret,
  setStoreSecret,
  useStoreSecrets,
} from "./secrets-store.ts";

/** The admin's env, its store failing to read `APP_OAUTH_CLIENTS` so. */
const answering = (error: Error): Env => ({
  ...env,
  APP_OAUTH_CLIENTS: {
    get: () => {
      throw error;
    },
  },
});

// The shared secrets a deploy gives the Workers, from Secrets Store: one
// missing stops the deploy, but for those connect does without, so a store
// that doesn't have one yet never stops every client's deploy. Grasp's AI
// provider keys are among those: connect gets each the store has, core
// never one.

/** Grasp's AI provider keys, as connect's secrets and the store name them. */
const aiKeys = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "MISTRAL_API_KEY",
  "OPENROUTER_API_KEY",
  "ELEVENLABS_API_KEY",
] as const;

/** Which of Grasp's AI keys `secrets` holds, by name. */
const aiKeysIn = (secrets: Readonly<Record<string, string>> = {}): string[] =>
  Object.keys(secrets).filter((name) => aiKeys.some((key) => key === name));

/**
 * Which of the onboarding's own apps' secrets (the directory's and the
 * documents') `secrets` holds, by name.
 */
const onboardingAppsIn = (
  secrets: Readonly<Record<string, string>> = {}
): string[] =>
  Object.keys(secrets).filter(
    (name) => name.includes("_DIRECTORY_") || name.includes("_DOCUMENTS_")
  );

describe("a deploy's shared secrets", () => {
  useStoreSecrets({ deployer: "deployer-token" });

  it("give connect no app OAuth clients while the store has none, and stop on any other one missing", async () => {
    await emptyStoreSecret(env.APP_OAUTH_CLIENTS, "APP_OAUTH_CLIENTS");
    const { shared } = await deploySecrets(env);
    await emptyStoreSecret(env.COMPOSIO_API_KEY, "COMPOSIO_API_KEY");
    await expect(deploySecrets(env)).rejects.toBeInstanceOf(
      MissingStoreSecretError
    );
    expect(shared.connect).toMatchObject({
      APP_OAUTH_CLIENTS: "{}",
      COMPOSIO_API_KEY: "composio-key",
    });
  });

  it("stand in for app OAuth clients only when the store doesn't have them, never when it failed to answer", async () => {
    const absent = await deploySecrets(
      answering(new Error('Secret "APP_OAUTH_CLIENTS" not found'))
    );
    await expect(
      deploySecrets(answering(new Error("Secrets Store is unavailable")))
    ).rejects.toBeInstanceOf(MissingStoreSecretError);
    expect(absent.shared.connect).toMatchObject({ APP_OAUTH_CLIENTS: "{}" });
  });

  it("stand in for app OAuth clients when the deploy left them unbound, the store not having them", async () => {
    const unbound: Env = { ...env };
    Reflect.deleteProperty(unbound, "APP_OAUTH_CLIENTS");
    const { shared } = await deploySecrets(unbound);
    expect(shared.connect).toMatchObject({ APP_OAUTH_CLIENTS: "{}" });
  });

  it("give connect the directory's and the documents' own apps once the store has them, core none, and go on without them", async () => {
    const without = await deploySecrets(env);
    await setStoreSecret(
      env.GOOGLE_DIRECTORY_CLIENT_ID,
      "GOOGLE_DIRECTORY_CLIENT_ID",
      "directory-app.apps.googleusercontent.com"
    );
    await setStoreSecret(
      env.GOOGLE_DIRECTORY_CLIENT_SECRET,
      "GOOGLE_DIRECTORY_CLIENT_SECRET",
      "directory-app-secret"
    );
    await setStoreSecret(
      env.GOOGLE_DOCUMENTS_CLIENT_ID,
      "GOOGLE_DOCUMENTS_CLIENT_ID",
      "documents-app.apps.googleusercontent.com"
    );
    await setStoreSecret(
      env.GOOGLE_DOCUMENTS_CLIENT_SECRET,
      "GOOGLE_DOCUMENTS_CLIENT_SECRET",
      "google-documents-app-secret"
    );
    await setStoreSecret(
      env.MICROSOFT_DOCUMENTS_CLIENT_ID,
      "MICROSOFT_DOCUMENTS_CLIENT_ID",
      "microsoft-documents-app"
    );
    await setStoreSecret(
      env.MICROSOFT_DOCUMENTS_CLIENT_SECRET,
      "MICROSOFT_DOCUMENTS_CLIENT_SECRET",
      "microsoft-documents-app-secret"
    );
    const given = await deploySecrets(env);
    expect({
      without: onboardingAppsIn(without.shared.connect),
      connect: given.shared.connect,
      core: onboardingAppsIn(given.shared.core),
    }).toMatchObject({
      without: [],
      connect: {
        GOOGLE_DIRECTORY_CLIENT_ID: "directory-app.apps.googleusercontent.com",
        GOOGLE_DIRECTORY_CLIENT_SECRET: "directory-app-secret",
        GOOGLE_DOCUMENTS_CLIENT_ID: "documents-app.apps.googleusercontent.com",
        GOOGLE_DOCUMENTS_CLIENT_SECRET: "google-documents-app-secret",
        MICROSOFT_DOCUMENTS_CLIENT_ID: "microsoft-documents-app",
        MICROSOFT_DOCUMENTS_CLIENT_SECRET: "microsoft-documents-app-secret",
      },
      core: [],
    });
  });

  it("give connect each of Grasp's AI provider keys the store has, core none, and leave out the rest", async () => {
    for (const name of aiKeys) {
      // oxlint-disable-next-line no-await-in-loop -- one secret at a time
      await setStoreSecret(env[name], name, `grasp-${name}`);
    }
    const every = await deploySecrets(env);
    await emptyStoreSecret(env.MISTRAL_API_KEY, "MISTRAL_API_KEY");
    const unbound: Env = { ...env };
    Reflect.deleteProperty(unbound, "OPENROUTER_API_KEY");
    const some = await deploySecrets(unbound);

    expect({
      connect: every.shared.connect,
      core: aiKeysIn(every.shared.core),
      some: aiKeysIn(some.shared.connect),
    }).toMatchObject({
      connect: {
        OPENAI_API_KEY: "grasp-OPENAI_API_KEY",
        ANTHROPIC_API_KEY: "grasp-ANTHROPIC_API_KEY",
        MISTRAL_API_KEY: "grasp-MISTRAL_API_KEY",
        OPENROUTER_API_KEY: "grasp-OPENROUTER_API_KEY",
        ELEVENLABS_API_KEY: "grasp-ELEVENLABS_API_KEY",
      },
      core: [],
      some: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ELEVENLABS_API_KEY"],
    });
  });
});

// Sending a platform feature to its provider's usual host is for testing
// on staging. These start from the way it can fail: production's admin
// giving the setting to a client, so what its people are told leaves the
// EU by a var.
describe("the providers a deploy sends to their usual host", () => {
  it("are staging's alone, and only the ones that have a usual host: production gives none, whatever its vars say", () => {
    const named = "kugelaudio, openai, anthropic";
    expect([
      usualHostsOf({ STAGE: "staging", PLATFORM_AI_USUAL_HOSTS: named }),
      usualHostsOf({ STAGE: "production", PLATFORM_AI_USUAL_HOSTS: named }),
      usualHostsOf({ PLATFORM_AI_USUAL_HOSTS: named }),
      usualHostsOf({ STAGE: "Staging", PLATFORM_AI_USUAL_HOSTS: named }),
      usualHostsOf({ STAGE: "staging", PLATFORM_AI_USUAL_HOSTS: "anthropic" }),
      usualHostsOf({ STAGE: "staging" }),
    ]).toStrictEqual([
      "openai",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

// Opening an interview link by its secret alone is for testing on staging.
// These start from the way it can fail: production's admin giving it to a
// client, or a var that isn't exactly "true" giving it anywhere.
describe("whether a deploy opens interview links by their secret alone", () => {
  it('is staging\'s alone, at exactly "true": production gives it to none, whatever its vars say', () => {
    expect([
      interviewLinkOpenOf({ STAGE: "staging", INTERVIEW_LINK_OPEN: "true" }),
      interviewLinkOpenOf({ STAGE: "production", INTERVIEW_LINK_OPEN: "true" }),
      interviewLinkOpenOf({ INTERVIEW_LINK_OPEN: "true" }),
      interviewLinkOpenOf({ STAGE: "Staging", INTERVIEW_LINK_OPEN: "true" }),
      interviewLinkOpenOf({ STAGE: "staging", INTERVIEW_LINK_OPEN: "1" }),
      interviewLinkOpenOf({ STAGE: "staging", INTERVIEW_LINK_OPEN: "TRUE" }),
      interviewLinkOpenOf({ STAGE: "staging", INTERVIEW_LINK_OPEN: "false" }),
      interviewLinkOpenOf({ STAGE: "staging", INTERVIEW_LINK_OPEN: "" }),
      interviewLinkOpenOf({ STAGE: "staging" }),
    ]).toStrictEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
