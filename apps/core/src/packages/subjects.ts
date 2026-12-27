import {
  dependencyErrors,
  dependencySubjectRefSchema,
  subjectOfRef,
} from "@grasp-os/shared/dependencies";
import type {
  DependencySubject,
  NamedDependencySubject,
} from "@grasp-os/shared/dependencies";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appFor, editableApp } from "../apps/apps.ts";
import type { Acting } from "../auth/identity.ts";
import { appMembers, apps, members, teamMembers } from "../db/core/schema.ts";

// Whose packages a request is (an App), and who builds it: who may ask
// for its packages, decide them, and is told when the clock finds
// something wrong with them.

/** The subject a caller names (`{ app }`), or `dependency.invalid`. */
export const subjectOfInput = (input: unknown): DependencySubject =>
  subjectOfRef(
    dependencyErrors.parse(
      "dependency.invalid",
      dependencySubjectRefSchema,
      input
    )
  );

/**
 * `subject`, for one of its builders, with its name: `app.not_found` for
 * anyone with no role in it, and `role.forbidden` for one who only uses
 * it. For a `change`, asking for its packages, an archived App refuses
 * (`app.archived`).
 */
export const subjectForBuilder = async (
  env: Env,
  by: Acting,
  subject: DependencySubject,
  { change = false }: { change?: boolean } = {}
): Promise<NamedDependencySubject> => {
  const { id, name } = change
    ? await editableApp(env, by, subject.id)
    : await appFor(env, by, subject.id, "builder");
  return { type: "app", id, name };
};

/**
 * The members who build `subject` now, whom the clock tells what it found
 * of its packages: its owner and whom it is shared with as a builder, as
 * a person or through a team, whose role in the organization builds.
 */
export const buildersOf = async (
  env: Env,
  subject: DependencySubject
): Promise<string[]> => {
  const shared = sql`SELECT ${apps.ownerId} AS person FROM ${apps} WHERE ${apps.id} = ${subject.id} AND ${apps.removedAt} IS NULL
      UNION SELECT ${appMembers.memberId} FROM ${appMembers} WHERE ${appMembers.appId} = ${subject.id} AND ${appMembers.role} = 'builder' AND ${appMembers.memberType} = 'person'
      UNION SELECT ${teamMembers.userId} FROM ${appMembers} INNER JOIN ${teamMembers} ON ${teamMembers.teamId} = ${appMembers.memberId} WHERE ${appMembers.appId} = ${subject.id} AND ${appMembers.role} = 'builder' AND ${appMembers.memberType} = 'team'`;
  const builders = sql.raw("builders");
  const rows = await drizzle(env.DB).all<{ person: string }>(
    sql`WITH ${builders} AS (${shared})
      SELECT person FROM ${builders} WHERE EXISTS (SELECT 1 FROM ${members} WHERE ${members.userId} = ${builders}.person AND ${members.role} IN ('builder', 'admin'))`
  );
  return rows.map(({ person }) => person);
};

/** The name of `subject` now. */
export const subjectName = async (
  env: Env,
  subject: DependencySubject
): Promise<string> => {
  const row = await drizzle(env.DB)
    .select({ name: apps.name })
    .from(apps)
    .where(eq(apps.id, subject.id))
    .get();
  return row?.name ?? "";
};
