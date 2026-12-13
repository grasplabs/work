import { statementWords } from "../brain.ts";
import type { NoteQuote } from "../brain.ts";
import { SurfaceLink, SurfaceLinks } from "./surface.tsx";

/**
 * The statements that name a note without being linked to it, each a row
 * of its card that opens where it was said: in quotation marks as someone
 * said them, a team's claim in plain words (`statementWords`).
 */
export const MentionLinks = ({
  mentions,
}: {
  mentions: readonly NoteQuote[];
}) => (
  <SurfaceLinks>
    {mentions.map((mention) => (
      <SurfaceLink
        hash={mention.statementId}
        key={mention.statementId}
        noteId={mention.sourceId}
      >
        {statementWords(mention.statementId, mention.text)}
      </SurfaceLink>
    ))}
  </SurfaceLinks>
);
