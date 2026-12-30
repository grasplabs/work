import { interviewLocaleSchema } from "@grasp-os/shared/onboarding";
import { nameTrouble } from "@grasp-os/shared/soul-names";
import type { Profile, Public, Suggested } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import type { Making } from "@grasp-os/souls/making";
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
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";

import { ChatBar, chatPill } from "../chat/chat-bar.tsx";
import { boxOf, chatColumn, Foot, Standing } from "../chat/chat-body.tsx";
import { chatLink } from "../chat/chat-link.ts";
import { useOpensChat } from "../chat/chat-soul.ts";
import { starting } from "../chat/chat-starts.ts";
import { Composer } from "../chat/composer/composer.tsx";
import { keepDraft } from "../chat/composer/drafts.ts";
import { MadeBubble, MadeRows, speakerOf } from "../chat/made-talk.tsx";
import type { Said } from "../chat/made-talk.tsx";
import { readingStyles } from "../chat/reading.stylex.ts";
import { soulStart, startIn, useGreeting } from "../chat/soul-start.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useKeepAlive } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { keepRead } from "../frame/frame-read.ts";
import { resolvedTheme } from "../frame/theme.ts";
import { loadDrawing, usePlain } from "../souls/drawing.ts";
import { PillHead } from "../souls/pill-head.tsx";
import { lineIn, NAME, nameIn, upTo, WORDS, wordsIn } from "./answers.ts";
import { GetSoul } from "./get-soul.tsx";
import { flyUp } from "./go-up.ts";
import { lookFrom } from "./look.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Failed } from "./parts.tsx";
import { readyPlace } from "./ready.ts";
import { tellDesks } from "./sync.ts";
import { ALL } from "./told.ts";
import type { Told } from "./told.ts";
import { keep, keptAs, useKept } from "./unsent-drafts.ts";
import type { Whom } from "./whom.ts";

// Making a Soul: a chat like any other. Only its name is asked, and then a few
// things are said with Stephen. In the room over what is said it gets dark, and
// he has a small light on his hand: it grows with every answer,
// until the Soul is born out of it and it is day. What was said until then
// fades, as nobody needs it any more. The Soul says hello, goes up to its place
// over the chat, and its words go up to the top with it: from there on it is
// its own chat (chat/chat-page.tsx). Nobody fills in anything or picks a look.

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
const arrives = stylex.keyframes({
  "0%": { transform: "none" },
  "40%": { transform: "scale(1.12, 1.06)" },
  "100%": { transform: "none" },
});
const breathes = stylex.keyframes({
  from: { filter: "brightness(1)" },
  to: { filter: "brightness(1.25)" },
});

/** So long it takes to get dark, in ms. */
const DUSK = 900;

/** So long after they begin to go the chat takes their place, in ms. */
const GOES = 700;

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
  // Everything of the chat, in what it wears at night: what somebody says is
  // as light as what it becomes.
  night: {
    colorScheme: "dark",
    "--damsko-background": "#110f33",
    "--damsko-card": "#1a1842",
    "--damsko-muted-foreground": "#a9a6cf",
    // The send button while there is nothing to send.
    "--damsko-mint-deep": "#cfcaf5",
    "--damsko-bubble-tinted": "#2d2a63",
    "--damsko-primary": "#f0ecff",
    "--damsko-primary-hover": "#fff",
    "--damsko-primary-disabled": "rgb(240 236 255 / 14%)",
    "--damsko-primary-foreground-disabled": "rgb(240 236 255 / 70%)",
    "--damsko-primary-light": "none",
    "--damsko-primary-foreground": "#17123a",
  },
  // The film plays behind the chat. The night comes slowly, as in a cinema.
  room: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    pointerEvents: "none",
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: { default: `${DUSK}ms`, [media.reducedMotion]: "0s" },
    transitionTimingFunction: "ease-in-out",
  },
  there: { opacity: 1 },
  // On its way up it passes in front of everything.
  over: { zIndex: 2 },
  // Whoever plays stands small over it, and it goes on under them as any chat does under its bar.
  talk: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    marginBlockStart: "35cqh",
    maskImage: `linear-gradient(transparent, black ${space["12"]})`,
    transitionProperty: "margin-block-start",
    transitionDuration: { default: "700ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  // Once nobody plays there any more, what was said before is there again.
  whole: {
    marginBlockStart: 0,
    transitionDelay: { default: `${GOES}ms`, [media.reducedMotion]: "0s" },
  },
  // Nobody plays over a ready-made one: its chat is there from the start.
  atOnce: { marginBlockStart: 0, transitionDuration: "0s" },
  said: {
    transitionProperty: "opacity",
    transitionDuration: { default: "450ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: "ease-in-out",
  },
  gone: { opacity: 0 },
  foot: { position: "relative" },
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
    transitionProperty: "background-color, color, border-color",
    transitionDuration: duration.popup,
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
  // It lies ready under the light, so that it is there in the very moment it comes.
  waits: { position: "absolute", opacity: 0 },
  comes: { opacity: 1 },
  arrives: {
    animationName: { default: arrives, [media.reducedMotion]: "none" },
    animationDuration: "420ms",
    animationTimingFunction: "ease-out",
  },
  // The same light as on Stephen's hand, and it grows as that does.
  light: (scale: number) => ({
    width: 18,
    height: 18,
    borderRadius: "50%",
    backgroundImage:
      "radial-gradient(closest-side, #fff 0 34%, #ffe6b4 52%, rgb(255 206 120 / 35%) 72%, transparent)",
    scale: `${scale}`,
    transitionProperty: "scale, opacity",
    transitionDuration: duration.open,
    animationName: { default: breathes, [media.reducedMotion]: "none" },
    animationDuration: "1.6s",
    animationDirection: "alternate",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  }),
  // By day white wouldn't be seen.
  sun: {
    backgroundImage:
      "radial-gradient(closest-side, #ffd77a 0 34%, #ffc14d 52%, rgb(255 176 64 / 35%) 72%, transparent)",
  },
});

