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
import { useNarrow } from "../use-narrow.ts";
import type { MailItem } from "./home-mail-stack.ts";
import { chat, prose } from "./home-mail-styles.ts";
import { firstLines } from "./home-mail-words.ts";
import { keptOriginal, readOriginal } from "./home-originals.ts";

// What they wrote, as the bubble at the start of a mail's card: its first
// lines as the card opens, all of it a press away, and the way to the mail
// itself under it. The words the card came with are there at once. They are
// the mail's own first ones, so the rest of a long mail, read meanwhile,
// comes under them and moves nothing.

const styles = stylex.create({
  // Read first, so in the page's own ink.
  words: { color: colors.foreground },
  // Under the bubble, on one line: what is left to read, and where it is.
  under: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["4"],
    rowGap: space["1"],
    marginBlockStart: `calc(-1 * ${space["1"]})`,
  },
  opening: { color: colors.mutedForeground },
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

/** How a mail is folded beside the list, and on a phone, where the reply would be far below it. */
const folds = {
  wide: { letters: 72, kept: 8, whole: 10 },
  narrow: { letters: 28, kept: 6, whole: 10 },
} as const;

/**
 * The mail's own words: those the card came with where they are all of it,
 * else read once while Home keeps them (home-originals.ts) and again only
 * when the conversation went on. Undefined until they are there, null when
 * they can't be read.
 */
const useOriginal = ({
  id,
  subject: { complete, entry, state },
}: MailItem): OriginalEmail | null | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{
    id: string;
    state: string;
    mail: OriginalEmail | null;
  }>();
  const { snippet } = entry;
  // Core says so: how long they are alone doesn't (`BriefItem.complete`).
  const whole = snippet !== null && complete === true;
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

/** What can't be shown of a mail, in one line. */
const useMissing = (
  mail: OriginalEmail | null | undefined,
  text: string | null
): string | undefined => {
  const { t } = useLingui();
  if (mail !== undefined && text === null) {
    return t`This email can't be opened here. Open it in your mailbox.`;
  }
  if (mail === null) {
    return t`Only the start of this email can be shown here.`;
  }
  return mail?.truncated === true
    ? t`This email goes on. Open it in your mailbox to read the rest.`
    : undefined;
};

/**
 * How much of a long mail is shown: its first lines, all of it asked for
 * but still on its way, or all there is.
 */
type Shown = "first" | "opening" | "all";

/** The press that shows the rest of a long mail: while that is on its way it says so, in its own place, and pressed again leaves it. */
const ShowAll = ({
  wordsId,
  shown,
  onAll,
}: {
  wordsId: string;
  shown: Shown;
  onAll: (all: boolean) => void;
}) => {
  const { t } = useLingui();
  return (
    <button
      aria-controls={wordsId}
      aria-expanded={shown === "all"}
      onClick={() => {
        onAll(shown === "first");
      }}
      type="button"
      {...stylex.props(
        styles.all,
        shown === "opening" && styles.opening,
        focusRing
      )}
    >
      <span aria-hidden="true" {...stylex.props(tapTarget)} />
      {shown === "opening" ? <Shimmer>{t`Opening the rest…`}</Shimmer> : null}
      {shown === "all" ? <Trans>Show less</Trans> : null}
      {shown === "first" ? <Trans>Show all</Trans> : null}
    </button>
  );
};

/** Under the bubble, on one line: the rest of a long mail, the mail in its mailbox, and what can't be shown of it. */
const Under = ({
  wordsId,
  shown,
  onAll,
  mailUrl,
  missing,
}: {
  wordsId: string;
  /** Undefined for a mail that isn't long. */
  shown: Shown | undefined;
  onAll: (all: boolean) => void;
  mailUrl: string | null;
  missing: string | undefined;
}) => {
  const { t } = useLingui();
  const google =
    mailUrl !== null && new URL(mailUrl).hostname === "mail.google.com";
  return (
    <div {...stylex.props(chat.beside, styles.under)}>
      {shown === undefined ? null : (
        <ShowAll onAll={onAll} shown={shown} wordsId={wordsId} />
      )}
      {mailUrl === null ? null : (
        <Text as="span" color="muted" size="xs">
          <Link external href={mailUrl}>
            {google ? t`Open in Gmail` : t`Open in Outlook`}
          </Link>
        </Text>
      )}
      {missing === undefined ? null : (
        <Text as="span" color="muted" size="xs">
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
  const narrow = useNarrow();
  const wordsId = useId();
  const [asked, setAsked] = useState(false);
  const mail = useOriginal(item);
  const { from, mailUrl, snippet, summary } = item.subject.entry;
  // What couldn't be read whole still has its start here; a mail of no
  // words (a picture alone) is for its mailbox to show.
  const said = mail?.text ?? snippet;
  const text = said === "" ? null : said;
  const missing = useMissing(mail, text);
  const first =
    text === null
      ? undefined
      : firstLines(text, narrow ? folds.narrow : folds.wide);
  let shown: Shown = "first";
  if (asked) {
    shown = mail === undefined ? "opening" : "all";
  }
  const heard: Readonly<Record<Shown, string>> = {
    first: "",
    opening: t`Opening the rest…`,
    all: missing ?? t`All of the email is shown.`,
  };
  const line = why ?? (first !== undefined || text === null ? summary : null);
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
              {...stylex.props(prose.text, prose.field, styles.words)}
            >
              {first === undefined || shown === "all" ? text : `${first}…`}
            </p>
          )}
        </blockquote>
      )}
      <Under
        mailUrl={mailUrl}
        missing={missing}
        onAll={(next) => {
          setAsked(next);
          if (!next) {
            // What was read above the button is gone: its first lines come back in sight.
            requestAnimationFrame(() => {
              document
                .querySelector(`#${CSS.escape(wordsId)}`)
                ?.scrollIntoView({ block: "nearest" });
            });
          }
        }}
        shown={first === undefined ? undefined : shown}
        wordsId={wordsId}
      />
      {/* Always there, so what comes of asking for the rest is heard as it comes. */}
      <output {...stylex.props(visuallyHidden)}>{heard[shown]}</output>
    </>
  );
};
