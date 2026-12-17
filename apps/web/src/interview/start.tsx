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
import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { TopError } from "../frame/top-error.tsx";
import { Actions, BandNote } from "./band.tsx";
import { Page, Words } from "./calm.tsx";
import { DitherOver } from "./dither.tsx";
import { budgetMinutes } from "./progress.ts";
import { StephenSpot } from "./stephen-spot.tsx";

// The start of the interview, once their language is picked
// (language-step.tsx): one screen, one decision, agree and start. Stephen,
// the title and one short paragraph on the sheet; in the band under it the
// one button and "Not right now", and the line on their answers, whose last
// words, underlined, open what becomes of them in a dialog.
// Then the way out of it, in as few words as honestly do: "Not now" offers
// a time to be reminded. And the pause in the conversation, which keeps the
// place and the minutes.

/** A laptop's low window: he and the gaps draw in, so the whole of it is seen at once. */
const low = "@media (max-height: 720px)";
const inBlock = "min(40vw, 24svh, 13rem)";

const styles = stylex.create({
  // The words in the sheet's middle: as much again under them as the header takes above.
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["5"], [media.sm]: space["10"] },
    paddingBlockEnd: {
      default: "3.5rem",
      [media.sm]: { default: "4.5rem", [low]: space["8"] },
    },
    textAlign: "center",
  },
  stephen: {
    width: inBlock,
    height: inBlock,
    marginBlockEnd: { default: space["5"], [low]: space["2"] },
  },
  // Larger than the product's own titles: here the page is the title. In Damsko's serif, as they are.
  title: {
    margin: 0,
    color: colors.foreground,
    fontFamily: font.serif,
    fontSize: "clamp(2rem, min(4.6vw, 8svh), 3.75rem)",
    fontWeight: font.weightNormal,
    lineHeight: 1.08,
    letterSpacing: font.trackingTitle,
    overflowWrap: "break-word",
    textWrap: "balance",
  },
  // Its two lines, each on its own where the window has room for both.
  line: { display: { default: "inline", [media.lg]: "block" } },
  lead: {
    maxWidth: "36rem",
    marginBlockStart: { default: space["5"], [low]: space["4"] },
    textWrap: "balance",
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
  // The suggested time's words, above its dither: a layer of their own as a flex item, never the
  // box the Item's stretched press measures from, so the whole row still takes the press.
  suggested: { zIndex: 0 },
});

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

/** What the interview is, and their yes. */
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
  return (
    <>
      <div {...stylex.props(styles.page, fadeIn)}>
        <StephenSpot
          id="welcome"
          layer="over"
          step="welcome"
          style={styles.stephen}
        />
        <h1 {...stylex.props(styles.title)}>
          {lines.map((line, at) => (
            <span key={line} {...stylex.props(styles.line)}>
              {/* In one run the two lines need a space between them. */}
              {at === 0 ? "" : " "}
              {line}
            </span>
          ))}
        </h1>
        <div {...stylex.props(styles.lead)}>
          <Text as="div" size="lg">
            <Trans>
              {company} asks everyone for a conversation with {who}, our AI
              interviewer ({minutes} min at most).
            </Trans>
          </Text>
        </div>
      </div>
      {/* As the notice says (`participationNotice`): the first thing unsure people asked. */}
      <BandNote>
        <Trans>
          Your answers are only shared anonymously at team level. You decide{" "}
          <Answers promises={promises}>what happens to them</Answers>.
        </Trans>
      </BandNote>
      <Actions>
        <Button onClick={onAgree} size="lg">
          {t`Let’s start`}
        </Button>
        {onNotNow === undefined ? null : (
          <Button onClick={onNotNow} size="lg" variant="ghost">
            {t`Not right now`}
          </Button>
        )}
        {refusal === null ? null : <TopError>{refusal}</TopError>}
      </Actions>
    </>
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
          // The one we would pick carries a calm dither, over its fill, under its words.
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
      <Actions>
        <Button onClick={onBack} size="lg" variant="ghost">
          {t`Back`}
        </Button>
      </Actions>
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
