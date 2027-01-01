import { focusRingText } from "@grasp-os/ui/lib/styles";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { named } from "./about-file.tsx";
import { DocumentMark } from "./document-mark.tsx";
import { useDocuments } from "./documents.ts";
import { workFile } from "./work-files.ts";

// The document a question was about, in the person's bubble: the line that
// names it (about-file.tsx) as its mark and its file's name, pressed to open
// it.

const styles = stylex.create({
  file: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    maxWidth: "100%",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Over the words in a bubble, in the bubble's own ink; pressed, it opens.
  asked: {
    marginBlock: 0,
    marginInline: 0,
    marginBlockEnd: space["1"],
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    cursor: "pointer",
    textAlign: "start",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: "3px",
  },
});

/** The file `quote` names first, where this chat has it, and what else it quotes. */
export const useAboutIn = (
  quote: string | undefined
): { file: ReactNode; quote: string | undefined } => {
  const documents = useDocuments();
  const [line = "", ...rest] = quote?.split("\n") ?? [];
  const document = line.startsWith(named)
    ? documents?.referred(line.slice(named.length))
    : undefined;
  if (documents === undefined || document === undefined) {
    return { file: null, quote };
  }
  const name = workFile(document);
  const others = rest.join("\n").trim();
  return {
    file: (
      <button
        onClick={() => {
          documents.open(document);
        }}
        title={name}
        type="button"
        {...stylex.props(styles.file, styles.asked, focusRingText)}
      >
        <DocumentMark document={document} small />
        <span {...stylex.props(styles.name)}>{name}</span>
      </button>
    ),
    quote: others === "" ? undefined : others,
  };
};