/** One word more is there after so long, in ms: as fast as somebody listens. */
const PACE = 70;

/** So long `line` takes to say, in ms. */
const spokenIn = (line: string): number => line.split(" ").length * PACE;

/** What is said: word by word for the eye, at once for who listens. */
const Says = ({ children: text }: { children: string }) => (
  <>
    <span {...stylex.props(visuallyHidden)}>{text}</span>
    <span aria-hidden="true">
      {text.split(" ").map((word, nth) => (
        <span key={nth} {...stylex.props(styles.word(`${nth * PACE}ms`))}>
          {nth === 0 ? word : ` ${word}`}
        </span>
      ))}
    </span>
  </>
);

const lookOf = ({ key, look }: Told): Look => look ?? lookFrom(key);

const loadFilm = async () => {
  const [drawing, { mountMaking }] = await Promise.all([
    loadDrawing(),
    import("@grasp-os/souls/making"),
  ]);
  return { mountMaking, live: drawing !== null };
};

const after = async (ms: number) => {
  // oxlint-disable-next-line promise/avoid-new -- a timer has no promise of its own
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};
/** Done once whoever was born has landed and looked round, or as `over` says so; `comes`, as it leaps up. */
const stands = async (
  scene: Making,
  over: () => boolean,
  comes: () => void
) => {
  while (!over() && scene.places()?.soul === undefined) {
    // oxlint-disable-next-line no-await-in-loop -- it looks again after a while
    await after(100);
  }
  if (!over()) {
    comes();
    await after(1700);
  }
};

/** So long whoever is born waits for a film that isn't there yet, or stands still, in ms. */
const WAITS = 3000;

/** So long a birth may take, in ms, with all that was asked for before it: 14 s, and as much for a slow machine. */
const LONGEST = 25_000;

