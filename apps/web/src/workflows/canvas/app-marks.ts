import type { IconData } from "@grasp-os/ui/lib/icons";

import {
  GoogleLogo,
  HubSpotLogo,
  MicrosoftLogo,
  ShopifyLogo,
  TrustpilotLogo,
} from "../../connections/brand-logos.ts";

// An app's own mark on the canvas (concept/workflow-canvas only), by its
// name as a step names it. A real canvas takes it from the catalog entry
// (`CatalogEntry.logo`); the samples know these. An app with no mark here
// shows its step's kind icon instead, never a letter.

const marks: Readonly<Record<string, IconData>> = {
  outlook: MicrosoftLogo,
  teams: MicrosoftLogo,
  sharepoint: MicrosoftLogo,
  excel: MicrosoftLogo,
  "microsoft 365": MicrosoftLogo,
  hubspot: HubSpotLogo,
  gmail: GoogleLogo,
  "google drive": GoogleLogo,
  "google sheets": GoogleLogo,
  shopify: ShopifyLogo,
  trustpilot: TrustpilotLogo,
};

/** The app's own mark, if the canvas knows it. */
export const markOf = (app: string): IconData | undefined =>
  marks[app.toLowerCase()];
