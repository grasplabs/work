import type { PersonaVariant } from "@grasp-os/shared/interview-lab";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** The manner a participant was asked to play a fictional person in. */
export const variantWords: Record<PersonaVariant, MessageDescriptor> = {
  open: msg({ message: "Open", context: "a manner of answering" }),
  reserved: msg`Reserved`,
  distracted: msg`Distracted`,
};
