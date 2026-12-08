import type { Organization } from "@grasp-os/shared/organization";
import { useSyncExternalStore } from "react";

import { readWithin } from "../core-connection.ts";
import type { CoreConnection } from "../core-connection.ts";

// The organization's name, under the person's at the sidebar's foot
// (frame/person-menu.tsx). Read from core before the frame first shows
// (frame/frame-entered.ts), so it is there from its first paint, and
// changed at once when an admin renames the organization on this page
// (`organizationRenamed`), so the sidebar never shows a name the page
// itself just replaced. "Grasp" when the organization has none or core
// couldn't say.

/** A name as the sidebar shows it: none for a blank one. */
const shownAs = (name: string): string | undefined =>
  name.trim() === "" ? undefined : name;

/** The last rename this page saved, if it saved one. */
let renamed: { name: string | undefined } | undefined;

const listeners = new Set<() => void>();

/**
 * Tells the sidebar the organization's name changed on this page: the
 * Workspace settings call it once core saved a new name.
 */
export const organizationRenamed = (name: string): void => {
  renamed = { name: shownAs(name) };
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * The organization's name as core says it; none when it has none or core
 * couldn't say.
 */
export const organizationNameOf = async (
  core: Pick<CoreConnection, "withSession">
): Promise<string | undefined> => {
  let organization: Organization;
  try {
    organization = await readWithin(
      core,
      async (session) => await session.organization.get()
    );
  } catch {
    return undefined;
  }
  return shownAs(organization.name);
};

/**
 * The organization's name as words: as renamed on this page, or else as
 * `read` before the frame showed ({@link organizationNameOf}); "Grasp"
 * when it has none.
 */
export const useOrganizationName = (read: string | undefined): string => {
  const now = useSyncExternalStore(subscribe, () => renamed);
  return (now === undefined ? read : now.name) ?? "Grasp";
};
