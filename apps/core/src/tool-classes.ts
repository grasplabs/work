import { actorOf } from "@grasp-os/shared/audit";
import {
  companyToolClassSchema,
  companyToolClasses,
  connectErrors,
  connectionErrors,
  connectionOwnersMax,
  defaultToolClassAudiences,
  allowReadToolsSchema,
  setToolChoicesSchema,
  toolClassAudienceSchema,
  toolClasses,
} from "@grasp-os/shared/connect";
import type {
  CompanyToolClass,
  ConnectionPerson,
  ConnectionOwner,
  ConnectionToolChoice,
  ConsentAsked,
  ToolClass,
  ToolClassAudience,
  ToolChoice,
  ToolClassSetting,
} from "@grasp-os/shared/connect";
import type { PermissionObject, Authority } from "@grasp-os/shared/permissions";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import {
  appPointers,
  sharedMailboxPointers,
  teamMembers,
  toolClassSettings,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import {
  nativeMailTools,
  nativeToolClasses,
} from "./native-tool-classes.gen.ts";

// Which classes of tools a company turned on (D11, D13 in GRA-699), and
// the gate core checks before it signs a call of the chat's agent for
// connect. The ways it can fail, which the tests start from: a tool the
// gate refuses reaches connect anyway; a tool nobody classed, or nobody
// chose, counts as a harmless one; a change of class leaves no trace, or
// is made by someone other than the company's admins; a class offered
// for some teams, as if that restricted anyone.
//
// The gate, after the connection's audience (ungranted-reads.ts): for a
// connection to a connector or a native suite, the choice its admin or
// owner stored for each tool, Never, Read or Write (`toolChoiceGate`,
// GRA-2383); for a Composio app, its admin's tool list
// (`requireComposioToolOn`), until GRA-2329 deletes Composio. The class
// switches no longer gate a chat's call for its person: for Google
// Workspace and Microsoft 365 they still say which rights Grasp asks for
// (`classesOn`, connect's provider-rights.ts), so a suite's tool whose
// class is off for everyone is refused.
//
// It binds the chat's agent only, wherever it works (the web chat, a chat
// app), not Apps or workflows: their admins approve each binding, tool by
// tool, and gating them too would break the reads they do today.

type ConnectionObject = Extract<PermissionObject, { type: "connection" }>;

const toolClassSchema = z.enum(toolClasses);

/**
 * Each native tool's class, by its provider, then its name, read from the
 * generated table and checked: a value that isn't a class stops core from
 * loading rather than letting the tool through.
 */
export const nativeClasses: ReadonlyMap<
  string,
  ReadonlyMap<string, ToolClass>
> = new Map(
  Object.entries(nativeToolClasses).map(([provider, tools]) => [
    provider,
    new Map(
      Object.entries(tools).map(([tool, toolClass]) => [
        tool,
        toolClassSchema.parse(toolClass),
      ])
    ),
  ])
);

/**
 * The class connect and the release give the tool `action` of `owner`'s
 * connection: a Composio tool's from its review, a connector's by the
 * rules from its server's list, a native one's from its manifest.
 * Undefined for one neither knows.
 */
export const classOf = (
  owner: Pick<ConnectionOwner, "source" | "provider" | "toolClasses">,
  action: string
): ToolClass | undefined =>
  owner.source === "composio" || owner.source === "connector"
    ? owner.toolClasses?.[action]
    : nativeClasses.get(owner.provider)?.get(action);

/** The classes of tools that only read, as connect counts reads. */
const readClasses: ReadonlySet<ToolClass> = new Set([
  "read-own",
  "read-company",
  "read-others",
]);

/** Whether the tool `action` of `owner`'s connection only reads (`classOf`). */
export const readsOnly = (
  owner: Pick<ConnectionOwner, "source" | "provider" | "toolClasses">,
  action: string
): boolean => {
  const toolClass = classOf(owner, action);
  return toolClass !== undefined && readClasses.has(toolClass);
};

/** A stored row's teams: a JSON array of team IDs, or nothing it can read. */
export const storedTeamsSchema = z.array(z.string());

/** A stored row as the audience it records, or `undefined` if unreadable. */
export const audienceOf = (row: {
  who: string;
  teams: string;
}): ToolClassAudience | undefined => {
  let teamIds: unknown;
  try {
    teamIds = row.who === "teams" ? JSON.parse(row.teams) : undefined;
  } catch {
    return undefined;
  }
  const parsed = toolClassAudienceSchema.safeParse(
    row.who === "teams"
      ? { who: "teams", teams: storedTeamsSchema.safeParse(teamIds).data }
      : { who: row.who }
  );
  return parsed.success ? parsed.data : undefined;
};

/** Off, for a row that can't be read: never more than the admin chose. */
export const off: ToolClassAudience = { who: "nobody" };

/** Every class the company turns on or off, as it has them now. */
export const readToolClasses = async (
  env: Env
): Promise<ToolClassSetting[]> => {
  const rows = await drizzle(env.DB).select().from(toolClassSettings);
  const stored = new Map(rows.map((row) => [row.toolClass, row]));
  return companyToolClasses.map((toolClass) => {
    const row = stored.get(toolClass);
    if (row === undefined) {
      return {
        toolClass,
        audience: defaultToolClassAudiences[toolClass],
        changedBy: null,
        changedAt: null,
      };
    }
    return {
      toolClass,
      audience: audienceOf(row) ?? off,
      changedBy: row.changedBy,
      changedAt: row.changedAt.toISOString(),
    };
  });
};

/**
 * The classes on for anyone in the company now: what a suite's consent
 * asks the rights of (connect's provider-rights.ts).
 */
export const classesOn = async (env: Env): Promise<CompanyToolClass[]> => {
  const settings = await readToolClasses(env);
  return settings
    .filter(({ audience }) => audience.who !== "nobody")
    .map(({ toolClass }) => toolClass);
};

/** `audience` as stored: its `who`, and its teams sorted, each once. */
export const storedOf = (
  audience: ToolClassAudience
): { who: ToolClassAudience["who"]; teams: string } => ({
  who: audience.who,
  teams: JSON.stringify(
    audience.who === "teams" ? [...new Set(audience.teams)].toSorted() : []
  ),
});

/**
 * Whether the company points Stephen at a shared mailbox for anyone
 * (shared-mailboxes.ts): Microsoft 365 is then asked for shared
 * mailboxes' rights too.
 */
export const anyMailboxPointed = async (env: Env): Promise<boolean> => {
  const row = await drizzle(env.DB)
    .select({ mailbox: sharedMailboxPointers.mailbox })
    .from(sharedMailboxPointers)
    .where(ne(sharedMailboxPointers.who, "nobody"))
    .limit(1)
    .get();
  return row !== undefined;
};

/**
 * What a suite's consent asks for now: the classes on for anyone, and
 * whether a shared mailbox is pointed at. Core sends it with a consent
 * starting and coming back, which must hold its rights.
 */
export const consentAsked = async (env: Env): Promise<ConsentAsked> => {
  const [classes, sharedMailbox] = await Promise.all([
    classesOn(env),
    anyMailboxPointed(env),
  ]);
  return { classes, sharedMailbox };
};

/**
 * Turns `toolClass` on, or off. Admins only; every change is audited, and
 * one that changes nothing records nothing. On is for everyone: a class
 * says which rights Grasp asks a suite for, for every connection, so some
 * teams would restrict nobody (GRA-2383). Throws `connection.invalid` for
 * a class or audience that isn't one, some teams among them.
 */
export const setToolClass = async (
  env: Env,
  identity: Identity,
  toolClass: unknown,
  audience: unknown
): Promise<void> => {
  requireAdmin(identity);
  const parsedClass = companyToolClassSchema.safeParse(toolClass);
  const parsedAudience = toolClassAudienceSchema.safeParse(audience);
  if (
    !(parsedClass.success && parsedAudience.success) ||
    parsedAudience.data.who === "teams"
  ) {
    throw connectionErrors.create("connection.invalid");
  }
  const stored = storedOf(parsedAudience.data);
  const db = drizzle(env.DB);
  const settings = await readToolClasses(env);
  const current = settings.find(
    (setting) => setting.toolClass === parsedClass.data
  );
  if (
    current !== undefined &&
    current.changedBy === null &&
    JSON.stringify(storedOf(current.audience)) === JSON.stringify(stored)
  ) {
    // Setting the default it has: nothing changes, so nothing is recorded.
    return;
  }
  const detail: Record<string, string> = {
    toolClass: parsedClass.data,
    who: stored.who,
  };
  await auditedBatch(env, db, [
    db
      .insert(toolClassSettings)
      .values({
        toolClass: parsedClass.data,
        ...stored,
        changedBy: identity.userId,
        changedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: toolClassSettings.toolClass,
        set: {
          ...stored,
          changedBy: identity.userId,
          changedAt: new Date(),
        },
        // Only a different audience is a change: the same one again leaves
        // the row, and so the log, as it was.
        setWhere: or(
          sql`${toolClassSettings.who} IS NOT ${stored.who}`,
          sql`${toolClassSettings.teams} IS NOT ${stored.teams}`
        ),
      }),
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "connection.class.changed",
      target: { type: "tool_class", id: parsedClass.data },
      detail,
    }),
  ]);
  if (stored.who !== "nobody") {
    // A class on for anyone asks the grants that lack its rights to be
    // given again (GRA-717): its own rights, not every class's, so a grant
    // made before them isn't asked again for a class that was on already.
    // Asked even when nothing changed here, so an admin who sets it again
    // after a failure here gets it done.
    await env.CONNECT.requireClassRights({
      classes: [parsedClass.data],
      sharedMailbox: await anyMailboxPointed(env),
    });
  }
};

