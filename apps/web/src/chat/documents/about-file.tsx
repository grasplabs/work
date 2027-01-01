import { Button } from "@grasp-os/ui/components/button";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { focusRingText, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { quoteOf, withQuote } from "../composer/quote.ts";
import { DocumentMark } from "./document-mark.tsx";
import { useDocuments } from "./reader.tsx";
import { workFile } from "./work-files.ts";

// The document a question is about, by its mark and its file's name: in the
// box over an open document, and in the bubble once it is asked. What it is
// called by (work-files.ts `referenceTo`) goes with the question as the first
// line quoted over it (composer/quote.ts), so core keeps it and the model
// reads which document is meant. Its mark tells it from words that are quoted
// and happen to be a document's title.

/** What the line that names a document starts with, in any language. */
const named = "📄 ";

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
  // In the box: under the pointer it shows as one thing, and a press puts the
  // cursor in the words it goes with, as one on them does.
  named: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    marginBlock: "-2px",
    marginInline: "-4px",
    paddingBlock: "2px",
    paddingInline: "4px",
    borderWidth: 0,
    borderRadius: radius.sm,
    font: "inherit",
    color: "inherit",
    cursor: "text",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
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
  // No line of its own for the way out: it is as high as the name.
  wayOut: {
    marginBlock: `calc(-1 * ${space["1"]})`,
    marginInlineStart: "-3px",
  },
  // Lighter than the name it stands after.
  cross: {
    [iconVars.size]: "12px",
    display: "flex",
    color: colors.mutedForeground,
  },
});

/** What the question in the box is about. */
export interface AboutFile {
  name: string;
  /** What the question calls it by. */
  reference: string;
  mark: ReactNode;
  /** Whether an older version of it is the one that is read. */
  older: boolean;
  onRemove: () => void;
}

/** The file in the box, and the way to ask about nothing in particular. */
export const AboutInBox = ({
  about: { name, mark, onRemove },
  onWords,
}: {
  about: AboutFile;
  /** Puts the cursor in the words of the box. */
  onWords: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div data-slot="about-file" {...stylex.props(styles.file)}>
      <button
        onClick={onWords}
        tabIndex={-1}
        type="button"
        {...stylex.props(styles.named)}
      >
        {mark}
        <span {...stylex.props(visuallyHidden)}>
          <Trans>About:</Trans>{" "}
        </span>
        <span title={name} {...stylex.props(styles.name)}>
          {name}
        </span>
      </button>
      <Button
        aria-label={t`Don't ask about ${name}`}
        onClick={() => {
          onRemove();
          onWords();
        }}
        size="icon-xs"
        style={styles.wayOut}
        variant="ghost"
      >
        <span {...stylex.props(styles.cross)}>
          <Icon icon={XIcon} />
        </span>
      </Button>
    </div>
  );
};

/** `question` about the document called by `reference`, whatever else it quotes. */
export const askedAbout = (question: string, reference: string): string => {
  const { quote, words } = quoteOf(question);
  return withQuote(words, `${named}${reference}`, quote);
};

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
