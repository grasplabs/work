import type {
  ListedConnection,
  OfferedCatalog,
  PendingAction,
} from "@grasp-os/shared/connect";
import type { HomeBriefCard } from "@grasp-os/shared/home-brief";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingItem } from "@grasp-os/shared/waiting";

// What waits, in Home's tests (home-harness.tsx): a person, an admin, a
// write held for the person's yes from a connection of no vendor Grasp
// knows by name, and an App's message; a notice of the person's brief, and
// the connections they use, of no vendor Grasp knows by name either.

export const at = "2026-11-17T09:00:00.000Z";

export const person: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna Jansen",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-01T09:00:00.000Z",
};

export const admin: Identity = { ...person, role: "admin" };

const app = appIdSchema.parse("app-invoices");

/** A write an App holds for the person's yes, as connect lists it. */
export const heldAction = (
  more: Partial<PendingAction> = {}
): PendingAction => ({
  id: "write-1",
  subject: { type: "app", appId: app },
  appVersion: 3,
  mode: "interactive",
  context: { type: "app", appId: app },
  permissionId: "permission-1",
  connectionId: "connection-1",
  connectionName: "Custom ERP (ops@acme.test)",
  resource: null,
  action: "create_invoice",
  description: { title: "Create an invoice", fields: [], complete: true },
  idempotencyKey: "key-1",
  input: '{"amount":42}',
  inputHash: "a".repeat(64),
  requestedAt: at,
  binding: null,
  ...more,
});

/** The held write `action`, as Home's feed lists it, from a connection of any vendor's. */
export const heldWrite = (
  action: PendingAction = heldAction()
): WaitingItem => ({
  kind: "heldWrite",
  id: `heldWrite:${action.id}`,
  at,
  urgent: true,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: ["approve", "decline"],
  action,
  source: {
    id: "custom-erp-mcp",
    name: "Custom ERP",
    logo: null,
    account: "ops@acme.test",
  },
});

/** An App's message to the person: something to know, dismissed rather than decided. */
export const appMessage = (id: string, title: string): WaitingItem => ({
  kind: "appMessage",
  id: `appMessage:${id}`,
  at,
  urgent: false,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: [],
  notification: {
    id,
    type: "app_message",
    app,
    appName: "Invoices",
    title,
    body: "Three invoices are overdue.",
    at,
    read: false,
  },
});

/** A notice the person's Home brief wrote, from a connector of no vendor Grasp knows by name. */
export const briefCard = (
  id: string,
  title: string,
  more: Partial<HomeBriefCard> = {}
): HomeBriefCard => ({
  id,
  dayKey: "2026-11-17",
  kind: "notice",
  connectionId: "connection-crm",
  source: {
    id: "custom-crm-mcp",
    name: "Custom CRM",
    logo: null,
    account: "sales@acme.test",
  },
  sourceUrl: "https://crm.example.test/deals/7",
  title,
  summary: "The renewal is due on Friday and the contract is unsigned.",
  payload: { facts: [{ label: "Stage", value: "Negotiation" }] },
  status: "open",
  snoozeUntil: null,
  feedback: null,
  createdAt: at,
  updatedAt: at,
  ...more,
});

/** A connection the person uses, active, as core lists it. */
export const connection = (
  id: string,
  provider: string,
  more: Partial<ListedConnection> = {}
): ListedConnection => ({
  id,
  source: "connector",
  provider,
  name: provider,
  scope: "personal",
  status: "active",
  ownerUserId: person.userId,
  connectedBy: person.userId,
  connectedByName: person.name,
  accountName: null,
  createdAt: at,
  ...more,
});

/** The catalog's entry for a connector of the company's own, by `id`. */
export const catalogEntry = (
  id: string,
  name: string
): OfferedCatalog["entries"][number] => ({
  source: "connector",
  id,
  name,
  categories: [],
  toolCount: null,
  logo: null,
  description: null,
  group: "Other",
  auth: "managed",
  offered: true,
});
