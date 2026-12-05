// The secrets connect reads besides those wrangler.jsonc requires, which
// `wrangler types` can't see. Each is optional: connect takes calls without
// them, and whatever needs one fails closed while it is unset. Merged into
// the interface worker-configuration.d.ts generates.
interface __BaseEnv_Env {
  /** Only while rotating: the capability key core signed with before. */
  CAPABILITY_SIGNING_KEY_PREVIOUS?: string;
  /**
   * Seals OAuth tokens (src/vault.ts): 32 random bytes in base64, e.g.
   * `openssl rand -base64 32`. Without it nobody can connect an account.
   */
  TOKEN_ENCRYPTION_KEY?: string;
  /** Only while rotating: the key that sealed tokens before. */
  TOKEN_ENCRYPTION_KEY_PREVIOUS?: string;
  /**
   * Grasp's multi-tenant Entra app for the directory's read-only admin
   * connection (src/providers.ts), apart from Microsoft 365's
   * (`APP_OAUTH_CLIENTS`): Entra puts every scope a person ever granted an
   * app into each token for it.
   */
  MICROSOFT_DIRECTORY_CLIENT_ID?: string;
  MICROSOFT_DIRECTORY_CLIENT_SECRET?: string;
  /**
   * Grasp's multi-tenant Entra app for the documents' read-only admin
   * connection (src/providers.ts), apart for the same reason.
   */
  MICROSOFT_DOCUMENTS_CLIENT_ID?: string;
  MICROSOFT_DOCUMENTS_CLIENT_SECRET?: string;
  /**
   * Grasp's Google OAuth client for the directory's read-only admin
   * connection (src/providers.ts), apart from Google Workspace's
   * (`APP_OAUTH_CLIENTS`) so that disconnecting either leaves the other's
   * grant alone.
   */
  GOOGLE_DIRECTORY_CLIENT_ID?: string;
  GOOGLE_DIRECTORY_CLIENT_SECRET?: string;
  /**
   * Grasp's Google OAuth client for the documents' read-only admin
   * connection (src/providers.ts), apart for the same reason.
   */
  GOOGLE_DOCUMENTS_CLIENT_ID?: string;
  GOOGLE_DOCUMENTS_CLIENT_SECRET?: string;
  /**
   * Grasp's OAuth apps at the apps that aren't suites (src/providers.ts),
   * as JSON: `{"<provider>": {"id": "...", "secret": "..."}}`, by the
   * provider an app's record names. An app without an entry can't be
   * connected with OAuth.
   */
  APP_OAUTH_CLIENTS?: string;
  /**
   * Grasp's key for the client's Composio project (src/composio.ts): lists
   * Composio's toolkits in the catalog. Without it, nothing of Composio is
   * offered or reached.
   */
  COMPOSIO_API_KEY?: string;
  /**
   * The client's own Teams bot (src/channels.ts): its Entra app ID, the
   * client's tenant the app is registered in, and its client secret. Set
   * by hand on staging until the console seals them per client. While any
   * is unset, every channel request is refused as `unconfigured`.
   */
  TEAMS_BOT_ID?: string;
  TEAMS_BOT_TENANT_ID?: string;
  TEAMS_BOT_SECRET?: string;
  /**
   * The client's own Slack app's bot token (`xoxb-…`, src/channels.ts),
   * set by hand on staging until the console seals it per client. While it
   * is unset, every Slack request is refused as `unconfigured`.
   */
  SLACK_BOT_TOKEN?: string;
  /**
   * Grasp's own keys at the AI providers, for platform features
   * (src/ai-providers.ts): each optional, and a provider whose key is unset
   * isn't offered for them. Never the organization's own keys, which are
   * sealed in the database. Given by Grasp's admin to its hosted
   * deployments alone; on-prem leaves them unset.
   */
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  MISTRAL_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  /** Grasp's own ElevenLabs key, for the admin onboarding's speech alone. */
  ELEVENLABS_API_KEY?: string;
  /**
   * For testing only, on a staging deployment: the providers whose
   * platform requests may go to their usual host, not their EU data
   * residency host, comma-separated (`usualHostProviders`, @grasp-os/
   * shared/ai-providers). The admin sets it on core and connect alike;
   * never on production.
   */
  PLATFORM_AI_USUAL_HOSTS?: unknown;
  /**
   * The runtime connect runs on. `workerd` on plain workerd (on-prem): only
   * then may an organization's OpenAI-compatible endpoint be on the
   * deployment's own network, and only at a host `AI_PRIVATE_HOSTS` names
   * (src/ai-endpoint-guard.ts). `cloudflare`, which the deployer sets on
   * every client's connect (apps/deployer/src/hosting/operation.ts): only then
   * are a client's own connectors kept and approved
   * (src/client-connectors.ts), as only Cloudflare enforces a connector
   * isolate's CPU limit. Unset, as in local dev and tests, is neither.
   */
  RUNTIME_PROFILE?: string;
  /**
   * On-prem only: the private hosts an OpenAI-compatible endpoint may be
   * at, comma-separated, each exactly as its URL names it, such as
   * `models.acme.lan,10.0.0.8`. Never a cloud metadata address, whatever
   * it names. Each named host's own address is opened on `AI_NETWORK`
   * alone, the network only AI requests go through; connect's own outbound
   * network (its `globalOutbound`), which every other call goes through,
   * stays public-only, so no connector, MCP server or OAuth endpoint can
   * reach these (src/ai-endpoint-guard.ts).
   */
  AI_PRIVATE_HOSTS?: string;
  /**
   * On-prem only: the AI endpoints' own workerd network, which connect's
   * requests to AI providers and endpoints go through (`aiRoute`,
   * src/ai-providers.ts). It allows public addresses and the address of
   * each host `AI_PRIVATE_HOSTS` names, and nothing else private:
   * `allow = ["public", "10.0.0.8/32"]`, never `"private"`, which would
   * let any name that resolves to a private address through
   * (scripts/workerd-connect-networks.ts). `AI_PROVIDER_ORIGIN` at a
   * private address is one of those hosts, so its address is opened here
   * too. Unset (hosted), they go through connect's own fetch.
   */
  AI_NETWORK?: Fetcher;
  /**
   * On-prem only: the origin every request to a fixed AI provider goes to
   * instead of the provider's own host, its path unchanged and the
   * provider's host in `x-forwarded-host`, such as the deployment's egress
   * proxy, or the e2e stack's fake providers. It must be a host
   * `AI_PRIVATE_HOSTS` names; set anywhere else, every such request is
   * refused (src/ai-providers.ts).
   */
  AI_PROVIDER_ORIGIN?: string;
  /**
   * `none` on workerd and on-prem, which have no Cloudflare jurisdiction:
   * the clock's object is then taken from the plain namespace
   * (src/clock.ts). Unset or any other value means the EU. Never set in
   * wrangler.jsonc.
   */
  DURABLE_OBJECT_JURISDICTION?: string;
  /**
   * On-prem only: the route into the company network, for shared
   * connections an admin marked as reached through it
   * (src/company-network.ts). A workerd network service of its own that
   * allows only the addresses approved for those connections, such as
   * `allow = ["10.0.0.8/32"]`: never `"public"` or `"private"`, and apart
   * from connect's own network and the AI endpoints' (`AI_NETWORK`).
   * Unset, nothing is reached through the company network.
   */
  COMPANY_NETWORK?: Fetcher;
}
