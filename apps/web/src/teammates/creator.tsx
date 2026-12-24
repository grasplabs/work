import type { Profile } from "@grasp-os/shared/teammates";
import { designOf } from "@grasp-os/souls/design";
import type { Making } from "@grasp-os/souls/making";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { ArrowUpIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useChatWith } from "../chat/chat-soul.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { resolvedTheme } from "../frame/theme.ts";
import { loadDrawing } from "../souls/drawing.ts";
import { useCoreAction } from "../use-core-action.ts";
import { flyWords } from "./flying-words.ts";
import { useJobs } from "./jobs.ts";
import type { Job } from "./jobs.ts";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { lookFrom } from "./look.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Failed } from "./parts.tsx";
import { tellDesks } from "./sync.ts";
import type { Whom } from "./whom.ts";

// Making a Soul: only its name is asked, and then a few things are said, in
// a chat with Stephen, who holds a small light on his hand. Every answer
// flies into it and it grows, until the Soul is born out of it and speaks
// for itself. Nobody fills in anything or picks a look.

const PHONE = "@container making (width < 40rem)";

const comes = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(8px)" },
  to: { opacity: 1, transform: "none" },
});
const clears = stylex.keyframes({
  from: { opacity: 0, filter: "blur(4px)" },
  to: { opacity: 1, filter: "blur(0)" },
});

const styles = stylex.create({
  // `--day`, from 0 to 1, is how far the night is gone: the page's own colours come with it.
  room: {
    "--ink": `color-mix(in srgb, ${colors.foreground} calc(var(--day, 0) * 100%), #fff)`,
    [ghostVars.ink]: "var(--ink)",
    [ghostVars.hover]: "rgb(140 140 170 / 16%)",
    [ghostVars.active]: "rgb(140 140 170 / 24%)",
    containerName: "making",
    containerType: "size",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    overflow: "hidden",
    color: { default: "var(--ink)", [media.forcedColors]: "CanvasText" },
    fontFamily: font.sans,
  },
  // Until its first picture is there.
  dark: { backgroundColor: "#05040f" },
  back: { position: "relative", zIndex: 1 },
  talk: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["5"],
    marginBlockStart: "auto",
    paddingInline: size.appShellPageInline,
    paddingBlockEnd: { default: space["10"], [PHONE]: space["5"] },
  },
  says: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: "2.5em",
    maxWidth: "22em",
    margin: 0,
    fontFamily: font.serif,
    fontSize: "clamp(1.625rem, 3.2cqw, 2.375rem)",
    lineHeight: 1.22,
    letterSpacing: "-0.015em",
    textAlign: "center",
    textWrap: "balance",
    transitionProperty: "opacity",
    transitionDuration: duration.popup,
  },
  quiet: { opacity: 0 },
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
    alignItems: "center",
    justifyContent: "center",
    gap: space["2"],
    minHeight: 44,
  },
  comes: {
    animationName: { default: comes, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
    animationFillMode: "backwards",
  },
  offer: {
    minHeight: 44,
    paddingInline: 18,
    borderRadius: radius.full,
    backgroundColor: {
      default: "rgb(255 255 255 / 9%)",
      ":hover": { default: null, [media.hover]: "rgb(255 255 255 / 18%)" },
    },
    boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 16%)",
    backdropFilter: "blur(18px)",
    color: "inherit",
    fontSize: "1rem",
  },
  // Its light answers to every key.
  box: {
    display: "flex",
    alignItems: "flex-end",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "38rem",
    padding: 8,
    paddingInlineStart: 22,
    borderRadius: 30,
    backgroundColor: "rgb(255 255 255 / 9%)",
    boxShadow: {
      default:
        "inset 0 0 0 1px rgb(255 255 255 / 16%), 0 0 32px rgb(255 236 205 / 9%)",
      ":focus-within":
        "inset 0 0 0 1px rgb(255 255 255 / 34%), 0 0 44px rgb(255 236 205 / 20%)",
    },
    backdropFilter: "blur(22px)",
    transitionProperty: "opacity, transform, box-shadow",
    transitionDuration: duration.popup,
    transitionTimingFunction: duration.ease,
  },
  away: {
    opacity: 0,
    visibility: "hidden",
    transform: "translateY(20px)",
  },
  field: {
    flexGrow: 1,
    minWidth: 0,
    maxHeight: 148,
    margin: 0,
    paddingBlock: 10,
    paddingInline: 0,
    borderWidth: 0,
    outline: "none",
    resize: "none",
    fieldSizing: "content",
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: font.sans,
    fontSize: 17,
    lineHeight: "24px",
    "::placeholder": { color: "rgb(255 255 255 / 55%)" },
  },
  send: { flexShrink: 0 },
  knows: {
    position: "absolute",
    zIndex: 1,
    insetInlineEnd: { default: "8%", [PHONE]: size.appShellPageInline },
    insetBlockStart: { default: "24%", [PHONE]: "4.25rem" },
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
    maxWidth: { default: "15rem", [PHONE]: "46%" },
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    opacity: 0.8,
  },
  known: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    maxWidth: "100%",
    "::before": {
      content: "''",
      flexShrink: 0,
      width: 7,
      height: 7,
      borderRadius: radius.full,
      backgroundColor: "#ffeccd",
      boxShadow: "0 0 10px 1px #ffeccd",
    },
  },
  knownWords: {
    display: "-webkit-box",
    overflow: "hidden",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
  },
});

