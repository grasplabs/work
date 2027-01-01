import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { languageOptions } from "../frame/language-options.ts";
import { chooseLocale } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { face } from "../interview/face.stylex.ts";
import { RoundFlag } from "../interview/round-flag.tsx";
import { fits } from "../interview/talk.stylex.ts";
import { ForgetKickoff } from "./forget-kickoff.tsx";
import { ForgetTeams } from "./forget-teams.tsx";
import { CardStep, Under } from "./setup-card.tsx";
import { useLeave } from "./setup-frame.tsx";
import type { StepProps } from "./step-parts.ts";

// The setup's first screen, as everyone's interview starts: the language,
// by its flag, then a hello in it with the one button and a quiet way out.
// The admin can also forget the kickoff here, the first conversation Grasp
// had, and erase the company's teams from the Brain.

/**
 * The language was picked in this visit. Kept outside the page, as another
 * language draws the page anew, and heard by the frame, whose header offers
 * the languages from then on.
 */
let picked = false;
const listeners = new Set<() => void>();
const languagePicked = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  now: () => picked,
  note: () => {
    picked = true;
    for (const listener of listeners) {
      listener();
    }
  },
};

/** Whether the language was picked in this visit: from then on the hello is the first screen. */
export const useLanguagePicked = (): boolean =>
  useSyncExternalStore(languagePicked.subscribe, languagePicked.now);

const styles = stylex.create({
  flags: {
    display: "flex",
    justifyContent: "center",
    gap: { default: space["2"], [fits.narrow]: space["1"] },
    margin: 0,
    padding: 0,
    paddingBlockStart: space["1"],
    listStyle: "none",
  },
  each: {
    flexGrow: { default: 0, [fits.narrow]: 1 },
    flexBasis: { default: "auto", [fits.narrow]: 0 },
    minWidth: 0,
  },
  language: {
    display: "grid",
    justifyItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    width: { default: "5.5rem", [fits.narrow]: "100%" },
    margin: 0,
    paddingInline: 0,
    paddingBlock: space["2"],
    borderWidth: 0,
    borderRadius: "18px",
    backgroundColor: "transparent",
    cursor: "pointer",
    touchAction: "manipulation",
    fontFamily: font.sans,
    fontSize: { default: font.textSm, [fits.narrow]: font.textXs },
    lineHeight: "1.5rem",
    color: {
      default: face.soft,
      [media.hover]: { default: null, ":hover": face.ink },
    },
  },
  chosen: { color: face.ink, fontWeight: font.weightMedium },
  flag: {
    display: "block",
    width: "3rem",
    height: "3rem",
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: {
          default: "translateY(-5px) scale(1.07)",
          [media.reducedMotion]: "none",
        },
      },
      [stylex.when.ancestor(":active")]: {
        default: "scale(0.94)",
        [media.reducedMotion]: "none",
      },
    },
    transitionProperty: "transform",
    transitionDuration: { default: "300ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: "cubic-bezier(0.3, 1.7, 0.5, 1)",
  },
  // What the admin can have forgotten, when there is anything.
  forget: { display: { default: "grid", ":empty": "none" }, gap: space["2"] },
});

const pick = async (locale: Locale): Promise<void> => {
  await chooseLocale(locale);
  languagePicked.note();
};

/**
 * What Grasp keeps that the admin can have erased, offered on both of the
 * welcome's screens: picking a language takes it away from nobody. Nothing
 * where there was nothing to erase; once there was, it stays to say so.
 */
const useForget = ({ kickoff, teamsInBrain }: OnboardingView): ReactNode => {
  const held = kickoff !== null || teamsInBrain !== null;
  const [offered, setOffered] = useState(held);
  if (held && !offered) {
    setOffered(true);
  }
  return offered ? (
    <div {...stylex.props(styles.forget)}>
      <ForgetKickoff kickoff={kickoff} />
      <ForgetTeams teamsInBrain={teamsInBrain} />
    </div>
  ) : null;
};

/** The language they want to go through the setup in: a press chooses it, and the hello comes in it. */
const PickLanguage = ({ data }: StepProps) => {
  const { t, i18n } = useLingui();
  const forget = useForget(data.view);
  return (
    <CardStep
      centred
      spoken={t`Hi, I’m Stephen. Which language do you speak?`}
      title={t`Pick your language`}
    >
      <ul aria-label={t`Your language`} {...stylex.props(styles.flags)}>
        {languageOptions.map(({ code, name }) => (
          <li key={code} {...stylex.props(styles.each)}>
            <button
              onClick={() => {
                void pick(code);
              }}
              type="button"
              {...stylex.props(
                stylex.defaultMarker(),
                styles.language,
                i18n.locale === code && styles.chosen,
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
      {forget}
    </CardStep>
  );
};

/** One question, and a quiet way out: nothing is lost by it. */
const Hello = ({ data: { admin, view }, onward, path }: StepProps) => {
  const { t } = useLingui();
  // Said only where he holds interviews: a company without them has no step that plans them.
  const body = path.includes("team")
    ? t`I’ll talk to your people about their work and show you what can be easier. Getting that ready takes a few minutes.`
    : t`I’ll get Grasp ready with you. It takes a few minutes.`;
  const hello =
    admin === "" ? t`Good to meet you.` : t`Good to meet you, ${admin}.`;
  const leave = useLeave();
  const forget = useForget(view);
  const [leaving, setLeaving] = useState(false);
  return (
    <CardStep
      body={body}
      centred
      end={
        <>
          <Button
            onClick={() => {
              void onward();
            }}
          >
            {t`Let’s start`}
          </Button>
          <Under>
            <Button
              disabled={leaving}
              onClick={() => {
                void (async () => {
                  setLeaving(true);
                  await leave();
                  setLeaving(false);
                })();
              }}
              size="sm"
              variant="link"
            >
              {t`Not right now`}
            </Button>
          </Under>
          {forget}
        </>
      }
      spoken={`${hello} ${body}`}
      title={
        admin === ""
          ? t`Hi, shall we set up Grasp?`
          : t`Hi ${admin}, shall we set up Grasp?`
      }
    />
  );
};

export const WelcomeStep = (props: StepProps) =>
  useLanguagePicked() ? (
    <Hello key="hello" {...props} />
  ) : (
    <PickLanguage key="language" {...props} />
  );
