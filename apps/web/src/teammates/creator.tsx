import { interviewLocaleSchema } from "@grasp-os/shared/onboarding";
import { nameTrouble } from "@grasp-os/shared/soul-names";
import type { Profile, Public, Suggested } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import { Button } from "@grasp-os/ui/components/button";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { ringInsetMarker } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";

import { ChatBar, chatPill } from "../chat/chat-bar.tsx";
import { boxOf, chatColumn, Foot, Standing } from "../chat/chat-body.tsx";
import { chatLink } from "../chat/chat-link.ts";
import { starting } from "../chat/chat-starts.ts";
import { Composer } from "../chat/composer/composer.tsx";
import { keepDraft } from "../chat/composer/drafts.ts";
import { MadeBubble, MadeRows, speakerOf } from "../chat/made-talk.tsx";
import type { Said } from "../chat/made-talk.tsx";
import { readingStyles } from "../chat/reading.stylex.ts";
import { soulStart, startIn, useGreeting } from "../chat/soul-start.ts";
import { speakerRoom } from "../chat/thread/speaker.tsx";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useKeepAlive } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { keepRead } from "../frame/frame-read.ts";
import { PillHead } from "../souls/pill-head.tsx";
import { lineIn, NAME, nameIn, upTo, WORDS, wordsIn } from "./answers.ts";
import { look } from "./look-styles.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Failed } from "./parts.tsx";
import type { ReadySoulId } from "./ready-souls.ts";
import { toldOf, useReady } from "./ready.ts";
import { SoulTold } from "./soul-cards.tsx";
import { tellDesks } from "./sync.ts";
import { ALL, lookOf, newPlace, readyPlace, unsaidAt } from "./told.ts";
import type { Told } from "./told.ts";
import { keep, keptAs, useKept } from "./unsent-drafts.ts";
import type { Whom } from "./whom.ts";

// Making a Soul: a chat like any other, with Stephen. Only its name is asked,
// and then a few things are said with him. One thing is special: over the chat,
// beside its name, is a small light in its own colours. It grows with every
// answer, until it opens, and there is the Soul's head. What was said until then
// fades, as nobody needs it any more, and the Soul says hello: from there on it
// is its own chat (chat/chat-page.tsx). Nobody fills in anything or picks a look.
// A ready-made one says itself what it does. Either is made only once somebody
// presses the button for it: whoever leaves before that has no Soul.

const clears = stylex.keyframes({
  from: { opacity: 0, filter: "blur(4px)" },
  to: { opacity: 1, filter: "blur(0)" },
});
/** From no height at all, and without the room over it. */
const opens = stylex.keyframes({
  from: {
    gridTemplateRows: "0fr",
    marginBlockStart: `calc(-1 * ${space["3"]})`,
  },
  to: { gridTemplateRows: "1fr", marginBlockStart: 0 },
});
/** Out of its light: a little too large, and then as it is. */
const arrives = stylex.keyframes({
  "0%": { opacity: 0, transform: "scale(0.6)" },
  "60%": { opacity: 1, transform: "scale(1.16)" },
  "100%": { transform: "none" },
});
/** The light runs out over the name as it opens. */
const opensUp = stylex.keyframes({
  from: { opacity: 0.7, transform: "scale(0.5)" },
  to: { opacity: 0, transform: "scale(2.6)" },
});
const breathes = stylex.keyframes({
  from: { filter: "brightness(1)" },
  to: { filter: "brightness(1.12)" },
});

/** A phone with its keyboard open: what is asked keeps its place there. */
const low = "@container chat-page (height < 36rem)";

