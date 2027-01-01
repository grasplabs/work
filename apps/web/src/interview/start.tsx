import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { languageOptions } from "../frame/language-options.ts";
import { TopError } from "../frame/top-error.tsx";
import { chooseLocale } from "../i18n.ts";
import { Actions, Page, Part, Quiet, Words } from "./calm-screen.tsx";
import { face } from "./face.stylex.ts";
import { InHeader } from "./frame.tsx";
import { Privacy } from "./privacy.tsx";
import { budgetMinutes } from "./progress.ts";
import { useResearch } from "./research.tsx";
import { RoundFlag } from "./round-flag.tsx";

// The start of the interview as someone meets it on their link: Stephen
// behind the glass, and on the pane before him one decision at a time.
// First the language, by its flag; then a hello, the one button and a quiet
// way out. What becomes of their answers stands in the header, there only
// now. Then the way out itself, in as few words as honestly do: "Not now"
// offers a time to be reminded. And the pause that ended a conversation
// for now, which keeps the place and the minutes.

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(16px) scale(0.9)" },
});
const narrow = "@container interview (width < 40rem)";

const styles = stylex.create({
  flags: {
    display: "flex",
    justifyContent: "center",
    gap: { default: space["2"], [narrow]: space["1"] },
    margin: 0,
    padding: 0,
    // Each has room of its own to press, under its name too.
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
    listStyle: "none",
  },
  each: {
    flexGrow: { default: 0, [narrow]: 1 },
    flexBasis: { default: "auto", [narrow]: 0 },
    minWidth: 0,
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: "700ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    animationFillMode: "backwards",
    animationDelay: {
      default: "200ms",
      ":nth-child(2)": "270ms",
      ":nth-child(3)": "340ms",
      ":nth-child(4)": "410ms",
      ":nth-child(5)": "480ms",
    },
  },
  language: {
    display: "grid",
    justifyItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    width: { default: "5.5rem", [narrow]: "100%" },
    margin: 0,
    paddingInline: 0,
    paddingBlock: space["2"],
    borderWidth: 0,
    borderRadius: "18px",
    backgroundColor: "transparent",
    cursor: "pointer",
    touchAction: "manipulation",
    fontFamily: font.sans,
    fontSize: { default: font.textSm, [narrow]: font.textXs },
    lineHeight: "1.5rem",
    color: {
      default: face.soft,
      [media.hover]: { default: null, ":hover": face.ink },
    },
  },
  chosen: { color: face.ink, fontWeight: font.weightMedium },
  flag: {
    display: "block",
    width: { default: "3.5rem", [narrow]: "3rem" },
    height: { default: "3.5rem", [narrow]: "3rem" },
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: "translateY(-5px) scale(1.07)",
      },
      [stylex.when.ancestor(":active")]: "scale(0.94)",
    },
    transitionProperty: "transform",
    transitionDuration: { default: "500ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: "cubic-bezier(0.3, 1.7, 0.5, 1)",
  },
});

/**
 * The very first screen: the language they want to talk in, by its flag. A
 * press chooses it and goes on to the welcome in it; the header keeps the
 * languages for later.
 */
export const PickLanguage = ({
  onPicked,
  onChosen,
}: {
  /** Called before the language changes, which can remount the page. */
  onPicked: () => void;
  /** Called once the language is in place, when the page is still the same one. */
  onChosen: () => void;
}) => {
  const { t } = useLingui();
  const chosen = useResearch()?.locale;
  return (
    <Page mood="waits">
      <Words title={t`Pick your language`} />
      <Part>
        <ul aria-label={t`Your language`} {...stylex.props(styles.flags)}>
          {languageOptions.map(({ code, name }) => (
            <li key={code} {...stylex.props(styles.each)}>
              <button
                {...(chosen === code && { "aria-current": true })}
                onClick={() => {
                  onPicked();
                  void (async () => {
                    await chooseLocale(code);
                    onChosen();
                  })();
                }}
                type="button"
                {...stylex.props(
                  stylex.defaultMarker(),
                  styles.language,
                  chosen === code && styles.chosen,
                  focusRing
                )}
              >
                <span {...stylex.props(styles.flag)}>
                  <RoundFlag large locale={code} />
                </span>
                <span lang={code}>{name}</span>
              </button>
            </li>
          ))}
        </ul>
      </Part>
    </Page>
  );
};

/** The start: one decision. */
export const Consent = ({
  name,
  who,
  refusal,
  onAgree,
  onNotNow,
}: {
  name: string;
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
  return (
    <Page mood="greets">
      <InHeader>
        <Privacy />
      </InHeader>
      <Words
        line={plural(minutes, {
          one: `With ${who}, our AI interviewer. # minute at most, and only shared anonymously.`,
          other: `With ${who}, our AI interviewer. # minutes at most, and only shared anonymously.`,
        })}
        title={t`Hi ${name}, got a few minutes to talk about your work?`}
      />
      <Actions>
        <Button onClick={onAgree}>{t`Let’s start`}</Button>
        {refusal === null ? null : <TopError>{refusal}</TopError>}
        {onNotNow === undefined ? null : (
          <Button onClick={onNotNow} size="sm" variant="link">
            {t`Not right now`}
          </Button>
        )}
      </Actions>
    </Page>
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

/** "Not now": when to be reminded, one press: the day first, the time under it. */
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
      <Part>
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
                <ItemTitle>{dayOf[each.id]}</ItemTitle>
                <ItemDescription>{clock(each.at)}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </Part>
      <Quiet>
        <Button onClick={onBack} size="sm" variant="link">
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
        <Button onClick={onStart} variant="outline">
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
        <Button onClick={onCarryOn}>{t`Continue`}</Button>
        {onDone === undefined ? null : (
          <Button onClick={onDone} size="sm" variant="link">
            {t`I’m done`}
          </Button>
        )}
      </Actions>
    </Page>
  );
};
