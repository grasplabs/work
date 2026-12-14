import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";

import { isBrand } from "../connections/brands.ts";
import { find, integrationsOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";

/** One workspace connector surfaced in the New agent stage (halo and tools list). */
export interface SetupConnector {
  /** `<source>:<id>`, unique across catalog sources. */
  key: string;
  /** Provider or toolkit id, handed to `ProviderMark`. */
  id: string;
  /** Product name as people know it. */
  name: string;
  /** Served logo URL, or null for `ProviderMark`'s brand mark / monogram fallback. */
  logo: string | null;
  /** Whether the workspace or person has a live connection to it. */
  connected: boolean;
}

/** Recognisable workspace connectors preferred for the Step 3 halo, in priority order. */
const recognizableOrder: readonly string[] = [
  "gmail",
  "google-calendar",
  "google",
  "microsoft",
  "outlook",
  "slack",
  "notion",
  "linear",
  "hubspot",
  "github",
  "googledocs",
  "googledrive",
];

const recognizableRank = new Map<string, number>(
  recognizableOrder.map((id, index) => [id, index])
);

/** How prominently a connector belongs in the orbiting halo: lower is earlier. */
const haloRank = (integration: Integration): number => {
  const known = recognizableRank.get(integration.id);
  if (known !== undefined) {
    return known;
  }
  if (isBrand(integration.id)) {
    return recognizableOrder.length;
  }
  return integration.logo === null
    ? recognizableOrder.length + 2
    : recognizableOrder.length + 1;
};

const byHaloRank = (one: Integration, other: Integration): number =>
  haloRank(one) - haloRank(other);

/** Whether `integration` has at least one active working connection. */
const isHealthyConnected = (integration: Integration): boolean =>
  integration.connections.some(({ status }) => status === "active");

/** Maximum connector marks orbiting the Orb on Step 3. */
export const haloConnectorLimit = 5;

/**
 * Selects workspace connectors for the New agent stage: every healthy live
 * connected integration first, followed by enough offered integrations to fill
 * the 5-badge orbiting halo, preferring recognisable workspace apps.
 */
export const pickSetupConnectors = (
  entries: readonly OfferedCatalog["entries"][number][],
  connections: readonly ListedConnection[]
): SetupConnector[] => {
  const ranked = find(integrationsOf(entries, connections));
  const connected: Integration[] = [];
  const offered: Integration[] = [];
  for (const integration of ranked) {
    if (isHealthyConnected(integration)) {
      connected.push(integration);
    } else if (integration.offered) {
      offered.push(integration);
    }
  }
  const sortedConnected = connected.toSorted(byHaloRank);
  const needed = Math.max(0, haloConnectorLimit - sortedConnected.length);
  const sortedOffered =
    needed > 0 ? offered.toSorted(byHaloRank).slice(0, needed) : [];
  return [...sortedConnected, ...sortedOffered].map((integration) => ({
    key: integration.key,
    id: integration.id,
    name: integration.name,
    logo: integration.logo,
    connected: isHealthyConnected(integration),
  }));
};
