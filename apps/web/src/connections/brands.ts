import type { OrganizationProviderId } from "@grasp-os/shared/ai-providers";
import type { IconData } from "@grasp-os/ui/lib/icons";

import { BrandGitHub } from "../frame/brands.ts";
import {
  AnthropicLogo,
  AttioLogo,
  BlitzLogo,
  CanvaLogo,
  GmailLogo,
  GoogleCalendarLogo,
  GoogleLogo,
  HubSpotLogo,
  LemlistLogo,
  LinearLogo,
  MicrosoftLogo,
  MistralLogo,
  NotionLogo,
  OpenAiLogo,
  OpenRouterLogo,
  OutlookLogo,
  SentryLogo,
} from "./brand-logos.ts";

// The marks the product draws itself, for Grasp's own connectors: core
// serves no logo for them (their `CatalogEntry.logo` is null). Keyed by
// the connector's id, the one thing that
// picks one (provider-mark.tsx); Recommended draws a suite's beside its
// reason. The suites' marks are the ones sign-in draws (brand-logos.ts).

/** Suites whose catalog provider ID differs from the connector's directory and contract ID. */
export const suiteByServer: ReadonlyMap<
  string,
  { provider: string; label: string }
> = new Map([
  ["google-workspace", { provider: "google", label: "Google Workspace" }],
  ["microsoft-365", { provider: "microsoft", label: "Microsoft 365" }],
]);

/** The mark of each of Grasp's own connectors, by its id, and the name its company goes by. */
const suites = {
  microsoft: { logo: MicrosoftLogo, name: "Microsoft" },
  google: { logo: GoogleLogo, name: "Google" },
} as const satisfies Record<string, { logo: IconData; name: string }>;

/**
 * Each mark the product draws, by the connector's id exactly:
 * the suites', the built-ins' that serve their vendor's MCP server, and
 * HubSpot's for a HubSpot connection the catalog doesn't list (core serves
 * its logo only with the catalog), as #2503 draws it.
 */
export const brands = {
  ...suites,
  gmail: { logo: GmailLogo, name: "Gmail" },
  "google-calendar": { logo: GoogleCalendarLogo, name: "Google Calendar" },
  outlook: { logo: OutlookLogo, name: "Outlook" },
  linear: { logo: LinearLogo, name: "Linear" },
  notion: { logo: NotionLogo, name: "Notion" },
  sentry: { logo: SentryLogo, name: "Sentry" },
  canva: { logo: CanvaLogo, name: "Canva" },
  github: { logo: BrandGitHub, name: "GitHub" },
  attio: { logo: AttioLogo, name: "Attio" },
  blitz: { logo: BlitzLogo, name: "Blitz API" },
  lemlist: { logo: LemlistLogo, name: "lemlist" },
  hubspot: { logo: HubSpotLogo, name: "HubSpot" },
} as const;

/** A connector with a mark of its own. */
export type Brand = keyof typeof brands;

/** The mark of each AI provider a company brings its own key for; an OpenAI-compatible endpoint has none of its own. */
export const aiProviderLogos: Partial<
  Record<OrganizationProviderId, IconData>
> = {
  anthropic: AnthropicLogo,
  openai: OpenAiLogo,
  mistral: MistralLogo,
  openrouter: OpenRouterLogo,
};

/** Whether the product has its own mark for the connector `id`, by that id exactly. */
export const isBrand = (id: string): id is Brand => Object.hasOwn(brands, id);
