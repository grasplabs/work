/**
 * The opportunity deck from the admin (`@grasp-os/shared/opportunity-deck`,
 * which lists what can go wrong): staff ask a company's core to put the
 * deck together, which its onboarding does in the background, and read
 * where it stands until it is in; then the page draws it as one HTML file
 * (src/clients/deck-html.ts) to present or print. The admin asks as it
 * asks for the kickoff (src/clients/kickoff.ts): through the router
 * (src/clients/admin-call.ts), signed with the key both derive from that
 * client's admin call secret for this purpose alone, naming the staff member
 * Access let in, whom core's audit log records.
 *
 * The admin keeps nothing of it: the deck goes to the staff member's
 * browser, which saves the file, and nowhere else. Nothing is sent to the
 * company.
 */
import "@tanstack/react-start/server-only";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import type { Staff } from "@grasp-os/shared/deployer/access-token";
import { toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  adminDeckAskSchema,
  adminDeckPath,
  adminDeckPurpose,
  adminDeckViewSchema,
} from "@grasp-os/shared/opportunity-deck";
import type {
  AdminDeckRequest,
  AdminDeckView,
} from "@grasp-os/shared/opportunity-deck";
import {
  olderStaffOutCode,
  staffAccessOffCode,
} from "@grasp-os/shared/org-settings";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { z } from "zod";

import { adminCallOf } from "./admin-call.ts";

/** How long the company's core may take: an ask is only owed, a read only read. */
export const deckTimeoutMs = 30_000;

/** What staff ask of the deck, for one organization. */
export const deckInputSchema = z.object({
  clientId: z.string().min(1).max(63),
  ask: adminDeckAskSchema,
});

/**
 * Why the deck couldn't be asked for or read, as the page words it:
 * - `not_deployed`: the company has no core to ask yet;
 * - `shut_out`: the company keeps Grasp's staff out now;
 * - `older_release`: its core, of a release before the switch, keeps
 *   Grasp's staff out while no staff window is open;
 * - `refused`: its core turned the request away;
 * - `not_answered`: the request failed or took too long.
 */
export type DeckRefusal =
  | "not_deployed"
  | "shut_out"
  | "older_release"
  | "refused"
  | "not_answered";

/** What the page gets back. */
export type DeckAnswer =
  | { view: AdminDeckView; refused: null }
  | { view: null; refused: DeckRefusal };

const refusal = (refused: DeckRefusal): DeckAnswer => ({ view: null, refused });

const encoder = new TextEncoder();

/** Core's error code in an answer that isn't OK, if it gave one. */
const codeOf = async (response: Response): Promise<string | null> => {
  try {
    const body: unknown = await response.json();
    const parsed = z.object({ code: z.string() }).safeParse(body);
    return parsed.success ? parsed.data.code : null;
  } catch {
    return null;
  }
};

/**
 * What `staff` asked of client `clientId`'s deck, as its core answered:
 * where it stands after it, or why not. Never throws for an answer that
 * didn't come.
 */
export const askDeck = async (
  env: Env,
  staff: Pick<Staff, "email">,
  input: z.input<typeof deckInputSchema>
): Promise<DeckAnswer> => {
  const { clientId, ask } = deckInputSchema.parse(input);
  const core = await adminCallOf(env, clientId);
  if (core === null) {
    return refusal("not_deployed");
  }
  const request: AdminDeckRequest = {
    sentAt: new Date().toISOString(),
    staff: { email: staff.email },
    ask,
  };
  const body = JSON.stringify(request);
  const key = await hkdfHmacKey(core.callSecret, adminDeckPurpose, ["sign"]);
  const signature = toHex(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)))
  );
  const limit = deadline(deckTimeoutMs);
  try {
    return await Promise.race([
      (async (): Promise<DeckAnswer> => {
        const response = await core.address.fetch(
          `${core.address.origin}${adminDeckPath}`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [platformUpdateSignatureHeader]: signature,
            },
            body,
            // Never followed: a redirect would send the signed body wherever
            // it points.
            redirect: "manual",
            signal: limit.signal,
          }
        );
        if (!response.ok) {
          const code = await codeOf(response);
          if (code === staffAccessOffCode) {
            return refusal("shut_out");
          }
          if (code === olderStaffOutCode) {
            return refusal("older_release");
          }
          return refusal(
            response.status === 401 || response.status === 403
              ? "refused"
              : "not_answered"
          );
        }
        const view = adminDeckViewSchema.safeParse(
          await response.json().catch(() => null)
        );
        return view.success
          ? { view: view.data, refused: null }
          : refusal("not_answered");
      })(),
      whenAborted(limit.signal),
    ]);
  } catch {
    log.warn("admin.deck_unanswered", {
      clientId,
      kind: ask.kind,
      error: limit.stopped() === "timeout" ? "timeout" : "no_answer",
    });
    return refusal("not_answered");
  } finally {
    limit.clear();
  }
};
