import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { useRouteContext } from "@tanstack/react-router";

import { useCoreRead } from "../apps/use-core-read.ts";
import { offeredSuites, personalSuite } from "../connections/personal-suite.ts";
import type { Session } from "../core/core.ts";
import { homeStartersOf } from "./home-starters.ts";
import type { HomeFacts } from "./home-starters.ts";

// Read only for a first chat. A refused read leaves its starter as if
// nothing were known. Reading the Brain's thinking is not audited, so
// nothing is audited for a look at the start page.

const mailFor = async (session: Session): Promise<HomeFacts["mail"]> => {
  const suite = await personalSuite(session);
  if (suite === "active") {
    return "active";
  }
  const suites = suite === "none" ? await offeredSuites(session) : [];
  return suites.length > 0 ? "offered" : "unavailable";
};

/** Only opening Opportunities should ask core to retry unfinished proposals. */
const readFacts = async (
  session: Session,
  { role, staff }: Identity
): Promise<HomeFacts> => {
  const builds = canBuild(role);
  const [brain, mail, apps] = await Promise.allSettled([
    session.brain.thinking(),
    staff ? undefined : mailFor(session),
    builds ? session.apps.overview() : undefined,
  ]);
  return {
    brainNotes:
      brain.status === "fulfilled" ? brain.value.statements.length : 0,
    admin: isAdmin(role),
    mail:
      mail.status === "fulfilled"
        ? (mail.value ?? "unavailable")
        : "unavailable",
    canBuild: builds,
    appCount: apps.status === "fulfilled" ? apps.value?.length : undefined,
  };
};

export const useFirstStarters = () => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const read = useCoreRead(
    `home-first-run/${identity.userId}/${identity.role}`,
    async (session) => await readFacts(session, identity)
  );
  return read?.state === "ready" ? homeStartersOf(read.data) : undefined;
};
