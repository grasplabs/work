import { useRouter } from "@tanstack/react-router";

import { connectionStore } from "../../core/connection-store.ts";
import type { CoreConnection } from "../../core/core-connection.ts";
import { useCore } from "../../core/use-core.ts";
import { frameChanged } from "../../frame/frame-read.ts";
import { giveToCore } from "../give-core.ts";
import type { MailWork } from "./mail-stack.ts";
import type { Refusal, SentReply } from "./send-grace.ts";

// What Home keeps of its mail while it isn't on the page itself: what the
// person did to each reply, and the replies on their way to core. Home goes
// for more reasons than the person leaving it (a read that fails takes its
// place), and neither what they wrote nor what became of a reply may go
// with it. Kept for the tab's connection, so for the person signed in on
// it, until the tab closes; nothing is stored.

/** What the person did to their replies, by item. */
export type Works = Readonly<Record<string, MailWork>>;

/** What hears, while Home is on the page, what became of a reply. */
export interface Hears {
  onSent: (reply: SentReply) => void;
  onRefused: (reply: SentReply, refusal: Refusal) => void;
}

const works = connectionStore<Works>({});

/** What the person did to their replies, and how to change it, on the page or after it. */
export const useWorks = (): [
  Works,
  (change: (was: Works) => Works) => void,
] => {
  const core = useCore();
  return [
    works.usePart((now) => now),
    (change) => {
      works.change(core, change);
    },
  ];
};

/** What the person did to their replies, as it is now. */
export const worksOf = (core: CoreConnection): Works => works.of(core);

interface Answers {
  /** The replies core was given and hasn't answered yet, by item. */
  underWay: Map<string, SentReply>;
  owner?: number | undefined;
  hears?: Hears | undefined;
}

const answers = new WeakMap<CoreConnection, Answers>();

const answersOn = (core: CoreConnection): Answers => {
  const one = answers.get(core) ?? { underWay: new Map() };
  answers.set(core, one);
  return one;
};

/** Has `hears` told what becomes of each reply, until it is called off. */
export const hearReplies = (
  core: CoreConnection,
  owner: number,
  hears: Hears
): (() => void) => {
  const one = answersOn(core);
  one.owner = owner;
  one.hears = hears;
  return () => {
    if (one.hears === hears) {
      one.owner = undefined;
      one.hears = undefined;
    }
  };
};

/** The replies core hasn't answered yet: Home, opened again, still shows them on their way. */
export const repliesUnderWay = (core: CoreConnection): SentReply[] => [
  ...answersOn(core).underWay.values(),
];

/**
 * Gives a reply to core, once, and tells Home what became of it. Refused,
 * it is kept as it was written with why, for Home to show whenever it is
 * opened; `missed` hears that where Home isn't there to.
 */
export const useGiveReply = (
  missed: (reply: SentReply, refusal: Refusal) => void
) => {
  const router = useRouter();
  const core = useCore();
  return async (
    reply: SentReply,
    { leavingOwner }: { leavingOwner?: number } = {}
  ): Promise<void> => {
    const one = answersOn(core);
    // A send flushed as Home leaves must never notify that departing mount
    // (even if it re-renders before unmount), while still reaching a fresh
    // Home mount if the person returns before core answers.
    const { id } = reply.item;
    one.underWay.set(id, reply);
    const given = await giveToCore(
      core,
      async (session) => await session.home.sendReply(reply.input)
    );
    one.underWay.delete(id);
    const active =
      leavingOwner !== undefined && one.owner === leavingOwner
        ? undefined
        : one.hears;
    if (given.went) {
      works.change(core, (was) =>
        Object.fromEntries(Object.entries(was).filter(([item]) => item !== id))
      );
      if (active !== undefined) {
        active.onSent(reply);
      } else if (
        leavingOwner === undefined &&
        router.state.location.pathname === "/inbox"
      ) {
        // Home is on its way back: what it read may still list the mail.
        await router.invalidate();
      } else {
        frameChanged();
      }
      return;
    }
    const { reason, code } = given;
    works.change(core, (was) => {
      const work = was[id];
      return work === undefined
        ? was
        : {
            ...was,
            [id]: {
              ...work,
              request: {
                busy: false,
                problem: reason,
                refused: code,
                revision: reply.input.revision,
              },
              ...(code === "home.send_unknown"
                ? { uncertain: reply.input.revision }
                : {}),
            },
          };
    });
    if (active === undefined) {
      missed(reply, { reason, code });
    } else {
      active.onRefused(reply, { reason, code });
    }
  };
};