/** The film, and where it plays: nothing where it couldn't be loaded or isn't `played`, and the words go on without. */
const useFilm = (you: string, played: boolean) => {
  const host = useRef<HTMLDivElement>(null);
  /** Only from its first picture on: before that it can't be asked anything. */
  const film = useRef<Making>(null);
  /** Nobody waits for it any more. */
  const over = useRef(false);
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [settled] = useState(() => Promise.withResolvers<null>());
  /** How many films were there: another one takes over where the graphics card went. */
  const [there, setThere] = useState(0);
  /** It is dark enough for the chat to be light on it. */
  const [night, setNight] = useState(false);
  const reduced = useReducedMotion();
  const plain = usePlain();
  const load = useEffectEvent(
    async (
      inPlain: boolean,
      left: () => boolean,
      playing: (made: Making) => void
    ) => {
      const { mountMaking, live } = await loadFilm();
      if (left() || host.current === null) {
        return;
      }
      const scene = mountMaking(host.current, {
        dark: resolvedTheme(you) === "dark",
        calm: reduced || inPlain || !live,
      });
      playing(scene);
      await scene.there;
      if (left()) {
        scene.stop();
        return;
      }
      film.current = scene;
      setThere((so) => so + 1);
      settled.resolve(null);
      if (!reduced) {
        await after(DUSK / 2);
      }
      if (!left()) {
        setNight(true);
      }
    }
  );
  useEffect(() => {
    let gone = false;
    let scene: Making | undefined;
    const left = () => gone || over.current;
    const start = async () => {
      if (!played) {
        settled.resolve(null);
        return;
      }
      try {
        await load(plain, left, (made) => {
          scene = made;
        });
      } catch {
        // It is dark, and everything can be said all the same.
        if (!left()) {
          settled.resolve(null);
        }
      }
    };
    void start();
    return () => {
      gone = true;
      film.current = null;
      scene?.stop();
    };
  }, [plain, played, settled]);
  const ends = () => {
    over.current = true;
    film.current?.stop();
    film.current = null;
  };
  /** The film, once it is there; without one after a while, there will be none. */
  const ready = async () => {
    await Promise.race([settled.promise, after(WAITS)]);
    if (film.current === null) {
      ends();
    }
    return film.current;
  };
  return { host, film, there, night, reduced, ends, ready };
};

/** So long Stephen says nothing after an answer, in ms. */
const GROWS = 900;

/** So long after that he waits for a question that fits what was said, in ms: then he asks the one he asks everybody. */
const THINKS = 2500;

/** So many of its first answers must be known for a question to be made of them: its name, and what it does. */
const KNOWN = 2;

/** So long somebody who was just born stays to be looked at, after hello, in ms. */
const STAYS = 2600;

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

