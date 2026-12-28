import { defaultBackdrop } from "@grasp-os/shared/backdrop";
import type { BackdropKind } from "@grasp-os/shared/backdrop";
import { useEffect } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { keepRead, readUnlessFresh, useKept } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";

// What stands behind Chat's start, the person's own, kept on their account
// (`session.backdrop`), so it follows them to every browser. Read once a
// connection, with what else the frame shows before its first paint
// (frame/frame-entered.ts), so it never pops in after; kept with those
// reads (frame/frame-read.ts), where a choice in Settings › Appearance
// (settings/backdrop-settings.tsx) shows at once, before core took it.

const backdropKept: FrameRead<Loaded<BackdropKind>> = {
  name: "backdrop",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.backdrop()),
};

/** Reads the person's backdrop unless it is known on this connection. */
export const backdropRead = async (core: CoreConnection): Promise<void> => {
  await readUnlessFresh(core, backdropKept, Number.POSITIVE_INFINITY);
};

/**
 * Shows `backdrop` as the person's wherever it is drawn, at once: for a
 * choice made on this page, as it is sent to core, and to put the one
 * before back when core didn't take it.
 */
export const showBackdrop = (
  core: CoreConnection,
  backdrop: BackdropKind
): void => {
  keepRead(core, backdropKept, { state: "ready", data: backdrop });
};

/** The person's backdrop, as their account holds it; the first until it is read. */
export const useOwnBackdrop = (): BackdropKind => {
  const core = useCore();
  const kept = useKept(core, backdropKept);
  useEffect(() => {
    void backdropRead(core);
  }, [core]);
  return kept?.state === "ready" ? kept.data : defaultBackdrop;
};
