import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { TopError } from "../frame/top-error.tsx";
import { Actions, Page, Quiet, Words } from "./calm.tsx";
import { DitherOver } from "./frame.tsx";
import { budgetMinutes } from "./progress.ts";
import { useWelcomeDirection } from "./welcome-direction.ts";
import type { WelcomeDirection } from "./welcome-direction.ts";
import { welcomeLayouts } from "./welcome-layouts.tsx";

// The start of the interview, once their language is picked
// (language-step.tsx): one screen, one decision, agree and start. Stephen,
// the title, one short paragraph, the one button and "Not right now", and
// the line on their answers, whose last words, underlined, open what
// becomes of them in a dialog; how they stand is welcome-layouts.tsx's.
// Then the way out of it, in as few words as honestly do: "Not now" offers
// a time to be reminded. And the pause in the conversation, which keeps the
// place and the minutes.

const styles = stylex.create({
  screen: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // The promises: a list in the dialog's words, its dots lined up at the start.
  list: {
    marginBlock: 0,
    paddingInlineStart: space["5"],
    listStyleType: "disc",
    display: "grid",
    gap: space["2"],
    // The dialog's own description: its size, quieter than the title, so
    // the title leads. Lines run its width; only a lone last word is kept
    // from standing alone.
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  // The yes and "Not right now": one over the other at full width on a phone, else side by side.
  reply: {
    display: "flex",
    flexDirection: { default: "column", [media.sm]: "row" },
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["2"],
    width: "100%",
  },
  replyCentred: { justifyContent: "center" },
  // Both presses in one pill, as the controls of a call stand; on a phone one over the other, with no pill.
  replyBar: {
    width: { default: "100%", [media.sm]: "auto" },
    columnGap: space["1"],
    padding: { default: "0", [media.sm]: space["1"] },
    borderRadius: radius.full,
    backgroundColor: {
      default: null,
      [media.sm]: `light-dark(color-mix(in oklab, ${colors.card} 78%, transparent), ${colors.control})`,
    },
    boxShadow: { default: null, [media.sm]: size.borderStrong },
  },
  // At the end of its room, the yes last, as a dialog's footer has it.
  replyEnd: {
    flexDirection: { default: "column", [media.sm]: "row-reverse" },
    width: { default: "100%", [media.sm]: "auto" },
    flexShrink: 0,
  },
  button: { width: { default: "100%", [media.sm]: "auto" } },
  // On the centred axis it is the words that count, not the unseen room round them.
  quietCentred: {
    marginInlineEnd: { default: null, [media.sm]: `calc(-1 * ${space["5"]})` },
  },
  // The suggested time's words, above its dither: a layer of their own as a flex item, never the
  // box the Item's stretched press measures from, so the whole row still takes the press.
  suggested: { zIndex: 0 },
});

/** How the yes and "Not right now" stand in each direction; left out, side by side from the start. */
const replies: Partial<Record<WelcomeDirection, stylex.StyleXStyles>> = {
  1: styles.replyCentred,
  5: styles.replyBar,
  7: styles.replyEnd,
};

/** One promise about their answers: a lead to scan by, and what it means. */
interface Pledge {
  lead: string;
  text: string;
}

/**
 * What becomes of their answers: the paragraph's underlined words, which
 * open the promises in a dialog over the page.
 */
const Answers = ({
  promises,
  children,
}: {
  promises: Pledge[];
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Link asChild>
          <button type="button">{children}</button>
        </Link>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`What happens to your answers`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <ul {...stylex.props(styles.list)}>
            {promises.map(({ lead, text }) => (
              <li key={lead}>
                <strong>{lead}</strong> {text}
              </li>
            ))}
          </ul>
        </DialogBody>
        <DialogFooter>
          <DialogClose variant="default">{t`Got it`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** What the interview is, and their yes, in the direction shown (welcome-direction.ts). */
export const Consent = ({
  name,
  company: named,
  who,
  refusal,
  onAgree,
  onNotNow,
}: {
  name: string;
  /** The company's name; "Your company" when it has none yet. */
  company: string | undefined;
  /** Who interviews them, by name. */
  who: string;
  /** Why taking part wasn't kept, when it wasn't. */
  refusal: string | null;
  onAgree: () => void;
  /** The way to be reminded later; none once no time is left to be reminded at. */
  onNotNow: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const direction = useWelcomeDirection();
  const minutes = budgetMinutes;
  // Not the setup's "Your company": German speaks to the person interviewed with "du", to an admin with "Sie".
  const company =
    named === undefined || named === ""
      ? t({ message: "Your company", context: "the person interviewed" })
      : named;
  // One sentence for translators; it stands on two lines where the window has room for both.
  const lines = t`Hi ${name}, got a few minutes
to talk about your work?`.split("\n");
  // Short points with a lead each, to take in at a glance (Ruben, 2026-11-30): the
  // participation notice's promises (`participationNotice`). The last is version 3's
  // (GRA-2604): the check of how the interview did.
  const promises: Pledge[] = [
    {
      lead: t`How you work:`,
      text: t`What you say about your work is only shared at team level, never traceable to you.`,
    },
    {
      lead: t`Opinions and feedback:`,
      text: t`Stay fully anonymous and only show once 5 or more colleagues say the same, never with your name or team.`,
    },
    {
      lead: t`No audio kept:`,
      text: t`Your voice isn’t saved, only the text.`,
    },
    {
      lead: t`You’re in control:`,
      text: t`Nothing is shared until you’ve reviewed and approved it.`,
    },
    {
      lead: t`Change it later:`,
      text: t`You can change or delete everything up to 7 days after the conversation.`,
    },
    {
      lead: t`How the interview did:`,
      text: t`An automated check rates how the interviewer did its job, for example whether it covered your work or went in circles, in fixed categories. Grasp sees those ratings only for your company as a whole, never what anyone said.`,
    },
  ];
  const Layout = welcomeLayouts[direction];
  return (
    // A frame of its own for each direction, so a change of it fades in as a screen does.
    <div key={direction} {...stylex.props(styles.screen, fadeIn)}>
      <Layout
        // As the notice says (`participationNotice`): the first thing unsure people asked.
        answers={
          <Trans>
            Your answers are only shared anonymously at team level. You decide{" "}
            <Answers promises={promises}>what happens to them</Answers>.
          </Trans>
        }
        // The leads of the promises alone, without the colon that leads on to what each means.
        facts={[promises[2], promises[3], promises[4]].flatMap((promise) =>
          promise === undefined ? [] : [promise.lead.replace(/\s*:$/u, "")]
        )}
        kicker={t`A spoken interview about your work`}
        lead={
          <Trans>
            {company} asks everyone for a conversation with {who}, our AI
            interviewer ({minutes} min at most).
          </Trans>
        }
        lines={lines}
        reply={
          <div {...stylex.props(styles.reply, replies[direction])}>
            <Button onClick={onAgree} size="lg" style={styles.button}>
              {t`Let’s start`}
            </Button>
            {onNotNow === undefined ? null : (
              <Button
                onClick={onNotNow}
                size="lg"
                style={[styles.button, direction === 1 && styles.quietCentred]}
                variant="ghost"
              >
                {t`Not right now`}
              </Button>
            )}
            {refusal === null ? null : <TopError>{refusal}</TopError>}
          </div>
        }
      />
    </div>
  );
};

/** A time "Not now" offers to remind them at. */
export interface RemindAt {
  id: "today" | "tomorrow" | "monday";
  at: Date;
}

/** At `hour` o'clock on the day `days` after `now`. */
const dayAt = (now: Date, days: number, hour: number): Date => {
  const at = new Date(now);
  at.setDate(at.getDate() + days);
  at.setHours(hour, 0, 0, 0);
  return at;
};

/** Monday, by `getDay`. */
const monday = 1;
/** Later today is offered until this hour. */
const laterTodayUntil = 15;

/**
 * The times "Not now" offers: later today while there is still a working
 * afternoon left, tomorrow morning, and Monday morning unless tomorrow is
 * Monday; none past the interviews' last day (`closes`, an ISO day as core
 * counts days, in UTC), which core would refuse.
 */
export const remindTimes = (now: Date, closes: string): RemindAt[] => {
  const times: RemindAt[] = [];
  if (now.getHours() < laterTodayUntil) {
    times.push({ id: "today", at: dayAt(now, 0, 16) });
  }
  times.push({ id: "tomorrow", at: dayAt(now, 1, 9) });
  const toMonday = (monday - now.getDay() + 7) % 7 || 7;
  if (toMonday > 1) {
    times.push({ id: "monday", at: dayAt(now, toMonday, 9) });
  }
  return times.filter(({ at }) => at.toISOString().slice(0, 10) <= closes);
};

/** The reminder time we would pick: tomorrow morning, a fresh start. */
const suggested: RemindAt["id"] = "tomorrow";

/** A time's clock, as the page's language writes it. */
const useClock = () => {
  const { i18n } = useLingui();
  return (at: Date): string =>
    new Intl.DateTimeFormat(i18n.locale, { timeStyle: "short" }).format(at);
};

/** "Not now": when to be reminded, one press: the time first, the day under it. */
export const NotNow = ({
  closes,
  times,
  refusal,
  onPick,
  onBack,
}: {
  closes: string;
  times: RemindAt[];
  /** Why core didn't take the time picked; null while all is well. */
  refusal: string | null;
  onPick: (picked: RemindAt) => void;
  onBack: () => void;
}) => {
  const { t } = useLingui();
  const clock = useClock();
  const dayOf: Record<RemindAt["id"], string> = {
    today: t`Later today`,
    tomorrow: t`Tomorrow morning`,
    monday: t`Monday morning`,
  };
  return (
    <Page>
      <Words
        line={t`We’ll send a reminder with this same link. It stays open until ${closes}.`}
        title={t`When works better for you?`}
      />
      <ItemGroup aria-label={t`Remind me`}>
        {times.map((each) => {
          // The one we would pick carries the header's calm dither, over its fill, under its words.
          const dithered = each.id === suggested;
          return (
            <Item
              key={each.id}
              onClick={() => {
                onPick(each);
              }}
              size="sm"
              variant="outline"
            >
              {dithered ? <DitherOver /> : null}
              <ItemContent style={dithered ? styles.suggested : undefined}>
                <ItemTitle>{clock(each.at)}</ItemTitle>
                <ItemDescription>{dayOf[each.id]}</ItemDescription>
              </ItemContent>
            </Item>
          );
        })}
      </ItemGroup>
      <Quiet>
        <Button onClick={onBack} variant="link">
          {t`Back`}
        </Button>
      </Quiet>
      <TopError>{refusal}</TopError>
    </Page>
  );
};

/** "Not now" taken: the time is the one core keeps. */
export const Reminded = ({
  picked,
  onStart,
}: {
  picked: RemindAt;
  onStart: () => void;
}) => {
  const { t } = useLingui();
  const time = useClock()(picked.at);
  const lines: Record<RemindAt["id"], string> = {
    today: t`We’ll remind you later today at ${time}. Nothing was recorded.`,
    tomorrow: t`We’ll remind you tomorrow morning at ${time}. Nothing was recorded.`,
    monday: t`We’ll remind you on Monday morning at ${time}. Nothing was recorded.`,
  };
  return (
    <Page>
      <Words line={lines[picked.id]} live title={t`Got it.`} />
      <Actions>
        <Button onClick={onStart} size="lg" variant="outline">
          {t`Actually, let’s start now`}
        </Button>
      </Actions>
    </Page>
  );
};

/** Stopped for now in the conversation: the place and the minutes are kept. */
export const Paused = ({
  minutesLeft,
  closes,
  onCarryOn,
  onDone,
}: {
  minutesLeft: number;
  closes: string;
  onCarryOn: () => void;
  /** Something was written down: they can also say they are done, and it ends as agreed. */
  onDone?: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Page>
      <Words
        line={plural(minutesLeft, {
          one: `Your answers are saved and the clock is paused. You have # minute left, and you can pick up where you left off anytime until ${closes}.`,
          other: `Your answers are saved and the clock is paused. You have # minutes left, and you can pick up where you left off anytime until ${closes}.`,
        })}
        live
        title={t`Paused`}
      />
      <Actions>
        <Button onClick={onCarryOn} size="lg">
          {t`Continue`}
        </Button>
        {onDone === undefined ? null : (
          <Button onClick={onDone} size="lg" variant="outline">
            {t`I’m done`}
          </Button>
        )}
      </Actions>
    </Page>
  );
};
