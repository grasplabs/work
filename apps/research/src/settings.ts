import type { AccessEnv } from "@grasp-os/shared/access-token";
import { interviewLabHost } from "@grasp-os/shared/names";

import type { ProviderConfig } from "./providers.ts";

// Research uses dedicated EU credentials, independently of tenant routing.
export const labLocation = "eu-residency";
export const elevenHost = "api.eu.residency.elevenlabs.io";

// In tests and local development the bindings are strings. A deployment
// omits any secret that hasn't been provisioned yet. No customer fallback.
// The interviewer versions are the study's own data, which staff add in
// the admin (src/versions.ts), and Turnstile's site key a public var.
type Secret = string | SecretsStoreSecret;
export interface Settings extends AccessEnv {
  RESEARCH_AUDIO?: R2Bucket;
  LAB_TURNSTILE_SECRET?: Secret;
  LAB_TURNSTILE_SITE_KEY?: string;
  RESEARCH_MAIL?: {
    send: (message: EmailMessageBuilder) => Promise<EmailSendResult>;
  };
  LAB_ELEVENLABS_KEY?: Secret;
  LAB_MISTRAL_KEY?: Secret;
  DURABLE_OBJECT_JURISDICTION?: string;
  LAB_ORIGIN?: string;
  VERSION_METADATA?: WorkerVersionMetadata;
  STAGE?: string;
}

export const stageOf = (env: Settings) =>
  env.STAGE === "staging" ? "staging" : "production";
export const originOf = (env: Settings): string =>
  env.LAB_ORIGIN ?? `https://${interviewLabHost(stageOf(env))}`;

// Distinguish a missing key from a temporary Secrets Store failure when
// telling staff how to restore access to the agent list.
export const loadSecret = async (
  binding?: Secret
): Promise<string | undefined> => {
  const value = typeof binding === "string" ? binding : await binding?.get();
  const secret = value?.trim();
  return secret === "" ? undefined : secret;
};

export const readSecret = async (
  binding?: Secret
): Promise<string | undefined> => {
  try {
    return await loadSecret(binding);
  } catch {
    return undefined;
  }
};

export const voiceConfig = async (env: Settings): Promise<ProviderConfig> => ({
  LAB_ELEVENLABS_KEY: await readSecret(env.LAB_ELEVENLABS_KEY),
});
export const reviewConfig = async (env: Settings): Promise<ProviderConfig> => ({
  LAB_MISTRAL_KEY: await readSecret(env.LAB_MISTRAL_KEY),
});
