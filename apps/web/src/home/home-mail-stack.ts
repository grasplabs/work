import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import type {
  HomePrepared,
  PreparedCard,
  PreparedCards,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { hasUnresolvedPlaceholders } from "@grasp-os/shared/home-skills";
import type { BriefItem } from "@grasp-os/shared/waiting";
import { plural } from "@lingui/core/macro";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { changeFailureText } from "../core-dropped-error.ts";
import { useCore } from "../use-core.ts";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import type { HomeRow } from "./home-list.tsx";

// Home pages through individual mails and one group of drafts. The way to the
// one before and after it, and what was prepared for each. Sending a
// reply, marking a mail done or putting it off shows the next at once. The
// mail shown stays the one shown while Home reads again, and what the
// person wrote on a card stays with it while they look at another.
//
// The first few are prepared as Home opens; after that the one shown and
// the one after it, in one call, once the person moves on. Nobody asked for
// those, so core stops preparing them once Home spent its share of the day
// (`paused`); the card then offers to, and that press is always met.

/** A mail that needs the person, as one of Home's items. */
export interface MailItem extends HomeItem {
  subject: BriefItem & { entry: ReplyBriefEntry };
}

/** Whether `item` is a mail. */
export const isMail = (item: HomeItem): item is MailItem =>
  item.subject.kind === "brief" && item.subject.entry.kind === "reply";

// Only a complete reply is ready for review. A decision needs a choice
// first. Sending may be off for the company, in which case Copy still works.
const readyReply = (item: MailItem, prepared: HomePrepared | null) =>
  item.subject.sending !== "none" &&
  prepared?.confidence === "high" &&
  prepared.ask === null &&
  prepared.options.length === 0 &&
  prepared.recipients !== null &&
  prepared.reply !== null &&
  prepared.reply.trim() !== "" &&
  !hasUnresolvedPlaceholders(prepared.reply);

/** What the person did to a card's reply before sending it. */
export interface MailWork {
  /** The answer picked, by its place among the card's answers. */
  choice: number;
  editing: boolean;
  /** Their own words for an answer, by its place. */
  texts: Readonly<Record<number, string>>;
  /** The draft their words were written on; null when there was none. */
  revision: string | null;
  /** A send with no certain outcome stays blocked even when a bundle becomes one card. */
  uncertain?: string;
}

/** An answer a card offers: what it says, and whether it is a no. */
export interface MailAnswer {
  /** What a decision calls it; a reply and its polite no are named by the page. */
  label: string | undefined;
  body: string;
  declines: boolean;
}

/** A card's answers: those of a decision, else its reply and a polite no beside it. */
export const answersOf = (prepared: HomePrepared | null): MailAnswer[] => {
  if (prepared === null) {
    return [];
  }
  const { options, reply, decline } = prepared;
  if (options.length > 0) {
    return options.map((option) => ({ ...option, declines: false }));
  }
  return [
    ...(reply === null
      ? []
      : [{ label: undefined, body: reply, declines: false }]),
    ...(decline === null
      ? []
      : [{ label: undefined, body: decline, declines: true }]),
  ];
};

/** The answer picked, its place, and what it says now: the person's words, else the draft's. */
export const pickedOf = (
  prepared: HomePrepared | null,
  work: MailWork
): { choice: number; text: string; declines: boolean } => {
  const answers = answersOf(prepared);
  const choice = Math.min(work.choice, Math.max(0, answers.length - 1));
  const answer = answers[choice];
  return {
    choice,
    text: answer === undefined ? "" : (work.texts[choice] ?? answer.body),
    declines: answer?.declines ?? false,
  };
};

const untouched: MailWork = {
  choice: 0,
  editing: false,
  texts: {},
  revision: null,
};

/**
 * Where preparing a card stands: on its way, not done ahead any more today,
 * asked for and nothing came, or refused.
 */
export type Preparing =
  | { state: "busy" }
  | { state: "paused" }
  | { state: "left" }
  | { state: "failed"; reason: string };

/** As `Preparing`; or made nothing together with others, to be tried once on its own when it is shown. */
type Asked = Preparing | { state: "again" };

/** How long until a card another run prepares is asked for again. */
const recheckMs = 3000;

/** A mail at one state of what its reply is prepared from: what was prepared for another isn't its own. */
const keyOf = ({ id, subject: { state } }: MailItem): string =>
  `${id}:${state ?? ""}`;

/** Where a card asked for (`alone`, or with others) stands now. */
const askedOf = (card: PreparedCard | undefined, alone: boolean): Asked => {
  if (card === undefined) {
    return { state: "left" };
  }
  switch (card.status) {
    case "ready": {
      return { state: "left" };
    }
    case "preparing": {
      return { state: "busy" };
    }
    case "paused": {
      return { state: "paused" };
    }
    case "retryable": {
      return { state: alone ? "left" : "again" };
    }
    default: {
      return card satisfies never;
    }
  }
};

/** Asks core to prepare `itemIds`; why not, when refused. */
const prepare = async (
  core: ReturnType<typeof useCore>,
  itemIds: string[],
  ahead: boolean
): Promise<PreparedCards | { reason: string }> => {
  try {
    return await core.withSession(
      async (session) => await session.home.prepareCards({ itemIds, ahead })
    );
  } catch (error) {
    return { reason: changeFailureText(error) };
  }
};

/** The mail to show in place of `shown` once it left: the next one open, else the first. */
const following = (
  mails: readonly MailItem[],
  open: readonly MailItem[],
  shown: string | undefined
): MailItem | undefined => {
  const at = mails.findIndex(({ id }) => id === shown);
  const ids = new Set(open.map(({ id }) => id));
  return mails.slice(at + 1).find(({ id }) => ids.has(id)) ?? open[0];
};

/** Home's mail among `cards`, one shown at a time. */
export const useMailStack = ({
  cards,
  outcomes,
  chosen,
  canPrepare,
}: {
  /** Home's cards in their order, those that left this visit too. */
  cards: readonly HomeItem[];
  outcomes: ReadonlyMap<string, CardOutcome>;
  /** The card the address picked. */
  chosen: string | undefined;
  /** Whether the company has an AI provider to prepare with. */
  canPrepare: boolean;
}) => {
  const core = useCore();
  const router = useRouter();
  const [at, setAt] = useState(chosen);
  const [expanded, setExpanded] = useState(chosen);
  // Whether the person moved on from what Home opened with.
  const [moved, setMoved] = useState(false);
  const [works, setWorks] = useState<Readonly<Record<string, MailWork>>>({});
  const [made, setMade] = useState<Readonly<Record<string, HomePrepared>>>({});
  const [dropped, setDropped] = useState<readonly string[]>([]);
  const [asks, setAsks] = useState<Readonly<Record<string, Asked | undefined>>>(
    {}
  );
  const asking = useRef(new Set<string>());
  const rechecks = useRef(new Set<number>());
  const mounted = useRef(false);
  const mails = cards.filter((item) => isMail(item));
  const open = mails.filter(({ id }) => !outcomes.has(id));
  const shown = open.find(({ id }) => id === at) ?? following(mails, open, at);
  // Keeps to the mail shown, so a read that lists others moves nothing.
  if (shown !== undefined && shown.id !== at) {
    setAt(shown.id);
    if (at !== undefined && outcomes.has(at)) {
      setMoved(true);
    }
  }
  const place = shown === undefined ? -1 : open.indexOf(shown);

  const preparedOf = (item: MailItem): HomePrepared | null =>
    [item.subject.prepared, made[keyOf(item)]].find(
      (prepared) =>
        prepared !== null &&
        prepared !== undefined &&
        !dropped.includes(prepared.revision)
    ) ?? null;

  /** Where preparing `item` stands; what was never asked for, or is asked again, is on its way. */
  const preparingOf = (item: MailItem): Preparing => {
    const asked = asks[keyOf(item)];
    return asked === undefined || asked.state === "again"
      ? { state: "busy" }
      : asked;
  };

  const ask = async (wanted: readonly MailItem[], ahead: boolean) => {
    // Not twice at once; what is asked for shows as on its way (`preparingOf`).
    const items = wanted.filter((item) => !asking.current.has(keyOf(item)));
    if (items.length === 0) {
      return;
    }
    for (const item of items) {
      asking.current.add(keyOf(item));
    }
    const answer = await prepare(
      core,
      items.map(({ id }) => id),
      ahead
    );
    // Home was left meanwhile: nobody is there to show it to, or to ask again for.
    if (!mounted.current) {
      return;
    }
    for (const item of items) {
      asking.current.delete(keyOf(item));
    }
    const say = (what: (item: MailItem) => Asked) => {
      setAsks((was) => ({
        ...was,
        ...Object.fromEntries(items.map((item) => [keyOf(item), what(item)])),
      }));
    };
    if ("reason" in answer) {
      const { reason } = answer;
      // What nobody asked for fails quietly: the card offers to try.
      say(() => (ahead ? { state: "left" } : { state: "failed", reason }));
      return;
    }
    const { cards: answered } = answer;
    setMade((was) => ({
      ...was,
      ...Object.fromEntries(
        items.flatMap((item) => {
          const card = answered[item.id];
          return card?.status === "ready" ? [[keyOf(item), card.prepared]] : [];
        })
      ),
    }));
    say(({ id }) => askedOf(answered[id], items.length === 1));
    // Another run prepares these: they are looked at again until it is done.
    const waiting = items.filter(
      ({ id }) => answered[id]?.status === "preparing"
    );
    if (waiting.length > 0) {
      const timer = window.setTimeout(() => {
        rechecks.current.delete(timer);
        void ask(waiting, ahead);
      }, recheckMs);
      rechecks.current.add(timer);
    }
  };

  // Leaving Home ends them all.
  useEffect(() => {
    const timers = rechecks.current;
    const there = mounted;
    there.current = true;
    return () => {
      there.current = false;
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [rechecks, mounted]);

  useEffect(() => {
    if (!canPrepare || shown === undefined) {
      return;
    }
    if (preparedOf(shown) === null && asks[keyOf(shown)]?.state === "again") {
      void ask([shown], true);
    }
    const ahead = (
      moved
        ? open.slice(place, place + 2)
        : [shown, ...open.filter((item) => item !== shown)].slice(
            0,
            homeBriefLimits.maxPrepared
          )
    ).filter(
      (item) => preparedOf(item) === null && asks[keyOf(item)] === undefined
    );
    if (ahead.length > 0) {
      void ask(ahead, true);
    }
  });

  /** Prepares `item` now, because the person asked. */
  const askFor = (item: MailItem) => {
    setAsks((was) => ({ ...was, [keyOf(item)]: { state: "busy" } }));
    void ask([item], false);
  };

  /** Shows the mail `id`, as the person asked. */
  const show = (id: string) => {
    if (id !== at) {
      setAt(id);
      setMoved(true);
    }
  };
  // The pager and rail share one stop for all complete replies. Keep
  // the real mail IDs for deep links, preparation, edits and every action.
  const reviewable = mails.filter((item) => readyReply(item, preparedOf(item)));
  const ready = reviewable.filter((item) => !outcomes.has(item.id));
  const drafts = ready.length > 1 ? ready : [];
  const ids = new Set(drafts.map(({ id }) => id));
  const reviewed = new Set(
    reviewable.filter(({ id }) => outcomes.has(id)).map(({ id }) => id)
  );
  const [first] = drafts;
  const count = drafts.length;
  const title = plural(count, {
    one: "Review # draft",
    other: "Review # drafts",
  });
  const grouped = shown !== undefined && ids.has(shown.id);
  const current = grouped ? first : shown;
  const stops = open.filter((item) => !ids.has(item.id) || item === first);
  const index = current === undefined ? -1 : stops.indexOf(current);
  const receipts = mails.filter(({ id }) => outcomes.has(id));
  const live = cards.filter((item) => !isMail(item) || item === current);
  live.splice(
    current === undefined ? live.length : live.indexOf(current) + 1,
    0,
    ...receipts
  );
  return {
    onPage: live,
    rowsOf: (rows: readonly HomeRow[]) =>
      rows.flatMap((row) => {
        const { item } = row;
        if (item === first) {
          return [{ ...row, item: { ...item, title } }];
        }
        if (ids.has(item.id) || reviewed.has(item.id)) {
          return [];
        }
        return [row];
      }),
    litFor: (id: string | undefined): string | undefined =>
      mails.some((item) => item.id === id) ? (current?.id ?? id) : id,
    shown: current,
    // Keep settled rows mounted just long enough for their section to fold away.
    bundle: grouped ? { drafts: reviewable, title, expanded } : undefined,
    toggle: (id: string, next: boolean) => {
      if (next) {
        show(id);
      }
      setExpanded(next ? id : undefined);
    },
    advance: (id: string) => {
      const next = following(
        drafts,
        drafts.filter((item) => item.id !== id),
        id
      );
      if (next !== undefined) {
        show(next.id);
        setExpanded(next.id);
      }
    },
    place: index + 1,
    total: stops.length,
    /** A row was picked: shows its mail, if it is one still open. */
    pick: (id: string) => {
      if (open.some((item) => item.id === id)) {
        show(id);
      }
    },
    /** Shows the one `by` places on; nothing past the ends. */
    step: (by: 1 | -1) => {
      const next = stops[index + by];
      if (next !== undefined) {
        show(next.id);
      }
    },
    /** What the card of `item` draws and does with its reply. */
    replyOf: (item: MailItem) => ({
      prepared: preparedOf(item),
      preparing: preparingOf(item),
      canPrepare,
      work: works[item.id] ?? untouched,
      onWork: (work: MailWork) => {
        setWorks((was) => ({ ...was, [item.id]: work }));
      },
      onPrepare: () => {
        askFor(item);
      },
      /** Core said its draft answers a conversation that went on: it is made anew. */
      onStale: (revision: string) => {
        setDropped((was) => [...was, revision]);
        askFor(item);
        void router.invalidate();
      },
    }),
  };
};

/** What a mail card draws and does with its reply. */
export type MailReply = ReturnType<ReturnType<typeof useMailStack>["replyOf"]>;
