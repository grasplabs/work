import type { HomeBriefView } from "@grasp-os/shared/home-brief";

import type { CoreConnection } from "../core-connection.ts";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";

// The person's Home brief as the frame reads it beside every page, for the
// sidebar's Home row: its notices count with what waits
// (`countOpenHomeItems`), and Home's own read keeps it (`keepRead`), so
// the two counts never disagree. Reading it asks no model and no
// connection. Unread (core out of reach, or refused), it is none: the row
// counts what waits alone rather than show nothing.

/** The person's brief today; none when core couldn't say. */
const readBrief = async (
  core: CoreConnection
): Promise<HomeBriefView | undefined> => {
  try {
    return await core.withSession(async (session) => await session.home.read());
  } catch {
    return undefined;
  }
};

/** The frame's read of the person's Home brief. */
export const homeBriefFrame: FrameRead<HomeBriefView | undefined> = {
  name: "home-brief",
  read: readBrief,
};

/** The person's Home brief, as the frame keeps it; `undefined` until core says. */
export const useHomeBrief = (): HomeBriefView | undefined =>
  useFrameRead(homeBriefFrame).value;
