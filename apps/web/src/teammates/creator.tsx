import type { Profile } from "@grasp-os/shared/teammates";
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
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";

import { ChatBar, chatPill } from "../chat/chat-bar.tsx";
import { boxOf, chatColumn, Foot, Standing } from "../chat/chat-body.tsx";
import { chatLink } from "../chat/chat-link.ts";
import type { Said } from "../chat/chat-soul.ts";
import { starting } from "../chat/chat-starts.ts";
import { Composer } from "../chat/composer.tsx";
import { keepDraft } from "../chat/drafts.ts";
import { MadeBubble, MadeRows, speakerOf } from "../chat/made-talk.tsx";
import { resolvedTheme } from "../frame/theme.ts";
import { loadDrawing } from "../souls/drawing.ts";
import { SoulHead } from "../souls/soul-head.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { flyUp, flyWords } from "./flying-words.ts";
import { useJobs } from "./jobs.ts";
import type { Job } from "./jobs.ts";
import { useKept } from "./kept.ts";
import { lookFrom } from "./look.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Failed } from "./parts.tsx";
import { tellDesks } from "./sync.ts";
import type { Whom } from "./whom.ts";

// Making a Soul: a chat like any other. Only its name is asked, and then a few
// things are said with Stephen. In the room over what is said it gets dark, and
// he has a small light on his hand: every answer flies into it and it grows,
// until the Soul is born out of it and it is day. It says hello, goes up to its
// place over the chat, and the chat goes on as its own (chat/chat-page.tsx),
// with everything where it stood. Nobody fills in anything or picks a look.

const clears = stylex.keyframes({
  from: { opacity: 0, filter: "blur(4px)" },
  to: { opacity: 1, filter: "blur(0)" },
});
const arrives = stylex.keyframes({
  "0%": { transform: "scale(0.7)" },
  "45%": { transform: "scale(1.22, 1.1)" },
  "100%": { transform: "none" },
});
const breathes = stylex.keyframes({
  from: { filter: "brightness(1)" },
  to: { filter: "brightness(1.25)" },
});

/** So long it takes to get dark, in ms. */
const DUSK = 900;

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
  // Whoever plays has the upper half; what was said longer ago is gone under them.
  talk: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    marginBlockStart: "54cqh",
    maskImage: `linear-gradient(transparent, black ${space["6"]})`,
    transitionProperty: "margin-block-start",
    transitionDuration: { default: "700ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  // Once nobody plays there any more, what was said before is there again.
  whole: { marginBlockStart: 0, transitionDelay: "1000ms" },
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
    flexWrap: "wrap",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
  pill: {
    cursor: "default",
    backgroundColor: colors.card,
    transitionProperty: "background-color, color, border-color",
    transitionDuration: duration.popup,
  },
  head: {
    display: "grid",
    placeItems: "center",
    width: size.controlXs,
    height: size.controlXs,
  },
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
});

/** One word more is there after so long, in ms: as fast as somebody listens. */
const PACE = 70;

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

/** What was said so far. */
interface Told {
  /** Its name, what it does, how that is done, and when it asks: as far as they are known. */
  answers: readonly string[];
  /** The job it has; none of these where somebody said another in their own words. */
  starter: Job["starter"] | undefined;
  /** Core makes it once by this, however often it is asked, and its look comes from it. */
  key: string;
}
/** So many things are asked. */
const ALL = 4;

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
/** Done once whoever was born has landed and looked round; `comes`, as it leaps up. */
const stands = async (scene: Making, comes: () => void) => {
  while (scene.places()?.soul === undefined) {
    // oxlint-disable-next-line no-await-in-loop -- it looks again after a while
    await after(100);
  }
  comes();
  await after(1700);
};

