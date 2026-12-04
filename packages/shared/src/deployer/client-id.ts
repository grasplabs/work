/**
 * What's wrong with a web address staff typed for an organization, in
 * plain words, checked with the same rule the server applies
 * (`newClientIdSchema`), so the form says so as it is typed.
 */
import { z } from "zod";

import { maxInboxNameLength } from "../inbound-mail.ts";
import { newClientIdSchema, reservedClientIds } from "../router.ts";

/** An organization's id, as a change or read of the deployer's names it. */
export const clientIdSchema = z.string().min(1);

/** A change or read of the deployer's naming one organization. */
export const organizationSchema = z.object({ clientId: clientIdSchema });

/**
 * The longest an organization's web address may be: also its inbox's
 * name, which every address the platform makes there must fit beside.
 */
export const maxClientIdLength = maxInboxNameLength;

const allowed = /^[a-z0-9-]*$/u;

/** Why `id` can't be an organization's web address, or null when it can. */
export const clientIdProblem = (id: string): string | null => {
  if (newClientIdSchema.safeParse(id).success) {
    return null;
  }
  if (id === "") {
    return "Give it a web address.";
  }
  if (reservedClientIds.has(id)) {
    return `${id} is reserved for Grasp itself: choose another.`;
  }
  if (!allowed.test(id)) {
    return "Use only lowercase letters, digits and dashes.";
  }
  if (id.length > maxClientIdLength) {
    return `Keep it to ${maxClientIdLength} characters at most.`;
  }
  return "Start and end it with a letter or digit.";
};