/** Whether `audience` takes in the person `userId`. */
export const takesIn = async (
  env: Env,
  audience: ToolClassAudience,
  userId: string
): Promise<boolean> => {
  if (audience.who !== "teams") {
    return audience.who === "everyone";
  }
  const membership = await drizzle(env.DB)
    .select({ id: teamMembers.id })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.userId, userId),
        inList(teamMembers.teamId, audience.teams)
      )
    )
    .get();
  return membership !== undefined;
};

/**
 * What core signs into the capability of a call it let through: for a read
 * in a company app pointed at within some resources, those resources; for
 * a company app's tool, the class it let the call through as.
 */
export interface ClassedCall {
  resources?: string[];
  toolClass?: ToolClass;
}

/** The admin's pointer at the company app `connectionId`, if there is one. */
const appPointerRow = async (env: Env, connectionId: string) =>
  await drizzle(env.DB)
    .select()
    .from(appPointers)
    .where(eq(appPointers.connectionId, connectionId))
    .get();

/**
 * The pointer at the company app `connectionId` that takes in the person
 * `userId` (app-pointers.ts), if there is one: the resources it names.
 */
export const appPointerFor = async (
  env: Env,
  connectionId: string,
  userId: string,
  row?: typeof appPointers.$inferSelect
): Promise<{ resources: string[] } | undefined> => {
  const pointer = row ?? (await appPointerRow(env, connectionId));
  const audience = pointer === undefined ? undefined : audienceOf(pointer);
  if (
    pointer === undefined ||
    audience === undefined ||
    !(await takesIn(env, audience, userId))
  ) {
    return undefined;
  }
  let resources: unknown;
  try {
    resources = JSON.parse(pointer.resources);
  } catch {
    // Unreadable: no pointer, never more than the admin chose.
    return undefined;
  }
  const parsed = storedTeamsSchema.safeParse(resources);
  return parsed.success ? { resources: parsed.data } : undefined;
};

