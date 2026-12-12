import type { AccessEnv } from "@grasp-os/shared/access-token";
import { interviewLabHost } from "@grasp-os/shared/names";

import type { ProviderConfig } from "./providers.ts";

// Research uses dedicated EU credentials, independently of tenant routing.
export const labLocation = "eu-residency";
export const elevenHost = "api.eu.residency.elevenlabs.io";

// In tests and local development the bindings are strings. A deployment
// omits any secret that hasn't been provisioned yet. No customer fallback.
type Secret = string | SecretsStoreSecret;
export interface Settings extends AccessEnv {
  LAB_AGENTS?: Secret;
  LAB_ELEVENLABS_KEY?: Secret;
  LAB_MISTRAL_KEY?: Secret;
  DURABLE_OBJECT_JURISDICTION?: string;
  LAB_ORIGIN?: string;
  VERSION_METADATA?: WorkerVersionMetadata;
  STAGE?: string;
}

export const originOf = (env: Settings): string =>
  env.LAB_ORIGIN ??
  `https://${interviewLabHost(env.STAGE === "staging" ? "staging" : "production")}`;

const readSecret = async (binding?: Secret): Promise<string | undefined> => {
  try {
    const value = (
      typeof binding === "string" ? binding : await binding?.get()
    )?.trim();
    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
};

export const voiceConfig = async (env: Settings): Promise<ProviderConfig> => {
  const [agents, key] = await Promise.all([
    readSecret(env.LAB_AGENTS),
    readSecret(env.LAB_ELEVENLABS_KEY),
  ]);
  return { LAB_AGENTS: agents, LAB_ELEVENLABS_KEY: key };
};
export const reviewConfig = async (env: Settings): Promise<ProviderConfig> => {
  const [agents, key] = await Promise.all([
    readSecret(env.LAB_AGENTS),
    readSecret(env.LAB_MISTRAL_KEY),
  ]);
  return { LAB_AGENTS: agents, LAB_MISTRAL_KEY: key };
};
