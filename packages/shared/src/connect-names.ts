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

/**
 * What an app is for, in the words the search of the Integrations page finds
 * it by. One word for one thing: a new app takes a tag from here, and a new
 * tag is one none of these says already.
 */
export type CatalogTag =
  | "A/B testing"
  | "Accounting"
  | "AI observability"
  | "AI search"
  | "AI support agents"
  | "API development"
  | "App builder"
  | "Audience data"
  | "Audio"
  | "Brand assets"
  | "Bug reporting"
  | "Business phone"
  | "Calendar"
  | "Chatbots"
  | "CI/CD"
  | "Construction"
  | "Content"
  | "Content management"
  | "Conversation intelligence"
  | "Credit ratings"
  | "CRM"
  | "Customer messaging"
  | "Dashboards"
  | "Data pipelines"
  | "Data quality"
  | "Data visualization"
  | "Databases"
  | "Design"
  | "Design inspiration"
  | "Diagrams"
  | "Digital sales rooms"
  | "Document processing"
  | "Document sharing"
  | "Documentation"
  | "Documents"
  | "E-signature"
  | "Email"
  | "Email marketing"
  | "ERP"
  | "Error monitoring"
  | "Expenses"
  | "Feature flags"
  | "File storage"
  | "Financial research"
  | "Fleet management"
  | "Forms"
  | "Help desk"
  | "HR"
  | "Image generation"
  | "Interface design"
  | "Issue tracking"
  | "Landing pages"
  | "Link management"
  | "Live streaming"
  | "Maps"
  | "Market data"
  | "Market research"
  | "Marketing reports"
  | "Media monitoring"
  | "Meeting notes"
  | "Network monitoring"
  | "Newsletters"
  | "Observability"
  | "Online store"
  | "Order fulfillment"
  | "Order management"
  | "Popups"
  | "Presentations"
  | "Privacy compliance"
  | "Process management"
  | "Product analytics"
  | "Product demos"
  | "Product feedback"
  | "Product management"
  | "Productivity"
  | "Project management"
  | "Proposals"
  | "Reading"
  | "Recruiting"
  | "Sales engagement"
  | "Sales intelligence"
  | "Scheduling"
  | "Screenshots"
  | "Search"
  | "Security"
  | "SEO"
  | "SMS marketing"
  | "Social media"
  | "Source control"
  | "Subscription analytics"
  | "Supply chain security"
  | "Task management"
  | "Team chat"
  | "Time tracking"
  | "Training"
  | "Translation"
  | "UI components"
  | "Uptime monitoring"
  | "User research"
  | "Video"
  | "Video generation"
  | "Voice agents"
  | "Web data"
  | "Web search"
  | "Website builder"
  | "Website translation"
  | "Whiteboard"
  | "Wiki";
