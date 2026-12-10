import { defaultLook } from "@grasp-os/shared/backdrop";
import type { BackdropLook } from "@grasp-os/shared/backdrop";
import { useEffect } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { keepRead, readUnlessFresh, useKept } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";

// What stands behind Chat's start: the person's look (a backdrop and, for
// a dither, its pattern and colour), kept on their account
// (`session.backdrop`), so it follows them to every browser. Read once a
// connection, with what else the frame shows before its first paint
// (frame/frame-entered.ts), so it never pops in after; kept with those
// reads (frame/frame-read.ts), where a choice in Settings › Appearance
// (settings/backdrop-settings.tsx) shows at once, before core took it.

const lookKept: FrameRead<Loaded<BackdropLook>> = {
  name: "backdrop",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.backdrop()),
};

/** Reads the person's look unless it is known on this connection. */
export const backdropRead = async (core: CoreConnection): Promise<void> => {
  await readUnlessFresh(core, lookKept, Number.POSITIVE_INFINITY);
};

/**
 * Shows `look` as the person's wherever it is drawn, at once: for a
 * choice made on this page, as it is sent to core, and to put the one
 * before back when core didn't take it.
 */
export const showLook = (core: CoreConnection, look: BackdropLook): void => {
  keepRead(core, lookKept, { state: "ready", data: look });
};

/** The person's look, as their account holds it; the first until it is read. */
export const useLook = (): BackdropLook => {
  const core = useCore();
  const kept = useKept(core, lookKept);
  useEffect(() => {
    void backdropRead(core);
  }, [core]);
  return kept?.state === "ready" ? kept.data : defaultLook;
};