/** The film, and where it plays: nothing where it couldn't be loaded, and the words go on without. */
const useFilm = (you: string) => {
  const host = useRef<HTMLDivElement>(null);
  const film = useRef<Making>(null);
  const [there, setThere] = useState(false);
  /** It is dark enough for the chat to be light on it. */
  const [night, setNight] = useState(false);
  const reduced = useReducedMotion();
  const load = useEffectEvent(async (left: () => boolean) => {
    const { mountMaking, live } = await loadFilm();
    if (left() || host.current === null) {
      return;
    }
    const playing = mountMaking(host.current, {
      dark: resolvedTheme(you) === "dark",
      calm: reduced || !live,
    });
    film.current = playing;
    await playing.there;
    if (!left()) {
      setThere(true);
    }
    await after(DUSK / 2);
    if (!left()) {
      setNight(true);
    }
  });
  useEffect(() => {
    let gone = false;
    const start = async () => {
      try {
        await load(() => gone);
      } catch {
        // It is dark, and everything can be said all the same.
      }
    };
    void start();
    return () => {
      gone = true;
      film.current?.stop();
      film.current = null;
    };
  }, []);
  const ends = () => {
    film.current?.stop();
    film.current = null;
  };
  return { host, film, there, night, reduced, ends };
};

/** So long somebody who was just born stays to be looked at, after hello, in ms. */
const STAYS = 3400;

/** What a chat of its own begins with, for who made it: everything that was said, and what they were writing. */
const useOwnChat = (you: string) => {
  const navigate = useNavigate();
  return async (soul: Profile, said: readonly Said[], text: string) => {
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
      state: { chatWith: { chatId, soul, said } },
    });
  };
};

const useMaking = ({ you, owner }: { you: string; owner: Whom }) => {
  const { t } = useLingui();
  /** The whole page, which the words fly over. */
  const page = useRef<HTMLDivElement>(null);
  /** What the person said last, as it stands there. */
  const own = useRef<HTMLDivElement>(null);
  const jobs = useJobs();
  const { failure, run } = useCoreAction();
  const { host, film, there, night, reduced, ends } = useFilm(you);
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [fresh] = useState<Told>(() => ({
    answers: [],
    starter: undefined,
    key: crypto.randomUUID(),
  }));
  const [kept, setKept] = useKept<Told>(`new ${owner.userId}`);
  /** What it was told, once it is there and nothing has to be kept any more. */
  const [made, setMade] = useState<{ told: Told; soul: Profile }>();
  const told = made?.told ?? kept ?? fresh;
  const [phase, setPhase] = useState<
    "asks" | "hears" | "here" | "lives" | "makes" | "up"
  >("asks");
  /** It was born: the night is over. */
  const [day, setDay] = useState(false);
  const design = designOf(lookFrom(told.key));
  const setup = ({ answers, starter, key }: Told) => {
    const [name = "", what = "", way = "", when = ""] = answers;
    const job = jobs.find((each) => each.starter === starter);
    return {
      name,
      role: job?.role ?? what.replaceAll(/\s+/gu, " ").slice(0, 120).trim(),
      ...lookFrom(key),
      starter: starter ?? "answers",
      playbook: [
        job?.playbook ?? what,
        t`How we do it: ${way}`,
        t`Ask me first: ${when}`,
      ].join("\n"),
      outsideMail: "review" as const,
      key,
      ...(owner.userId === you ? {} : { ownerId: owner.userId }),
    };
  };
  const make = async (all: Told) => {
    setPhase("makes");
    const soul = await run(
      async (session) => await session.teammates.create(setup(all)),
      undefined,
      { repeatable: true }
    );
    if (soul === undefined) {
      setPhase("asks");
      return;
    }
    setKept(undefined);
    setMade({ told: all, soul });
    void tellDesks();
    const scene = film.current;
    if (scene !== null) {
      await scene.name(soul.name);
      await Promise.race([
        scene.born(design, resolvedTheme(you) === "dark"),
        stands(scene, () => {
          setDay(true);
        }),
      ]);
    }
    setDay(true);
    setPhase("lives");
  };
  /** It is said, and its words fly from there into the light, which knows them. */
  const tell = async (answer: string, starter: Told["starter"]) => {
    const next = { ...told, starter, answers: [...told.answers, answer] };
    flushSync(() => {
      setPhase("hears");
      setKept(next);
    });
    const scene = film.current;
    const from = own.current?.querySelector<HTMLElement>(
      "[data-slot=bubble-content]"
    );
    if (scene !== null && page.current !== null && from && !reduced) {
      const flight = flyWords(page.current, from, answer, {
        light: () => scene.places()?.light,
        landed: () => {
          scene.key();
        },
      });
      scene.listen(false);
      await Promise.all([scene.take(flight.box, answer), flight.done]);
    }
    const known = next.answers.length - 1;
    if (known === 1 || known === 2 || known === 3) {
      void scene?.grow(known, design);
    }
    if (next.answers.length === ALL) {
      await make(next);
    } else {
      setPhase("asks");
    }
  };
  // Somebody comes back to one half made: the light is as large as they left it.
  const resume = useEffectEvent(() => {
    for (const known of [1, 2, 3] as const) {
      if (known < told.answers.length) {
        void film.current?.grow(known, design);
      }
    }
  });
  useEffect(() => {
    if (there) {
      resume();
    }
  }, [there]);
  /** Up into its place over the chat, where its head is from then on. */
  const goUp = async (head: HTMLElement | null) => {
    const places = film.current?.places();
    setPhase("up");
    if (places?.soul !== undefined && host.current && head && !reduced) {
      await flyUp(
        host.current,
        places.soul,
        places.stephen,
        head.getBoundingClientRect()
      );
    }
    ends();
    setPhase("here");
  };
  return {
    page,
    own,
    host,
    film,
    there,
    night: night && !day,
    told,
    phase,
    failure,
    made,
    make,
    tell,
    goUp,
  };
};

