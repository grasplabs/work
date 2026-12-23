import {
  tokenMarkers,
  tokenTag,
  tokenTagBytes,
} from "@grasp-os/shared/inbound-mail";
import { coreStartKeyPrefix } from "@grasp-os/shared/workflow-resources";

// The tags workflows' email triggers receive mail at, on the
// organization's inbox (inbound-email.ts, @grasp-os/shared/inbound-mail):
// always one of the trigger's own that nobody can guess, never the name
// its builder gave it, which is only its label (trigger-resources.ts). A
// trigger holds its address while it lives, disabled or not, and gives it
// up as it is deleted; one address is one trigger's (the column's unique
// index), and no other trigger ever gets it: a workflow copied, restored
// or imported takes no triggers with it, and a new trigger gets a new
// address.

/** What the start keys of email trigger `id` start with: then the message's key. */
export const emailKeyPrefix = (id: string): string =>
  `${coreStartKeyPrefix}email:${id}:`;

/**
 * A new email trigger's tag: a token tag, `t-` and 128 random bits, which
 * fits beside any inbox and never takes a run's reply shape (`r-`).
 */
export const randomEmailAddress = (): string =>
  tokenTag(
    tokenMarkers.trigger,
    crypto.getRandomValues(new Uint8Array(tokenTagBytes))
  );