/**
 * The class connect takes a company app's tool `action` to be
 * (`ConnectionOwner.toolClasses`): `connect.class_unknown` for one it
 * doesn't offer (not allowed, or set to Never).
 */
const offeredClassOf = (
  owner: ConnectionOwner,
  action: string
): CompanyToolClass => {
  const toolClass =
    owner.toolClasses !== undefined && Object.hasOwn(owner.toolClasses, action)
      ? owner.toolClasses[action]
      : undefined;
  if (toolClass === undefined) {
    throw connectErrors.create("connect.class_unknown");
  }
  return toolClass;
};

/**
 * What the chat's agent reads of a class that is off, besides the
 * person's sentence (`connect.class_off`, the same in every language
 * the web shows it in): where an admin turns each class on, and what no
 * switch allows, so it can tell them.
 */
const classOffForAgent =
  "For the admin: it is turned on under Agents, on the company's first agent's page, under Access, What he may do. For Microsoft 365, Google Workspace and shared mailboxes, a change of the company's things is Change the company's, a message to other people is Reach others, and reading the company's mailboxes, calendars and files is Read the company's. A turn nobody was there for never sends a message to other people through them.";

/** `connect.class_off`, with what the agent reads of it (`classOffForAgent`). */
export const classOff = (): Error => {
  const error = connectErrors.create("connect.class_off");
  error.message = `${error.message} ${classOffForAgent}`;
  return error;
};