/** What Stephen asks, and what somebody might answer. */
const useQuestions = (
  { userId: ownerId, name: ownerName }: Whom,
  you: string
) => {
  const { t } = useLingui();
  const jobs = useJobs();
  return ([name = "", ...rest]: readonly string[]): {
    line: string;
    placeholder: string;
    offers: readonly { words: string; starter?: Job["starter"] }[];
  } => {
    if (name === "") {
      return {
        line:
          ownerId === you
            ? t`What shall we call your new Soul?`
            : t`What shall we call the new Soul of ${ownerName}?`,
        placeholder: t`A name`,
        offers: [],
      };
    }
    const [what, way] = rest;
    if (what === undefined) {
      return {
        line: t`${name}, that’s a good name. What should ${name} do for you?`,
        placeholder: t`Tell Stephen`,
        offers: jobs.map(({ about, starter }) => ({ words: about, starter })),
      };
    }
    if (way === undefined) {
      return {
        line: t`How do you do that today? Tell it as you would to a new colleague.`,
        placeholder: t`Tell Stephen`,
        offers: [
          { words: t`Short and friendly` },
          { words: t`Precise, with every detail` },
          { words: t`Warm, with a little humour` },
        ],
      };
    }
    return {
      line: t`One last thing. When should ${name} ask you first?`,
      placeholder: t`Tell Stephen`,
      offers: [
        { words: t`When something is unclear` },
        { words: t`When somebody is upset` },
        { words: t`When it is about money` },
      ],
    };
  };
};

type RefFilm = RefObject<Making | null>;

/** Over the chat, whom it is with: a light as long as nobody is there. */
const Pill = ({
  name,
  known,
  soul,
  head,
}: {
  name: string;
  /** So much was said. */
  known: number;
  /** Whoever has come up here. */
  soul: Look | undefined;
  head: RefObject<HTMLSpanElement | null>;
}) => (
  <div {...stylex.props(chatPill, styles.pill)}>
    <span
      aria-hidden="true"
      ref={head}
      {...stylex.props(styles.head, soul !== undefined && styles.arrives)}
    >
      {soul === undefined ? (
        <span {...stylex.props(styles.light(0.45 + 0.18 * known))} />
      ) : (
        <SoulHead look={soul} mood="watching" size="xs" />
      )}
    </span>
    {name === "" ? <Trans>New Soul</Trans> : name}
  </div>
);

