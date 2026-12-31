import { roleSchema } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import type { Session } from "../core/core.ts";
import { roleLabel } from "../labels.ts";
import { usePeopleApart } from "../people/people-apart.ts";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";

// The names behind the keys a workflow's values name people by
// (`person:<id>`, `team:<id>`, `role:<role>`): those its builders may name
// (`workflowResources.members.candidates`), for any builder, never looked
// up one by one. Only the words change: the value stays the key. What a live
// run starts with may name those core gives whoever may start one
// (`workflowResources.startPeople`).

const keyPattern = /^(?<type>person|team|role):(?<id>[!-~]+)$/u;

/** Whether `text` may be a key of a person, a team or a role. */
export const isSubjectKey = (text: string): boolean => keyPattern.test(text);

/** Whether `value`, a JSON value, holds such a key anywhere. */
export const holdsSubjectKey = (value: unknown): boolean =>
  typeof value === "string"
    ? isSubjectKey(value)
    : typeof value === "object" &&
      value !== null &&
      Object.values(value).some(holdsSubjectKey);

/** Whom a workflow may name, as read. */
export interface WorkflowPeople {
  /** None while they are read, or can't be. */
  people: PeopleAndTeams | null;
  reading: boolean;
  /** Whether they couldn't be read; `again` reads them once more. */
  unread: boolean;
  again: () => void;
  /** Set once `again` brought them: Try again went, so focus needs a place (`useFocusLanding`). */
  regained: "regained" | undefined;
}

/** Whom `read` says a workflow may name, read once `wanted`: nobody is asked for before. */
const usePeopleRead = (
  workflow: string,
  wanted: boolean,
  read: (session: Session) => Promise<PeopleAndTeams | null>
): WorkflowPeople => {
  const [retried, setRetried] = useState(false);
  const { loaded, again } = useHeldCoreRead(
    `${workflow}:${String(wanted)}`,
    async (session) => (wanted ? await read(session) : null)
  );
  return {
    people: loaded?.state === "ready" ? loaded.data : null,
    reading: loaded === undefined,
    unread: loaded !== undefined && loaded.state !== "ready",
    again: () => {
      setRetried(true);
      again();
    },
    regained: retried && loaded?.state === "ready" ? "regained" : undefined,
  };
};

/** Whom the builders of `workflow` may name in its draft, read once `wanted`. */
export const useWorkflowPeople = (
  workflow: string,
  wanted: boolean
): WorkflowPeople =>
  usePeopleRead(
    workflow,
    wanted,
    async (session) =>
      await session.workflowResources.members.candidates(workflow)
  );

/** Whom what runs of `workflow` start with may name, by its live version for whoever may start one or by its draft for its builders, read once `wanted`; core records the read. */
export const useStartPeople = (
  workflow: string,
  wanted: boolean,
  of: "live" | "draft" = "live"
): WorkflowPeople =>
  usePeopleRead(
    `${workflow}:${of}`,
    wanted,
    async (session) => await session.workflowResources.startPeople(workflow, of)
  );

/** The name of whom a key names, as a person reads it; none for anyone not in `people`. */
export const useSubjectNames = (
  people: PeopleAndTeams | null
): ((key: string) => string | undefined) => {
  const { t } = useLingui();
  const apart = usePeopleApart(people?.people ?? []);
  return (key) => {
    const { type, id } = keyPattern.exec(key)?.groups ?? {};
    if (type === "role") {
      const known = roleSchema.safeParse(id);
      const role = known.success ? roleLabel(known.data) : undefined;
      return role === undefined ? undefined : t`Everyone with the ${role} role`;
    }
    if (type === "team") {
      return people?.teams.find((team) => team.id === id)?.name;
    }
    const person = people?.people.find((each) => each.id === id);
    return person === undefined ? undefined : apart.named(person);
  };
};

/** What stands for whom a key names while their name isn't known here. */
export const useUnnamed = (): ((key: string) => string) => {
  const { t } = useLingui();
  return (key) =>
    key.startsWith("team:")
      ? t`A team whose name isn't shown here`
      : t`Someone whose name isn't shown here`;
};
