import type { Input } from "@grasp-os/shared/teammates";
import { useSyncExternalStore } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { failureText } from "../error-words.ts";
import { tellEach } from "../listeners.ts";
import { useCore } from "../use-core.ts";
import { keep } from "./kept.ts";
import { tellDesks } from "./sync.ts";

// The requests on their way to a teammate. They belong to the tab, not to
// the page that sent them, so a request stays in sight, and goes on, while
// the person is anywhere else in Grasp: first as it was sent, then as the
// draft core made of it. One that couldn't be sent keeps its words, its
// files and its key, so sending it again never asks twice.

export interface Sending {
  /** Core takes one request once by this key. */
  key: string;
  request: Input<"assign">;
  at: string;
  status: "failed" | "sent" | "under way";
  /** What core made of it, once it has it: the request's ID, and for whoever checks it the draft's. */
  made?: { id: string; draftId: string | null };
  failure?: string;
}

interface Kept {
  all: readonly Sending[];
  listeners: Set<() => void>;
}

const byCore = new WeakMap<CoreConnection, Kept>();
const none: readonly Sending[] = [];

const keptOn = (core: CoreConnection): Kept => {
  let one = byCore.get(core);
  if (one === undefined) {
    one = { all: none, listeners: new Set() };
    byCore.set(core, one);
  }
  return one;
};

const change = (
  core: CoreConnection,
  to: (all: readonly Sending[]) => readonly Sending[]
) => {
  const one = keptOn(core);
  one.all = to(one.all);
  tellEach(one.listeners);
};

/** The name a request is kept under until core has it, so leaving the page asks first. */
const unsent = (key: string): string => `unsent ${key}`;

/** Asks for `sending`'s draft; it stays in the list until it is let go of. */
export const send = async (
  core: CoreConnection,
  sending: Sending
): Promise<void> => {
  const set = (next: Sending) => {
    change(core, (all) => [
      ...all.filter(({ key }) => key !== sending.key),
      next,
    ]);
  };
  keep(core, unsent(sending.key), true);
  set({ ...sending, status: "under way" });
  try {
    const made = await core.withSession(
      async (session) => await session.teammates.assign(sending.request),
      undefined,
      { repeatable: true }
    );
    keep(core, unsent(sending.key));
    set({ ...sending, status: "sent", made });
    tellDesks();
  } catch (error) {
    set({ ...sending, status: "failed", failure: failureText(error) });
  }
};

/** Takes `key`'s request out of the list: core has it, or the person took it back. */
export const letGo = (core: CoreConnection, key: string): void => {
  keep(core, unsent(key));
  change(core, (all) => all.filter((each) => each.key !== key));
};

/** The requests on their way to `teammateId`, the oldest first. */
export const useSending = (teammateId: string): readonly Sending[] => {
  const one = keptOn(useCore());
  const all = useSyncExternalStore(
    (listener) => {
      one.listeners.add(listener);
      return () => {
        one.listeners.delete(listener);
      };
    },
    () => one.all
  );
  return all.filter(({ request }) => request.teammateId === teammateId);
};