/** Whoever says `line` moves with it. */
const useSpeaking = (
  film: RefFilm,
  { there, line, soul }: { there: boolean; line: string; soul: boolean }
) => {
  useEffect(() => {
    if (!there || line === "") {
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
    const done = setTimeout(says, line.split(" ").length * PACE + 400, false);
    return () => {
      clearTimeout(done);
      says(false);
    };
  }, [film, line, soul, there]);
};

/** Everything that was said, the last of it just now. */
const useSaid = (
  { told, phase }: Pick<ReturnType<typeof useMaking>, "phase" | "told">,
  ask: ReturnType<typeof useQuestions>
): Said[] => {
  const { t } = useLingui();
  const jobs = useJobs();
  const { answers, starter } = told;
  const [name = ""] = answers;
  const said = answers.flatMap((words, nth): Said[] => [
    { by: "stephen", words: ask(answers.slice(0, nth)).line },
    { by: "you", words },
  ]);
  if (phase === "hears") {
    return said;
  }
  if (answers.length < ALL) {
    return [...said, { by: "stephen", words: ask(answers).line }];
  }
  if (phase === "asks") {
    const words = t`That didn’t work. Shall we try again?`;
    return [...said, { by: "stephen", words }];
  }
  said.push({ by: "stephen", words: t`${name}, are you ready?` });
  if (phase !== "makes") {
    const hello =
      jobs.find((job) => job.starter === starter)?.hello ??
      t`I know what to do for you.`;
    said.push({ by: "soul", words: `${t`Hi, I’m ${name}.`} ${hello}` });
  }
  return said;
};

/** The cursor is where the answer goes, and Stephen listens as long as somebody writes. */
const useListening = (
  page: RefObject<HTMLDivElement | null>,
  film: RefFilm,
  { asks, text }: { asks: boolean; text: string }
) => {
  useEffect(() => {
    if (asks) {
      boxOf(page.current)?.focus({ preventScroll: true });
    }
  }, [asks, page]);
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

/** What was said longer ago goes as a whole once it would run under whoever plays, and never by halves. */
const useWhole = (count: number) => {
  const talk = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const room = talk.current;
    if (
      count === 0 ||
      room === null ||
      typeof IntersectionObserver === "undefined"
    ) {
      return nothing;
    }
    const seen = new IntersectionObserver(
      (entries) => {
        for (const { target, boundingClientRect: at, rootBounds } of entries) {
          // One that fills half of it stays to be read.
          const out =
            rootBounds !== null &&
            at.top < rootBounds.top &&
            at.bottom < rootBounds.top + rootBounds.height / 2;
          if (target instanceof HTMLElement) {
            target.style.opacity = out ? "0" : "";
          }
        }
      },
      { root: room, threshold: [0, 0.25, 0.5, 0.75, 1] }
    );
    for (const each of room.querySelectorAll("[data-said]")) {
      seen.observe(each);
    }
    return () => {
      seen.disconnect();
    };
  }, [count]);
  return talk;
};

/** What can be pressed under what was said last. */
const Offers = ({
  making: { told, made, phase, make, tell },
  question,
}: {
  making: ReturnType<typeof useMaking>;
  question: ReturnType<ReturnType<typeof useQuestions>>;
}) => {
  const { answers, starter } = told;
  const [name = ""] = answers;
  if (phase === "lives" && made?.soul.rights.includes("assign") === false) {
    return (
      <Button asChild size="sm" variant="secondary">
        <Link search={{ item: made.soul.teammateId }} to="/teammates">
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
      <Button
        onClick={() => {
          void make(told);
        }}
        size="sm"
      >
        <Trans>Try again</Trans>
      </Button>
    );
  }
  const said = question.line.split(" ").length * PACE;
  return question.offers.length === 0 ? null : (
    <div {...stylex.props(styles.offers)}>
      {question.offers.map(({ words, starter: job }, nth) => (
        <span
          key={words}
          {...stylex.props(styles.word(`${said + 120 * nth}ms`))}
        >
          <Button
            onClick={() => {
              void tell(words, job ?? starter);
            }}
            size="sm"
            variant="secondary"
          >
            {words}
          </Button>
        </span>
      ))}
    </div>
  );
};

