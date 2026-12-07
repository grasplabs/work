import type { AuditActor } from "@grasp-os/shared/audit";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import {
  adminDeckMaxBytes,
  adminDeckMaxSkewMs,
  adminDeckPurpose,
  adminDeckRequestSchema,
} from "@grasp-os/shared/opportunity-deck";
import {
  orgSettingsErrors,
  staffAccessOffCode,
} from "@grasp-os/shared/org-settings";

import { appendAuditEvent } from "./audit-outbox.ts";
import { organizationId } from "./auth/auth.ts";
import { adminSigned } from "./console-signed.ts";
import { errorResponse } from "./errors.ts";
import { deckSourcesFor } from "./onboarding/opportunity-deck.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";
import { staffAccessOn } from "./staff-access.ts";

// The opportunity deck asked for from Grasp's admin
// (`@grasp-os/shared/opportunity-deck`, which lists what can go wrong):
// a new one is owed to the onboarding's alarm, which puts it together in
// the background (the store's `deckNext`), and the admin reads where it
// stands until it is in.
//
// - Only the admin's request signed for this purpose with this company's
//   key reaches it (console-signed.ts); anything else is 401 or 403.
// - Grasp's staff act here only while the company lets them in
//   (staff-access.ts), checked again by the alarm before it begins.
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
  if (request.method !== "POST") {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const asked = await adminSigned(request, env, {
    purpose: adminDeckPurpose,
    schema: adminDeckRequestSchema,
    maxBytes: adminDeckMaxBytes,
    maxSkewMs: adminDeckMaxSkewMs,
  });
  if (typeof asked === "string") {
    log.info("admin.deck.refused", { reason: asked });
    return asked === "unsigned" || asked === "bad_signature"
      ? errorResponse(401, authErrors.create("auth.unauthenticated"), requestId)
      : errorResponse(
          403,
          requestErrors.create("request.forbidden"),
          requestId
        );
  }
  if (!(await staffAccessOn(env))) {
    log.info("admin.deck.refused", { reason: "staff_not_let_in" });
    return errorResponse(
      403,
      orgSettingsErrors.create(staffAccessOffCode),
      requestId
    );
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
