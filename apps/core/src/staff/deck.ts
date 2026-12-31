import type { AuditActor } from "@grasp-os/shared/audit";
import {
  adminDeckMaxBytes,
  adminDeckMaxSkewMs,
  adminDeckPurpose,
  adminDeckRequestSchema,
} from "@grasp-os/shared/opportunity-deck";

import { appendAuditEvent } from "../audit/outbox.ts";
import { organizationId } from "../auth/membership-sql.ts";
import { adminAsked } from "../http/console-signed.ts";
import { deckSourcesFor } from "../onboarding/opportunity-deck.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";

// The opportunity deck asked for from Grasp's admin
// (`@grasp-os/shared/opportunity-deck`, which lists what can go wrong):
// a new one is owed to the onboarding's alarm, which puts it together in
// the background (the store's `deckNext`), and the admin reads where it
// stands until it is in.
//
// - Only the admin's request signed for this purpose with this company's
//   key reaches it (http/console-signed.ts); anything else is 401 or 403.
// - Grasp's staff act here only while the company lets them in
//   (auth/staff-access.ts), checked again by the alarm before it begins.
// - A deck shown though what it was made from changed (a take-back, a
//   redraw, a list saved, a dismissal): whenever one is kept and read or
//   described, what it would be made from now is read and the store
//   forgets one made from anything else (`deckView`). A look while one is
//   being made reads none of it, so the page's polling stays cheap.
// - A read is on the audit record before the deck leaves.

/**
 * The admin's request about the opportunity deck: 200 with where it
 * stands, once the request is signed, fresh and well formed and the
 * company lets Grasp's staff in. An unsigned request, or one signed
 * otherwise, is 401; one too large, stale or malformed, or made while the
 * company keeps Grasp out, 403; anything but a `POST` a path core
 * doesn't serve.
 */
export const adminDeckResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  const asked = await adminAsked(request, env, requestId, {
    purpose: adminDeckPurpose,
    schema: adminDeckRequestSchema,
    maxBytes: adminDeckMaxBytes,
    maxSkewMs: adminDeckMaxSkewMs,
    needsStaffAccess: true,
    refusedAs: "admin.deck.refused",
  });
  if (asked instanceof Response) {
    return asked;
  }
  const by: AuditActor = {
    type: "staff",
    userId: asked.staff.email,
    via: "console",
  };
  const store = onboardingStore(env);
  const first =
    asked.ask.kind === "make"
      ? await store.askDeck(asked.staff.email, by)
      : await store.deckView();
  const view =
    first.madeAt !== null &&
    (asked.ask.kind === "read" || first.making === null)
      ? await store.deckView(await deckSourcesFor(env, asked.staff.email))
      : first;
  // Only a read hands the deck over: a make, and the page looking where it
  // stands while one is made, get where it stands and none of it.
  if (asked.ask.kind !== "read") {
    return Response.json(
      { ...view, deck: null },
      { headers: { "cache-control": "no-store" } }
    );
  }
  if (view.deck !== null) {
    // On record before it is read; a log that can't take it fails the read.
    await appendAuditEvent(env, {
      actor: by,
      action: "admin.opportunity_deck.read",
      target: { type: "organization", id: organizationId },
      requestId,
      detail: {},
    });
  }
  return Response.json(view, { headers: { "cache-control": "no-store" } });
};
