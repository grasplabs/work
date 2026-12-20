import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import type {
  HomePrepared,
  HomeRecipients,
  PreparedCard,
  PreparedCards,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import type { BriefItem } from "@grasp-os/shared/waiting";
import { plural } from "@lingui/core/macro";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { fileMediaType } from "../chat/chat-files.tsx";
import { changeFailureText } from "../core-dropped-error.ts";
import { codeText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import type { CardOutcome, CardRequest } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import type { HomeRow } from "./home-list.tsx";
import { fitsReply } from "./home-mail-files.tsx";
import type { MailFile } from "./home-mail-files.tsx";
import { useWorks, worksOf } from "./home-mail-kept.ts";
import { firstNames, markOf, progressWords } from "./home-mail-words.ts";
import {
  copies,
  everyoneOf,
  movedTo,
  sameRecipients,
} from "./home-recipients.ts";
import type { Copy, Line } from "./home-recipients.ts";
import type { Writing } from "./home-rewrite-history.ts";
import { keepUnsent } from "./home-unsent.ts";
import { useAddressChange } from "./use-address-change.ts";

// All of Home's mail is one card, and one row of its list, from two mails
// up: each folded to who wrote and what about, the most pressing open. A
// single mail is that same card with nothing to fold, so one more that
// comes while it is written in joins it without taking the field from under
// the caret. What is settled stays in it as a line, with the way back,
// until all of it left; the next that waits opens in its place. What the
// person wrote on a mail stays with it while they look at another.
//
// Home also knows what was prepared for each mail, and prepares every one
// that isn't yet, so each is ready to read by the time the person gets to
// it: a few in one call, the one they are at and the one after it first,
// then the next few until none is left. Nobody asked for those, so core stops
// preparing them once Home spent its share of the day (`paused`). Home then
// asks for no more, but tries again for a mail the person opens; its card
// offers to prepare it as well, and that press is always met. It asks for no
// more either once an ask itself fails, or a mailbox is out of reach
// (`halted`): the service, not a mail, is in trouble, and trying the rest
// would only add to it. Those asked for are left to the person, one never
// asked for is tried as they open it, and the first reply that comes sets
// the rest going again.

/** A mail that needs the person, as one of Home's items. */
export interface MailItem extends HomeItem {
  subject: BriefItem & { entry: ReplyBriefEntry };
}

/** Whether `item` is a mail. */
export const isMail = (item: HomeItem): item is MailItem =>
  item.subject.kind === "brief" && item.subject.entry.kind === "reply";

/** The place of the card of all mail, whichever of it is first: it stays one place. */
export const mailSlot = "mail";

/** The card an item is on: its own, or the one of all mail. */
export const slotOf = (item: HomeItem): string =>
  isMail(item) ? mailSlot : item.id;

/** What the person did to a card's reply before sending it. */
export interface MailWork {
  /** The answer picked, by its place among the card's answers. */
  choice: number;
  includeSignature?: boolean;
  /** Their own words for an answer, by its place. */
  texts: Readonly<Record<number, Writing>>;
  /** Who they chose it goes to: all of them, so a newer draft adds nobody unasked. */
  people?: HomeRecipients;
  /** The Cc and Bcc lines they opened and put nobody on yet. */
  lines: readonly Copy[];
  /** Who the draft went to when they last worked on the mail: whom a newer draft adds is said. */
  seen?: HomeRecipients | undefined;
  /** The draft their words were written on; null when there was none. */
  revision: string | null;
  /** A send with no certain outcome stays blocked even once one mail is left. */
  uncertain?: string;
  request?: CardRequest;
  files?: readonly MailFile[];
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
    text: answer === undefined ? "" : (work.texts[choice]?.text ?? answer.body),
    declines: answer?.declines ?? false,
  };
};

/** Whether a reply holds what the person wrote, attached or chose, which only a send keeps. */
const isChanged = (
  work: MailWork | undefined,
  prepared: HomePrepared | null
): boolean => {
  if (work === undefined) {
    return false;
  }
  const { texts, files = [], people } = work;
  const answers = answersOf(prepared);
  const ready = prepared?.recipients ?? null;
  return (
    files.length > 0 ||
    Object.entries(texts).some(
      ([choice, { text }]) => text !== answers[Number(choice)]?.body
    ) ||
    (people !== undefined && ready !== null && !sameRecipients(people, ready))
  );
};

const untouched: MailWork = {
  choice: 0,
  texts: {},
  lines: [],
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
    case "ready":
    case "unavailable": {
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

/**
 * The Cc and Bcc lines an envelope shows: each with people on it, whatever
 * was closed before they came, and those opened by hand.
 */
const linesOf = (
  work: MailWork,
  people: HomeRecipients | null
): readonly Copy[] =>
  copies.filter(
    (line) => (people?.[line].length ?? 0) > 0 || work.lines.includes(line)
  );

/** Whom the draft goes to that it didn't when the person last worked on the mail, and whom they haven't added. */
const joinedOf = (
  { seen, people }: MailWork,
  ready: HomeRecipients | null
): string[] => {
  if (seen === undefined || ready === null) {
    return [];
  }
  const known = new Set(
    [
      ...everyoneOf(seen),
      ...(people === undefined ? [] : everyoneOf(people)),
    ].map((address) => address.toLowerCase())
  );
  return everyoneOf(ready).filter(
    (address) => !known.has(address.toLowerCase())
  );
};

/**
 * Where a press that takes itself away leads: a mail of the card, or its
 * heading after the last. The next one above the mail that left opens
 * there, and the line it left, with Undo, is what stays in view.
 */
export interface Landing {
  id: string | undefined;
  /** The mail that left: while the mouse rests on it, nothing moves. */
  after?: string;
  /** The mail above it that opens. */
  opens?: string | undefined;
}

/**
 * Which mails of the card are open, and the one that opened by itself as
 * another left, until the person does something with it.
 */
interface Folds {
  open: Readonly<Record<string, boolean>>;
  opened?: string;
}

/** The mail after `id` that still waits, round to the first. */
const nextMail = (
  mails: readonly MailItem[],
  waiting: readonly MailItem[],
  id: string
): string | undefined => {
  const at = mails.findIndex((item) => item.id === id);
  return [...mails.slice(at + 1), ...mails.slice(0, Math.max(0, at))].find(
    (item) => waiting.includes(item) && item.id !== id
  )?.id;
};

/** Which mails of Home's card are open, and the one the person is at. */
const useFolds = (
  mails: readonly MailItem[],
  waiting: readonly MailItem[],
  chosen: string | undefined
) => {
  // Two make a card of several, and it stays one down to its last line.
  const [several, setSeveral] = useState(false);
  const grouped = mails.length > 1 || (several && mails.length > 0);
  if (grouped !== several) {
    setSeveral(grouped);
  }
  const waits = (id: string | undefined) =>
    waiting.some((item) => item.id === id);
  const [at, setAt] = useState(chosen);
  const current = mails.some(({ id }) => id === at) ? at : waiting[0]?.id;
  const [folds, setFolds] = useState<Folds>({ open: {} });
  const unfold = (id: string) => {
    setFolds((was) => ({ ...was, open: { ...was.open, [id]: true } }));
  };
  const [landing, setLanding] = useState<Landing>();
  // As mail comes the first time, the one the person is at is open.
  const [came, setCame] = useState(false);
  if (came !== waiting.length > 0) {
    setCame(waiting.length > 0);
    if (!came && current !== undefined) {
      unfold(current);
    }
  }
  const goTo = (id: string) => {
    if (waits(id)) {
      unfold(id);
      setAt(id);
    }
  };
  // The address leads here while Home is open: the card's own row, whose
  // address is its first mail's, leaves what is open in it so.
  useAddressChange(chosen, (id) => {
    if (id !== mails[0]?.id) {
      goTo(id);
    }
  });
  return {
    grouped,
    /** The mail the person is at: opened, written in or led to last, else the first that waits. */
    current,
    landing: grouped ? landing : undefined,
    isOpen: (id: string) => folds.open[id] === true,
    goTo,
    /** Opens or folds mails, as the person asked. */
    fold: (ids: readonly string[], next: boolean) => {
      setFolds((was) => ({
        ...(was.opened === undefined || ids.includes(was.opened)
          ? {}
          : { opened: was.opened }),
        open: {
          ...was.open,
          ...Object.fromEntries(ids.map((id) => [id, next])),
        },
      }));
    },
    /** The person did something with a mail: it stays open, however it came to be. */
    touch: (id: string) => {
      setFolds((was) => (was.opened === id ? { open: was.open } : was));
    },
    /** The person moved into a mail's fields: it stays open and is the one they are at. */
    focus: (id: string) => {
      setFolds((was) => (was.opened === id ? { open: was.open } : was));
      setAt(id);
    },
    /**
     * A mail leaves, and the next one that waits opens. `follow`: the person
     * is still there, so Home leads them to it; once they went on to another
     * card, it only opens.
     */
    leave: (id: string, follow: boolean) => {
      const next = nextMail(mails, waiting, id);
      setFolds((was) =>
        next === undefined || was.open[next] === true
          ? { open: was.open }
          : { open: { ...was.open, [next]: true }, opened: next }
      );
      if (!follow) {
        return;
      }
      const places = mails.map((item) => item.id);
      const above =
        next !== undefined && places.indexOf(next) < places.indexOf(id);
      setLanding({
        id: above ? id : next,
        after: id,
        opens: above ? next : undefined,
      });
      if (next !== undefined) {
        setAt(next);
      }
    },
    /** It opens again as it was, and what opened in its place folds, unless the person did something with that. */
    back: (id: string) => {
      setFolds((was) => ({
        open: {
          ...was.open,
          ...(was.opened === undefined ? {} : { [was.opened]: false }),
          [id]: true,
        },
      }));
      setLanding({ id });
      setAt(id);
    },
  };
};

/** Home's mail: its card and row, and what each mail of it draws. */
export const useMailStack = ({
  cards,
  later,
  outcomes,
  chosen,
  canPrepare,
}: {
  /** Home's cards in their order, those that left this visit too. */
  cards: readonly HomeItem[];
  /** What was put off and comes back. */
  later: readonly HomeItem[];
  outcomes: ReadonlyMap<string, CardOutcome>;
  /** The card the address picked. */
  chosen: string | undefined;
  /** Whether the company has an AI provider to prepare with. */
  canPrepare: boolean;
}) => {
  const core = useCore();
  const router = useRouter();
  const [works, setWorks] = useWorks();
  const [made, setMade] = useState<Readonly<Record<string, HomePrepared>>>({});
  const [dropped, setDropped] = useState<readonly string[]>([]);
  const [asks, setAsks] = useState<Readonly<Record<string, Asked | undefined>>>(
    {}
  );
  const [halted, setHalted] = useState(false);
  const asking = useRef(new Set<string>());
  const rechecks = useRef(new Set<number>());
  const mounted = useRef(false);
  const mails = cards.filter((item) => isMail(item));
  const open = mails.filter(({ id }) => !outcomes.has(id));
  const preparedOf = (item: MailItem): HomePrepared | null =>
    [item.subject.prepared, made[keyOf(item)]].find(
      (prepared) =>
        prepared !== null &&
        prepared !== undefined &&
        !dropped.includes(prepared.revision)
    ) ?? null;

  const { grouped, current, landing, isOpen, fold, touch, focus, ...lead } =
    useFolds(mails, open, chosen);
  /** The mail the person is at, if it waits, else the next that does; and the one after it. */
  const shown = open.find(({ id }) => id === current) ?? open[0];
  const coming = open.find(
    ({ id }) => id === nextMail(mails, open, shown?.id ?? "")
  );
  // What the day's share was spent for may be prepared by now (a call costs
  // less than was kept free for it, and the next day has its own share), so
  // a mail gone to is tried again, once each time.
  const shownKey = shown === undefined ? undefined : keyOf(shown);
  const [openedKey, setOpenedKey] = useState(shownKey);
  if (shownKey !== openedKey) {
    setOpenedKey(shownKey);
    if (shownKey !== undefined && asks[shownKey]?.state === "paused") {
      setAsks({ ...asks, [shownKey]: { state: "again" } });
    }
  }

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
    const say = (what: (item: MailItem) => Asked, resumes = false) => {
      setAsks((was) => ({
        // There is room again: those left for want of it take their turn.
        ...(resumes
          ? Object.fromEntries(
              Object.entries(was).filter(([, each]) => each?.state !== "paused")
            )
          : was),
        ...Object.fromEntries(items.map((item) => [keyOf(item), what(item)])),
      }));
    };
    if ("reason" in answer) {
      const { reason } = answer;
      // What nobody asked for fails quietly: the card offers to try.
      say(() => (ahead ? { state: "left" } : { state: "failed", reason }));
      if (ahead) {
        setHalted(true);
      }
      return;
    }
    const { cards: answered } = answer;
    const answers = (status: PreparedCard["status"]) =>
      items.some(({ id }) => answered[id]?.status === status);
    const anyReady = answers("ready");
    if (answers("unavailable")) {
      setHalted(true);
    } else if (anyReady) {
      setHalted(false);
    }
    setMade((was) => ({
      ...was,
      ...Object.fromEntries(
        items.flatMap((item) => {
          const card = answered[item.id];
          return card?.status === "ready" ? [[keyOf(item), card.prepared]] : [];
        })
      ),
    }));
    say(
      ({ id }) => askedOf(answered[id], items.length === 1),
      ahead && anyReady
    );
    // Another run prepares these: they are looked at again until it is done.
    const elsewhere = items.filter(
      ({ id }) => answered[id]?.status === "preparing"
    );
    if (elsewhere.length > 0) {
      const timer = window.setTimeout(() => {
        rechecks.current.delete(timer);
        void ask(elsewhere, ahead);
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
    if (!canPrepare) {
      return;
    }
    const isAt = (item: MailItem, state: "again" | "fresh") =>
      preparedOf(item) === null &&
      !asking.current.has(keyOf(item)) &&
      (asks[keyOf(item)]?.state ?? "fresh") === state;
    // What is shown waits for no other.
    if (shown !== undefined && isAt(shown, "again")) {
      void ask([shown], true);
      return;
    }
    const spent = open.some((item) => asks[keyOf(item)]?.state === "paused");
    if (asking.current.size > 0 || spent || halted) {
      if (shown !== undefined && isAt(shown, "fresh")) {
        void ask([shown], true);
      }
      return;
    }
    const first = [shown, coming].filter((item) => item !== undefined);
    const turns = [...new Set([...first, ...open])];
    const fresh = turns.filter((item) => isAt(item, "fresh"));
    const next =
      fresh.length > 0
        ? fresh.slice(0, homeBriefLimits.maxPrepared)
        : turns.filter((item) => isAt(item, "again")).slice(0, 1);
    if (next.length > 0) {
      void ask(next, true);
    }
  });

  useEffect(() => {
    // Done or dismissed, a mail's reply is no longer wanted; one on its way may still be refused.
    const wanted = [...cards, ...later].filter((item) => {
      const outcome = outcomes.get(item.id);
      return (
        isMail(item) &&
        (outcome === undefined ||
          outcome.kind === "sending" ||
          (outcome.kind === "setAside" && outcome.state.status === "snoozed"))
      );
    });
    keepUnsent(core, () => {
      const kept = worksOf(core);
      return wanted.some(
        (item) => isMail(item) && isChanged(kept[item.id], preparedOf(item))
      );
    });
  });

  /** Prepares `item` now, because the person asked. */
  const askFor = (item: MailItem) => {
    setAsks((was) => ({ ...was, [keyOf(item)]: { state: "busy" } }));
    void ask([item], false);
  };

  // Async completions patch only their own row. Never overwrite another upload,
  // an edit made meanwhile, or the work of the currently expanded card.
  const fileActions = (item: MailItem) => {
    const itemId = item.id;
    const revision = preparedOf(item)?.revision;
    const files = (works[itemId]?.files ?? []).filter(
      (file) => file.revision === revision
    );
    const update = (
      change: (previous: readonly MailFile[]) => readonly MailFile[]
    ) => {
      setWorks((previous) => {
        const work = previous[itemId] ?? untouched;
        return {
          ...previous,
          [itemId]: { ...work, files: change(work.files ?? []) },
        };
      });
    };
    const discard = async (attachmentId: string) => {
      if (revision === undefined) {
        return;
      }
      try {
        await core.withSession(async (session) => {
          await session.home.removeAttachment({
            itemId,
            revision,
            attachmentId,
          });
        });
      } catch {
        // Only selected IDs go out. The Workspace expires abandoned files.
      }
    };
    const upload = async (row: MailFile) => {
      const { file, controller } = row;
      const finish = (status: MailFile["status"]) => {
        update((previous) =>
          previous.map((each) =>
            each.key === row.key ? { ...each, status } : each
          )
        );
      };
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (controller.signal.aborted) {
          return;
        }
        const uploaded = await core.withSession(
          async (session) =>
            await session.home.uploadAttachment({
              itemId,
              revision: row.revision,
              name: file.name,
              type: fileMediaType(file.name) ?? file.type,
              bytes,
            })
        );
        if (controller.signal.aborted) {
          await discard(uploaded.attachmentId);
          return;
        }
        finish({ state: "done", ...uploaded });
      } catch (error) {
        finish({ state: "error", reason: changeFailureText(error) });
      }
    };
    const attach = (picked: File[], retry?: MailFile) => {
      if (revision === undefined || picked.length === 0) {
        return;
      }
      const kept = files
        .filter((each) => each !== retry && each.status.state !== "error")
        .map((each) => each.file);
      const added = picked.map((file): MailFile => {
        const fits = fitsReply([...kept, file]);
        if (fits) {
          kept.push(file);
        }
        return {
          key: crypto.randomUUID(),
          file,
          revision,
          controller: new AbortController(),
          status: fits
            ? { state: "uploading" }
            : { state: "error", reason: codeText("home.attachment_limit", "") },
        };
      });
      update((previous) => [
        ...previous.filter(
          (each) => each !== retry && each.revision === revision
        ),
        ...added,
      ]);
      for (const row of added) {
        if (row.status.state === "uploading") {
          void upload(row);
        }
      }
    };
    return {
      files,
      attach,
      retry: (row: MailFile) => {
        attach([row.file], row);
      },
      remove: (row: MailFile) => {
        row.controller.abort();
        update((previous) => previous.filter((each) => each.key !== row.key));
        if (row.status.state === "done") {
          void discard(row.status.attachmentId);
        }
      },
    };
  };

  const patch = (
    { id }: MailItem,
    change: (work: MailWork) => Partial<MailWork>
  ) => {
    setWorks((was) => {
      const work = was[id] ?? untouched;
      return { ...was, [id]: { ...work, ...change(work) } };
    });
  };

  const [first] = mails;
  const total = mails.length;
  const settled = mails.flatMap(({ id }) => outcomes.get(id) ?? []);
  const left = open.length;
  // All of it left, but for what is still on its way.
  const finished = left === 0;
  const title = plural(total, {
    one: "# email for you",
    other: "# emails for you",
  });
  const progress = progressWords(total, settled);
  return {
    /** The mail the person is at. */
    current,
    /** The list's rows: from two up, all mail is one, where its most pressing stands. */
    rowsOf: (rows: readonly HomeRow[]): HomeRow[] =>
      rows.flatMap((row): HomeRow[] => {
        const { item, stage: leaving } = row;
        if (first === undefined || !grouped || !isMail(item)) {
          return [row];
        }
        if (item.id !== first.id) {
          return [];
        }
        return [
          {
            item: { ...item, title },
            stage: finished ? leaving : undefined,
            mails: {
              mark: finished ? markOf(settled) : undefined,
              under: finished
                ? progress
                : firstNames(
                    open.map(
                      ({ subject: { entry }, title: about }) =>
                        entry.from ?? about
                    )
                  ),
              left,
            },
          },
        ];
      }),
    /** The card of all mail; none without mail. */
    card:
      first === undefined
        ? undefined
        : {
            id: first.id,
            title: grouped ? title : first.title,
            mails,
            grouped,
            finished,
            mark: finished ? markOf(settled) : undefined,
            progress,
            isOpen,
            /** Whether every mail that waits is open. */
            all: open.every(({ id }) => isOpen(id)),
            waiting: left,
            landing,
            onAll: (next: boolean) => {
              fold(
                open.map(({ id }) => id),
                next
              );
            },
          },
    toggle: (id: string, next: boolean) => {
      if (next) {
        lead.goTo(id);
      } else {
        fold([id], false);
      }
    },
    /** Opens a mail the person is led to. */
    goTo: lead.goTo,
    leave: lead.leave,
    back: lead.back,
    /** A mail core refused opens again where it is, taking nothing else's place. */
    reveal: (id: string) => {
      fold([id], true);
    },
    /** What the card of `item` draws and does with its reply. */
    replyOf: (item: MailItem) => {
      const prepared = preparedOf(item);
      const work = works[item.id] ?? untouched;
      const ready = prepared?.recipients ?? null;
      const people = ready === null ? null : (work.people ?? ready);
      return {
        ...fileActions(item),
        prepared,
        preparing: preparingOf(item),
        canPrepare,
        work,
        includeSignature:
          item.subject.hasSignature === true
            ? (work.includeSignature ?? true)
            : undefined,
        /** Who it goes to now; null where it can't be answered from Home. */
        people,
        /** The same, once the person chose others than it was made ready for. */
        chosenPeople:
          people === null || ready === null || sameRecipients(people, ready)
            ? undefined
            : people,
        lines: linesOf(work, people),
        /** Who is new in the conversation since the person worked on the reply. */
        joined: joinedOf(work, ready),
        onPeople: (line: Line, next: string[]) => {
          focus(item.id);
          patch(item, (was) => {
            const before = was.people ?? ready;
            return before === null
              ? {}
              : {
                  people: { ...before, [line]: next },
                  // With the last one taken off, the line waits for another.
                  lines: copies.filter(
                    (each) => each === line || was.lines.includes(each)
                  ),
                  revision: prepared?.revision ?? null,
                  seen: ready ?? was.seen,
                };
          });
        },
        /**
         * Puts someone who is on one line on another; a Cc or Bcc left with
         * nobody on it goes. Nothing changes once they left that line.
         */
        onMove: (address: string, from: Line, line: Line) => {
          focus(item.id);
          patch(item, (was) => {
            const before = was.people ?? ready;
            return before?.[from].includes(address) === true
              ? {
                  people: movedTo(before, address, line),
                  lines: [],
                  revision: prepared?.revision ?? null,
                  seen: ready ?? was.seen,
                }
              : {};
          });
        },
        onLine: (line: Copy, shows: boolean) => {
          focus(item.id);
          patch(item, (was) => {
            const before = was.people ?? ready;
            return {
              lines: copies.filter((each) =>
                each === line ? shows : was.lines.includes(each)
              ),
              seen: ready ?? was.seen,
              // Closing a line nobody is on chooses nothing.
              ...(shows || before === null || before[line].length === 0
                ? {}
                : {
                    people: { ...before, [line]: [] },
                    revision: prepared?.revision ?? null,
                  }),
            };
          });
        },
        onTidy: () => {
          patch(item, () => ({ lines: [] }));
        },
        onTouch: () => {
          focus(item.id);
          if (work.seen === undefined && ready !== null) {
            patch(item, () => ({ seen: ready }));
          }
        },
        onWork: (change: Partial<MailWork>) => {
          touch(item.id);
          patch(item, (was) => {
            // Words are written to who is there to read them: a newer draft
            // adds nobody to them, as once the people themselves were changed.
            const fixed =
              was.people ?? (change.texts === undefined ? null : ready);
            return {
              seen: was.seen ?? ready ?? undefined,
              ...(fixed === null ? {} : { people: fixed }),
              ...change,
            };
          });
        },
        /** The person sent it as it stands. */
        onSend: () => {
          patch(item, (was) => ({
            seen: ready ?? was.seen,
            request: { busy: false },
          }));
        },
        /** Where what was asked of core stands: nothing the person did to the reply. */
        onRequest: (request: CardRequest) => {
          patch(item, () => ({ request }));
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
      };
    },
  };
};

/** What a mail card draws and does with its reply. */
export type MailReply = ReturnType<ReturnType<typeof useMailStack>["replyOf"]>;