const styles = stylex.create({
  // As a chat's own page (chat-page.tsx).
  page: {
    containerName: "chat-page",
    containerType: "size",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    overflow: "clip",
    color: colors.foreground,
  },
  // Its first row begins clear of the pill (`readingStyles.underPill`), and what goes up is gone under the bar.
  talk: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    maskImage: `linear-gradient(transparent ${space["8"]}, black ${space["16"]})`,
  },
  said: {
    transitionProperty: "opacity",
    transitionDuration: { default: "450ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: "ease-in-out",
  },
  gone: { opacity: 0 },
  box: { maxWidth: "none" },
  word: (delay: string) => ({
    animationName: { default: clears, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: "ease-out",
    animationFillMode: "backwards",
    animationDelay: delay,
  }),
  offers: {
    display: "flex",
    flexWrap: { default: "wrap", [low]: "nowrap" },
    gap: space["2"],
    marginBlockStart: space["1"],
    overflowX: { default: null, [low]: "auto" },
    scrollbarWidth: "none",
  },
  offer: { flexShrink: 0 },
  add: { alignItems: "center", gap: space["3"] },
  // They come later than the question over them: what was said glides up for them, and never jumps.
  glides: (delay: string) => ({
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "1fr",
    animationName: { default: opens, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    animationFillMode: "backwards",
    animationDelay: delay,
  }),
  opening: { minHeight: 0, overflowY: "hidden" },
  pill: {
    cursor: "default",
    backgroundColor: colors.card,
  },
  head: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.controlXs,
    height: size.controlXs,
  },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  place: { gridArea: "1 / 1" },
  comes: {
    animationName: { default: arrives, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: "ease-out",
  },
  // As large as what is known of it, in its own colours.
  light: (
    scale: number,
    light: string,
    middle: string,
    deep: string,
    dark: string
  ) => ({
    gridArea: "1 / 1",
    width: "100%",
    height: "100%",
    borderRadius: "50%",
    backgroundImage: `radial-gradient(circle at 35% 28%, ${light}, ${middle} 24%, ${deep} 58%, ${dark})`,
    boxShadow: `0 0 10px color-mix(in srgb, ${deep} 55%, transparent)`,
    scale: `${scale}`,
    transitionProperty: "scale",
    transitionDuration: { default: duration.open, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
    animationName: { default: breathes, [media.reducedMotion]: "none" },
    animationDuration: "1.6s",
    animationDirection: "alternate",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  }),
  ring: (colour: string) => ({
    gridArea: "1 / 1",
    width: "100%",
    height: "100%",
    borderRadius: "50%",
    backgroundImage: `radial-gradient(closest-side, transparent 45%, ${colour} 75%, transparent)`,
    opacity: 0,
    animationName: { default: opensUp, [media.reducedMotion]: "none" },
    animationDuration: duration.arrive,
    animationTimingFunction: "ease-out",
  }),
});

/** One word more is there after so long, in ms: as fast as somebody listens. */
const PACE = 70;

/** So long `line` takes to say, in ms. */
const spokenIn = (line: string): number => line.split(" ").length * PACE;

/** So long somebody says nothing between two messages, in ms. */
const PAUSE = 250;

/** What is said, after so long: word by word for the eye, at once for who listens. */
const Says = ({
  children: text,
  waits = 0,
}: {
  children: string;
  waits?: number | undefined;
}) => (
  <>
    <span {...stylex.props(visuallyHidden)}>{text}</span>
    <span aria-hidden="true">
      {text.split(" ").map((word, nth) => (
        <span
          key={nth}
          {...stylex.props(styles.word(`${waits + nth * PACE}ms`))}
        >
          {nth === 0 ? word : ` ${word}`}
        </span>
      ))}
    </span>
  </>
);

const after = async (ms: number) => {
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise of its own
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};
/** So long Stephen says nothing after an answer, in ms: the light is looked at for a moment. */
const GROWS = 600;

/** So long after that he waits for a question that fits what was said, in ms: then he asks the one he asks everybody. */
const THINKS = 2500;

/** So many of its first answers must be known for a question to be made of them: its name, and what it does. */
const KNOWN = 2;

/** So long after its hello its own chat takes over, in ms: that looks the same. */
const STAYS = 600;

/** So long what was said until then takes to go, in ms. */
const FADES = 500;

/** The chat of its own, with what they were writing. */
const useOwnChat = (you: string) => {
  const navigate = useNavigate();
  return async (soul: Profile, text: string) => {
    const chatId = crypto.randomUUID();
    starting(chatId, {
      key: crypto.randomUUID(),
      title: soul.name,
      about: { kind: "teammate", id: soul.teammateId },
    });
    if (text !== "") {
      keepDraft(you, chatId, "chat", { text, mentions: [] });
    }
    await navigate({
      ...chatLink(chatId),
      replace: true,
      state: { chatWith: { chatId, soul } },
    });
  };
};

/** What they said to the question after `nth` answers, with that question where it was one of its own, as it says little without: "both". Else `usual`. */
const answered = (
  { answers, fitting }: Told,
  nth: number,
  usual: string
): string => {
  const question = fitting?.[nth]?.question;
  return question === undefined ? usual : `${question} ${answers[nth] ?? ""}`;
};

/** Nobody said anything yet to the ready-made one this is: nothing is lost with it. */
const untouched = ({ ready, wishes }: Told): boolean =>
  ready !== undefined && wishes === undefined;

/** The longest playbook core takes. */
const PLAYBOOK = 20_000;

const useMaking = ({
  you,
  owner,
  ready: taken,
}: {
  you: string;
  owner: Whom;
  /** The ready-made one this is about. */
  ready: ReadySoulId | undefined;
}) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const page = useRef<HTMLDivElement>(null);
  const { failure, run } = useCoreAction();
  const place =
    taken === undefined
      ? newPlace(owner.userId)
      : readyPlace(owner.userId, taken);
  const soul = useReady([]).find(({ id }) => id === taken);
  const [kept, setKept] = useKept<Told>(place);
  const [told, setTold] = useState<Told>(
    () =>
      kept ??
      (soul === undefined
        ? { answers: [], key: crypto.randomUUID() }
        : toldOf(soul))
  );
  const [made, setMade] = useState<Profile>();
  /** What it does, for its first words. */
  const [job, setJob] = useState<string | null>(null);
  const [phase, setPhase] = useState<
    "asks" | "fades" | "fails" | "hears" | "lives" | "makes" | "offers"
  >(() => {
    if (told.answers.length < ALL) {
      return "asks";
    }
    return told.asked === true ? "makes" : "offers";
  });
  const reduced = useReducedMotion();
  // Core takes a while to write how it will work, and a connection that died
  // without a word would never answer.
  useKeepAlive(phase === "makes" && made === undefined);
  const setup = (all: Told) => {
    const { answers, wishes = [], ready, key } = all;
    const [name = "", what = "", way = "", when = ""] = answers;
    return {
      name,
      role: ready?.role ?? lineIn(what, 120),
      ...lookOf(all),
      variant: null,
      starter: ready?.starter ?? "answers",
      playbook: upTo(
        [
          what,
          answered(all, 2, t`How we do it: ${way}`),
          answered(all, 3, t`Ask me first: ${when}`),
          ...wishes,
        ].join("\n"),
        PLAYBOOK
      ),
      outsideMail: "review" as const,
      fromAnswers:
        ready === undefined ? ("typed" as const) : ("picked" as const),
      ...(ready === undefined
        ? {}
        : { locale: interviewLocaleSchema.safeParse(i18n.locale).data }),
      key,
      ...(owner.userId === you ? {} : { ownerId: owner.userId }),
    };
  };
  const create = async (all: Told) => {
    const added = await run(
      async (session) => await session.teammates.create(setup(all)),
      undefined,
      { repeatable: true }
    );
    // What they said is kept until there is a Soul of it. Another may have been
    // begun meanwhile, where they left and came back.
    if (keptAs(core, place) === all) {
      keep(
        core,
        place,
        added !== undefined || untouched(all)
          ? undefined
          : { ...all, asked: false }
      );
    }
    if (added !== undefined) {
      void tellDesks();
    }
    return added;
  };
  /** There, once core has it; `creating`, what core answers. */
  const bear = async (creating: ReturnType<typeof create>) => {
    const added = await creating;
    if (added === undefined) {
      setPhase("fails");
      return;
    }
    setMade(added);
    // Its chat opens with the same words: they are known before it speaks.
    const starts = soulStart(added.teammateId);
    const start = await starts.read(core);
    keepRead(core, starts, start);
    setJob(startIn(start)?.job ?? null);
    if (!reduced) {
      setPhase("fades");
      await after(FADES);
    }
    setPhase("lives");
  };
  /** They pressed for it. Core has it from here on, also where nobody stays to see it born. */
  const make = async () => {
    const all = { ...told, asked: true };
    setPhase("makes");
    setTold(all);
    // Come back to before core answers, it is this one.
    setKept(all, untouched(all));
    // What stands in the box goes along to its own chat.
    keep(core, unsaidAt(place));
    await bear(create(all));
  };
  /** Called once it is known whether a question fits what was said, and whose does it already. */
  const thought = useRef<Record<"alike" | "fits", () => void>>({
    alike: nothing,
    fits: nothing,
  });
  const tell = async (answer: string) => {
    const next =
      told.answers.length === ALL
        ? { ...told, wishes: [...(told.wishes ?? []), answer] }
        : { ...told, answers: [...told.answers, answer] };
    const all = next.answers.length === ALL;
    const fitting = Promise.withResolvers<null>();
    const alike = Promise.withResolvers<null>();
    thought.current = {
      alike: () => {
        alike.resolve(null);
      },
      fits: () => {
        fitting.resolve(null);
      },
    };
    // Whose does it already is looked for once: as soon as it is known what it does.
    if (next.answers.length !== KNOWN) {
      alike.resolve(null);
    }
    flushSync(() => {
      setPhase("hears");
      setTold(next);
      setKept(next);
    });
    if (!reduced) {
      await after(GROWS);
    }
    if (!all && next.answers.length >= KNOWN) {
      await Promise.race([
        Promise.all([fitting.promise, alike.promise]),
        after(THINKS),
      ]);
    }
    setPhase(all ? "offers" : "asks");
  };
  // One they pressed for, and left before core had answered: core makes one
  // Soul by a key, however often it is asked.
  const goOn = useEffectEvent(async (left: () => boolean) => {
    const creating = create(told);
    if (!left()) {
      await bear(creating);
    }
  });
  const unborn = useEffectEvent(() => phase === "makes");
  useEffect(() => {
    let gone = false;
    const start = async () => {
      await goOn(() => gone);
    };
    if (unborn()) {
      void start();
    }
    return () => {
      gone = true;
    };
  }, []);
  const forget = () => {
    setKept(undefined);
  };
  /** What fits what was said so far. */
  const fits = (next: NonNullable<Told["fitting"]>[number]) => {
    const all = {
      ...told,
      fitting: { ...told.fitting, [told.answers.length]: next },
    };
    setTold(all);
    setKept(all);
  };
  return {
    reduced,
    place,
    page,
    told,
    phase,
    failure,
    made,
    job,
    make,
    tell,
    forget,
    fits,
    thought,
  };
};

/** What Stephen asks. */
const useQuestions = (
  { userId: ownerId, name: ownerName }: Whom,
  you: string
) => {
  const { t } = useLingui();
  return ([name = "", ...rest]: readonly string[]): {
    line: string;
    placeholder: string;
  } => {
    if (name === "") {
      return {
        line:
          ownerId === you
            ? t`What shall we call your new Soul?`
            : t`What shall we call the new Soul of ${ownerName}?`,
        placeholder: t`A name`,
      };
    }
    const [what, way] = rest;
    if (what === undefined) {
      return {
        line: t`${name} it is. What should ${name} do for you?`,
        placeholder: t`Tell Stephen`,
      };
    }
    if (way === undefined) {
      return {
        line: t`How do you do that today? Tell it as you would to a new colleague.`,
        placeholder: t`Tell Stephen`,
      };
    }
    return {
      line: t`One last thing. When should ${name} ask you first?`,
      placeholder: t`Tell Stephen`,
    };
  };
};

/** What Stephen asked after the first `nth` answers. */
const askedAt = (
  { answers, fitting }: Told,
  nth: number,
  ask: ReturnType<typeof useQuestions>
): string => fitting?.[nth]?.question ?? ask(answers.slice(0, nth)).line;

/**
 * The next question, and what somebody might answer to it, made from what
 * they said themselves. Stephen waits a moment for it, and asks one question
 * only: without it, the one he asks everybody, `everybodys`.
 */
const useFitting = (
  { told, phase, reduced, fits, thought }: ReturnType<typeof useMaking>,
  everybodys: string
) => {
  const { i18n } = useLingui();
  const core = useCore();
  const known = told.answers.length;
  const { question: line = everybodys, offers = [] } =
    told.fitting?.[known] ?? {};
  // What can be pressed comes once the question over it is asked.
  const spoken = reduced ? 0 : spokenIn(line);
  const ask = useEffectEvent(async (signal: AbortSignal) => {
    const [name = "", what = "", way] = told.answers;
    return await loadFromCore(
      core,
      async ({ teammates }) =>
        await teammates.suggest({
          name,
          what,
          ...(way === undefined ? {} : { way: answered(told, 2, way) }),
          locale: interviewLocaleSchema.safeParse(i18n.locale).data,
        }),
      signal
    );
  });
  /** He hasn't asked anything yet. */
  const early = useEffectEvent(() => phase === "hears");
  const put = useEffectEvent(({ question, suggestions }: Suggested) => {
    fits({ question, offers: suggestions });
  });
  useEffect(() => {
    if (known < KNOWN || known >= ALL || !early()) {
      return nothing;
    }
    const gone = new AbortController();
    const start = async () => {
      const answer = await ask(gone.signal);
      // One that comes later was for a question that is gone.
      if (gone.signal.aborted || !early()) {
        return;
      }
      if (answer.state === "ready" && answer.data !== null) {
        put(answer.data);
      }
      thought.current.fits();
    };
    void start();
    return () => {
      gone.abort();
    };
  }, [known, thought]);
  return { line, offers, spoken };
};

/** Whose does already what this one is to do, and after how many answers Stephen says so. */
interface Alike {
  soul: Public;
  after: number;
}

/**
 * Looks once, as soon as it is known what it does, whether a Soul here does
 * that already. Nothing waits for it: known before the next question is asked,
 * Stephen says it first, else before the one after that.
 */
const useAlike = ({
  told: { answers, ready },
  phase,
  thought,
}: ReturnType<typeof useMaking>): Alike | undefined => {
  const core = useCore();
  const [alike, setAlike] = useState<Alike>();
  const known = answers.length;
  const what = known >= KNOWN && ready === undefined ? answers[1] : undefined;
  const put = useEffectEvent((soul: Public) => {
    setAlike({ soul, after: phase === "hears" ? known : known + 1 });
  });
  useEffect(() => {
    if (what === undefined) {
      return nothing;
    }
    const gone = new AbortController();
    const compare = async () => {
      const answer = await loadFromCore(
        core,
        async ({ teammates }) => await teammates.alike({ what }),
        gone.signal
      );
      if (
        !gone.signal.aborted &&
        answer.state === "ready" &&
        answer.data !== null
      ) {
        put(answer.data);
      }
      if (!gone.signal.aborted) {
        thought.current.alike();
      }
    };
    void compare();
    return () => {
      gone.abort();
    };
  }, [core, thought, what]);
  return alike;
};

/** Something said, and the Soul it is about, which stands under it; `waits`, so long after the one before it, in ms. */
type Line = Said & { soul?: Public; waits?: number };

/** Said together, one after the other. */
const inTurn = (lines: readonly Line[]): Line[] => {
  let waits = 0;
  return lines.map((line) => {
    const one = { ...line, waits };
    waits += spokenIn(line.words) + PAUSE;
    return one;
  });
};

/** So long until `line` is said to the end, in ms. */
const endOf = ({ words, waits = 0 }: Line): number => waits + spokenIn(words);

/** What Stephen says of it. */
const useAlikeWords = (
  alike: Alike | undefined,
  you: string
): (Line & { after: number }) | undefined => {
  const { t } = useLingui();
  if (alike === undefined) {
    return undefined;
  }
  const { soul } = alike;
  const { ownerId, ownerName, name } = soul;
  const words = (): string => {
    if (ownerId === you) {
      return t`You already have ${name} for this. You can go to ${name}, or carry on here.`;
    }
    return ownerName === null
      ? t`There is already ${name} for this. You can ask ${name}, or carry on and make your own.`
      : t`${ownerName} already has ${name} for this. You can ask ${name}, or carry on and make your own.`;
  };
  return { by: "stephen", words: words(), soul, after: alike.after };
};

/** Over the chat, whom it is with: a light as long as nobody is there. */
const Pill = ({
  name,
  known,
  soul,
  there,
  born,
}: {
  name: string;
  /** So much was said. */
  known: number;
  /** What it looks like. */
  soul: Look;
  there: boolean;
  /** It came just now. */
  born: boolean;
}) => {
  const { colours } = designOf(soul);
  return (
    <div {...stylex.props(chatPill, styles.pill)}>
      <span aria-hidden="true" {...stylex.props(styles.head)}>
        {there ? (
          <span {...stylex.props(styles.place, born && styles.comes)}>
            <PillHead look={soul} mood="watching" />
          </span>
        ) : (
          <span
            {...stylex.props(styles.light(0.4 + 0.15 * known, ...colours))}
          />
        )}
        {born ? <span {...stylex.props(styles.ring(colours[2]))} /> : null}
      </span>
      <span {...stylex.props(styles.name)}>
        {name === "" ? <Trans>New Soul</Trans> : name}
      </span>
    </div>
  );
};

/** What Stephen says to a name a Soul can't have; `again`, once he has said it. */
const useNo = () => {
  const { t } = useLingui();
  return (
    trouble: NonNullable<ReturnType<typeof nameTrouble>>,
    again: boolean
  ): string => {
    if (trouble === "sentence") {
      return t`That’s a whole sentence. Just a name is enough.`;
    }
    if (trouble === "nonsense") {
      return t`Try calling that across the office. What’s a real name for it?`;
    }
    return again
      ? t`Nice try. I’ll wait for one you’d say to a customer.`
      : t`Not that one, it has to introduce itself to people. What else?`;
  };
};

/** Everything that was said, the last of it just now. */
const useSaid = (
  {
    told,
    made,
    job,
    phase,
  }: Pick<ReturnType<typeof useMaking>, "job" | "made" | "phase" | "told">,
  ask: ReturnType<typeof useQuestions>,
  /** What Stephen says before he asks what comes after so many answers. */
  first: (Line & { after: number }) | undefined
): Line[] => {
  const { t } = useLingui();
  const greeting = useGreeting();
  const { answers, wishes = [], ready } = told;
  const [name = ""] = answers;
  if (phase === "lives") {
    // As its own chat says it (chat-body.tsx): this is that chat already.
    return inTurn(greeting(name, job).map((words) => ({ by: "soul", words })));
  }
  /** What they still want, each heard by whoever they tell it. */
  const wished = wishes.flatMap((words, nth): Line[] => [
    { by: "you", words },
    ...(phase === "hears" && nth === wishes.length - 1
      ? []
      : [
          ready === undefined
            ? {
                by: "stephen" as const,
                words: t`I’ll pass that on to ${name}. Anything else?`,
              }
            : {
                by: "soul" as const,
                words: t`Got it, I’ll keep that in mind. Anything else?`,
              },
        ]),
  ]);
  const failed: Line[] =
    phase === "fails"
      ? [{ by: "stephen", words: t`That didn’t work. Shall we try again?` }]
      : [];
  if (ready !== undefined) {
    const { about, first: asksFirst } = ready;
    const [hello] = greeting(name);
    // What it was told is ours, not theirs: that is never shown as said.
    return [
      ...inTurn([
        { by: "soul", words: hello },
        {
          by: "soul",
          words: t`${about} Nothing goes out before you’ve checked it.`,
        },
        {
          by: "soul",
          words: t`${asksFirst} Want something done differently? Just tell me.`,
        },
      ]),
      ...wished,
      ...(phase === "makes" || phase === "fades"
        ? [
            {
              by: "soul" as const,
              words: t`I’m reading up on your company first. One moment.`,
            },
          ]
        : failed),
    ];
  }
  const asks = (nth: number): Line[] => [
    ...(first?.after === nth ? [first] : []),
    { by: "stephen", words: askedAt(told, nth, ask) },
  ];
  const said = answers.flatMap((words, nth): Line[] => [
    ...asks(nth),
    { by: "you", words },
  ]);
  if (phase === "hears" && wishes.length === 0) {
    return said;
  }
  if (answers.length < ALL) {
    return [...said, ...asks(answers.length)];
  }
  const known: Line[] = [
    ...said,
    {
      by: "stephen",
      words: t`That’s all I need. Add ${name} when you’re ready, or tell me what should still be different.`,
    },
    ...wished,
    ...failed,
  ];
  if (phase !== "makes" && phase !== "fades") {
    return known;
  }
  // Core is writing how it will work: that takes a while.
  const words =
    made === undefined
      ? t`I’m writing down how ${name} will work. One moment.`
      : t`${name}, are you ready?`;
  return [...known, { by: "stephen", words }];
};

/** The cursor is where the answer goes. */
const useCursor = (page: RefObject<HTMLDivElement | null>, phase: string) => {
  // Whatever was pressed is gone with the question it answered: the cursor isn't lost with it.
  useEffect(() => {
    if (phase !== "fades" && document.activeElement === document.body) {
      boxOf(page.current)?.focus({ preventScroll: true });
    }
  }, [page, phase]);
};

/** What can be pressed under what was said last. */
const Offers = ({
  making: { told, made, phase, make },
  whose,
  offers,
  spoken,
  said,
  text,
  onPick,
  onAnew,
}: {
  making: ReturnType<typeof useMaking>;
  /** What stands in the box: an offer that is in it can't be pressed again. */
  text: string;
  onPick: (words: string) => void;
  /** Everything that was said is to go. */
  onAnew: () => void;
  offers: readonly string[];
  /** So long the question over them takes, in ms. */
  spoken: number;
  /** So long until everything over them is said, in ms. */
  said: number;
  /** Whom it is made for, where that is somebody else. */
  whose: string | undefined;
}) => {
  const { answers } = told;
  const [name = ""] = answers;
  if (phase === "lives" && made?.rights.includes("assign") === false) {
    return (
      <Button asChild size="sm" variant="secondary">
        <Link search={{ item: made.teammateId }} to="/teammates">
          <Trans>See what {name} can do</Trans>
        </Link>
      </Button>
    );
  }
  if (phase === "offers") {
    return (
      <div {...stylex.props(speakerRoom, styles.glides(`${said}ms`))}>
        <div
          {...stylex.props(
            styles.offers,
            styles.add,
            styles.opening,
            ringInsetMarker
          )}
        >
          <Button
            onClick={() => {
              void make();
            }}
            size="sm"
          >
            {whose === undefined ? (
              <Trans>Add to my Souls</Trans>
            ) : (
              <Trans>Add to the Souls of {whose}</Trans>
            )}
          </Button>
          {whose === undefined ? (
            <span {...stylex.props(look.small, look.muted)}>
              <Trans>Not one of your Souls yet</Trans>
            </span>
          ) : null}
        </div>
      </div>
    );
  }
  if (phase === "fails") {
    return (
      <div {...stylex.props(styles.offers, ringInsetMarker)}>
        <Button
          onClick={() => {
            void make();
          }}
          size="sm"
        >
          <Trans>Try again</Trans>
        </Button>
        <Button onClick={onAnew} size="sm" variant="secondary">
          <Trans>Start over</Trans>
        </Button>
      </div>
    );
  }
  return phase !== "asks" || offers.length === 0 ? null : (
    <div {...stylex.props(styles.glides(`${spoken}ms`))}>
      <div {...stylex.props(styles.offers, styles.opening, ringInsetMarker)}>
        {offers.map((words, nth) => (
          <span
            key={words}
            {...stylex.props(
              styles.offer,
              styles.word(`${spoken + 120 * nth}ms`)
            )}
          >
            <Button
              disabled={text.includes(words)}
              onClick={() => {
                onPick(words);
              }}
              size="sm"
              variant="secondary"
            >
              {words}
            </Button>
          </span>
        ))}
      </div>
    </div>
  );
};

/** Hello, and from there on the chat is its own. */
const useLeaving = (
  { told, made, job, phase }: ReturnType<typeof useMaking>,
  you: string,
  text: string
) => {
  const goOn = useOwnChat(you);
  const greeting = useGreeting();
  const reduced = useReducedMotion();
  const [name = ""] = told.answers;
  const go = useEffectEvent(async () => {
    if (made !== undefined) {
      await goOn(made, text);
    }
  });
  /** Its hello is said to the end first. */
  const hello = useEffectEvent(
    () =>
      STAYS + PAUSE + (reduced ? 0 : spokenIn(greeting(name, job).join(" ")))
  );
  const leaves = made?.rights.includes("assign") === true && phase === "lives";
  useEffect(() => {
    if (!leaves) {
      return nothing;
    }
    // Asked only then, with what they wrote until then.
    const leaving = setTimeout(() => {
      void go();
    }, hello());
    return () => {
      clearTimeout(leaving);
    };
  }, [leaves]);
};

/** The way back, and whom it is with. */
const Bar = ({
  making: { told, phase },
}: {
  making: ReturnType<typeof useMaking>;
}) => {
  const { t } = useLingui();
  const { answers } = told;
  const back = t`Back to Souls`;
  return (
    <ChatBar
      back={
        <Button aria-label={back} asChild size="icon" variant="ghost">
          <Link aria-label={back} to="/teammates">
            <Icon icon={ArrowLeftIcon} />
          </Link>
        </Button>
      }
      menu={undefined}
    >
      <Pill
        born={told.ready === undefined && phase === "lives"}
        known={answers.length}
        name={answers[0] ?? ""}
        soul={lookOf(told)}
        // One that is ready made is up there from the start.
        there={told.ready !== undefined || phase === "lives"}
      />
    </ChatBar>
  );
};

/** Everything that is `shown` of the talk, and what comes under it. */
const Rows = ({
  making: { told, phase },
  shown,
  you,
  children,
}: {
  making: ReturnType<typeof useMaking>;
  shown: readonly Line[];
  you: string;
  children: ReactNode;
}) => {
  const [name = ""] = told.answers;
  return (
    <div {...stylex.props(styles.said, phase === "fades" && styles.gone)}>
      <MadeRows role="log">
        {shown.map(({ by, words, soul, waits }, nth) => (
          <Fragment key={`${by} ${nth}`}>
            <MadeBubble
              by={by}
              fresh
              lasts={by === "you" ? 0 : spokenIn(words)}
              name={speakerOf(shown, nth, name)}
              soul={lookOf(told)}
              waits={waits}
            >
              {by === "you" ? (
                words
              ) : (
                <Says key={words} waits={waits}>
                  {words}
                </Says>
              )}
            </MadeBubble>
            {soul === undefined ? null : (
              <div
                {...stylex.props(
                  speakerRoom,
                  styles.word(`${spokenIn(words)}ms`)
                )}
              >
                <SoulTold teammate={soul} you={you} />
              </div>
            )}
          </Fragment>
        ))}
        {children}
      </MadeRows>
    </div>
  );
};

const Title = ({ told: { answers, ready } }: { told: Told }) => (
  <h1 {...stylex.props(visuallyHidden)}>
    {ready === undefined ? <Trans>New Soul</Trans> : answers[0]}
  </h1>
);

const Talk = ({
  owner,
  ready,
  you,
  onAnew,
}: {
  owner: Whom;
  ready: ReadySoulId | undefined;
  you: string;
  onAnew: () => void;
}) => {
  const { t } = useLingui();
  const making = useMaking({ you, owner, ready });
  const { page, told, phase, place } = making;
  const ask = useQuestions(owner, you);
  /** What they were writing as they left. */
  const [unsaid, setUnsaid] = useKept<string>(unsaidAt(place));
  const [text, setText] = useState(unsaid ?? "");
  const { answers } = told;
  const [name = ""] = answers;
  const question = ask(answers);
  const lives = phase === "lives";
  const asks = phase === "asks";
  /** What they send is taken: an answer, or what they still want different. */
  const hears = asks || phase === "offers";
  /** The names it can't have, each with what Stephen said to it: here alone, never in the chat it gets. */
  const [refused, setRefused] = useState<readonly Said[]>([]);
  const no = useNo();
  const alike = useAlike(making);
  const said = useSaid(making, ask, useAlikeWords(alike, you));
  const shown = lives ? said : said.toSpliced(1, 0, ...refused);
  const { line, offers, spoken } = useFitting(making, question.line);
  const last = shown.at(-1);
  const talk = useRef<HTMLDivElement>(null);
  useLeaving(making, you, text);
  useCursor(page, phase);
  const write = (words: string) => {
    setText(words);
    // Once they have added it, it is for the Soul, in the chat it gets.
    setUnsaid(told.asked !== true && words !== "" ? words : undefined);
  };
  /** An offer goes into the box, under what they wrote themselves: they can change it, add to it, and send it. */
  const pick = (words: string) => {
    flushSync(() => {
      write(
        upTo(text.trim() === "" ? words : `${text.trimEnd()}\n${words}`, WORDS)
      );
    });
    const box = boxOf(page.current);
    if (box) {
      box.focus({ preventScroll: true });
      const caret = document.getSelection();
      caret?.selectAllChildren(box);
      caret?.collapseToEnd();
    }
  };
  /** An answer, from the box: nothing of it is left there. */
  const tell = (answer: string) => {
    write("");
    // Whoever read back through it is where it goes on again.
    talk.current?.firstElementChild?.scrollTo?.({ top: 0 });
    if (answer !== "") {
      void making.tell(answer);
    }
  };
  const naming = answers.length === 0;
  const call = (words: string) => {
    const called = nameIn(words);
    const trouble = nameTrouble(called);
    if (trouble === undefined || called === "") {
      tell(called);
      return;
    }
    write("");
    setRefused([
      ...refused,
      { by: "you", words: called },
      {
        by: "stephen",
        words: no(trouble, refused.length > 0),
      },
    ]);
  };
  const message = t`Message ${name}…`;
  /** Whoever is written to is the Soul: from the start where it is ready made. */
  const its = lives || told.ready !== undefined;
  // The box is named by the question only once that is asked: named earlier,
  // whoever goes by the name answers while nothing can be sent yet.
  const boxName = asks ? line : question.placeholder;
  return (
    <div ref={page} {...stylex.props(styles.page, pageStyles.foot)}>
      <Title told={told} />
      <Bar making={making} />
      <section
        aria-label={name === "" ? t`New Soul` : name}
        {...stylex.props(chatColumn.canvas)}
      >
        <div ref={talk} {...stylex.props(readingStyles.underPill, styles.talk)}>
          <Standing>
            <Rows making={making} shown={shown} you={you}>
              <Offers
                making={making}
                offers={offers}
                said={making.reduced || last === undefined ? 0 : endOf(last)}
                spoken={spoken}
                whose={owner.userId === you ? undefined : owner.name}
                onAnew={() => {
                  making.forget();
                  onAnew();
                }}
                onPick={pick}
                text={text}
              />
              {phase === "fails" ? <Failed why={making.failure} /> : null}
            </Rows>
          </Standing>
        </div>
        <Foot>
          <Composer
            busy={!hears}
            label={its ? message : boxName}
            onSend={(words) => {
              if (hears) {
                if (naming) {
                  call(words);
                } else {
                  tell(wordsIn(words));
                }
              }
            }}
            onText={(words) => {
              write(hears ? upTo(words, naming ? NAME : WORDS) : words);
            }}
            placeholder={its ? message : question.placeholder}
            style={styles.box}
            text={text}
            unlit
          />
        </Foot>
      </section>
    </div>
  );
};

export const Creator = ({
  owner: whose,
  ready,
  you,
}: {
  /** Whom it is made for, where that is somebody else. */
  owner: Whom | undefined;
  /** The ready-made one somebody looks at, in place of a new one. */
  ready?: ReadySoulId | undefined;
  you: string;
}) => {
  const { t } = useLingui();
  const owner = whose ?? { userId: you, name: t`You` };
  /** How often somebody began anew. */
  const [round, setRound] = useState(0);
  return (
    <Talk
      key={`${owner.userId} ${ready} ${round}`}
      onAnew={() => {
        setRound(round + 1);
      }}
      owner={owner}
      ready={ready}
      you={you}
    />
  );
};
