import type { GraspMemoryAttribute } from "@grasp-os/shared/brain-code";
import type { BrainMemoryAttribute } from "@grasp-os/shared/brain-memories";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// What a memory is filed under, as Grasp names it: read by the Memories
// page (memory-words.tsx) and by the inbox, which lists the facts sources
// disagree on (inbox/conflict-detail.tsx), each in the reader's language.

const attributeLabels: Record<GraspMemoryAttribute, MessageDescriptor> = {
  account_owner: msg({
    message: "Account owner",
    context: "what the Brain remembers about something",
  }),
  availability: msg({
    message: "Availability",
    context: "what the Brain remembers about something",
  }),
  complaint: msg({
    message: "Complaint",
    context: "what the Brain remembers about something",
  }),
  contact: msg({
    message: "Contact",
    context: "what the Brain remembers about something",
  }),
  contract_end: msg({
    message: "Contract end",
    context: "what the Brain remembers about something",
  }),
  contract_value: msg({
    message: "Contract value",
    context: "what the Brain remembers about something",
  }),
  cost: msg({
    message: "Cost",
    context: "what the Brain remembers about something",
  }),
  customer: msg({
    message: "Customer",
    context: "what the Brain remembers about something",
  }),
  deadline: msg({
    message: "Deadline",
    context: "what the Brain remembers about something",
  }),
  decision: msg({
    message: "Decision",
    context: "what the Brain remembers about something",
  }),
  definition: msg({
    message: "Definition",
    context: "what the Brain remembers about something",
  }),
  description: msg({
    message: "Description",
    context: "what the Brain remembers about something",
  }),
  duration: msg({
    message: "Duration",
    context: "what the Brain remembers about something",
  }),
  employer: msg({
    message: "Employer",
    context: "what the Brain remembers about something",
  }),
  evidence: msg({
    message: "Evidence",
    context: "what the Brain remembers about something",
  }),
  expertise: msg({
    message: "Expertise",
    context: "what the Brain remembers about something",
  }),
  feature: msg({
    message: "Feature",
    context: "what the Brain remembers about something",
  }),
  frequency: msg({
    message: "Frequency",
    context: "what the Brain remembers about something",
  }),
  goal: msg({
    message: "Goal",
    context: "what the Brain remembers about something",
  }),
  industry: msg({
    message: "Industry",
    context: "what the Brain remembers about something",
  }),
  instruction: msg({
    message: "Instruction",
    context: "what the Brain remembers about something",
  }),
  language: msg({
    message: "Language",
    context: "what the Brain remembers about something",
  }),
  lead: msg({
    message: "Lead",
    context: "what the Brain remembers about something",
  }),
  location: msg({
    message: "Location",
    context: "what the Brain remembers about something",
  }),
  manager: msg({
    message: "Manager",
    context: "what the Brain remembers about something",
  }),
  member: msg({
    message: "Member",
    context: "what the Brain remembers about something",
  }),
  next_step: msg({
    message: "Next step",
    context: "what the Brain remembers about something",
  }),
  owner: msg({
    message: "Owner",
    context: "what the Brain remembers about something",
  }),
  owns: msg({
    message: "Owns",
    context: "what the Brain remembers about something",
  }),
  preference: msg({
    message: "Preference",
    context: "what the Brain remembers about something",
  }),
  price: msg({
    message: "Price",
    context: "what the Brain remembers about something",
  }),
  promise: msg({
    message: "Promise",
    context: "what the Brain remembers about something",
  }),
  purpose: msg({
    message: "Purpose",
    context: "what the Brain remembers about something",
  }),
  renewal_date: msg({
    message: "Renewal date",
    context: "what the Brain remembers about something",
  }),
  requirement: msg({
    message: "Requirement",
    context: "what the Brain remembers about something",
  }),
  responsibility: msg({
    message: "Responsibility",
    context: "what the Brain remembers about something",
  }),
  role: msg({
    message: "Role",
    context: "what the Brain remembers about something",
  }),
  status: msg({
    message: "Status",
    context: "what the Brain remembers about something",
  }),
  step: msg({
    message: "Step",
    context: "what the Brain remembers about something",
  }),
  supplies: msg({
    message: "Supplies",
    context: "what the Brain remembers about something",
  }),
  synonym: msg({
    message: "Also called",
    context: "what the Brain remembers about something",
  }),
  team: msg({
    message: "Team",
    context: "what the Brain remembers about something",
  }),
  terms: msg({
    message: "Terms",
    context: "what the Brain remembers about something",
  }),
  trigger: msg({
    message: "Trigger",
    context: "what the Brain remembers about something",
  }),
  used_by: msg({
    message: "Used by",
    context: "what the Brain remembers about something",
  }),
  uses: msg({
    message: "Uses",
    context: "what the Brain remembers about something",
  }),
  variant: msg({
    message: "Variant",
    context: "what the Brain remembers about something",
  }),
  wait: msg({
    message: "Wait",
    context: "what the Brain remembers about something",
  }),
};

export const keyLabel = (key: string) =>
  key.charAt(0).toUpperCase() + key.slice(1).replaceAll(/[_-]+/gu, " ");
const isLabeled = (key: string): key is GraspMemoryAttribute =>
  Object.hasOwn(attributeLabels, key);

/** What `attribute` is called, in `i18n`'s language. */
export const attributeLabelOf = (
  attribute: BrainMemoryAttribute,
  i18n: I18n
): string =>
  isLabeled(attribute)
    ? i18n._(attributeLabels[attribute])
    : keyLabel(attribute);
