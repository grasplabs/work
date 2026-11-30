import type { FactTag } from "@grasp-os/shared/interview-turn";
import { useLingui } from "@lingui/react/macro";

import type { Locale } from "../i18n.ts";

// What an interview says by itself, in the language on screen: what
// Stephen's conversation is opened with and told, what the bar says when
// something fails, the parts of an interview, and what he marks (prototype
// `interview-words.ts`).

/** What the conversation needs to say and to know by itself. */
export interface LoopWords {
  locale: Locale;
  /** Their "Yes, that's correct.", sent to him when they agree with his summary. */
  yes: string;
  /**
   * His first line of a conversation (the agent's `{{opening}}`): new, for
   * someone about their own work or a lead about their team's, by name;
   * or back after a pause or a reload.
   */
  opening: (name: string, lead: boolean) => string;
  welcomeBack: string;
  /** Back, his first line with the question that was open: answered straight away, nothing lost. */
  welcomeBackTo: (question: string) => string;
  /** Told to the agent as it comes back, after the conversation before: where it is, and what not to do. */
  backNote: string;
  /** The same, once his first line already asked the open question again. */
  backAskedNote: string;
  /** His first line once they switched the language on screen mid-interview: in the new one. */
  languageSwitched: string;
  /** Told to the agent then: from now on only the new language, whatever the conversation before was in. */
  languageNote: string;
  /** Told to the agent once they asked to type from now on, and the conversation went on typed. */
  typedNote: string;
  /**
   * Told to the agent once the interview's minutes are over, or as it comes back to one left at
   * its end: he sums up now, in the conversation, the one summary there is.
   */
  timeUpNote: string;
  /**
   * What the bar at the top says when the conversation can't go on: none
   * could be started; it was cut off; what they said couldn't be written
   * down yet.
   */
  notStarted: string;
  dropped: string;
  /** The conversation dropped while the browser is offline: it goes on once the connection is back. */
  offline: string;
  notNoted: string;
  /** The conversation is open in another tab now: this one stands still until they take it back. */
  elsewhere: string;
}

/** The words of the conversation, in `locale`. */
export const useLoopWords = (locale: Locale): LoopWords => {
  const { t } = useLingui();
  return {
    locale,
    yes: t`Yes, that’s correct.`,
    notStarted: t`The interview could not start. Try again.`,
    opening: (name, lead) =>
      lead
        ? t`First what your team handles overall, then who takes care of what. ${name}, in a few words, what does your team do?`
        : t`First your work as a whole, then we zoom in on one part of it. ${name}, in a sentence or two, what do you do here?`,
    welcomeBack: t`Welcome back. Ready to continue?`,
    welcomeBackTo: (question) => t`Welcome back. ${question}`,
    timeUpNote:
      "The time for this interview is up. Finish the point you are on in at most one sentence, then go to the read-back now: sum up what they told you, as you always do at the end, and ask whether it is right. Do not ask any new question.",
    backNote:
      "They paused and just came back. You already asked if they are ready. When they say yes, ask your last open question again in a few words. Do not greet them and do not start over.",
    languageSwitched: t`Sure, let’s go on in English.`,
    languageNote:
      "They just switched the language on screen, and this conversation is in the language they chose now (see the context). From now on speak only that language, even though the conversation before was in another one. Your first line already said you go on in it. Now ask your last open question again in that language, in a few words. Do not greet them again and do not start over.",
    typedNote:
      "They asked to type from now on: they now type their answers and read yours. Your first line already asked your last open question again, if there was one. Wait for their answer and go on from there. Do not greet them again, do not start over, and do not ask whether they want to type.",
    backAskedNote:
      "They paused and just came back. Your first line already asked your last open question again. Wait for their answer and go on from there. Do not greet them again and do not start over.",
    dropped: t`The conversation with Stephen was cut off. What you said is kept, and it goes on by itself in a moment.`,
    offline: t`No connection. What you said is kept, and the conversation goes on by itself once you're back online.`,
    notNoted: t`What you said could not be written down yet. It is kept. Try again in a moment.`,
    elsewhere: t`This interview is open in another tab. Go on there, or continue here.`,
  };
};

/**
 * The promise about their words (GRA-1286, GRA-1987), as the first screen
 * and the thanks say it, and as Stephen says it
 * when asked: the lines they share go to everyone in their company as how
 * their team works, the rest are only counted anonymously (core's onboarding/store.ts
 * `drawInput`, `participationNotice`).
 */
export const usePromise = (): string => {
  const { t } = useLingui();
  return t`How you do the work is shared in your company as how your team works, never as what you said. What you think of it is only counted anonymously: it shows once five or more people across the company say the same, never with your name or your team.`;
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
