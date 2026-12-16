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

import { fileMediaType } from "../chat/chat-files.tsx";
import { changeFailureText } from "../core-dropped-error.ts";
import { codeText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import type { CardOutcome, CardRequest } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import type { HomeRow } from "./home-list.tsx";
import { fitsReply } from "./home-mail-files.tsx";
import type { MailFile } from "./home-mail-files.tsx";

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
  includeSignature?: boolean;
  /** Their own words for an answer, by its place. */
  texts: Readonly<Record<number, string>>;
  /** The draft their words were written on; null when there was none. */
  revision: string | null;
  /** A send with no certain outcome stays blocked even when a bundle becomes one card. */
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

// Once two drafts enter review, keep the same card down to the last draft.
const useBundle = (
  ready: MailItem[],
  shown: MailItem | undefined,
  works: Readonly<Record<string, MailWork>>,
  setExpanded: (id: string) => void
) => {
  const [entered, setEntered] = useState(false);
  const [single, setSingle] = useState<string>();
  const id = shown?.id;
  // An editor on a standalone card must keep its DOM node until Preview.
  const holding =
    single !== undefined &&
    single === id &&
    works[single]?.editing === true &&
    ready.some((item) => item.id === id);
  const bundle = ready.length >= (entered ? 1 : 2) && !holding;
  if (bundle !== entered) {
    setEntered(bundle);
  }
  const drafts = bundle ? ready : [];
  const grouped = shown !== undefined && drafts.includes(shown);
  const solo = grouped ? undefined : id;
  if (solo !== single) {
    setSingle(solo);
    if (grouped && single !== undefined && single === id) {
      setExpanded(id);
    }
  }
  return { drafts, grouped };
};

// Derive the successor from this read, never from a send's original list.
const useReview = (
  mails: MailItem[],
  open: MailItem[],
  ready: MailItem[],
  outcomes: ReadonlyMap<string, CardOutcome>,
  works: Readonly<Record<string, MailWork>>,
  chosen: string | undefined
) => {
  const [at, setAt] = useState(chosen);
  const [expanded, setExpanded] = useState(chosen);
  const [moved, setMoved] = useState(false);
  const leaving = at !== undefined && outcomes.has(at);
  const advance = leaving && expanded === at;
  const shown =
    open.find((item) => item.id === at) ??
    following(mails, advance && ready.length > 0 ? ready : open, at);
  const id = shown?.id;
  if (id !== at) {
    setAt(id);
    if (leaving) {
      setMoved(true);
    }
    if (advance) {
      setExpanded((was) => (was === at ? id : was));
    }
  }
  const { drafts, grouped } = useBundle(ready, shown, works, setExpanded);
  const show = (next: string) => {
    // A toast can restore the item that was current when it appeared.
    setAt(next);
    if (next !== at) {
      setMoved(true);
    }
  };
  return { shown, drafts, grouped, expanded, moved, show, setExpanded };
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
  const [works, setWorks] = useState<Readonly<Record<string, MailWork>>>({});
  const [made, setMade] = useState<Readonly<Record<string, HomePrepared>>>({});
  const [dropped, setDropped] = useState<readonly string[]>([]);
  const [asks, setAsks] = useState<Readonly<Record<string, Asked | undefined>>>(
    {}
  );
  const asking = useRef(new Set<string>());
  const rechecks = useRef(new Set<number>());
  const mounted = useRef(false);
  const preparedAheadFor = useRef<string | undefined>(undefined);
  const mails = cards.filter((item) => isMail(item));
  const open = mails.filter(({ id }) => !outcomes.has(id));
  const preparedOf = (item: MailItem): HomePrepared | null =>
    [item.subject.prepared, made[keyOf(item)]].find(
      (prepared) =>
        prepared !== null &&
        prepared !== undefined &&
        !dropped.includes(prepared.revision)
    ) ?? null;

  const reviewable = mails.filter((item) => readyReply(item, preparedOf(item)));
  const ready = reviewable.filter((item) => !outcomes.has(item.id));
  const { shown, drafts, grouped, expanded, moved, show, setExpanded } =
    useReview(mails, open, ready, outcomes, works, chosen);
  const [first] = drafts;
  const ids = new Set(drafts.map(({ id }) => id));
  const current = grouped ? first : shown;
  const stops = open.filter((item) => !ids.has(item.id) || item === first);
  const index = current === undefined ? -1 : stops.indexOf(current);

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
    // When the next stop joins the bundle, don't chain into the rest of the inbox.
    const key = keyOf(shown);
    const next =
      preparedAheadFor.current === key ? undefined : stops[index + 1];
    if (moved) {
      preparedAheadFor.current = key;
    }
    const ahead = (
      moved
        ? [shown, ...(next === undefined ? [] : [next])]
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

  const count = drafts.length;
  const title = plural(count, {
    one: "Review # draft",
    other: "Review # drafts",
  });
  // A rail or pager selection names the first draft, even when another
  // row is expanded. Keep the active cursor on that row.
  const showStop = (id: string) => {
    show(
      id === first?.id && expanded !== undefined && ids.has(expanded)
        ? expanded
        : id
    );
  };
  // Keep the whole mail area in the first mail's slot, including receipts.
  const slot = Math.max(0, cards.findIndex(isMail));
  const onPage: HomeItem[] = [
    ...cards.slice(0, slot),
    ...(current === undefined ? [] : [current]),
    ...mails.filter(({ id }) => outcomes.has(id)),
    ...cards.slice(slot).filter((item) => !isMail(item)),
  ];
  return {
    onPage,
    rowsOf: (rows: readonly HomeRow[]) =>
      rows.flatMap((row) => {
        const { item } = row;
        if (item === first) {
          return [{ ...row, item: { ...item, title } }];
        }
        if (ids.has(item.id)) {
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
    place: index + 1,
    total: stops.length,
    /** A row was picked: shows its mail, if it is one still open. */
    pick: (id: string) => {
      if (open.some((item) => item.id === id)) {
        showStop(id);
      }
    },
    /** Shows the one `by` places on; nothing past the ends. */
    step: (by: 1 | -1) => {
      const next = stops[index + by];
      if (next !== undefined) {
        showStop(next.id);
      }
    },
    /** What the card of `item` draws and does with its reply. */
    replyOf: (item: MailItem) => ({
      ...fileActions(item),
      prepared: preparedOf(item),
      preparing: preparingOf(item),
      canPrepare,
      work: works[item.id] ?? untouched,
      includeSignature:
        item.subject.hasSignature === true
          ? (works[item.id]?.includeSignature ?? true)
          : undefined,
      onWork: (patch: Partial<MailWork>) => {
        setWorks((was) => ({
          ...was,
          [item.id]: { ...(was[item.id] ?? untouched), ...patch },
        }));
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
