import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import type { CoreConnection } from "../core-connection.ts";
import { createCoreTeammatesPort, NoTeammatesError } from "./live-port.ts";
import type { AskCore, CoreTeammates } from "./live-port.ts";
import type { Mode } from "./place.ts";
import { createPreviewPort } from "./preview-port.ts";
import { teammateIcon } from "./teammate-icon.ts";
import type { Person, TeammatesPort } from "./teammates.ts";

// Who answers `/agents-look`: core, where it has teammates, else the
// preview, whose teammates are made up and say so. Each is kept while the
// tab is, so what the person did is there when they come back.

export interface Opened {
  port: TeammatesPort;
  iconOf: typeof teammateIcon;
}

type Core = Pick<CoreConnection, "withSession">;

const live = new WeakMap<Core, TeammatesPort>();
let preview: TeammatesPort | undefined;

const openPreview = (): TeammatesPort => {
  preview ??= createPreviewPort();
  return preview;
};

/** The cores that were seen to have teammates, so each is asked that once. */
const mounted = new WeakSet<Core>();

const isTeammates = (stub: unknown): stub is CoreTeammates =>
  typeof stub === "function" || (typeof stub === "object" && stub !== null);

const askOn =
  (core: Core): AskCore =>
  async (ask) =>
    await core.withSession(async (session) => {
      // Core's contract has no teammates on this branch. A session gives a
      // stub for any name, and a call on one that isn't there fails as any
      // fault of core's does, so core is first asked what it has there.
      if (!mounted.has(core)) {
        const there: unknown = await Reflect.get(session, "teammates");
        if (!isTeammates(there)) {
          throw new NoTeammatesError();
        }
        mounted.add(core);
      }
      const teammates: unknown = Reflect.get(session, "teammates");
      if (!isTeammates(teammates)) {
        throw new NoTeammatesError();
      }
      return await ask(teammates);
    });

/** Who else works here, which core tells an admin alone; nobody when it can't. */
const peopleOf = async (core: Core, identity: Identity): Promise<Person[]> => {
  if (!isAdmin(identity.role)) {
    return [];
  }
  try {
    const members = await core.withSession(
      async (session) => await session.members.list()
    );
    return members.map(({ userId, name, role }) => ({
      id: userId,
      name,
      role: isAdmin(role) ? "Admin" : "Member",
    }));
  } catch {
    return [];
  }
};

const companyOf = async (core: Core): Promise<string> => {
  try {
    const { name } = await core.withSession(
      async (session) => await session.organization.get()
    );
    return name.trim() === "" ? "your company" : name;
  } catch {
    return "your company";
  }
};

const openLive = async (
  core: Core,
  identity: Identity
): Promise<TeammatesPort> => {
  const open = live.get(core);
  if (open !== undefined) {
    return open;
  }
  const [people, company] = await Promise.all([
    peopleOf(core, identity),
    companyOf(core),
  ]);
  const port = createCoreTeammatesPort({
    ask: askOn(core),
    you: {
      id: identity.userId,
      name: identity.name,
      role: isAdmin(identity.role) ? "Admin" : "Member",
    },
    company,
    people,
    assignOthers: isAdmin(identity.role),
    simulate: import.meta.env.DEV,
  });
  live.set(core, port);
  // The page shows what came of it, a failure with its way to try again.
  void Promise.allSettled([port.list()]);
  return port;
};

const hasTeammates = async (core: Core): Promise<boolean> => {
  try {
    await askOn(core)(async (teammates) => await teammates.list());
    return true;
  } catch (error) {
    // Any other failure is core's own, which the page shows as such.
    return !(error instanceof NoTeammatesError);
  }
};

export const openTeammates = async (
  core: Core,
  identity: Identity,
  mode?: Mode
): Promise<Opened> => {
  const isLive =
    mode === undefined
      ? live.has(core) || (await hasTeammates(core))
      : mode === "live";
  return {
    port: isLive ? await openLive(core, identity) : openPreview(),
    iconOf: teammateIcon,
  };
};