/** Hello, and up it goes; from there on the chat is its own. */
const useLeaving = (
  { made, phase, goUp }: ReturnType<typeof useMaking>,
  you: string,
  { said, text }: { said: readonly Said[]; text: string }
) => {
  const goOn = useOwnChat(you);
  const head = useRef<HTMLSpanElement>(null);
  const up = useEffectEvent(async (left: () => boolean) => {
    await after(STAYS);
    if (!left()) {
      await goUp(head.current);
    }
  });
  const go = useEffectEvent(async (left: () => boolean) => {
    await after(450);
    if (!left() && made !== undefined) {
      await goOn(made.soul, said, text);
    }
  });
  const chats = made?.soul.rights.includes("assign") === true;
  const lives = chats && (phase === "lives" || phase === "up");
  const here = phase === "here";
  useEffect(() => {
    let gone = false;
    const left = () => gone;
    if (lives) {
      void up(left);
    } else if (here) {
      void go(left);
    }
    return () => {
      gone = true;
    };
  }, [here, lives]);
  return head;
};

/** The way back, and whom it is with. */
const Bar = ({
  making: { told, phase },
  head,
}: {
  making: ReturnType<typeof useMaking>;
  head: RefObject<HTMLSpanElement | null>;
}) => {
  const { t } = useLingui();
  const { answers, key } = told;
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
        known={answers.length}
        name={answers[0] ?? ""}
        soul={phase === "here" ? lookFrom(key) : undefined}
      />
    </ChatBar>
  );
};

const lively: ReadonlySet<string> = new Set(["here", "lives", "up"]);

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
  const making = useMaking({ you, owner });
  const { page, own, host, film, there, night, told, phase } = making;
  const ask = useQuestions(owner, you);
  const [text, setText] = useState("");
  const { answers, starter, key } = told;
  const [name = ""] = answers;
  const question = ask(answers);
  const lives = lively.has(phase);
  /** It was told everything, and core hasn't made it. */
  const stuck = phase === "asks" && answers.length === ALL;
  const asks = phase === "asks" && !stuck;
  const look = lookFrom(key);
  const said = useSaid(making, ask);
  const mine = said.findLastIndex(({ by }) => by === "you");
  const talk = useWhole(said.length);
  const head = useLeaving(making, you, { said, text });
  useSpeaking(film, {
    there,
    line: phase === "hears" ? "" : (said.at(-1)?.words ?? ""),
    soul: lives,
  });
  useListening(page, film, { asks, text });
  const most = answers.length === 0 ? 60 : 2000;
  const message = t`Message ${name}…`;
  return (
    <div
      data-night={night ? "" : undefined}
      ref={page}
      {...stylex.props(styles.page, pageStyles.foot, night && styles.night)}
    >
      <h1 {...stylex.props(visuallyHidden)}>
        <Trans>New Soul</Trans>
      </h1>
      <div
        ref={host}
        {...stylex.props(
          styles.room,
          there && styles.there,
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
            styles.talk,
            (phase === "up" || phase === "here") && styles.whole
          )}
        >
          <Standing>
            <MadeRows role="log">
              {said.map(({ by, words }, nth) => (
                <MadeBubble
                  by={by}
                  fresh
                  key={nth}
                  name={speakerOf(said, nth, name)}
                  ref={nth === mine ? own : undefined}
                  soul={look}
                >
                  {by === "you" ? words : <Says key={words}>{words}</Says>}
                </MadeBubble>
              ))}
              <Offers making={making} question={question} />
              {stuck ? <Failed why={making.failure} /> : null}
            </MadeRows>
          </Standing>
        </div>
        <div {...stylex.props(styles.foot)}>
          <Foot>
            <Composer
              busy={!asks}
              label={lives ? message : question.line}
              onSend={(words) => {
                if (asks) {
                  setText("");
                  void making.tell(words.trim(), starter);
                }
              }}
              onText={(words) => {
                setText(asks ? words.slice(0, most) : words);
                film.current?.key();
              }}
              placeholder={lives ? message : question.placeholder}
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