/**
 * Lets the chat's agent call a Composio app's tool for anyone the
 * connection is open to (its audience, checked where the connection is
 * reached: ungranted-reads.ts, `connectionGrants`), as the admin allowed
 * the tool: a read as Read, a change as Write, which connect holds for its
 * person to confirm. The admin's connection and tool list are the gate:
 * neither the company's class switches nor a pointer is asked, so a
 * connection made and allowed works for those it is open to. Bounded
 * still by what connect offers (`offeredClassOf`). A pointer an admin set
 * at the app before (app-pointers.ts) still narrows its reads, to whom
 * and to what it names (`connect.app_reads_limited`): never widened by
 * this.
 */
const requireComposioToolOn = async (
  env: Env,
  authority: Authority,
  owner: ConnectionOwner,
  action: string
): Promise<ClassedCall> => {
  const toolClass = offeredClassOf(owner, action);
  if (toolClass !== "read-company") {
    return { toolClass };
  }
  const row = await appPointerRow(env, owner.id);
  if (row === undefined) {
    return { toolClass };
  }
  const pointer = await appPointerFor(env, owner.id, authority.onBehalfOf, row);
  if (pointer === undefined) {
    throw connectErrors.create("connect.app_reads_limited");
  }
  return pointer.resources.length === 0
    ? { toolClass }
    : { toolClass, resources: pointer.resources };
};

/**
 * Each native mail tool whose resource is its mailbox (`nativeMailTools`),
 * by its provider, then its name.
 */
const mailboxTools: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(nativeMailTools).map(([provider, tools]) => [
    provider,
    new Set(
      Object.entries(tools).flatMap(([tool, { mailbox }]) =>
        mailbox === null ? [] : [tool]
      )
    ),
  ])
);

/** A mail tool's class in its person's own mailbox. */
const inOwnMailbox: Readonly<Record<CompanyToolClass, CompanyToolClass>> = {
  "read-own": "read-own",
  "read-company": "read-own",
  "change-own": "change-own",
  "change-company": "change-own",
  "reach-others": "reach-others",
  "read-others": "read-others",
};

/** `toolClass`, as core checks it for the native tool `action` (`checkedClassOf`). */
const inMailbox = (
  provider: string,
  action: string,
  toolClass: CompanyToolClass
): CompanyToolClass =>
  mailboxTools.get(provider)?.has(action) === true
    ? inOwnMailbox[toolClass]
    : toolClass;

/**
 * The class core checks a call of the chat's agent of the native tool
 * `action` against: its class, but for a mail tool whose resource is a
 * mailbox (its manifest's `mail` and `resource`), which takes any
 * mailbox the account may open. The mailbox it reaches is
 * checked in connect, which knows it (its own, or one the company pointed
 * the agent at: shared-mailboxes.ts), so here it has the class it has in
 * the person's own mailbox. Undefined for a tool the table hasn't got.
 */
export const checkedClassOf = (
  provider: string,
  action: string
): ToolClass | undefined => {
  const toolClass = nativeClasses.get(provider)?.get(action);
  return toolClass === undefined || toolClass === "never"
    ? toolClass
    : inMailbox(provider, action, toolClass);
};

