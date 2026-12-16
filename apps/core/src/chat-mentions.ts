import type {
  ChatMention,
  MentionableConnector,
  MentionablePerson,
} from "@grasp-os/shared/chat";
import type { ChatId } from "@grasp-os/shared/ids";
import { memberErrors } from "@grasp-os/shared/members";
import { isAdmin, roleSchema } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { listAgents, listOwnAgents } from "./agent-builder.ts";
import type { QuestionMention } from "./agent.ts";
import { appFor } from "./apps.ts";
import { currentMembership, mayAct, organizationId } from "./auth/auth.ts";
import { teamsOf } from "./auth/identity.ts";
import { catalogListing, entryKey, personOf } from "./connections.ts";
import { members, users } from "./db/core/schema.ts";
import { chatSkills } from "./skills-rpc.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";

// What a question mentions (`ChatQuestion.mentions`): what the person
// picked with `/` or `@` as they wrote it, by ID, found here by name for the
// note its agent reads beside it (`aboutNotes`, agent.ts). What could go
// wrong, and what stops it:
//
// - A page names something the person may not see, to learn its name
//   from the agent's answer or to point the agent at it: each is found as
//   the person reaches it anywhere else, an App or workflow they have a
//   role in, a current member, and the question is refused as those reads
//   refuse it (`app.not_found`, `workflow.resource_unavailable`,
//   `member.not_found`), with no turn taken.
// - Forged or stale skill, connector and agent IDs must never reveal
//   names or grant access. Match only against the current lists for this
//   person and chat. An unavailable pick contributes no note or token.
// - A page names a thing by one name and means another: the page sends
//   IDs alone; every name in the note is core's.
// - A mention says more of a member than the person sees: their name and
//   ID, which whoever shares or starts a workflow picks people by
//   (workflow-share-candidates.ts); their role and teams only for the
//   organization's admins, whose member list shows those.

/** A current member of the organization, by name, or `member.not_found`. */
const mentionedMember = async (
  env: Env,
  by: Identity,
  userId: string
): Promise<QuestionMention> => {
  const member = await drizzle(env.DB)
    .select({ name: users.name, role: members.role })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(currentMembership(userId))
    .get();
  // A role that isn't ours gives no access, so it isn't a member's.
  const role = roleSchema.safeParse(member?.role);
  if (member === undefined || !role.success) {
    throw memberErrors.create("member.not_found");
  }
  const mention = { kind: "person" as const, id: userId, name: member.name };
  if (!isAdmin(by.role)) {
    return mention;
  }
  const teams = await teamsOf(env, userId);
  return { ...mention, role: role.data, teams: teams.map(({ name }) => name) };
};

/** The catalog and connected providers outside it, never accounts or tools.
 * Only offer a suite product when the visible connector actually lists it. */
export const mentionableConnectors = async (
  env: Env,
  by: Identity
): Promise<MentionableConnector[]> => {
  const [catalog, { listedTo }, connected] = await Promise.all([
    env.CONNECT.catalog(),
    catalogListing(env, by.role),
    personOf(env, by).then(
      async (person) => await env.CONNECT.listConnections(person)
    ),
  ]);
  const entries = new Map<string, MentionableConnector>();
  for (const entry of catalog.entries) {
    if (!listedTo(entry.source, entry.id)) {
      continue;
    }
    const id = entryKey(entry.source, entry.id);
    entries.set(id, {
      id,
      provider: entry.id,
      name: entry.name,
      hasLogo: entry.logo !== null,
    });
    if (entry.suite === true) {
      for (const name of entry.products ?? []) {
        const provider = name.toLowerCase().replaceAll(" ", "-");
        const product = `${id}:${provider}`;
        entries.set(product, { id: product, name, provider, hasLogo: false });
      }
    }
  }
  for (const { source, provider, name, status } of connected) {
    const id = entryKey(source, provider);
    if (
      !entries.has(id) &&
      status !== "disconnected" &&
      listedTo(source, provider)
    ) {
      entries.set(id, { id, provider, name, hasLogo: false });
    }
  }
  return [...entries.values()];
};

/** Resolve a list once per question, only when that kind is mentioned. */
const listedMentions = async (
  env: Env,
  by: Identity,
  chatId: ChatId,
  picked: ReadonlySet<string>
) => {
  const [skills, mine, company, connectors] = await Promise.all([
    picked.has("skill") ? chatSkills(env, by.userId, chatId) : [],
    picked.has("agent") ? listOwnAgents(env, by.userId) : [],
    picked.has("agent") && isAdmin(by.role) ? listAgents(env) : [],
    picked.has("connector") ? mentionableConnectors(env, by) : [],
  ]);
  return { skills, agents: [...mine, ...company], connectors };
};

const mentionOf = async (
  env: Env,
  by: Identity,
  { kind, id }: ChatMention,
  lists: Awaited<ReturnType<typeof listedMentions>>
): Promise<QuestionMention | undefined> => {
  if (kind === "skill") {
    const found = lists.skills.find((each) => each.id === id);
    if (found === undefined) {
      return undefined;
    }
    const { name, scope, version, team, provider } = found;
    return {
      kind,
      id,
      name,
      scope,
      version,
      ...(team === undefined ? {} : { team }),
      ...(provider === undefined ? {} : { provider }),
    };
  }
  if (kind === "connector") {
    const found = lists.connectors.find((each) => each.id === id);
    return found === undefined ? undefined : { kind, ...found };
  }
  if (kind === "agent") {
    const found = lists.agents.find((each) => each.id === id);
    return found === undefined ? undefined : { kind, id, name: found.name };
  }
  if (kind === "app") {
    const app = await appFor(env, by, id, "user");
    return { kind, id: app.id, name: app.name };
  }
  if (kind === "workflow") {
    const workflow = await requireWorkflowRole(env, by, id, "user");
    return { kind, id: workflow.id, name: workflow.name };
  }
  return await mentionedMember(env, by, id);
};

/** Resolve in order. Only core's names ever reach the model or history. */
export const mentionsOf = async (
  env: Env,
  by: Identity,
  chatId: ChatId,
  mentions: readonly ChatMention[]
): Promise<QuestionMention[]> => {
  const lists = await listedMentions(
    env,
    by,
    chatId,
    new Set(mentions.map(({ kind }) => kind))
  );
  const found = await Promise.all(
    mentions.map(async (mention) => await mentionOf(env, by, mention, lists))
  );
  return found.filter((each) => each !== undefined);
};

/**
 * The members `by` can mention, by name: name and user ID for anyone,
 * as a mention notes them (`mentionedMember`), and their role for admins.
 */
export const mentionablePeople = async (
  env: Env,
  by: Identity
): Promise<MentionablePerson[]> => {
  const people = await drizzle(env.DB)
    .select({ id: users.id, name: users.name, role: members.role })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(eq(members.organizationId, organizationId), mayAct(members.userId))
    )
    .orderBy(asc(users.name), asc(users.id));
  const admin = isAdmin(by.role);
  return people.flatMap(({ id, name, role }) => {
    const known = roleSchema.safeParse(role);
    if (!known.success) {
      return [];
    }
    return [admin ? { id, name, role: known.data } : { id, name }];
  });
};
