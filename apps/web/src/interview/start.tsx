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
import { colors, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { TopError } from "../frame/top-error.tsx";
import { Actions, UnderTray, useShell } from "./band.tsx";
import { Page, Words } from "./calm.tsx";
import { ground } from "./interview.stylex.ts";
import { budgetMinutes } from "./progress.ts";
import { stephenGround, greetingAt } from "./stephen-moves.ts";
import { StephenSpot } from "./stephen-spot.tsx";
import { Title } from "./title.tsx";

// The welcome, scheduling a reminder and pausing. The promise about their answers
// stays outside the tray, with its full terms one press away.

/** A laptop's low window: he and the gaps draw in, so the whole of it is seen at once. */
const low = "@container interview (max-height: 47.5rem)";
/** A phone on its side: no room over the tray, and he waits in the header. */
const short = "@container interview (max-height: 32rem)";
const orbSide = {
  default: "10rem",
  [low]: {
    default: "7rem",
    "@container interview (max-height: 40rem)": {
      default: "6rem",
      [short]: "3rem",
    },
  },
};

const styles = stylex.create({
  cloud: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: { default: 0, [media.sm]: 1 },
    marginBlockEnd: { default: "auto", [media.sm]: 0 },
    marginBlockStart: { default: "18px", [media.sm]: 0 },
    marginInline: { default: space["4"], [media.sm]: 0 },
    minHeight: 0,
    textAlign: "center",
  },
  outline: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    fill: { default: colors.muted, [media.sm]: ground.block },
    stroke: { default: colors.border, [media.forcedColors]: "CanvasText" },
    pointerEvents: "none",
  },
  // On the tray's upper edge, the edge's own hairline included: his place is the tray's, not the
  // block's, so nothing in it cuts him off.
  perch: {
    position: { default: "static", [media.sm]: "absolute", [short]: "fixed" },
    insetBlockStart: { default: "-1px", [short]: 0 },
    insetInlineStart: {
      default: "50%",
      [short]: {
        default: `calc(21px + ${space["5"]})`,
        [media.sm]: `calc(21px + ${space["6"]} + ${space["1"]})`,
      },
    },
    flexShrink: 0,
    alignSelf: "center",
    marginBlockStart: { default: "auto", [media.sm]: 0 },
  },
  standing: (feet: number) => ({
    transform: {
      default: "none",
      [media.sm]: `translate(-50%, ${-100 * feet}%)`,
      [short]: "none",
    },
  }),
  stephen: { width: orbSide, height: orbSide },
  word: { display: "inline-block", maxWidth: "100%", overflowWrap: "anywhere" },
  words: {
    position: "relative",
    overflowY: "auto",
    paddingBlock: { default: "18px", [media.sm]: space["5"] },
    paddingInline: { default: space["5"], [media.sm]: space["8"] },
    boxSizing: "content-box",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    maxWidth: "38rem",
  },
  title: { maxWidth: "30rem" },
  answers: {
    marginInline: "auto",
    textAlign: "center",
    textWrap: "balance",
    color: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
    fontSize: "12.5px",
    lineHeight: "20px",
    whiteSpace: { default: "normal", "@media (width >= 52rem)": "nowrap" },
    paddingBlockEnd: { default: 0, [media.sm]: space["1"] },
  },
  lead: {
    textWrap: "balance",
    color: colors.mutedForeground,
    fontSize: "15px",
    lineHeight: "24px",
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

/** Lay the whole sentence out once. Only the ink arrives word by word. */
const WordsInCloud = ({ text }: { text: string }) =>
  Array.from(text.matchAll(/\S+/gu), ({ index, 0: word }) => (
    <span key={index}>
      {index === 0 ? "" : " "}
      <span data-word="" {...stylex.props(styles.word)}>
        {word}
      </span>
    </span>
  ));

/** Draw the tail as part of the same stroked outline, right up to his side. */
const outline = (w: number, h: number, side: number, phone: boolean) => {
  const mid = w / 2;
  const tip = mid + (phone ? 2 : side * 0.56);
  const base = mid + (phone ? 26 : side * 0.86);
  const len = phone ? 18 : 9 + side * 0.27;
  const b = phone ? 20 : 17;
  const bend = tip + (base - tip) * 0.34;
  const e = Math.min((phone ? 24 : 13) * 1.28, w / 2, h / 2);
  const c = e * 0.34;
  const tail =
    side === 0
      ? ""
      : `H${base - b}C${base - b * 0.36} 0 ${bend - 4.5} ${-len * 0.52} ${tip - 2.1} ${1.8 - len}Q${tip} ${-len - 1.2} ${tip + 2.1} ${1.8 - len}C${bend + 4.5} ${-len * 0.52} ${base + b * 0.36} 0 ${base + b} 0`;
  return {
    origin: `${tip}px ${-len}px`,
    path: `M${e} 0${tail}H${w - e}C${w - c} 0 ${w} ${c} ${w} ${e}V${h - e}C${w} ${h - c} ${w - c} ${h} ${w - e} ${h}H${e}C${c} ${h} 0 ${h - c} 0 ${h - e}V${e}C0 ${c} ${c} 0 ${e} 0Z`,
  };
};

const useCloud = () => {
  const [streaming, setStreaming] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const cloud = useRef<HTMLDivElement>(null);
  const perch = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const card = cloud.current;
    const place = perch.current;
    if (!card || !place) {
      return nothing;
    }
    const phone = () => getComputedStyle(place).position === "static";
    const fit = () => {
      const { origin, path } = outline(
        card.offsetWidth,
        card.offsetHeight,
        getComputedStyle(place).position === "fixed"
          ? 0
          : place.offsetWidth * 0.69,
        phone()
      );
      card.querySelector("path")?.setAttribute("d", path);
      card.style.transformOrigin = origin;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(card);
    watch.observe(place);
    const animations: Animation[] = [];
    let say = 0;
    let rest = 0;
    if (
      !reduced &&
      getComputedStyle(place).position !== "fixed" &&
      place.offsetWidth > 0 &&
      typeof card.animate === "function"
    ) {
      setStreaming(true);
      const compact = phone();
      const delay = greetingAt(compact);
      animations.push(
        card.animate(
          [
            { opacity: 0, transform: "scale(.04)" },
            { opacity: 1, transform: "scale(.52)", offset: 0.25 },
            {
              opacity: 1,
              transform: compact ? "scale(1.05)" : "scale(1.004)",
              offset: 0.7,
            },
            { opacity: 1, transform: "scale(1)" },
          ],
          {
            delay,
            duration: compact ? 540 : 500,
            fill: "backwards",
            easing: "cubic-bezier(.33,.6,.35,1)",
          }
        )
      );
      let at = delay + (compact ? 210 : 260);
      say = window.setTimeout(() => {
        setSpeaking(true);
      }, at);
      for (const word of card.querySelectorAll<HTMLElement>("[data-word]")) {
        const text = word.textContent;
        if (
          word.closest("h1") === null &&
          word.parentElement?.previousElementSibling === null
        ) {
          at += 290;
        }
        animations.push(
          word.animate(
            [
              {
                opacity: 0,
                transform: "translateY(.26em)",
                filter: "blur(2.5px)",
              },
              { opacity: 1, transform: "none", filter: "none" },
            ],
            {
              delay: at,
              duration: 300,
              easing: "cubic-bezier(.22,1,.36,1)",
              fill: "backwards",
            }
          )
        );
        const wait = /[,—]$/u.test(text)
          ? 115
          : 30 + Math.min(28, text.length * 3);
        const last = word.parentElement?.nextElementSibling === null;
        const pause = /[.?!]$/u.test(text) && text !== "(max." ? 190 : wait;
        at += last ? 50 : pause;
      }
      // Follow the last word's actual finish, including a throttled tab.
      animations.at(-1)?.addEventListener(
        "finish",
        () => {
          setStreaming(false);
        },
        { once: true }
      );
      rest = window.setTimeout(() => {
        setSpeaking(false);
      }, at + 90);
    }
    return () => {
      clearTimeout(say);
      clearTimeout(rest);
      watch.disconnect();
      for (const animation of animations) {
        animation.cancel();
      }
    };
  }, [reduced]);
  return {
    cloud,
    perch,
    streaming: streaming && !reduced,
    speaking: speaking && !reduced,
  };
};

/** What the interview is, and their yes. */
export const Consent = ({
  name,
  company: named,
  who,
  asking,
  refusal,
  onAgree,
  onNotNow,
}: {
  name: string;
  /** The company's name; "Your company" when it has none yet. */
  company: string | undefined;
  /** Who interviews them, by name. */
  who: string;
  /** Core is being asked to keep their yes. */
  asking: boolean;
  /** Why taking part wasn't kept, when it wasn't. */
  refusal: string | null;
  onAgree: () => void;
  /** The way to be reminded later; none once no time is left to be reminded at. */
  onNotNow: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  useShell();
  const { cloud, perch, speaking, streaming } = useCloud();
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
      <div
        ref={perch}
        {...stylex.props(styles.perch, styles.standing(stephenGround))}
      >
        <StephenSpot
          id="welcome"
          step="welcome"
          state={speaking ? "speaking" : "idle"}
          style={styles.stephen}
        />
      </div>
      <div ref={cloud} {...stylex.props(styles.cloud)}>
        <svg aria-hidden="true" {...stylex.props(styles.outline)}>
          <path />
        </svg>
        <div {...stylex.props(styles.words)}>
          <div {...stylex.props(styles.title)}>
            <Title>
              <WordsInCloud text={lines.join(" ")} />
            </Title>
          </div>
          <div {...stylex.props(styles.lead)}>
            <WordsInCloud
              text={t`${company} asks everyone for a conversation with ${who}, our AI interviewer (${minutes} min at most).`}
            />
          </div>
        </div>
      </div>
      {/* As the notice says (`participationNotice`): the first thing unsure people asked. */}
      <UnderTray>
        <div {...stylex.props(styles.answers, fadeIn)}>
          <Trans>
            Your answers are only shared anonymously at team level. You decide{" "}
            <Answers promises={promises}>what happens to them</Answers>.
          </Trans>
        </div>
      </UnderTray>
      <Actions waiting={streaming}>
        <Button
          onClick={onAgree}
          size="lg"
          status={asking ? "loading" : "idle"}
        >
          {t`Let’s begin`}
        </Button>
        {onNotNow === undefined ? null : (
          <Button onClick={onNotNow} size="lg" variant="ghost">
            {t`Not now`}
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
        {times.map((each) => (
          <Item
            key={each.id}
            onClick={() => {
              onPick(each);
            }}
            size="sm"
            variant="outline"
          >
            <ItemContent>
              <ItemTitle>{clock(each.at)}</ItemTitle>
              <ItemDescription>{dayOf[each.id]}</ItemDescription>
            </ItemContent>
          </Item>
        ))}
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
        // In `t`, so it follows a new language: the bare macro reads it outside React.
        line={t`${plural(minutesLeft, {
          one: `Your answers are saved and the clock is paused. You have # minute left, and you can pick up where you left off anytime until ${closes}.`,
          other: `Your answers are saved and the clock is paused. You have # minutes left, and you can pick up where you left off anytime until ${closes}.`,
        })}`}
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
