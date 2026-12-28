import type { Organization } from "@grasp-os/shared/organization";
import { useEffect } from "react";

import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { keepRead, readUnlessFresh, useKept } from "./frame-read.ts";
import type { FrameRead } from "./frame-read.ts";

// The organization's name, under the person's at the sidebar's foot
// (frame/person-menu.tsx), kept with what else the frame shows
// (frame/frame-read.ts): read before the frame first shows
// (frame/frame-entered.ts), read again only while it didn't load, and
// kept as renamed when an admin renames the organization on this page
// (`organizationRenamed`), so the sidebar never shows a name the page
// itself just replaced. "Grasp" when it has none or core couldn't say.

const organizationKept: FrameRead<Loaded<Organization>> = {
  name: "organization",
  read: async (core) =>
    await loadFromCore(
      core,
      async (session) => await session.organization.get()
    ),
};

/** Reads the organization unless its name is known. */
export const organizationRead = async (core: CoreConnection): Promise<void> => {
  await readUnlessFresh(core, organizationKept, Number.POSITIVE_INFINITY);
};

/**
 * Tells the sidebar the organization changed on this page: the Workspace
 * settings call it once core saved a new name.
 */
export const organizationRenamed = (
  core: CoreConnection,
  organization: Organization
): void => {
  keepRead(core, organizationKept, { state: "ready", data: organization });
};

/** The organization's name as words: "Grasp" when it has none, or none was read. */
export const useOrganizationName = (core: CoreConnection): string => {
  const organization = useKept(core, organizationKept);
  useEffect(() => {
    void organizationRead(core);
  }, [core]);
  const name = organization?.state === "ready" ? organization.data.name : "";
  return name.trim() === "" ? "Grasp" : name;
};
