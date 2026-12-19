import type { FactTag } from "@grasp-os/shared/interview-turn";
import { useLingui } from "@lingui/react/macro";

import type { Locale } from "../i18n.ts";
import type { MicProblem } from "./mic.ts";

// What an interview says by itself, in the language on screen: what
// Stephen's conversation is opened with and told, what the bar says when
// something fails, the parts of an interview, and what he marks (prototype
// `interview-words.ts`).

/** What the conversation needs to say and to know by itself. */
export interface LoopWords {
  locale: Locale;
  /** Their "Yes, that's correct.", sent to him when they agree with his summary. */
  yes: string;
  choices: { drop: string; keep: string };
  /**
   * His first line of a conversation (the agent's `{{opening}}`, the one
   * dynamic variable it takes, in its first message only): new, for
   * someone about their own work or a lead about their team's, by name;
   * or back after a pause or a reload.
   */
  opening: (name: string, lead: boolean) => string;
  welcomeBack: string;
  /** Back, his first line with the question that was open: answered straight away, nothing lost. */
  welcomeBackTo: (question: string) => string;
  /** His first line once they switched the language on screen mid-interview: in the new one. */
  languageSwitched: string;
  // What follows is told to the agent as context, in English as its prompt is: what is known of
  // where the interview stands, never an instruction (its prompt says what it does with each).
  /** How many minutes of the interview ran before the conversation that opens now. */
  minutesNote: (minutes: number) => string;
  /** It opens again after a pause or a reload, with the conversation before. */
  backNote: string;
  /** The question of his that was open when the conversation before ended. */
  openQuestionNote: (question: string) => string;
  /** His first line asked that open question again. */
  askedAgainNote: string;
  /**
   * It opens again as they switched the language on screen: the conversation before was in another.
   * Core's context it follows names the new language and gives his closing lines in it.
   */
  languageNote: string;
  /** It opens again as they asked to type from now on: typed, without sound. */
  typedNote: string;
  /** The interview's minutes are over: it is at its summary, the one there is. */
  timeUpNote: string;
  /**
   * What the bar at the top says when the conversation can't go on: none
   * could be started; it was cut off.
   */
  notStarted: string;
  dropped: string;
  /** The conversation dropped while the browser is offline: it goes on once the connection is back. */
  offline: string;
  /** The conversation is open in another tab now: this one stands still until they take it back. */
  elsewhere: string;
  /** Why the microphone can't be had and what to do, where the interview is spoken only (a research one). */
  micHelp: Record<MicProblem, string>;
}

/** Why the microphone can't be had, and what to do about it: for interviews that are spoken only. */
export const useMicHelp = (): Record<MicProblem, string> => {
  const { t } = useLingui();
  return {
    blocked: t`Your browser blocked the microphone. Allow it for this site in your browser’s address bar or settings, then try again.`,
    missing: t`No microphone was found. Connect one, or choose another in your device’s sound settings, then try again.`,
    unsupported: t`This browser can’t use a microphone, which the interview needs. Contact info@joingrasp.com for help.`,
  };
};

export const useChoiceLabels = () => {
  const { t } = useLingui();
  return { drop: t`Most frustrating`, keep: t`Least relevant` };
};

/** The words of the conversation, in `locale`. */
export const useLoopWords = (locale: Locale): LoopWords => {
  const { t } = useLingui();
  return {
    locale,
    choices: useChoiceLabels(),
    yes: t`Yes, that’s correct.`,
    notStarted: t`The interview could not start. Try again.`,
    // A short, candid line that he is an AI still learning, so a pause or a miss is forgiven and
    // cutting in feels allowed; who he is the guide said a minute before, so not again (Ruben). Then
    // one question, the line's last sentence and the only one the screen shows large and a return
    // after a break asks again: never the heads-up twice. The question is about a normal week, never
    // "what do you do here": in Dutch that was heard as "what are you doing in this interview"
    // (2026-12-10, 12-11), and the week's work, not a job title, is what the interview maps first.
    opening: (name, lead) => {
      if (name === "") {
        return lead
          ? t`I’m an AI and still learning, so if I pause or miss something, just cut in. What does your team mainly take care of?`
          : t`I’m an AI and still learning, so if I pause or miss something, just cut in. What kind of work fills a normal week for you?`;
      }
      return lead
        ? t`I’m an AI and still learning, so if I pause or miss something, just cut in. ${name}, what does your team mainly take care of?`
        : t`I’m an AI and still learning, so if I pause or miss something, just cut in. ${name}, what kind of work fills a normal week for you?`;
    },
    welcomeBack: t`Welcome back. Ready to continue?`,
    welcomeBackTo: (question) => t`Welcome back. ${question}`,
    languageSwitched: t`Sure, let’s go on in English.`,
    minutesNote: (minutes) =>
      `Minutes of the interview that ran before this conversation: ${minutes}.`,
    backNote:
      "They paused the interview and have just come back to it. They were greeted when it began.",
    openQuestionNote: (question) =>
      `Your question that was open when the conversation before ended: "${question}"`,
    askedAgainNote: "Your first line asked that question again.",
    languageNote:
      "They just switched the language on screen, to the one named above, and your own lines above are in it. The conversation before was in another language.",
    typedNote:
      "They asked to type from now on: they now type their answers and read yours.",
    timeUpNote: "The time for this interview is up.",
    dropped: t`The conversation with Stephen was cut off. What you said is kept, and it goes on by itself in a moment.`,
    offline: t`No connection. What you said is kept, and the conversation goes on by itself once you're back online.`,
    elsewhere: t`This interview is open in another tab. Go on there, or continue here.`,
    micHelp: useMicHelp(),
  };
};

/** What Stephen marks in a line, in words: each mark's hover names its kind. */
export const useInterviewWords = () => {
  const { t } = useLingui();
  const tag: Record<FactTag, string> = {
    step: t`Step`,
    system: t`Where`,
    handoff: t`Passing it on`,
    wait: t`Waiting`,
    exception: t`When it goes differently`,
    rule: t`Rule`,
    judgment: t`Judgment`,
    workaround: t`Own list or tool`,
    ai: t`AI`,
    wish: t`Wish`,
    number: t`Number`,
    done: t`Done right`,
    stop: t`Stop and ask`,
    case: t`Example`,
    term: t`Word`,
    next: t`Next person`,
    work: t`Work of the team`,
    who: t`Who does it`,
    task: t`Recurring work`,
  };
  return { tag };
};
