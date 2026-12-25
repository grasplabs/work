/**
 * The local Secrets Store (Miniflare's), filled with every secret the
 * deployer binds (wrangler.jsonc), and the admin's own where the admin
 * runs beside it: for each test (test/secrets-store.ts), and for the
 * browser journeys' Worker (apps/admin/test/e2e-seed.ts).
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

/** Whether `binding` is a Secrets Store secret's binding. */
const isSecret = (binding: unknown): binding is SecretsStoreSecret =>
  typeof binding === "object" && binding !== null && "get" in binding;

/**
 * The admin's own secrets, where its tests run it beside the deployer:
 * empty, as a store nobody put them in reads; a test that reads Stripe
 * or Attio sets its key (apps/admin/test/admin-billing.test.ts,
 * admin-crm.test.ts).
 */
const adminOwnSecrets = (): [SecretsStoreSecret, string][] =>
  ["STRIPE_RESTRICTED_KEY", "ATTIO_READ_KEY"].flatMap(
    (name): [SecretsStoreSecret, string][] => {
      const binding: unknown = Reflect.get(env, name);
      return isSecret(binding) ? [[binding, ""]] : [];
    }
  );

/**
 * Every secret the deployer reads, with its value, the deployer's token as
 * given, and the admin's own where it runs beside it.
 */
export const adminSecrets = (tokens: {
  deployer: string;
}): [SecretsStoreSecret, string][] => [
  [env.DEPLOYER_API_TOKEN, tokens.deployer],
  [env.ROUTER_KEY, "test-router-key"],
  [env.CLIENT_KEY, "test-client-key"],
  [env.ADMIN_KEY, "test-admin-key"],
  [env.APP_OAUTH_CLIENTS, "{}"],
  // Grasp's OpenAI key, which the platform AI's opportunity map uses; the
  // other providers' empty, as a store nobody put them in reads.
  [env.OPENAI_API_KEY, "grasp-openai-key"],
  [env.ELEVENLABS_API_KEY, ""],
  [env.ANTHROPIC_API_KEY, ""],
  [env.MISTRAL_API_KEY, ""],
  [env.OPENROUTER_API_KEY, ""],
  // The directory's and the documents' own OAuth apps likewise
  // (test/deploy-context.test.ts).
  [env.GOOGLE_DIRECTORY_CLIENT_ID, ""],
  [env.GOOGLE_DIRECTORY_CLIENT_SECRET, ""],
  [env.MICROSOFT_DIRECTORY_CLIENT_ID, ""],
  [env.MICROSOFT_DIRECTORY_CLIENT_SECRET, ""],
  [env.GOOGLE_DOCUMENTS_CLIENT_ID, ""],
  [env.GOOGLE_DOCUMENTS_CLIENT_SECRET, ""],
  [env.MICROSOFT_DOCUMENTS_CLIENT_ID, ""],
  [env.MICROSOFT_DOCUMENTS_CLIENT_SECRET, ""],
  // logo.dev's key likewise (test/deploy-context.test.ts).
  [env.LOGO_DEV_SECRET_KEY, ""],
  [env.LINKUP_API_KEY, ""],
  [env.LINKUP_EU_ZDR_APPROVED_KEY_SHA256, ""],
  // Empty, as a store nobody put it in reads: a test of the alerts'
  // Discord webhook sets it (apps/admin/test/alerts.test.ts).
  [env.DISCORD_ALERTS_WEBHOOK, ""],
  ...adminOwnSecrets(),
];
