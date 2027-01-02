import { Button } from "@grasp-os/ui/components/button";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState, useSyncExternalStore } from "react";

import { languageOptions } from "../frame/language-options.ts";
import { chooseLocale } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { face } from "../interview/face.stylex.ts";
import { RoundFlag } from "../interview/round-flag.tsx";
import { fits } from "../interview/talk.stylex.ts";
import { CardStep } from "./setup-card.tsx";
import { useLeave } from "./setup-frame.tsx";
import type { StepProps } from "./step-parts.ts";

// The setup's first screen, as everyone's interview starts: the language,
// by its flag, then a hello in it with the one button and a quiet way out.
// What Grasp already keeps and can be erased stands behind the header's More
// (what-is-kept.tsx), not here: "waarom is dit hier?" (Ruben).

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
});

const pick = async (locale: Locale): Promise<void> => {
  await chooseLocale(locale);
  languagePicked.note();
};

/** The language they want to go through the setup in: a press chooses it, and the hello comes in it. */
const PickLanguage = () => {
  const { t, i18n } = useLingui();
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
    </CardStep>
  );
};

/** One question, and a quiet way out: nothing is lost by it. */
const Hello = ({ data: { admin }, onward, path }: StepProps) => {
  const { t } = useLingui();
  // What this is, to whoever sets it up; the day only where he holds interviews.
  const body = path.includes("team")
    ? t`You’re setting it up for the whole company. Connect your tools, tell me who works here and pick the day I start the interviews. It takes a few minutes.`
    : t`You’re setting it up for the whole company. We go through it step by step, in a few minutes.`;
  const hello =
    admin === "" ? t`Good to meet you.` : t`Good to meet you, ${admin}.`;
  const leave = useLeave();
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
          <Button
            disabled={leaving}
            onClick={() => {
              void (async () => {
                setLeaving(true);
                await leave();
                setLeaving(false);
              })();
            }}
            variant="ghost"
          >
            {t`Not right now`}
          </Button>
        </>
      }
      spoken={`${hello} ${body}`}
      title={
        admin === ""
          ? t`Hi, let’s set up Grasp.`
          : t`Hi ${admin}, let’s set up Grasp.`
      }
    />
  );
};

export const WelcomeStep = (props: StepProps) =>
  useLanguagePicked() ? (
    <Hello key="hello" {...props} />
  ) : (
    <PickLanguage key="language" />
  );