/**
 * What the chat's agent may do with one tool of a connection to a
 * connector (made from a URL, or a vendor's MCP built-in) or to a native
 * suite (Google Workspace, Microsoft 365), as its admin or owner chose
 * (connect's tool-choices.ts, GRA-2383): the gate after the connection's
 * audience, which is checked where the connection is reached
 * (ungranted-reads.ts, `connectionGrants`). Neither the company's class
 * switches for the person, a pointer, nor an app's narrowing is asked.
 *
 * Blocked by an admin over it: `connect.tool_blocked`, whatever its choice.
 * Nobody chose it, or it is Never: `connect.tool_off`. Read: only a tool
 * whose class is a read now (`connect.tool_not_read_only`). Write: a
 * change, which connect holds for its person to confirm, as it reads the
 * same choice again at the call. A connector's tool only while connect
 * offers it (`offeredClassOf`: not blocked on its connector, not one
 * Grasp never runs). A suite's tool only while the class carrying its
 * right is on for anyone (`on`): the class switches still say which
 * rights Grasp asks the suite for (connect's provider-rights.ts), and a
 * grant without the right would fail at the provider.
 *
 * Composio's own gate (`requireComposioToolOn`) stays beside this one
 * until GRA-2329 deletes Composio.
 */
const toolChoiceGate = (
  owner: ConnectionOwner,
  action: string,
  choice: ToolChoice | "blocked" | undefined,
  on: readonly CompanyToolClass[]
): ClassedCall => {
  if (choice === "blocked") {
    throw connectErrors.create("connect.tool_blocked");
  }
  if (choice === undefined || choice === "never") {
    throw connectErrors.create("connect.tool_off");
  }
  if (owner.source === "connector") {
    const toolClass = offeredClassOf(owner, action);
    if (choice === "read" && !readClasses.has(toolClass)) {
      throw connectErrors.create("connect.tool_not_read_only");
    }
    return { toolClass };
  }
  const toolClass = nativeClasses.get(owner.provider)?.get(action);
  if (toolClass === undefined) {
    throw connectErrors.create("connect.class_unknown");
  }
  if (toolClass === "never") {
    throw classOff();
  }
  if (choice === "read" && !readClasses.has(toolClass)) {
    throw connectErrors.create("connect.tool_not_read_only");
  }
  if (!on.includes(inMailbox(owner.provider, action, toolClass))) {
    throw classOff();
  }
  return {};
};

/** Whether `owner`'s tools go by their choices (`toolChoiceGate`). */
const chosenTools = (owner: Pick<ConnectionOwner, "source">): boolean =>
  owner.source === "connector" || owner.source === "native";

/** The choice stored for `action` in `choices`, if one is (an own one). */
const choiceIn = (
  choices: Readonly<Record<string, ToolChoice | "blocked">> | undefined,
  action: string
): ToolChoice | "blocked" | undefined =>
  choices !== undefined && Object.hasOwn(choices, action)
    ? choices[action]
    : undefined;

/**
 * The stored choices of the tools of `ids`, by connection, then tool
 * (`ConnectApi.toolChoices`), a page of IDs at a time.
 */
const toolChoicesOf = async (
  env: Env,
  ids: readonly string[]
): Promise<Record<string, Record<string, ToolChoice | "blocked">>> => {
  const pages: string[][] = [];
  for (let start = 0; start < ids.length; start += connectionOwnersMax) {
    pages.push(ids.slice(start, start + connectionOwnersMax));
  }
  const read = await Promise.all(
    pages.map(async (page) => await env.CONNECT.toolChoices(page))
  );
  return Object.fromEntries(read.flatMap((each) => Object.entries(each)));
};

/**
 * The class carrying the right of the tool `tool` of `owner`, a suite's
 * connection, when it is off for everyone (`on`): Grasp asks the suite for
 * none of its rights, so the tool can't be allowed. Undefined otherwise.
 */
const classOffOf = (
  owner: Pick<ConnectionOwner, "source" | "provider"> | undefined,
  tool: string,
  on: readonly CompanyToolClass[]
): CompanyToolClass | undefined => {
  if (owner?.source !== "native") {
    return undefined;
  }
  const toolClass = checkedClassOf(owner.provider, tool);
  return toolClass === undefined ||
    toolClass === "never" ||
    on.includes(toolClass)
    ? undefined
    : toolClass;
};

/**
 * `tools`, the choices connect answered for the connection
 * `connectionId` (it checked who may read them), each of a suite's whose
 * class is off for everyone marked with that class (`classOffOf`), so
 * whoever chooses sees it can't be allowed yet.
 */