const useMaking = ({ you, owner }: { you: string; owner: Whom }) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const page = useRef<HTMLDivElement>(null);
  const { failure, run } = useCoreAction();
  /** One they took as it is comes before one they are making themselves, which stays for later. */
  // oxlint-disable-next-line react/hook-use-state -- where it is kept stays the same until it is there
  const [place] = useState(() =>
    keptAs(core, readyPlace(owner.userId)) === undefined
      ? `new ${owner.userId}`
      : readyPlace(owner.userId)
  );
  const [kept, setKept] = useKept<Told>(place);
  const [told, setTold] = useState<Told>(
    () => kept ?? { answers: [], key: crypto.randomUUID() }
  );
  const [made, setMade] = useState<Profile>();
  /** What it does, for its first words. */
  const [job, setJob] = useState<string | null>(null);
  const [phase, setPhase] = useState<
    "asks" | "fades" | "hears" | "here" | "lives" | "makes" | "up"
  >(told.answers.length === ALL ? "makes" : "asks");
  /** It was born: the night is over. */
  const [day, setDay] = useState(false);
  const { host, film, there, night, reduced, ends, ready } = useFilm(
    you,
    told.ready === undefined
  );
  const design = designOf(lookOf(told));
  // Core takes a while to write how it will work, and a connection that died
  // without a word would never answer.
  useKeepAlive(
    told.answers.length === ALL && made === undefined && phase !== "asks"
  );
  const setup = (all: Told) => {
    const { answers, ready: taken, key } = all;
    const [name = "", what = "", way = "", when = ""] = answers;
    return {
      name,
      role: taken?.role ?? lineIn(what, 120),
      ...lookOf(all),
      variant: null,
      starter: taken?.starter ?? "answers",
      playbook: [
        what,
        answered(all, 2, t`How we do it: ${way}`),
        answered(all, 3, t`Ask me first: ${when}`),
      ].join("\n"),
      outsideMail: "review" as const,
      fromAnswers:
        taken === undefined ? ("typed" as const) : ("picked" as const),
      ...(taken === undefined
        ? {}
        : { locale: interviewLocaleSchema.safeParse(i18n.locale).data }),
      key,
      ...(owner.userId === you ? {} : { ownerId: owner.userId }),
    };
  };
  /** Core has it from here on, also where nobody stays to see it born. */
  const create = async (all: Told) => {
    if (all.ready !== undefined) {
      // Its card, pressed again before core answers, is this one: also as it is tried again.
      keep(core, place, all, true);
    }
    const soul = await run(
      async (session) => await session.teammates.create(setup(all)),
      undefined,
      { repeatable: true }
    );
    // What they said themselves is kept until there is a Soul of it. One that
    // is ready made is a press away: it never comes back in place of a new
    // one. Another may have been begun meanwhile, where they left and came back.
    const done = soul !== undefined || all.ready !== undefined;
    if (done && keptAs(core, place) === all) {
      keep(core, place);
    }
    if (soul !== undefined) {
      void tellDesks();
    }
    return soul;
  };
  /** Born, once core has it; `creating`, what core answers. */
  const bear = async (creating: ReturnType<typeof create>) => {
    const soul = await creating;
    if (soul === undefined) {
      setPhase("asks");
      return;
    }
    setMade(soul);
    // Its chat opens with the same words: they are known before it speaks.
    const starts = soulStart(soul.teammateId);
    const [start, scene] = await Promise.all([starts.read(core), ready()]);
    keepRead(core, starts, start);
    setJob(startIn(start)?.job ?? null);
    if (scene !== null) {
      let over = false;
      const birth = async () => {
        await scene.name(soul.name);
        await Promise.race([
          scene.born(design, resolvedTheme(you) === "dark"),
          stands(
            scene,
            () => over,
            () => {
              setDay(true);
            }
          ),
        ]);
        return true;
      };
      const seen = await Promise.race([birth(), after(LONGEST)]);
      over = true;
      if (seen !== true) {
        // The Soul is there, whatever became of the film: nobody waits for that.
        ends();
      }
    }
    setDay(true);
    // What a ready-made one says while it reads up is no talk to clear away.
    if (!reduced && told.ready === undefined) {
      setPhase("fades");
      await after(FADES);
    }
    setPhase("lives");
  };
  const make = async (all: Told, creating = create(all)) => {
    setPhase("makes");
    await bear(creating);
  };
  /** Called once it is known whether a question fits what was said, and whose does it already. */
  const thought = useRef<Record<"alike" | "fits", () => void>>({
    alike: nothing,
    fits: nothing,
  });
  const tell = async (answer: string) => {
    const next = { ...told, answers: [...told.answers, answer] };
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
    // Whoever leaves while it still grows has their Soul all the same.
    const creating = next.answers.length === ALL ? create(next) : undefined;
    const scene = film.current;
    const known = next.answers.length - 1;
    scene?.listen(false);
    scene?.hears();
    if (known === 1 || known === 2 || known === 3) {
      void scene?.grow(known, design);
    }
    // It is looked at for a moment, before anything more is said.
    if (scene !== null && !reduced) {
      await after(GROWS);
    }
    if (creating === undefined) {
      if (next.answers.length >= KNOWN) {
        await Promise.race([
          Promise.all([fitting.promise, alike.promise]),
          after(THINKS),
        ]);
      }
      setPhase("asks");
    } else {
      await make(next, creating);
    }
  };
  // Somebody comes back to one half made, or another film took over: the light
  // is as large as it was, and whoever was born is there.
  const resume = useEffectEvent(() => {
    for (const known of [1, 2, 3] as const) {
      if (known < told.answers.length) {
        void film.current?.grow(known, design);
      }
    }
    if (day) {
      void film.current?.born(design, resolvedTheme(you) === "dark");
    }
  });
  useEffect(() => {
    if (there > 0) {
      resume();
    }
  }, [there]);
  // One that is ready made, or one they left before core had answered: core
  // makes one Soul by a key, however often it is asked. It is asked at once,
  // so that whoever leaves again has their Soul all the same.
  const goOn = useEffectEvent(async (left: () => boolean) => {
    const creating = create(told);
    await ready();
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
  /** Up into its place over the chat, where its head is from then on. */
  const goUp = async (head: HTMLElement | null) => {
    const scene = film.current;
    setPhase("up");
    if (scene !== null && host.current && head && !reduced) {
      try {
        // Only its head goes up: that is all of it that stands there. In a
        // tab nobody looks at there are no frames, and it is there without.
        const home = await Promise.race([scene.home(), after(WAITS)]);
        const last = home === true ? scene.places()?.soul : undefined;
        if (last !== undefined) {
          await flyUp(host.current, last, head, design.head.bare);
        }
      } catch {
        // It is up there, whether or not anybody saw it go.
      }
    }
    flushSync(() => {
      setPhase("here");
    });
    ends();
  };
  return {
    reduced,
    place,
    page,
    host,
    film,
    there,
    day,
    night: night && !day,
    told,
    phase,
    failure,
    made,
    job,
    make,
    tell,
    goUp,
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
    const look = async () => {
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
    void look();
    return () => {
      gone.abort();
    };
  }, [core, thought, what]);
  return alike;
};

/** What Stephen says of it. */
const useAlikeWords = (
  alike: Alike | undefined,
  you: string
): { words: string; after: number } | undefined => {
  const { t } = useLingui();
  if (alike === undefined) {
    return undefined;
  }
  const { ownerId, ownerName, name, role } = alike.soul;
  const words = (): string => {
    if (ownerId === you) {
      return t`You already have ${name} for this: ${role}. You can go to ${name}, or carry on here.`;
    }
    return ownerName === null
      ? t`There is already ${name} for this: ${role}. You can ask ${name}, or carry on and make your own.`
      : t`${ownerName} already has ${name} for this: ${role}. You can ask ${name}, or carry on and make your own.`;
  };
  return { words: words(), after: alike.after };
};

/** The way to it, while what Stephen said of it stands over the question. */
const ToAlike = ({
  alike,
  making: { told, phase },
  you,
}: {
  alike: Alike | undefined;
  making: ReturnType<typeof useMaking>;
  you: string;
}) => {
  const opensChat = useOpensChat();
  if (phase !== "asks" || alike?.after !== told.answers.length) {
    return null;
  }
  const { soul } = alike;
  const { name, ownerId, shared } = soul;
  return (
    <div {...stylex.props(styles.offers, ringInsetMarker)}>
      <Button onClick={opensChat(soul)} size="sm" variant="secondary">
        <Trans>Go to {name}</Trans>
      </Button>
      {ownerId === you || shared === null ? null : (
        <GetSoul blueprint={shared.id} name={name} place="talk" />
      )}
    </div>
  );
};

type RefFilm = RefObject<Making | null>;

/** Over the chat, whom it is with: a light as long as nobody is there. */
const Pill = ({
  name,
  known,
  day,
  soul,
  phase,
  head,
}: {
  name: string;
  /** So much was said. */
  known: number;
  /** It was born: the night is over. */
  day: boolean;
  /** Whoever comes up here, once it is born. */
  soul: Look | undefined;
  phase: string;
  head: RefObject<HTMLSpanElement | null>;
}) => (
  <div {...stylex.props(chatPill, styles.pill)}>
    <span
      aria-hidden="true"
      {...stylex.props(styles.head, phase === "here" && styles.arrives)}
    >
      {phase === "here" ? null : (
        <span
          {...stylex.props(
            styles.light(phase === "up" ? 0 : 0.45 + 0.18 * known),
            day && styles.sun
          )}
        />
      )}
      {soul === undefined ? null : (
        <span
          ref={head}
          {...stylex.props(styles.waits, phase === "here" && styles.comes)}
        >
          <PillHead look={soul} mood="watching" />
        </span>
      )}
    </span>
    <span {...stylex.props(styles.name)}>
      {name === "" ? <Trans>New Soul</Trans> : name}
    </span>
  </div>
);

/** Whoever says `line` moves with it. */
const useSpeaking = (
  film: RefFilm,
  { there, line, soul }: { there: number; line: string; soul: boolean }
) => {
  useEffect(() => {
    if (there === 0 || line === "") {
      return nothing;
    }
    const scene = film.current;
    const says = (on: boolean) => {
      if (soul) {
        scene?.soul?.say(on);
      } else {
        scene?.say(on);
      }
    };
    says(true);
    const done = setTimeout(says, spokenIn(line) + 400, false);
    return () => {
      clearTimeout(done);
      says(false);
    };
  }, [film, line, soul, there]);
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

/** It is there, and speaks for itself. */
const lively: ReadonlySet<string> = new Set(["here", "lives", "up"]);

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
  first: { words: string; after: number } | undefined
): Said[] => {
  const { t } = useLingui();
  const greeting = useGreeting();
  const { answers } = told;
  const [name = ""] = answers;
  if (lively.has(phase)) {
    // As its own chat says it (chat-body.tsx): this is that chat already.
    return [{ by: "soul", words: greeting(name, job) }];
  }
  const failed = t`That didn’t work. Shall we try again?`;
  if (told.ready !== undefined) {
    // What it was told is ours, not theirs: that is never shown as said.
    return [
      phase === "asks"
        ? { by: "stephen", words: failed }
        : {
            by: "soul",
            words: t`I’m reading up on your company first. One moment.`,
          },
    ];
  }
  const asks = (nth: number): Said[] => [
    ...(first?.after === nth
      ? [{ by: "stephen" as const, words: first.words }]
      : []),
    { by: "stephen", words: askedAt(told, nth, ask) },
  ];
  const said = answers.flatMap((words, nth): Said[] => [
    ...asks(nth),
    { by: "you", words },
  ]);
  if (phase === "hears") {
    return said;
  }
  if (answers.length < ALL) {
    return [...said, ...asks(answers.length)];
  }
  if (phase === "asks") {
    return [...said, { by: "stephen", words: failed }];
  }
  // Core is writing how it will work: that takes a while.
  const words =
    made === undefined
      ? t`I’m writing down how ${name} will work. One moment.`
      : t`${name}, are you ready?`;
  return [...said, { by: "stephen", words }];
};

/** The cursor is where the answer goes, and Stephen listens as long as somebody writes. */
const useListening = (
  page: RefObject<HTMLDivElement | null>,
  film: RefFilm,
  { asks, phase, text }: { asks: boolean; phase: string; text: string }
) => {
  // Whatever was pressed is gone with the question it answered: the cursor isn't lost with it.
  useEffect(() => {
    if (phase !== "here" && document.activeElement === document.body) {
      boxOf(page.current)?.focus({ preventScroll: true });
    }
  }, [page, phase]);
  const typing = asks && text !== "";
  useEffect(() => {
    if (!typing) {
      return nothing;
    }
    const scene = film.current;
    scene?.listen(true);
    return () => {
      scene?.listen(false);
    };
  }, [film, typing]);
};

/** What can be pressed under what was said last. */
const Offers = ({
  making: { told, made, phase, make },
  offers,
  spoken,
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
  if (phase !== "asks") {
    return null;
  }
  if (answers.length === ALL) {
    return (
      <div {...stylex.props(styles.offers, ringInsetMarker)}>
        <Button
          onClick={() => {
            void make(told);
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
  return offers.length === 0 ? null : (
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

/** Hello, and up it goes; from there on the chat is its own. */
const useLeaving = (
  { told, made, phase, goUp }: ReturnType<typeof useMaking>,
  you: string,
  text: string
) => {
  const goOn = useOwnChat(you);
  const head = useRef<HTMLSpanElement>(null);
  const up = useEffectEvent(async (left: () => boolean) => {
    // Nobody was born where it was ready made: there is nothing to look at.
    if (told.ready === undefined) {
      await after(STAYS);
    }
    if (!left()) {
      await goUp(head.current);
    }
  });
  const go = useEffectEvent(async () => {
    if (made !== undefined) {
      await goOn(made, text);
    }
  });
  const chats = made?.rights.includes("assign") === true;
  const lives = chats && (phase === "lives" || phase === "up");
  const here = phase === "here";
  useEffect(() => {
    let gone = false;
    const left = () => gone;
    const leave = async () => {
      await after(450);
      // Asked only now, with what they wrote until now.
      if (!gone) {
        await go();
      }
    };
    if (lives) {
      void up(left);
    } else if (here) {
      void leave();
    }
    return () => {
      gone = true;
    };
  }, [here, lives]);
  return head;
};

/** The way back, and whom it is with. */
const Bar = ({
  making: { told, phase, day },
  head,
}: {
  making: ReturnType<typeof useMaking>;
  head: RefObject<HTMLSpanElement | null>;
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
        head={head}
        day={day}
        known={answers.length}
        name={answers[0] ?? ""}
        // One that is ready made is up there from the start.
        phase={told.ready === undefined ? phase : "here"}
        soul={
          told.ready !== undefined || lively.has(phase) || phase === "fades"
            ? lookOf(told)
            : undefined
        }
      />
    </ChatBar>
  );
};

/** Everything that is `shown` of the talk, and what comes under it. */
const Rows = ({
  making: { told, phase },
  shown,
  children,
}: {
  making: ReturnType<typeof useMaking>;
  shown: readonly Said[];
  children: ReactNode;
}) => {
  const [name = ""] = told.answers;
  return (
    <div {...stylex.props(styles.said, phase === "fades" && styles.gone)}>
      <MadeRows role="log">
        {shown.map(({ by, words }, nth) => (
          <MadeBubble
            by={by}
            fresh
            key={`${by} ${nth}`}
            lasts={by === "you" ? 0 : spokenIn(words)}
            name={speakerOf(shown, nth, name)}
            soul={lookOf(told)}
          >
            {by === "you" ? words : <Says key={words}>{words}</Says>}
          </MadeBubble>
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

/** What room the talk leaves over it, for whoever plays there. */
const roomOver = ({ ready }: Told, phase: string) => {
  if (ready !== undefined) {
    return styles.atOnce;
  }
  return phase === "up" || phase === "here" ? styles.whole : undefined;
};

const Talk = ({
  owner,
  you,
  onAnew,
}: {
  owner: Whom;
  you: string;
  onAnew: () => void;
}) => {
  const { t } = useLingui();
  const making = useMaking({ you, owner });
  const { page, host, film, there, night, told, phase, place } = making;
  const ask = useQuestions(owner, you);
  /** What they were writing as they left. */
  const [unsaid, setUnsaid] = useKept<string>(`${place} unsaid`);
  const [text, setText] = useState(unsaid ?? "");
  const { answers } = told;
  const [name = ""] = answers;
  const question = ask(answers);
  const lives = lively.has(phase);
  /** It was told everything, and core hasn't made it. */
  const stuck = phase === "asks" && answers.length === ALL;
  const asks = phase === "asks" && !stuck;
  /** The names it can't have, each with what Stephen said to it: here alone, never in the chat it gets. */
  const [refused, setRefused] = useState<readonly Said[]>([]);
  const no = useNo();
  const alike = useAlike(making);
  const said = useSaid(making, ask, useAlikeWords(alike, you));
  const shown = lives ? said : said.toSpliced(1, 0, ...refused);
  const { line, offers, spoken } = useFitting(making, question.line);
  const talk = useRef<HTMLDivElement>(null);
  const head = useLeaving(making, you, text);
  useSpeaking(film, {
    there,
    line: phase === "hears" ? "" : (shown.at(-1)?.words ?? ""),
    soul: lives,
  });
  useListening(page, film, { asks, phase, text });
  const write = (words: string) => {
    setText(words);
    // After the last answer it is for the Soul, in the chat it gets.
    setUnsaid(answers.length < ALL && words !== "" ? words : undefined);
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
    <div
      data-night={night ? "" : undefined}
      ref={page}
      {...stylex.props(styles.page, pageStyles.foot, night && styles.night)}
    >
      <Title told={told} />
      <div
        ref={host}
        {...stylex.props(
          styles.room,
          there > 0 && styles.there,
          phase === "up" && styles.over
        )}
      />
      <Bar head={head} making={making} />
      <section
        aria-label={name === "" ? t`New Soul` : name}
        {...stylex.props(chatColumn.canvas)}
      >
        <div
          ref={talk}
          {...stylex.props(
            readingStyles.underPill,
            styles.talk,
            roomOver(told, phase)
          )}
        >
          <Standing>
            <Rows making={making} shown={shown}>
              <ToAlike alike={alike} making={making} you={you} />
              <Offers
                making={making}
                offers={offers}
                spoken={spoken}
                onAnew={() => {
                  making.forget();
                  onAnew();
                }}
                onPick={pick}
                text={text}
              />
              {stuck ? <Failed why={making.failure} /> : null}
            </Rows>
          </Standing>
        </div>
        <div {...stylex.props(styles.foot)}>
          <Foot>
            <Composer
              busy={!asks}
              label={its ? message : boxName}
              onSend={(words) => {
                if (asks) {
                  if (naming) {
                    call(words);
                  } else {
                    tell(wordsIn(words));
                  }
                }
              }}
              onText={(words) => {
                write(asks ? upTo(words, naming ? NAME : WORDS) : words);
                film.current?.key();
              }}
              placeholder={its ? message : question.placeholder}
              style={styles.box}
              text={text}
              unlit
            />
          </Foot>
        </div>
      </section>
    </div>
  );
};

export const Creator = ({
  owner: whose,
  you,
}: {
  /** Whom it is made for, where that is somebody else. */
  owner: Whom | undefined;
  you: string;
}) => {
  const { t } = useLingui();
  const owner = whose ?? { userId: you, name: t`You` };
  /** How often somebody began anew. */
  const [round, setRound] = useState(0);
  return (
    <Talk
      key={`${owner.userId} ${round}`}
      onAnew={() => {
        setRound(round + 1);
      }}
      owner={owner}
      you={you}
    />
  );
};
