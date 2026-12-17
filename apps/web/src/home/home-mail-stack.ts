import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import type {
  HomePrepared,
  PreparedCard,
  PreparedCards,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import type { BriefItem } from "@grasp-os/shared/waiting";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { fileMediaType } from "../chat/chat-files.tsx";
import { changeFailureText } from "../core-dropped-error.ts";
import { codeText } from "../error-words.ts";
import { useCore } from "../use-core.ts";
import type { CardOutcome } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { fitsReply } from "./home-mail-files.tsx";
import type { MailFile } from "./home-mail-files.tsx";

// Keep edits and uploads by item across reads. Prepare missing replies in
// batches within core's daily allowance.

/** A mail that needs the person, as one of Home's items. */
export interface MailItem extends HomeItem {
  subject: BriefItem & { entry: ReplyBriefEntry };
}

/** Whether `item` is a mail. */
export const isMail = (item: HomeItem): item is MailItem =>
  item.subject.kind === "brief" && item.subject.entry.kind === "reply";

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
  /** A send with no certain outcome stays blocked. */
  uncertain?: string;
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

export const useMailStack = ({
  cards,
  outcomes,
  admin,
  canPrepare,
}: {
  /** Home's cards in their order, those that left this visit too. */
  cards: readonly HomeItem[];
  outcomes: ReadonlyMap<string, CardOutcome>;
  admin: boolean;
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
  const [paused, setPaused] = useState(false);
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

  /** Where preparing `item` stands; what was never asked for, or is asked again, is on its way. */
  const preparingOf = (item: MailItem): Preparing => {
    const asked = asks[keyOf(item)];
    if (paused && (asked === undefined || asked.state === "again")) {
      return { state: "paused" };
    }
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
    if (ahead && items.some(({ id }) => answered[id]?.status === "paused")) {
      setPaused(true);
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
    // Finish each batch before core checks today's allowance for the next.
    if (!canPrepare || paused || asking.current.size > 0) {
      return;
    }
    const missing = open.filter((item) => preparedOf(item) === null);
    const retry = missing.find((item) => asks[keyOf(item)]?.state === "again");
    const ahead = missing.filter((item) => asks[keyOf(item)] === undefined);
    if (retry !== undefined) {
      void ask([retry], true);
    } else if (ahead.length > 0) {
      void ask(ahead.slice(0, homeBriefLimits.maxPrepared), true);
    }
  });

  /** Prepares `item` now, because the person asked. */
  const askFor = (item: MailItem) => {
    setAsks((was) => ({ ...was, [keyOf(item)]: { state: "busy" } }));
    void ask([item], false);
  };

  // Async completions patch only their own row. Never overwrite another upload,
  // an edit made meanwhile, or the work of another card.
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

  return {
    /** What the card of `item` draws and does with its reply. */
    replyOf: (item: MailItem) => ({
      ...fileActions(item),
      admin,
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