export const withClassesOff = async (
  env: Env,
  connectionId: string,
  tools: ConnectionToolChoice[]
): Promise<ConnectionToolChoice[]> => {
  const [[owner], on] = await Promise.all([
    env.CONNECT.connectionOwners([connectionId]),
    classesOn(env),
  ]);
  return tools.map((tool) => {
    const offClass = classOffOf(owner, tool.name, on);
    return offClass === undefined ? tool : { ...tool, classOff: offClass };
  });
};

/**
 * Allows as Read, for `person`, every tool of the connection
 * `connectionId` that only reads and nobody chose for yet
 * (`ConnectApi.allowReadTools`, which checks who may first, and records a
 * refusal, then what is blocked and what only reads, and audits it once),
 * but a suite's tools whose class is off for everyone, which can't be
 * allowed (`setToolChoicesAs`). Core reads nothing of the connection's
 * tools before connect has checked who may.
 */
export const allowReadToolsAs = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: unknown
): Promise<{ allowed: number }> => {
  const parsed = allowReadToolsSchema
    .pick({ connectionId: true })
    .safeParse({ connectionId });
  if (!parsed.success) {
    throw connectionErrors.create("connection.invalid");
  }
  const [[owner], on] = await Promise.all([
    env.CONNECT.connectionOwners([parsed.data.connectionId]),
    classesOn(env),
  ]);
  const except =
    owner?.source === "native"
      ? [...(nativeClasses.get(owner.provider)?.keys() ?? [])].filter(
          (tool) => classOffOf(owner, tool, on) !== undefined
        )
      : [];
  return await env.CONNECT.allowReadTools({
    person,
    connectionId: parsed.data.connectionId,
    except,
  });
};

/**
 * Sets what some tools of a connection to a connector or a native suite
 * may do in chats, all or none, for `person` (`ConnectApi.setToolChoices`,
 * which checks who may first, and records a refusal, then audits the
 * change once). A suite's tool may be allowed, Read or Write, only while
 * the class carrying its right is on for anyone: Grasp asks the suite for
 * no right of a class that is off (`classesOn`). Core names that class
 * for each such tool (`classOffOf`), and connect refuses it with
 * `connection.tool_class_off` once it checked who may. Never is always
 * allowed.
 */
export const setToolChoicesAs = async (
  env: Env,
  person: ConnectionPerson,
  request: unknown
): Promise<void> => {
  const parsed = setToolChoicesSchema
    .omit({ person: true, classOff: true })
    .safeParse(request);
  if (!parsed.success) {
    throw connectionErrors.create("connection.invalid");
  }
  const { connectionId, choices } = parsed.data;
  const [[owner], on] = await Promise.all([
    env.CONNECT.connectionOwners([connectionId]),
    classesOn(env),
  ]);
  const offClasses = Object.fromEntries(
    choices.flatMap(({ tool }) => {
      const offClass = classOffOf(owner, tool, on);
      return offClass === undefined ? [] : [[tool, offClass]];
    })
  );
  await env.CONNECT.setToolChoices({
    ...parsed.data,
    person,
    classOff: offClasses,
  });
};

/**
 * `requireToolClassOn`, for the agent's call of a connection whose owner
 * is known.
 */
const requireToolClassOf = async (
  env: Env,
  authority: Authority,
  owner: ConnectionOwner,
  action: string
): Promise<ClassedCall> => {
  if (owner.source === "composio") {
    return await requireComposioToolOn(env, authority, owner, action);
  }
  const [choices, on] = await Promise.all([
    toolChoicesOf(env, [owner.id]),
    owner.source === "native" ? classesOn(env) : [],
  ]);
  return toolChoiceGate(owner, action, choiceIn(choices[owner.id], action), on);
};

/**
 * Refuses a call of the chat's agent the gate of its connection refuses,
 * before core signs anything for connect: a Composio app's tool by its
 * admin's list (`requireComposioToolOn`), a connector's or a suite's by
 * the choice stored for it (`toolChoiceGate`). A connection connect
 * doesn't know is `connect.connection_not_found`. Apps and workflows
 * aren't gated: their admins approve each binding, tool by tool.
 */
