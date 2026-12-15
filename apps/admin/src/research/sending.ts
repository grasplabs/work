/**
 * Whether invitations can go out now, as Research checks before it issues
 * or sends one, said the same on the list and on an interview: a new link
 * needs an active interviewer version, the ElevenLabs key and audio
 * storage; an email needs email sending too; sending an invitation again
 * also needs its original version and persona revision to be current. Nothing goes out while
 * interviews are paused.
 */
import type { LabResult, PersonaVersion } from "@grasp-os/shared/interview-lab";

import { formatList } from "../admin/words.ts";

/** What Research reports of the setup invitations need. */
export type InvitationSetup = Extract<
  LabResult,
  { type: "research" }
>["invitationSetup"];

/** What an interview's page knows of sending: the setup, and whether interviews are paused. */
export interface Sending {
  invitationSetup: InvitationSetup;
  paused: boolean;
  versions: string[];
  personas: PersonaVersion[];
}

/** What an invitation needs that this environment lacks. */
export type SendNeed = "version" | "voice" | "audio" | "email";

// Each as it finishes "… needs …".
const needWords: Record<SendNeed, string> = {
  version: "an active interviewer version",
  voice: "the ElevenLabs key",
  audio: "audio storage",
  email: "email sending",
};

/** What a call needs of the setup, whatever the invitation. */
const callNeeds = (setup: InvitationSetup): SendNeed[] => [
  ...(setup.voice ? [] : (["voice"] as const)),
  ...(setup.audio ? [] : (["audio"] as const)),
];

const mailNeeds = (setup: InvitationSetup): SendNeed[] =>
  setup.email ? [] : ["email"];

/** What a new personal link lacks. */
export const linkNeeds = (
  setup: InvitationSetup,
  versions: readonly string[]
): SendNeed[] => [
  ...(versions.length === 0 ? (["version"] as const) : []),
  ...callNeeds(setup),
];

/** What a new email invitation lacks. */
export const emailNeeds = (
  setup: InvitationSetup,
  versions: readonly string[]
): SendNeed[] => [...linkNeeds(setup, versions), ...mailNeeds(setup)];

/** What sending an invitation again lacks: its link keeps its version. */
export const resendNeeds = (setup: InvitationSetup): SendNeed[] => [
  ...callNeeds(setup),
  ...mailNeeds(setup),
];

/** "the ElevenLabs key and email sending". */
export const needsWords = (needs: readonly SendNeed[]): string =>
  formatList(needs.map((need) => needWords[need]));