/** One word more is there after so long, in ms: as fast as somebody listens. */
const PACE = 95;

/** What is said: word by word for the eye, at once for who listens. */
const Says = ({ children: text }: { children: string }) => (
  <>
    <span {...stylex.props(visuallyHidden)}>{text}</span>
    <span aria-hidden="true">
      {text.split(" ").map((word, nth) => (
        <span key={nth} {...stylex.props(styles.word(`${nth * PACE}ms`))}>
          {word}{" "}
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
/** Done once whoever was born has landed and looked round. */
const stands = async (scene: Making) => {
  while (scene.places()?.soul === undefined) {
    // oxlint-disable-next-line no-await-in-loop -- it looks again after a while
    await after(100);
  }
  await after(1700);
};

/** The film, and where it plays: nothing where it couldn't be loaded, and the words go on without. */
const useFilm = (you: string) => {
  const host = useRef<HTMLDivElement>(null);
  const film = useRef<Making>(null);
  const [there, setThere] = useState(false);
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
    setThere(true);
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
  return { host, film, there, reduced };
};

const useMaking = ({ you, owner }: { you: string; owner: Whom }) => {
  const { t } = useLingui();
  const jobs = useJobs();
  const { failure, run } = useCoreAction();
  const { host, film, there, reduced } = useFilm(you);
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
  const [phase, setPhase] = useState<"asks" | "hears" | "lives" | "makes">(
    "asks"
  );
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
        stands(scene),
      ]);
    }
    setPhase("lives");
  };
  /** Words fly from `from` into the light, and it knows them. */
  const tell = async (
    answer: string,
    from: HTMLElement,
    starter: Told["starter"]
  ) => {
    setPhase("hears");
    const scene = film.current;
    if (scene !== null && host.current !== null && !reduced) {
      const flight = flyWords(host.current, from, answer, {
        light: () => scene.places()?.light,
        landed: () => {
          scene.key();
        },
      });
      scene.listen(false);
      await Promise.all([scene.take(flight.box, answer), flight.done]);
    }
    const next = { ...told, starter, answers: [...told.answers, answer] };
    setKept(next);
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
  return { host, film, there, told, phase, failure, made, make, tell };
};

/** What Stephen asks, and what somebody might answer. */
const useQuestions = (owner: Whom, you: string) => {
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
          owner.userId === you
            ? t`What shall we call your new Soul?`
            : t`What shall we call the new Soul of ${owner.name}?`,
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

/** Where somebody answers. */
const Box = ({
  film,
  label,
  placeholder,
  most,
  busy,
  away,
  onTell,
}: {
  film: RefFilm;
  label: string;
  placeholder: string;
  most: number;
  busy: boolean;
  away: boolean;
  onTell: (words: string, from: HTMLElement) => void;
}) => {
  const { t } = useLingui();
  const field = useRef<HTMLTextAreaElement>(null);
  const [words, setWords] = useState("");
  const open = !busy && !away;
  useEffect(() => {
    if (open) {
      field.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const typing = open && words !== "";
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
  const send = () => {
    if (open && words.trim() !== "" && field.current !== null) {
      onTell(words.trim(), field.current);
      setWords("");
    }
  };
  return (
    <form
      inert={away}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      {...stylex.props(styles.box, away && styles.away)}
    >
      <textarea
        aria-label={label}
        autoComplete="off"
        maxLength={most}
        onChange={(event) => {
          setWords(event.target.value);
          film.current?.key();
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={placeholder}
        readOnly={busy}
        ref={field}
        rows={1}
        value={words}
        {...stylex.props(styles.field)}
      />
      <Button
        aria-label={t`Send`}
        disabled={!open || words.trim() === ""}
        size="icon-lg"
        style={styles.send}
        type="submit"
      >
        <Icon icon={ArrowUpIcon} />
      </Button>
    </form>
  );
};
type RefFilm = ReturnType<typeof useFilm>["film"];

/** What can be done with one that has just come. */
const Goes = ({ soul }: { soul: Profile }) => {
  const { t } = useLingui();
  const { busy, chatWith } = useChatWith();
  const { teammateId, name, rights } = soul;
  return (
    <>
      {rights.includes("assign") ? (
        <Button
          disabled={busy}
          onClick={() => {
            void chatWith(soul);
          }}
          size="lg"
        >
          {t`Chat with ${name}`}
        </Button>
      ) : null}
      <Button asChild size="lg" variant="outline">
        <Link search={{ item: teammateId }} to="/teammates">
          <Trans>See what {name} can do</Trans>
        </Link>
      </Button>
    </>
  );
};

/** What it knows so far, in the person's own words. */
const Known = ({ name, words }: { name: string; words: readonly string[] }) => {
  const { t } = useLingui();
  return words.length === 0 ? null : (
    <ul
      aria-label={t`What ${name} already knows`}
      {...stylex.props(look.list, styles.knows)}
    >
      {words.map((each) => (
        <li key={each} {...stylex.props(styles.known, styles.comes)}>
          <span {...stylex.props(styles.knownWords)}>{each}</span>
        </li>
      ))}
    </ul>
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
  const { host, film, there, told, phase, failure, made, make, tell } =
    useMaking({ you, owner });
  const jobs = useJobs();
  const ask = useQuestions(owner, you);
  const { answers, starter } = told;
  const [name = "", ...known] = answers;
  const question = ask(answers);
  const lives = phase === "lives";
  const all = answers.length === ALL;
  /** It was told everything, and core hasn't made it. */
  const stuck = phase === "asks" && all;
  const hello =
    jobs.find((job) => job.starter === starter)?.hello ??
    t`I know what to do for you.`;
  let { line } = question;
  if (lives) {
    line = `${t`Hi, I’m ${name}.`} ${hello}`;
  } else if (stuck) {
    line = t`That didn’t work. Shall we try again?`;
  } else if (all) {
    line = t`${name}, are you ready?`;
  }
  // Whoever says it moves with it.
  useEffect(() => {
    if (!there || phase === "hears") {
      return nothing;
    }
    const scene = film.current;
    const says = (on: boolean) => {
      if (lives) {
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
  }, [film, line, lives, phase, there]);
  let offers: ReactNode = null;
  if (made !== undefined && lives) {
    offers = <Goes soul={made.soul} />;
  } else if (stuck) {
    offers = (
      <Button
        onClick={() => {
          void make(told);
        }}
        size="lg"
      >
        <Trans>Try again</Trans>
      </Button>
    );
  } else if (phase === "asks") {
    offers = question.offers.map(({ words, starter: job }) => (
      <button
        key={words}
        onClick={(event) => {
          void tell(words, event.currentTarget, job ?? starter);
        }}
        type="button"
        {...stylex.props(look.press, look.gives, styles.offer, focusRing)}
      >
        {words}
      </button>
    ));
  }
  return (
    <div
      data-night={lives ? undefined : ""}
      ref={host}
      {...stylex.props(styles.room, pageStyles.foot, !there && styles.dark)}
    >
      <h1 {...stylex.props(visuallyHidden)}>
        <Trans>New Soul</Trans>
      </h1>
      <div {...stylex.props(styles.back)}>
        <BackRow>
          <BackPill
            label={t`Souls`}
            render={(words) => (
              <Link aria-label={t`Back to Souls`} to="/teammates">
                {words}
              </Link>
            )}
            style={calmPageStyles.backPill}
          />
        </BackRow>
      </div>
      {phase === "asks" || phase === "hears" ? (
        <Known name={name} words={known} />
      ) : null}
      <section aria-label="Stephen" {...stylex.props(styles.talk)}>
        <p
          aria-live="polite"
          {...stylex.props(styles.says, phase === "hears" && styles.quiet)}
        >
          <Says key={line}>{line}</Says>
        </p>
        <div
          key={`${answers.length} ${phase}`}
          {...stylex.props(styles.offers, styles.comes)}
        >
          {offers}
        </div>
        {stuck ? <Failed why={failure} /> : null}
        <Box
          away={all}
          busy={phase !== "asks"}
          film={film}
          label={question.line}
          most={answers.length === 0 ? 60 : 2000}
          onTell={(words, from) => {
            void tell(words, from, starter);
          }}
          placeholder={question.placeholder}
        />
      </section>
    </div>
  );
};
