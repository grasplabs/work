import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import type { OriginalEmail } from "@grasp-os/shared/home-preferences";
import { Link } from "@grasp-os/ui/components/link";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { focusRing, tapTarget, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";

import { useCore } from "../use-core.ts";
import type { MailItem } from "./home-mail-stack.ts";
import { chat, prose } from "./home-mail-styles.ts";
import { keptOriginal, readOriginal } from "./home-originals.ts";

// What they wrote, as the bubble at the start of a mail's card: its first
// lines as the card opens, all of it a press away, and the way to the mail
// itself under it. The words the card came with are there at once. They are
// the mail's own first ones, so the rest of a long mail, read meanwhile,
// comes under them and moves nothing.

const styles = stylex.create({
  // Read first, so in the page's own ink.
  words: { color: colors.foreground },
  /** Its first lines, a few less on a phone, so the reply is in sight. */
  first: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: { default: 8, [media.maxSm]: 6 },
    overflow: "hidden",
  },
  // Under the bubble, on one line: what is left to read, and where it is.
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["4"],
    rowGap: space["1"],
    marginBlockStart: `calc(-1 * ${space["1"]})`,
  },
  all: {
    position: "relative",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    color: {
      default: colors.foreground,
      ":hover": { default: null, [media.hover]: colors.mutedForeground },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/**
 * Whether the words a card came with are all the mail says: they are its
 * first `maxSnippetLength` characters (core's home-brief.ts `snippetOf`),
 * one less where the last would be cut in two.
 */
const isWhole = (snippet: string): boolean =>
  snippet.length < homeBriefLimits.maxSnippetLength - 1;

/**
 * The mail's own words: those the card came with where they are all of it,
 * else read once while Home keeps them (home-originals.ts) and again only
 * when the conversation went on. Undefined until they are there, null when
 * they can't be read.
 */
const useOriginal = ({
  id,
  subject: { entry, state },
}: MailItem): OriginalEmail | null | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{
    id: string;
    state: string;
    mail: OriginalEmail | null;
  }>();
  const { snippet } = entry;
  const whole = snippet !== null && isWhole(snippet);
  const known =
    whole || state === null ? undefined : keptOriginal(core, id, state);
  const answered = read?.id === id && read.state === state;
  const wanted = whole || known !== undefined || answered ? null : state;
  useEffect(() => {
    if (wanted === null) {
      return nothing;
    }
    let current = true;
    const load = async () => {
      const mail = await readOriginal(core, id, wanted);
      if (current) {
        setRead({ id, state: wanted, mail });
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, id, wanted]);
  if (whole) {
    return { text: snippet, truncated: false };
  }
  if (state === null) {
    return null;
  }
  return known ?? (answered ? read.mail : undefined);
};

/** A mail of this many lines is shown whole: cutting it would hide little more than a name. */
const wholeLines = 10;

/** Hears, as `box` is drawn and at every width after, whether its words are a long mail's. */
const watchLong = (box: HTMLElement, onLong: (long: boolean) => void) => {
  const measure = () => {
    const line = Number(getComputedStyle(box).lineHeight.replace("px", ""));
    onLong(box.scrollHeight > wholeLines * line + 1);
  };
  measure();
  const watching = new ResizeObserver(measure);
  watching.observe(box);
  return () => {
    watching.disconnect();
  };
};

/** What can't be shown of a mail, in one line. */
const useMissing = (
  mail: OriginalEmail | null | undefined,
  text: string | null,
  all: boolean
): string | undefined => {
  const { t } = useLingui();
  if (mail !== undefined && text === null) {
    return t`This email can't be opened here. Open it in your mailbox.`;
  }
  if (mail === null) {
    return t`Only the start of this email can be shown here.`;
  }
  return mail?.truncated === true && all
    ? t`This email goes on. Open it in your mailbox to read the rest.`
    : undefined;
};

/** Under the bubble, on one line: the rest of a long mail, the mail in its mailbox, and what can't be shown of it. */
const Under = ({
  wordsId,
  all,
  onAll,
  mailUrl,
  missing,
}: {
  wordsId: string;
  /** Whether all of it is shown; undefined where its first lines are all there is. */
  all: boolean | undefined;
  onAll: (all: boolean) => void;
  mailUrl: string | null;
  missing: string | undefined;
}) => {
  const { t } = useLingui();
  const google =
    mailUrl !== null && new URL(mailUrl).hostname === "mail.google.com";
  return (
    <div {...stylex.props(chat.beside, styles.under)}>
      {all === undefined ? null : (
        <button
          aria-controls={wordsId}
          aria-expanded={all}
          onClick={() => {
            onAll(!all);
          }}
          type="button"
          {...stylex.props(styles.all, focusRing)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          {all ? <Trans>Show less</Trans> : <Trans>Show all</Trans>}
        </button>
      )}
      {mailUrl === null ? null : (
        <Text as="span" color="muted" size="xs">
          <Link external href={mailUrl}>
            {google ? t`Open in Gmail` : t`Open in Outlook`}
          </Link>
        </Text>
      )}
      {missing === undefined ? null : (
        <Text color="muted" size="xs">
          {missing}
        </Text>
      )}
    </div>
  );
};

/**
 * What they wrote. `why`: what Grasp knows of it that the mail doesn't say.
 * Without it, what a long mail asks is said over it in a line; a short one
 * says so itself.
 */
export const Theirs = ({
  item,
  why,
}: {
  item: MailItem;
  why: string | null;
}) => {
  const { t } = useLingui();
  const wordsId = useId();
  const [all, setAll] = useState(false);
  const [measured, setMeasured] = useState(false);
  const mail = useOriginal(item);
  const { state, entry } = item.subject;
  const { from, mailUrl, snippet, summary } = entry;
  // What couldn't be read whole still has its start here; a mail of no
  // words (a picture alone) is for its mailbox to show.
  const said = mail?.text ?? snippet;
  const text = said === "" ? null : said;
  const missing = useMissing(mail, text, all);
  const long = measured || (snippet !== null && !isWhole(snippet));
  const line = why ?? (long || text === null ? summary : null);
  return (
    <>
      {line === null ? null : (
        <div {...stylex.props(chat.beside)}>
          <Text color="muted" size="sm">
            {line}
          </Text>
        </div>
      )}
      {mail !== undefined && text === null ? null : (
        <blockquote {...stylex.props(chat.bubble, chat.theirs, prose.text)}>
          <span {...stylex.props(visuallyHidden)}>
            {from === null ? t`Original email` : t`${from} wrote:`}
          </span>
          {text === null ? (
            <Shimmer>{t`Opening the email…`}</Shimmer>
          ) : (
            <p
              id={wordsId}
              // The conversation went on: other words, measured anew.
              key={state}
              ref={(box) =>
                box === null ? undefined : watchLong(box, setMeasured)
              }
              {...stylex.props(
                prose.text,
                prose.field,
                styles.words,
                long && !all && styles.first
              )}
            >
              {text}
            </p>
          )}
        </blockquote>
      )}
      <Under
        all={long ? all : undefined}
        mailUrl={mailUrl}
        missing={missing}
        onAll={(next) => {
          setAll(next);
          if (!next) {
            // What was read above the button is gone: its first lines come back in sight.
            requestAnimationFrame(() => {
              document
                .querySelector(`#${CSS.escape(wordsId)}`)
                ?.scrollIntoView({ block: "nearest" });
            });
          }
        }}
        wordsId={wordsId}
      />
    </>
  );
};
