// Apart from connect.ts, which re-exports them: the web app reads these in
// its addresses before a page loads, without the rest of the connector
// layer's schemas.

/**
 * Grasp's kinds of app, in the order the Integrations page lists them. Each
 * id is the group's English name, which the web app translates; `Other` is
 * for an app none of the others fits.
 */
export const catalogGroups = [
  "Email and calendar",
  "Files and documents",
  "Chat",
  "CRM",
  "Finance and accounting",
  "HR",
  "Signing",
  "Marketing",
  "Support",
  "Projects and tasks",
  "Forms and surveys",
  "Data and analytics",
  "AI",
  "Commerce",
  "Design and media",
  "Developer tools",
  "Other",
] as const;
export type CatalogGroup = (typeof catalogGroups)[number];

/** A region a vendor keeps accounts in, reached at a server of its own. */
export const catalogRegions = ["EU", "US"] as const;
export type CatalogRegion = (typeof catalogRegions)[number];