export const requireToolClassOn = async (
  env: Env,
  authority: Authority,
  connection: ConnectionObject,
  action: string
): Promise<ClassedCall> => {
  if (authority.subject.type !== "agent") {
    return {};
  }
  const [owner] = await env.CONNECT.connectionOwners([connection.connectionId]);
  if (owner === undefined) {
    throw connectErrors.create("connect.connection_not_found");
  }
  // In connect's order (`usableConnection`): someone else's personal
  // connection is refused as not theirs before anything else, so nothing
  // of its state or its tools is told and its server isn't asked for
  // them. One that isn't active (waiting to be signed in again, or
  // disconnected) is then answered as that: its tools have no classes
  // now, and a gate that read them would call it a tool Grasp doesn't
  // allow.
  if (
    owner.ownerUserId !== null &&
    owner.ownerUserId !== authority.onBehalfOf
  ) {
    throw connectErrors.create("connect.not_owner");
  }
  if (owner.status !== "active") {
    throw connectErrors.create("connect.connection_inactive");
  }
  // A connector's tools are classed from its server's list as it is now,
  // not as it was last kept.
  const now =
    owner.source === "connector"
      ? {
          ...owner,
          toolClasses: await env.CONNECT.connectorToolClasses(owner.id),
        }
      : owner;
  return await requireToolClassOf(env, authority, now, action);
};

/** What the gate refuses a tool with, rather than failing. */
const gateRefusals: ReadonlySet<string> = new Set([
  "connect.class_off",
  "connect.class_unknown",
  "connect.app_reads_limited",
  "connect.tool_off",
  "connect.tool_not_read_only",
  "connect.tool_blocked",
]);

/** A tool of a connection, as `toolsClassedOn` names it. */
export const toolKey = ({
  connectionId,
  action,
}: {
  connectionId: string;
  action: string;
}): string => `${connectionId}\n${action}`;

/**
 * `false` for an error the gate refuses a tool with (`gateRefusals`);
 * any other is thrown.
 */
const refused = (error: unknown): false => {
  const code = connectErrors.codeOf(error);
  if (code !== undefined && gateRefusals.has(code)) {
    return false;
  }
  throw error;
};

/**
 * Which of `tools` the gate lets the chat's agent call for its person now
 * (`requireToolClassOn`), each as `toolKey` names it: what
 * `tools.connectionsList` counts and tool search ranks. A Composio app's
 * answer rests on its connection and on the tool's class (`classOf`), so
 * it is asked once for each such pair, not for every tool of a connection
 * that has thousands. A connector's or a suite's rests on each tool's
 * choice, read once for all of them, and on which classes are on, read
 * once. `owners` hold a connector's classes as connect keeps them.
 */
export const toolsClassedOn = async (
  env: Env,
  authority: Authority,
  owners: ReadonlyMap<string, ConnectionOwner>,
  tools: readonly { connectionId: string; action: string }[]
): Promise<Set<string>> => {
  const chosen = [
    ...new Set(
      tools.flatMap(({ connectionId }) => {
        const owner = owners.get(connectionId);
        return owner !== undefined && chosenTools(owner) ? [connectionId] : [];
      })
    ),
  ];
  const [choices, on] = await Promise.all([
    toolChoicesOf(env, chosen),
    tools.some(
      ({ connectionId }) => owners.get(connectionId)?.source === "native"
    )
      ? classesOn(env)
      : [],
  ]);
  const asked = new Map<string, Promise<boolean>>();
  const answers = await Promise.all(
    tools.map(async ({ connectionId, action }) => {
      const owner = owners.get(connectionId);
      if (owner === undefined) {
        return false;
      }
      if (chosenTools(owner)) {
        try {
          toolChoiceGate(
            owner,
            action,
            choiceIn(choices[connectionId], action),
            on
          );
          return true;
        } catch (error) {
          return refused(error);
        }
      }
      const key = `${connectionId}\n${classOf(owner, action)}`;
      const answer =
        asked.get(key) ??
        requireToolClassOf(env, authority, owner, action)
          .then(() => true)
          .catch(refused);
      asked.set(key, answer);
      return await answer;
    })
  );
  return new Set(
    tools.flatMap((tool, index) =>
      answers[index] === true ? [toolKey(tool)] : []
    )
  );
};
