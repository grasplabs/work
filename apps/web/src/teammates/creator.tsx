import { interviewLocaleSchema } from "@grasp-os/shared/onboarding";
import type { Profile } from "@grasp-os/shared/teammates";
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
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";
import { flushSync } from "react-dom";

import { ChatBar, chatPill } from "../chat/chat-bar.tsx";
import { boxOf, chatColumn, Foot, Standing } from "../chat/chat-body.tsx";
import { chatLink } from "../chat/chat-link.ts";
import { starting } from "../chat/chat-starts.ts";
import { Composer } from "../chat/composer/composer.tsx";
import { keepDraft } from "../chat/composer/drafts.ts";
import { MadeBubble, MadeRows, speakerOf } from "../chat/made-talk.tsx";
import { OverLog } from "../chat/over-log.tsx";
import { readingStyles } from "../chat/reading.stylex.ts";
import { soulStart, startIn, useGreeting } from "../chat/soul-start.ts";
import { speakerRoom } from "../chat/thread/speaker.tsx";
import type { CoreConnection } from "../core/core-connection.ts";
import { changeFailureText } from "../core/core-dropped-error.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useKeepAlive } from "../core/use-core-reach.ts";
import { useCore } from "../core/use-core.ts";
import { keepRead } from "../frame/frame-read.ts";
import { PillHead } from "../souls/pill-head.tsx";
import { lineIn, NAME, nameIn, upTo, WORDS, wordsIn } from "./answers.ts";
import { answeredBy, isMissed, understood, unheard } from "./hear.ts";
import { look } from "./look-styles.ts";
import { page as pageStyles } from "./page-styles.ts";
import { Failed } from "./parts.tsx";
import type { ReadySoulId } from "./ready-souls.ts";
import { toldOf, useReady } from "./ready.ts";
import { tellDesks } from "./sync.ts";
import { ALL, lookOf, newPlace, readyPlace, unsaidAt } from "./told.ts";
import type { Line, Told } from "./told.ts";
import { keep, keptAs, useKept } from "./unsent-drafts.ts";
import type { Whom } from "./whom.ts";

