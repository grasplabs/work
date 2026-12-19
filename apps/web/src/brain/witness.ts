import type { Source, Workspace } from "@grasp-os/shared/brain";
import { speakerOf } from "@grasp-os/shared/brain";

/**
 * Who said something, as the company may read it (the prototype's
 * `lib/witness.ts`, by `speakerOf`): their role in their team where five
 * or more in the team have that role, else the team alone, so a label
 * never points at one person. None for what nobody in a team said, such
 * as a document, or where their team is gone.
 */
export const labelOf = (ws: Workspace, source: Source): string | undefined => {
  const speaker = speakerOf(ws.teams, source);
  if (!speaker) {
    return undefined;
  }
  return speaker.role === null
    ? speaker.team.name
    : `${speaker.role}, ${speaker.team.name}`;
};
