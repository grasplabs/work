import { isPersonalAttribute } from "@grasp-os/shared/brain-contract";
import type { Vocabulary } from "@grasp-os/shared/brain-contract";

export { attributeRuleOf } from "@grasp-os/shared/brain-contract";

export const emptyVocabulary: Vocabulary = {};

export const isPersonsOwnWordOnly = (
  type: string,
  attribute: string | null | undefined,
  vocabulary: Vocabulary
): boolean =>
  type === "instruction" ||
  type === "preference" ||
  isPersonalAttribute(attribute, vocabulary);