// Making a Soul: a chat like any other, with Stephen. Only its name is asked,
// and then a few things are said with him. Over the chat is nobody until there
// is a Soul: then it comes up there, with its head and its name. What was said until then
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
/** From nothing: a little too large, and then as it is. */
const arrives = stylex.keyframes({
  "0%": { opacity: 0, transform: "scale(0.6)" },
  "60%": { opacity: 1, transform: "scale(1.06)" },
  "100%": { transform: "none" },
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
  // Its first row begins clear of the pill (`readingStyles.underPill`).
  talk: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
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
  comes: {
    animationName: { default: arrives, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: "ease-out",
  },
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
/** So long Stephen says nothing after an answer, in ms: an answer at once is no colleague's. */
const GROWS = 600;

/** So long core has to understand what was said, in ms: a little longer than it takes for it at most, with its second try. */
const THINKS = 14_000;

/** A first name of more words than this may be a sentence with the name in it: "call her Lily". */
const NAMES = 2;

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

/** What is said while core writes how it will work: that takes a while. */
const useWriting = () => {
  const { t } = useLingui();
  return ({ answers: [name = ""], ready }: Told): string =>
    ready === undefined
      ? t`I’m writing down how ${name} will work. One moment.`
      : t`I’m reading up on your company first. One moment.`;
};

/** Nobody said anything yet to the ready-made one this is: nothing is lost with it. */
const untouched = ({ ready, talk }: Told): boolean =>
  ready !== undefined && !talk.some(({ by }) => by === "you");

/** The longest playbook core takes. */
const PLAYBOOK = 20_000;

/** An in-flight `suggest` read for a draft, kept per connection so reopening with separate type-ahead rejoins it. */
interface Flight {
  /** What `keptAs(core, place)` held when this turn began (detects Throw away). */
  base: unknown;
  /** The talk with the submitted words already shown, before core answers. */
  before: Told;
  /** The submitted words, restored to an empty box if they leave before core answers. */
  words: string;
  /** Whether unmount put `words` back in the box to be edited on reopen. */
  restored: boolean;
  /** Settles to the final `Told` once core answers, or `null` if superseded or discarded. */
  done: Promise<Told | null>;
}

const flights = new WeakMap<CoreConnection, Map<string, Flight>>();
const flightOf = (core: CoreConnection, place: string): Flight | undefined =>
  flights.get(core)?.get(place);
const setFlight = (
  core: CoreConnection,
  place: string,
  flight: Flight | undefined
): void => {
  const byPlace = flights.get(core) ?? new Map<string, Flight>();
  flights.set(core, byPlace);
  if (flight === undefined) {
    byPlace.delete(place);
  } else {
    byPlace.set(place, flight);
  }
};

/** What came of asking core for a Soul: it, or why there is none. */
type Creation = { added: Profile } | { added?: undefined; why: string };

/** What core is making now, by its key: whoever leaves and comes back waits for the same one. */
const creations = new WeakMap<CoreConnection, Map<string, Promise<Creation>>>();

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
  const [failure, setFailure] = useState<string>();
  const place =
    taken === undefined
      ? newPlace(owner.userId)
      : readyPlace(owner.userId, taken);
  const soul = useReady([]).find(({ id }) => id === taken);
  const [kept, setKept] = useKept<Told>(place);
  // Rejoin an in-flight read when separate type-ahead kept its words out of the box.
  // oxlint-disable-next-line react/hook-use-state -- only checked when opening the draft
  const [joining] = useState(() => {
    const active = flightOf(core, place);
    return active !== undefined &&
      !active.restored &&
      keptAs(core, place) === active.base
      ? active
      : undefined;
  });
  // oxlint-disable-next-line react/hook-use-state -- whether they came back to it stays the same
  const [resumed] = useState(kept !== undefined || joining !== undefined);
  const anew = (): Told =>
    soul === undefined
      ? { answers: [], talk: [], key: crypto.randomUUID() }
      : toldOf(soul);
  const [told, setTold] = useState<Told>(
    () => joining?.before ?? kept ?? anew()
  );
  const [made, setMade] = useState<Profile>();
  /** What it does, for its first words. */
  const [job, setJob] = useState<string | null>(null);
  const [phase, setPhase] = useState<
    "asks" | "fades" | "fails" | "hears" | "lives" | "makes" | "offers"
  >(() => {
    if (joining !== undefined) {
      return "hears";
    }
    if (told.answers.length < ALL) {
      return "asks";
    }
    if (told.asked === undefined) {
      return "offers";
    }
    return told.asked === "waits" ? "makes" : "fails";
  });
  const reduced = useReducedMotion();
  const writing = useWriting();
  // Core takes a while to write how it will work, and a connection that died
  // without a word would never answer.
  useKeepAlive(phase === "makes" || phase === "fades");
  /** How it is to work, in their words. */
  const playbookOf = (all: Told): string => {
    const [, what = "", way = "", when = ""] = all.answers;
    return [
      what,
      answered(all, 2, t`How we do it: ${way}`),
      answered(all, 3, t`Ask me first: ${when}`),
      ...(all.wishes ?? []),
    ].join("\n");
  };
  /** Whether core can keep `wish` with all the rest. */
  const holds = (wish: string): boolean => {
    const all = playbookOf(answeredBy(told, wish));
    return upTo(all, PLAYBOOK) === all;
  };
  const setup = (all: Told) => {
    const { answers, ready, key } = all;
    const [name = "", what = ""] = answers;
    return {
      name,
      role: ready?.role ?? lineIn(what, 120),
      ...lookOf(all),
      variant: null,
      starter: ready?.starter ?? "answers",
      playbook: playbookOf(all),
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
  /** What is kept at this place now. */
  const keptNow = (): Told | undefined =>
    // SAFETY: nothing else is ever kept there.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    keptAs(core, place) as Told | undefined;
  const create = async (all: Told): Promise<Creation> => {
    let creation: Creation;
    try {
      creation = {
        added: await core.withSession(
          async (session) => await session.teammates.create(setup(all)),
          undefined,
          { repeatable: true }
        ),
      };
    } catch (error) {
      creation = { why: changeFailureText(error) };
    }
    // What they said is kept until there is a Soul of it. Another may have been
    // begun meanwhile: that one stays as it is.
    const now = keptNow();
    if (now?.key === all.key) {
      if (creation.added === undefined) {
        setKept({ ...now, asked: "fails" }, untouched(now));
      } else {
        keep(core, place);
      }
    }
    if (creation.added !== undefined) {
      void tellDesks();
    }
    return creation;
  };
  /** What comes of `all`: of the one core is making already, or a new one. */
  const created = async (all: Told): Promise<Creation> => {
    const pending = creations.get(core) ?? new Map<string, Promise<Creation>>();
    creations.set(core, pending);
    const creating = pending.get(all.key) ?? create(all);
    pending.set(all.key, creating);
    const creation = await creating;
    // Asked for again after it failed, it is a new one.
    if (pending.get(all.key) === creating) {
      pending.delete(all.key);
    }
    return creation;
  };
  /** There, once core has it; `creating`, what core answers; `left`, when nobody waits here any more. */
  const bear = async (creating: Promise<Creation>, left: () => boolean) => {
    const said = reduced ? undefined : after(spokenIn(writing(told)));
    const creation = await creating;
    if (left()) {
      return;
    }
    const { added } = creation;
    if (added === undefined) {
      setFailure(creation.why);
      setPhase("fails");
      return;
    }
    // Its chat opens with the same words: they are known before it speaks.
    const starts = soulStart(added.teammateId);
    const start = await starts.read(core);
    if (left()) {
      return;
    }
    keepRead(core, starts, start);
    // However quick core was, what is being said is said to the end.
    await said;
    if (left()) {
      return;
    }
    if (!reduced) {
      setPhase("fades");
      await after(FADES);
      if (left()) {
        return;
      }
    }
    // Together: until its hello is there, nothing else takes the place of what was said last.
    setMade(added);
    setJob(startIn(start)?.job ?? null);
    setPhase("lives");
  };
  const live = useRef(true);
  /** Advances the mounted page to `next`. */
  const show = (next: Told) => {
    setTold(next);
    setPhase(next.answers.length === ALL ? "offers" : "asks");
  };
  const onDone = useEffectEvent((next: Told | null) => {
    // SAFETY: nothing else is ever kept there.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    show(next ?? (keptAs(core, place) as Told | undefined) ?? anew());
  });
  useLayoutEffect(() => {
    live.current = true;
    let gone = false;
    const active = flightOf(core, place);
    // It may be over by now: what came of it is still to be shown.
    if (joining !== undefined) {
      const wait = async () => {
        const next = await joining.done;
        if (!gone) {
          onDone(next);
        }
      };
      void wait();
    } else if (active !== undefined) {
      setFlight(core, place, undefined);
    }
    return () => {
      gone = true;
      live.current = false;
      const inFlight = flightOf(core, place);
      if (
        inFlight !== undefined &&
        keptAs(core, unsaidAt(place)) === undefined
      ) {
        inFlight.restored = true;
        keep(core, unsaidAt(place), inFlight.words);
      }
    };
  }, [core, joining, place]);
  /** Core has it from here on, also where nobody stays to see it born. */
  const ask = async (spoken: readonly Line[]) => {
    setFlight(core, place, undefined);
    const all: Told = {
      ...told,
      talk: [...told.talk, ...spoken],
      asked: "waits",
    };
    setFailure(undefined);
    setTold(all);
    // Come back to before core answers, it is this one.
    setKept(all, untouched(all));
    // What stands in the box goes along to its own chat.
    keep(core, unsaidAt(place));
    return await created(all);
  };
  /** Whether this page is gone, a new one each time it is there. */
  const here = useRef({ gone: false });
  /** They pressed for it, under what was `spoken` last. */
  const make = async (spoken: readonly Line[]) => {
    const at = here.current;
    setPhase("makes");
    await bear(ask(spoken), () => at.gone);
  };
  /** What core makes of `said`, an answer to what was `spoken`; nothing where it can't say. */
  const listen = async (said: string, asked: string) => {
    const [name, what, way, when] = told.answers;
    const answer = await loadFromCore(
      core,
      async ({ teammates }) =>
        await teammates.suggest({
          name,
          // What a ready-made one was told is ours, and no words of theirs.
          ...(told.ready === undefined
            ? {
                what,
                way: way === undefined ? way : answered(told, 2, way),
                when: when === undefined ? when : answered(told, 3, when),
              }
            : {}),
          asked,
          said,
          ...(told.answers.length === ALL ? { done: true as const } : {}),
          locale: interviewLocaleSchema.safeParse(i18n.locale).data,
        }),
      undefined,
      THINKS
    );
    return answer.state === "ready" ? answer.data : null;
  };
  /** They say `words` to what was `spoken` last, which asks for `question`; whether nobody could make them out. */
  const tell = async (
    words: string,
    spoken: readonly Line[],
    question: string
  ): Promise<boolean> => {
    const naming = told.answers.length === 0;
    const before: Told = {
      ...told,
      talk: [...told.talk, ...spoken, { by: "you", words }],
    };
    const answer = answeredBy(before, words);
    if (naming && words.split(" ").length <= NAMES) {
      if (answer.heard !== undefined) {
        // Refused first name: no unnamed draft is kept.
        show(answer);
        return false;
      }
      setFlight(core, place, undefined);
      keep(core, place, answer);
      flushSync(() => {
        setPhase("hears");
        setTold(answer);
      });
      if (!reduced) {
        await after(GROWS);
      }
      if (
        live.current &&
        keptAs(core, place) === answer &&
        flightOf(core, place) === undefined
      ) {
        show(answer);
      }
      return false;
    }
    const base = keptAs(core, place);
    const done = Promise.withResolvers<Told | null>();
    const flight: Flight = {
      base,
      before,
      words,
      restored: false,
      done: done.promise,
    };
    setFlight(core, place, flight);
    flushSync(() => {
      setPhase("hears");
      setTold(before);
    });
    const [heard] = await Promise.all([
      listen(
        words,
        [
          // After a remark, a refused name, or asked for once more, they still answer this.
          ...(told.answers.length < ALL &&
          !spoken.some((one) => one.words === question)
            ? [question]
            : []),
          ...spoken.map((one) => one.words),
        ].join(" ")
      ),
      reduced ? undefined : after(GROWS),
    ]);
    // Whoever reopened with an empty box, started over or threw it away wins.
    if (flightOf(core, place) !== flight || keptAs(core, place) !== base) {
      if (flightOf(core, place) === flight) {
        setFlight(core, place, undefined);
      }
      done.resolve(null);
      return false;
    }
    setFlight(core, place, undefined);
    const next = heard
      ? understood(before, words, heard)
      : unheard(before, words);
    const missed = isMissed(next, words);
    if (!missed && flight.restored && keptAs(core, unsaidAt(place)) === words) {
      keep(core, unsaidAt(place));
    }
    if (next.answers.length > 0) {
      keep(core, place, next);
    }
    done.resolve(next);
    if (live.current) {
      show(next);
    }
    return missed;
  };
  // One they pressed for, and left before core had answered. After a reload
  // nothing is known of that any more: core makes one Soul by a key, however
  // often it is asked.
  const goOn = useEffectEvent(async (left: () => boolean) => {
    const now = keptNow();
    // It may have failed after this page read it and before the effect ran:
    // leave trying again to the person.
    if (now?.key === told.key && now.asked === "fails") {
      setTold(now);
      setPhase("fails");
      return;
    }
    await bear(ask([]), left);
  });
  const unborn = useEffectEvent(() => phase === "makes");
  useEffect(() => {
    const at = { gone: false };
    here.current = at;
    const start = async () => {
      await goOn(() => at.gone);
    };
    if (unborn()) {
      void start();
    }
    return () => {
      at.gone = true;
    };
  }, []);
  const forget = () => {
    setFlight(core, place, undefined);
    setKept(undefined);
    keep(core, unsaidAt(place));
  };
  return {
    reduced,
    resumed,
    joining,
    place,
    page,
    told,
    phase,
    failure,
    made,
    job,
    make,
    tell,
    holds,
    forget,
  };
};

/** What Stephen asks. */
const useQuestions = (
  { userId: ownerId, name: ownerName }: Whom,
  you: string
) => {
  const { t } = useLingui();
  return ({
    answers,
    fitting,
  }: Told): {
    line: string;
    placeholder: string;
  } => {
    const [name = "", ...rest] = answers;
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
    /** One made of what they said themselves comes before the one everybody gets. */
    const own = fitting?.[answers.length]?.question;
    if (what === undefined) {
      return {
        line: t`${name} it is. What should ${name} do for you?`,
        placeholder: t`Tell Stephen`,
      };
    }
    if (way === undefined) {
      return {
        line:
          own ??
          t`How do you do that today? Tell it as you would to a new colleague.`,
        placeholder: t`Tell Stephen`,
      };
    }
    return {
      line: own ?? t`One last thing. When should ${name} ask you first?`,
      placeholder: t`Tell Stephen`,
    };
  };
};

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

/** Over the chat, whom it is with. */
const Pill = ({
  name,
  soul,
  born,
}: {
  name: string;
  /** What it looks like. */
  soul: Look;
  /** It came just now. */
  born: boolean;
}) => (
  <div {...stylex.props(chatPill, styles.pill, born && styles.comes)}>
    <span aria-hidden="true" {...stylex.props(styles.head)}>
      <PillHead look={soul} mood="watching" />
    </span>
    <span {...stylex.props(styles.name)}>{name}</span>
  </div>
);

type NameTrouble = Extract<
  Told["heard"],
  "nonsense" | "rude again" | "rude" | "sentence"
>;

const isNameTrouble = (heard: Told["heard"]): heard is NameTrouble =>
  heard === "nonsense" ||
  heard === "rude" ||
  heard === "rude again" ||
  heard === "sentence";

/** What Stephen says to a name a Soul can't have. */
const useNo = () => {
  const { t } = useLingui();
  return (trouble: NameTrouble): string => {
    if (trouble === "sentence") {
      return t`That’s a whole sentence. Just a name is enough.`;
    }
    if (trouble === "nonsense") {
      return t`Try calling that across the office. What’s a real name for it?`;
    }
    return trouble === "rude again"
      ? t`Nice try. I’ll wait for one you’d say to a customer.`
      : t`Not that one, it has to introduce itself to people. What else?`;
  };
};

/** What comes after what they said, once it is known how that was taken: the `question` or, where `all` is known, what is left to say. */
const useReply = () => {
  const { t } = useLingui();
  const greeting = useGreeting();
  const no = useNo();
  return (
    { answers: [name = "", ...known], heard, ready }: Told,
    question: string,
    all: boolean
  ): string[] => {
    if (typeof heard === "object") {
      return [
        "reply" in heard
          ? heard.reply
          : t`Sorry, I didn’t get that. Can you send it once more? If I still don’t get it, I’ll write it down the way you said it.`,
      ];
    }
    if (isNameTrouble(heard)) {
      return [no(heard)];
    }
    if (ready !== undefined) {
      if (heard !== undefined) {
        return [
          heard === "renamed"
            ? t`Fine by me, I’m ${name} now. Anything else?`
            : t`Got it, I’ll keep that in mind. Anything else?`,
        ];
      }
      const { about, first: asksFirst } = ready;
      const [hello] = greeting(name);
      // What it was told is ours, not theirs: that is never shown as said.
      return [
        hello,
        t`${about} Nothing goes out before you’ve checked it.`,
        t`${asksFirst} Want something done differently? Just tell me.`,
      ];
    }
    if (heard === "wished") {
      return [t`I’ll pass that on to ${name}. Anything else?`];
    }
    if (heard === "noted") {
      return [t`I’ve written that down for ${name}. Anything else?`];
    }
    const next = all
      ? t`That’s all I need. Add ${name} when you’re ready, or tell me what should still be different.`
      : question;
    // Asked what it is to do, its name is said already.
    if (heard === undefined || known.length === 0) {
      return [next];
    }
    return [
      heard === "renamed"
        ? t`Done, it’s ${name} now.`
        : t`Got it, I’ve changed that.`,
      next,
    ];
  };
};

/** What is said to them now, under all that was said before. */
const useSpoken = (
  {
    told,
    job,
    phase,
  }: Pick<ReturnType<typeof useMaking>, "job" | "phase" | "told">,
  question: string
): Line[] => {
  const { t } = useLingui();
  const greeting = useGreeting();
  const writing = useWriting();
  const reply = useReply();
  const {
    answers: [name = ""],
    ready,
  } = told;
  if (phase === "hears") {
    return [];
  }
  if (phase === "lives") {
    // As its own chat says it (chat-body.tsx): this is that chat already.
    return inTurn(greeting(name, job).map((words) => ({ by: "soul", words })));
  }
  if (phase === "fails") {
    return [{ by: "stephen", words: t`That didn’t work. Shall we try again?` }];
  }
  const replying = phase === "asks" || phase === "offers";
  const lines = replying
    ? reply(told, question, phase === "offers")
    : [writing(told)];
  // Stephen speaks for a name a Soul can't take, also for one that is ready made.
  const by =
    ready === undefined || (replying && isNameTrouble(told.heard))
      ? "stephen"
      : "soul";
  return inTurn(lines.map((words) => ({ by, words })));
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
  said,
  spoken,
  onAnew,
}: {
  making: ReturnType<typeof useMaking>;
  /** Everything that was said is to go. */
  onAnew: () => void;
  /** So long until everything over them is said, in ms. */
  said: number;
  /** What was said to them last. */
  spoken: readonly Line[];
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
              void make(spoken);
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
            void make([]);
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
  return null;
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
  const { answers, ready } = told;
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
      {/* Nobody is up there before there is a Soul. A ready-made one is from the start. */}
      {ready !== undefined || phase === "lives" ? (
        <Pill
          born={ready === undefined}
          name={answers[0] ?? ""}
          soul={lookOf(told)}
        />
      ) : null}
    </ChatBar>
  );
};

/** Everything that is `shown` of the talk, and what comes under it. */
const Rows = ({
  making: { told, phase },
  shown,
  before,
  children,
}: {
  making: ReturnType<typeof useMaking>;
  shown: readonly Line[];
  /** So many of them were said before they came back: those just stand there. */
  before: number;
  children: ReactNode;
}) => {
  const [name = ""] = told.answers;
  return (
    <div {...stylex.props(styles.said, phase === "fades" && styles.gone)}>
      <MadeRows role="log">
        {shown.map(({ by, words, waits }, nth) => {
          const stands = nth < before;
          const plain = stands || by === "you";
          return (
            <MadeBubble
              by={by}
              fresh={!stands}
              // Its hello is new, whatever stood in its place.
              key={`${phase === "lives" ? "hello" : by} ${nth}`}
              lasts={plain ? 0 : spokenIn(words)}
              name={speakerOf(shown, nth, name)}
              soul={lookOf(told)}
              waits={stands ? 0 : waits}
            >
              {plain ? (
                words
              ) : (
                <Says key={words} waits={waits}>
                  {words}
                </Says>
              )}
            </MadeBubble>
          );
        })}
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
  const { page, told, phase, place, joining } = making;
  const ask = useQuestions(owner, you);
  /** What they were writing as they left. */
  const [unsaid, setUnsaid] = useKept<string>(unsaidAt(place));
  const [text, setText] = useState(unsaid ?? "");
  const { answers } = told;
  const [name = ""] = answers;
  const { line, placeholder } = ask(told);
  const lives = phase === "lives";
  const asks = phase === "asks";
  /** What they send is taken: an answer, or what they still want different. */
  const hears = asks || phase === "offers";
  const spoken = useSpoken(making, line);
  /** What they want more is too much to keep: it still stands in the box. */
  const [full, setFull] = useState(false);
  const tooMuch: Line = {
    by: told.ready === undefined ? "stephen" : "soul",
    words: t`That’s more than I can remember. Can you make it shorter?`,
  };
  const shown = [
    ...(lives ? [] : told.talk),
    ...spoken,
    ...(full && phase === "offers" ? [tooMuch] : []),
  ];
  // oxlint-disable-next-line react/hook-use-state -- what they came back to stays what it was
  const [before] = useState(() => (making.resumed ? shown.length : 0));
  const comes = shown.length > before;
  const last = shown.at(-1);
  const talk = useRef<HTMLDivElement>(null);
  useLeaving(making, you, text);
  useCursor(page, phase);
  /** What stands in the box now, also after a wait. */
  const box = useRef(text);
  const write = (words: string) => {
    box.current = words;
    setText(words);
    setFull(false);
    // Once they have added it, it is for the Soul, in the chat it gets.
    setUnsaid(told.asked === undefined && words !== "" ? words : undefined);
  };
  /** `missed` goes back in the box, to send once more or say otherwise, unless they wrote on. */
  const giveBack = (missed: string) => {
    if (box.current === "") {
      write(missed);
    }
  };
  const onMissed = useEffectEvent(giveBack);
  // What was being read as they came back was sent from a page that is gone.
  useEffect(() => {
    let gone = false;
    const wait = async (flight: Flight) => {
      const next = await flight.done;
      if (!gone && next !== null && isMissed(next, flight.words)) {
        onMissed(flight.words);
      }
    };
    if (joining !== undefined) {
      void wait(joining);
    }
    return () => {
      gone = true;
    };
  }, [joining]);
  /** An answer, from the box: nothing of it is left there. */
  const tell = async (answer: string) => {
    write("");
    // Whoever read back through it is where it goes on again.
    talk.current?.firstElementChild?.scrollTo?.({ top: 0 });
    if (answer !== "") {
      const missed = await making.tell(answer, spoken, line);
      if (missed) {
        giveBack(answer);
      }
    }
  };
  const naming = answers.length === 0;
  const message = t`Message ${name}…`;
  /** Whoever is written to is the Soul: from the start where it is ready made. */
  const its = lives || told.ready !== undefined;
  // The box is named by the question only once that is asked: named earlier,
  // whoever goes by the name answers while nothing can be sent yet.
  const boxName = asks ? line : placeholder;
  return (
    <div ref={page} {...stylex.props(styles.page, pageStyles.foot)}>
      <Title told={told} />
      <Bar making={making} />
      <section
        aria-label={name === "" ? t`New Soul` : name}
        {...stylex.props(chatColumn.canvas)}
      >
        <OverLog
          foot={
            <Foot>
              <Composer
                busy={!hears}
                label={its ? message : boxName}
                onSend={(words) => {
                  if (hears) {
                    if (naming) {
                      void tell(nameIn(words));
                    } else if (
                      phase === "offers" &&
                      !making.holds(wordsIn(words))
                    ) {
                      setFull(true);
                    } else {
                      void tell(wordsIn(words));
                    }
                  }
                }}
                onText={(words) => {
                  write(hears ? upTo(words, naming ? NAME : WORDS) : words);
                }}
                placeholder={its ? message : placeholder}
                style={styles.box}
                text={text}
                unlit
              />
            </Foot>
          }
        >
          <div
            ref={talk}
            {...stylex.props(readingStyles.underPill, styles.talk)}
          >
            <Standing>
              <Rows before={lives ? 0 : before} making={making} shown={shown}>
                <Offers
                  making={making}
                  spoken={spoken}
                  said={
                    making.reduced || last === undefined || !comes
                      ? 0
                      : endOf(last)
                  }
                  whose={owner.userId === you ? undefined : owner.name}
                  onAnew={() => {
                    making.forget();
                    onAnew();
                  }}
                />
                {phase === "fails" ? <Failed why={making.failure} /> : null}
              </Rows>
            </Standing>
          </div>
        </OverLog>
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
