import { actorOf } from "@grasp-os/shared/audit";
import {
  companyToolClassSchema,
  companyToolClasses,
} from "@grasp-os/shared/company-tool-classes";
import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionOwnersMax } from "@grasp-os/shared/connections";
import type {
  Connected,
  ConnectionAccess,
  ConnectionOwner,
  ConsentAsked,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import {
  allowReadToolsSchema,
  setToolChoicesSchema,
} from "@grasp-os/shared/connector-tools";
import type {
  ConnectionToolChoice,
  StandingToolChoice,
} from "@grasp-os/shared/connector-tools";
import type { PermissionObject, Authority } from "@grasp-os/shared/permissions";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  defaultToolClassAudiences,
  switchedClassOf,
  toolClassAudienceSchema,
  toolClasses,
} from "@grasp-os/shared/tool-classes";
import type {
  ToolClass,
  ToolClassAudience,
  ToolClassSetting,
} from "@grasp-os/shared/tool-classes";
import { and, eq, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import {
  sharedMailboxPointers,
  teamMembers,
  toolClassSettings,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { requireStillAdmin, stillAdminSql } from "../organization/admin.ts";
import {
  nativeMailTools,
  nativeTenants,
  nativeToolClasses,
} from "./native-connectors.gen.ts";
import { connectionAccessOf } from "./owners.ts";

// Which classes of tools a company turned on (D11, D13 in GRA-699), and
// the gate core checks before it signs a call of the chat's agent for
// connect. The ways it can fail, which the tests start from: a tool the
// gate refuses reaches connect anyway; a tool nobody classed, or nobody
// chose, counts as a harmless one; a change of class leaves no trace, or
// is made by someone other than the company's admins; a class offered
// for some teams, as if that restricted anyone.
//
// The gate, after the connection's audience (permissions/ungranted-reads.ts):
// for a connection to a connector or a native suite, the choice its admin or
// owner stored for each tool, Never, Read or Write (`toolChoiceGate`,
// GRA-2383). The class switches no longer gate a chat's call for its person: for Google
// Workspace and Microsoft 365 they still say which rights Grasp asks for
// (`classesOn`, connect's credentials/provider-rights.ts), so a suite's tool
// whose class is off for everyone is refused. Only theirs: any other native
// app's tools rest on their choices alone, as a connector's do.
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

/** What says a connection's tools' classes: its owner row, never its `ConnectionAccess`. */
type ClassedOwner = Pick<
  ConnectionOwner,
  "id" | "source" | "provider" | "toolClasses"
>;

/**
 * The class connect and the release give the tool `action` of `owner`'s
 * connection: a connector's by the rules from its server's list, a native
 * one's from its manifest.
 * Undefined for one neither knows.
 */
export const classOf = (
  owner: ClassedOwner,
  action: string
): ToolClass | undefined => {
  if (owner.source === "connector") {
    return owner.toolClasses !== undefined &&
      Object.hasOwn(owner.toolClasses, action)
      ? owner.toolClasses[action]
      : undefined;
  }
  return nativeClasses.get(owner.provider)?.get(action);
};

/**
 * Whether `provider` is one of this release's suites: its connector pins
 * its sign-in to the organization's own tenant (`nativeTenants`, from
 * runtime/connector's `isSuite`), so connections to it are native and
 * pinned to that tenant.
 */
export const isSuiteProvider = (provider: string): boolean =>
  Object.hasOwn(nativeTenants, provider);

/** Whether `owner`'s connection is to a suite, whose rights the class switches hold. */
export const toSuite = ({
  source,
  provider,
}: Pick<ConnectionOwner, "source" | "provider">): boolean =>
  source === "native" && isSuiteProvider(provider);

/** The classes of tools that only read, as connect counts reads. */
const readClasses: ReadonlySet<ToolClass> = new Set([
  "read-own",
  "read-company",
  "read-others",
]);

/** Whether the tool `action` of `owner`'s connection only reads (`classOf`). */
export const readsOnly = (owner: ClassedOwner, action: string): boolean => {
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

/** The classes on for anyone among `settings` (`readToolClasses`). */
export const classesOnIn = (
  settings: readonly ToolClassSetting[]
): CompanyToolClass[] =>
  settings
    .filter(({ audience }) => audience.who !== "nobody")
    .map(({ toolClass }) => toolClass);

/** `toolClass`'s setting among `settings`, as stored, to compare. */
const storedSetting = (
  settings: readonly ToolClassSetting[],
  toolClass: CompanyToolClass
): string =>
  JSON.stringify(settings.find((each) => each.toolClass === toolClass));

/**
 * The classes on for anyone in the company now: what a suite's consent
 * asks the rights of (connect's credentials/provider-rights.ts).
 */
export const classesOn = async (env: Env): Promise<CompanyToolClass[]> =>
  classesOnIn(await readToolClasses(env));

/**
 * Takes back the Reads connecting started `connected` with (connect's
 * calls/tool-choices.ts `readsAllowedAtFirst`) of each class among `sent`, the
 * classes on that core sent connect, whose setting changed since `before`
 * (`readToolClasses`, read before the classes were): connect stores the
 * connection after outside calls, and an admin may turn a class off
 * meanwhile, whose reads would then start allowed, and run once it is on
 * again; or off and on again, which allows nothing. Read again once
 * connect stored it, a class unchanged since `before` was as sent when it
 * did; one changed after this read changed after the Reads were written,
 * as a class does for any connection. A setting is compared as stored, by
 * its audience and when it was changed, which every change moves on
 * (`setToolClass`), never by a clock. Nothing for a
 * connection that started with no Read: signed in to again, reconnected,
 * renewed in place or given a new key, whose choices stay as they were.
 */
export const withdrawReadsChangedSince = async (
  env: Env,
  connected: Connected,
  before: readonly ToolClassSetting[],
  sent: readonly CompanyToolClass[]
): Promise<void> => {
  if (!connected.startedReads) {
    return;
  }
  const after = await readToolClasses(env);
  const changed = sent.filter(
    (toolClass) =>
      storedSetting(before, toolClass) !== storedSetting(after, toolClass)
  );
  if (changed.length > 0) {
    await env.CONNECT.withdrawStartedReads({
      connectionId: connected.connectionId,
      classes: changed,
    });
  }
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
  const [written] = await auditedBatch(env, db, [
    insertWhere(
      db,
      toolClassSettings,
      {
        toolClass: parsedClass.data,
        ...stored,
        changedBy: identity.userId,
        changedAt: new Date(),
      },
      stillAdminSql(env, identity)
    ).onConflictDoUpdate({
      target: toolClassSettings.toolClass,
      set: {
        ...stored,
        changedBy: identity.userId,
        // Later than the change before, even in the same millisecond, so
        // that a setting compared as stored shows every change made of it
        // (`withdrawReadsChangedSince`).
        changedAt: sql`max(${toolClassSettings.changedAt} + 1, excluded."changed_at")`,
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
  if (written.meta.changes === 0) {
    await requireStillAdmin(env, identity);
  }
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
 * What core signs into the capability of a call it let through: for a
 * company app's tool, the class it let the call through as.
 */
export interface ClassedCall {
  toolClass?: ToolClass;
}

/**
 * The class connect takes a company app's tool `action` to be
 * (`ConnectionOwner.toolClasses`): `connect.class_unknown` for one it
 * doesn't offer (not allowed, or set to Never).
 */
const offeredClassOf = (
  owner: ClassedOwner,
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
  "For the admin: it is turned on under Connectors, on Microsoft 365 or Google Workspace, under Permissions Grasp asks for. For Microsoft 365, Google Workspace and shared mailboxes, a change of the company's things is Change shared files, lists and tasks, a message to other people is Send mail and messages to others, and reading the company's mailboxes, calendars and files is Read shared mail, calendars and files. A turn nobody was there for never sends a message to other people through them.";

/** `connect.class_off`, with what the agent reads of it (`classOffForAgent`). */
export const classOff = (): Error => {
  const error = connectErrors.create("connect.class_off");
  error.message = `${error.message} ${classOffForAgent}`;
  return error;
};

/** The native mail tool `action`, as its manifest says; undefined for any other tool. */
const mailToolOf = (provider: string, action: string) => {
  const tools = Object.hasOwn(nativeMailTools, provider)
    ? nativeMailTools[provider]
    : undefined;
  return tools !== undefined && Object.hasOwn(tools, action)
    ? tools[action]
    : undefined;
};

/**
 * The input property a native mail tool names its mailbox in (its
 * manifest's `mail` and `resource`): `null` for a mail tool that takes
 * none, undefined for any other tool.
 */
export const mailboxInputOf = (
  provider: string,
  action: string
): string | null | undefined => mailToolOf(provider, action)?.mailbox;

/**
 * Whether the native mail tool `action` takes one place of its mailbox, a
 * folder, where others take the mailbox: what a sync reads through. A
 * folder is no address, so connect refuses a chat's agent every call of it
 * (its calls/mailboxes.ts). An App or a workflow may call it.
 */
export const takesPlace = (provider: string, action: string): boolean =>
  mailToolOf(provider, action)?.place !== undefined;

/** `toolClass`, as core checks it for the native tool `action` (`checkedClassOf`). */
const inMailbox = (
  provider: string,
  action: string,
  toolClass: CompanyToolClass
): CompanyToolClass =>
  switchedClassOf(toolClass, mailboxInputOf(provider, action));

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
 * (connect's calls/tool-choices.ts, GRA-2383): the gate after the connection's
 * audience, which is checked where the connection is reached
 * (permissions/ungranted-reads.ts, `connectionGrants`). Neither the company's
 * class switches for the person, a pointer, nor an app's narrowing is asked.
 *
 * Blocked by an admin over it: `connect.tool_blocked`, whatever its choice.
 * Nobody chose it, or it is Never: `connect.tool_off`. Read: only a tool
 * whose class is a read now (`connect.tool_not_read_only`) and that isn't
 * paid (`connect.tool_paid`). Write: a change, or a paid read, which
 * connect holds for its person to confirm, as it reads the same choice
 * again at the call. A connector's tool only while connect
 * offers it (`offeredClassOf`: not blocked on its connector, not one
 * Grasp never runs). A suite's tool only while the class carrying its
 * right is on for anyone (`on`): the class switches still say which
 * rights Grasp asks the suite for (connect's credentials/provider-rights.ts),
 * and a grant without the right would fail at the provider.
 */
const toolChoiceGate = (
  owner: ClassedOwner,
  action: string,
  choice: StandingToolChoice | undefined,
  on: readonly CompanyToolClass[],
  onHome = false
): ClassedCall => {
  if (choice === "blocked") {
    throw connectErrors.create("connect.tool_blocked");
  }
  if (choice === "paid") {
    throw connectErrors.create("connect.tool_paid");
  }
  // A choice says what the chat's agent may do. On their own Home the
  // owner reads and presses themself (home/calls.ts), so a suite's tool
  // nobody chose runs there; one they set to Never doesn't.
  const unchosenOnHome = onHome && choice === undefined && toSuite(owner);
  if (!unchosenOnHome && (choice === undefined || choice === "never")) {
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
  if (
    toSuite(owner) &&
    !on.includes(inMailbox(owner.provider, action, toolClass))
  ) {
    throw classOff();
  }
  return {};
};

/** The choice stored for `action` in `choices`, if one is (an own one). */
const choiceIn = (
  choices: Readonly<Record<string, StandingToolChoice>> | undefined,
  action: string
): StandingToolChoice | undefined =>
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
): Promise<Record<string, Record<string, StandingToolChoice>>> => {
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
  if (owner === undefined || !toSuite(owner)) {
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
    connectionAccessOf(env, [connectionId]),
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
 * refusal, then what is blocked, what only reads and what is paid, which it
 * leaves out, and audits it once),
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
    connectionAccessOf(env, [parsed.data.connectionId]),
    classesOn(env),
  ]);
  const except =
    owner !== undefined && toSuite(owner)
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
    connectionAccessOf(env, [connectionId]),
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
  owner: ClassedOwner,
  action: string,
  onHome = false
): Promise<ClassedCall> => {
  const [choices, on] = await Promise.all([
    toolChoicesOf(env, [owner.id]),
    toSuite(owner) ? classesOn(env) : [],
  ]);
  return toolChoiceGate(
    owner,
    action,
    choiceIn(choices[owner.id], action),
    on,
    onHome
  );
};

/**
 * Refuses a call of the chat's agent the gate of its connection refuses,
 * before core signs anything for connect: a connector's or a suite's tool
 * by the choice stored for it (`toolChoiceGate`). A connection connect
 * doesn't know is `connect.connection_not_found`. Apps and workflows
 * aren't gated: their admins approve each binding, tool by tool. `onHome`:
 * the call is the person's own Home's (`toolChoiceGate`). `read`: what
 * connect just said of the connection, where the caller asked it beside
 * other checks.
 */
export const requireToolClassOn = async (
  env: Env,
  authority: Authority,
  connection: ConnectionObject,
  action: string,
  onHome = false,
  read?: readonly ConnectionAccess[]
): Promise<ClassedCall> => {
  if (authority.subject.type !== "agent") {
    return {};
  }
  const [access] =
    read ?? (await connectionAccessOf(env, [connection.connectionId]));
  if (access === undefined) {
    throw connectErrors.create("connect.connection_not_found");
  }
  // A connector's tools are classed from its server's list as it is now,
  // not as it was last kept. The choice is read only after it, as listing
  // may wait on the connector's own server for seconds.
  const classes =
    access.source === "connector"
      ? await env.CONNECT.connectorToolClasses(access.id)
      : undefined;
  return await requireToolClassOf(
    env,
    { ...access, toolClasses: classes },
    action,
    onHome
  );
};

/** What the gate refuses a tool with, rather than failing. */
const gateRefusals: ReadonlySet<string> = new Set([
  "connect.class_off",
  "connect.class_unknown",
  "connect.tool_off",
  "connect.tool_not_read_only",
  "connect.tool_paid",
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
 * `tools.connectionsList` counts and tool search ranks. Each rests on
 * its tool's choice, read once for all of them, and on which classes are
 * on, read once. `owners` hold a connector's classes as connect keeps them.
 */
export const toolsClassedOn = async (
  env: Env,
  owners: ReadonlyMap<string, ConnectionOwner>,
  tools: readonly { connectionId: string; action: string }[]
): Promise<Set<string>> => {
  const chosen = [
    ...new Set(
      tools.flatMap(({ connectionId }) =>
        owners.has(connectionId) ? [connectionId] : []
      )
    ),
  ];
  const [choices, on] = await Promise.all([
    toolChoicesOf(env, chosen),
    chosen.some((id) => {
      const owner = owners.get(id);
      return owner !== undefined && toSuite(owner);
    })
      ? classesOn(env)
      : [],
  ]);
  const answers = tools.map(({ connectionId, action }) => {
    const owner = owners.get(connectionId);
    if (owner === undefined) {
      return false;
    }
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
  });
  return new Set(
    tools.flatMap((tool, index) =>
      answers[index] === true ? [toolKey(tool)] : []
    )
  );
};
