/**
 * The admin's local Secrets Store (Miniflare's), filled with every secret
 * it binds (wrangler.jsonc): for each test (test/secrets-store.ts), and for
 * the browser journeys' admin (test/e2e-seed.ts).
 */
import { env } from "cloudflare:workers";

/** What the local Secrets Store (Miniflare) offers to manage a secret. */
export interface SecretsStoreAdmin {
  create: (value: string) => Promise<string>;
  update: (value: string, id: string) => Promise<string>;
  delete: (id: string) => Promise<void>;
  /** The store's secrets: each one's name, and its id as `metadata.uuid`. */
  list: () => Promise<{ name: string; metadata?: { uuid?: string } }[]>;
}

/** The local Secrets Store's admin API for the secret `binding` names. */
export const adminOf = async (
  binding: SecretsStoreSecret
): Promise<SecretsStoreAdmin> => {
  // SAFETY: Miniflare's local Secrets Store binding answers this method with
  // its admin API, whose methods have these signatures.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const admin = Reflect.get(
    binding,
    "SecretsStoreSecret::admin_api"
  ) as () => Promise<SecretsStoreAdmin>;
  return await admin();
};

/**
 * Every secret the admin reads, with its value: the deployer's token as
 * given.
 */
export const adminSecrets = (tokens: {
  deployer: string;
}): [SecretsStoreSecret, string][] => [
  [env.DEPLOYER_API_TOKEN, tokens.deployer],
  [env.ROUTER_KEY, "test-router-key"],
  [env.CLIENT_KEY, "test-client-key"],
  [env.ADMIN_KEY, "test-admin-key"],
  [env.ENTRA_CLIENT_SECRET, "entra-secret"],
  [env.MICROSOFT_CLIENT_SECRET, "microsoft-secret"],
  [env.GOOGLE_CLIENT_SECRET, "google-secret"],
  [env.COMPOSIO_API_KEY, "composio-key"],
  [env.APP_OAUTH_CLIENTS, "{}"],
  // Grasp's OpenAI and KugelAudio keys, which the platform AI's defaults
  // use; the other providers' empty, as a store nobody put them in reads.
  [env.OPENAI_API_KEY, "grasp-openai-key"],
  [env.KUGELAUDIO_API_KEY, "grasp-kugelaudio-key"],
  [env.ELEVENLABS_API_KEY, ""],
  [env.ANTHROPIC_API_KEY, ""],
  [env.MISTRAL_API_KEY, ""],
  [env.OPENROUTER_API_KEY, ""],
  // The directory's own OAuth apps likewise (test/deploy-context.test.ts).
  [env.GOOGLE_DIRECTORY_CLIENT_ID, ""],
  [env.GOOGLE_DIRECTORY_CLIENT_SECRET, ""],
  [env.MICROSOFT_DIRECTORY_CLIENT_ID, ""],
  [env.MICROSOFT_DIRECTORY_CLIENT_SECRET, ""],
  // Empty, as a store nobody put Stripe's key in reads: a test that
  // reads Stripe sets it (test/admin-billing.test.ts).
  [env.STRIPE_RESTRICTED_KEY, ""],
  // Attio's key likewise (test/admin-crm.test.ts).
  [env.ATTIO_READ_KEY, ""],
  // The alerts' Discord webhook likewise (test/alerts.test.ts).
  [env.DISCORD_ALERTS_WEBHOOK, ""],
];
