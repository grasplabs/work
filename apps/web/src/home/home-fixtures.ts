import type { PendingAction } from "@grasp-os/shared/connect";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingItem } from "@grasp-os/shared/waiting";

// What waits, in Home's tests (home-harness.tsx): a person, an admin, a
// write held for the person's yes from a connection of no vendor Grasp
// knows by name, and an App's message.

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
