import type { Input, TeammatesApi } from "@grasp-os/shared/teammates";
import { useSyncExternalStore } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { codeOf, failureText } from "../error-words.ts";
import { tellEach } from "../listeners.ts";
import { useCore } from "../use-core.ts";
import { readFiles } from "./files.ts";
import { keep, ofTeammate } from "./kept.ts";
import { tellDesks } from "./sync.ts";

// The requests on their way to a teammate. They belong to the tab, not to
// the page that sent them, so a request stays in sight, and goes on, while
// the person is anywhere else in Grasp: first as it was sent, then as the
// draft core made of it. One that couldn't be sent keeps its words, its
// files and its key, so sending it again never asks twice.

/** A request as the person gave it; its files are read as it goes. */
export type Asked = Omit<Input<"assign">, "files"> & {
  files: readonly File[];
};

export interface Sending {
  request: Asked;
  at: string;
  status: "failed" | "sent" | "under way";
  /** What core made of it, once it has it: the request's ID, and for whoever checks it the draft's. */
  made?: Awaited<ReturnType<TeammatesApi["assign"]>>;
  failure?: { why: string; code: string | undefined };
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
const unsent = ({ teammateId, key }: Asked): string =>
  ofTeammate(teammateId, `unsent ${key}`);

/** Puts `next` in its own place in the list, or at its end; nothing once it was let go of. */
const set = (core: CoreConnection, next: Sending): void => {
  change(core, (all) =>
    all.map((each) => (each.request.key === next.request.key ? next : each))
  );
};

/** Asks for `request`'s draft; it stays in the list until it is let go of. */
export const send = async (
  core: CoreConnection,
  request: Asked
): Promise<void> => {
  const sending: Sending = {
    request,
    at: new Date().toISOString(),
    status: "under way",
  };
  keep(core, unsent(request), true);
  change(core, (all) => [
    ...all.filter((each) => each.request.key !== request.key),
    sending,
  ]);
  try {
    const files = await readFiles(request.files);
    const made = await core.withSession(
      async (session) => await session.teammates.assign({ ...request, files }),
      undefined,
      { repeatable: true }
    );
    keep(core, unsent(request));
    set(core, { ...sending, status: "sent", made });
    void tellDesks();
  } catch (error) {
    set(core, {
      ...sending,
      status: "failed",
      failure: { why: failureText(error), code: codeOf(error) },
    });
  }
};

/** Takes `request` out of the list: core has it, or the person took it back. */
export const letGo = (core: CoreConnection, request: Asked): void => {
  keep(core, unsent(request));
  change(core, (all) => all.filter((each) => each.request.key !== request.key));
};

/** Lets go of every request to a teammate that is deleted; given `to`, of those for that address. */
export const letGoOf = (
  core: CoreConnection,
  teammateId: string,
  to?: string
): void => {
  for (const { request } of keptOn(core).all) {
    if (
      request.teammateId === teammateId &&
      (to === undefined || request.to === to)
    ) {
      letGo(core, request);
    }
  }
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
