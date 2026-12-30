import { heldOn } from "@grasp-os/brain/skill-needs";
import type { HeldCapabilities } from "@grasp-os/brain/skill-needs";
import { busyOn } from "@grasp-os/shared/calendar-busy";
import {
  connectErrors,
  homeSignatureRead,
  homeReadPermission,
} from "@grasp-os/shared/connect";
import type { ConnectionOwner } from "@grasp-os/shared/connections";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { maxReplyRecipients } from "@grasp-os/shared/home-preferences";
import type { HomeRecipients } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { ConnectionId } from "@grasp-os/shared/ids";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { nextScheduledRun } from "@grasp-os/shared/workflows";
import { z } from "zod";

import { signInConfig } from "../auth/config.ts";
import { signedHomeCall } from "../bindings/bindings.ts";
import { chatAgentId, chatAuthority } from "../chat/assistant/scope.ts";
import { connectionOwnersOf } from "../connections/owners.ts";
import {
  checkedClassOf,
  classesOn,
  classOf,
  nativeClasses,
  readsOnly,
  requireToolClassOn,
  toolKey,
  toolsClassedOn,
  toSuite,
} from "../connections/tool-classes.ts";
import { dayStart } from "../organization/company-day.ts";
import { ownedBy } from "../permissions/ungranted-reads.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import type { ReplyFiles } from "./attachments.ts";
import { homeConnectionsOf } from "./choices.ts";
import type { HomeConnections } from "./choices.ts";
import { automaticSubject } from "./mail-text.ts";

// The calls a person's own Home makes through connect (drafts.ts,
// rpc.ts), each as the platform's assistant for that person alone:
// what preparing a card looks up, and what they press on one.
//
// How it can fail, and what holds:
//
// - Reaching what isn't theirs, or what they switched off: only an active
//   connection the person connected themself and left on for Home
//   (choices.ts) is offered here, and that it is theirs is checked
//   again as each call is signed (bindings/bindings.ts `signedHomeCall`) and
//   once more in connect. Never a shared one, and never with an admin's or the
//   company's rights.
// - Text in a mail steering a call: a lookup's tool is one a skill of the
//   person names and whose class only reads, its input is built here from
//   who wrote (`lookupInputOf`), never by a model; it is signed read-only,
//   so connect refuses anything else. Only a press signs a side effect.
// - A reply to the wrong people: who it goes to comes from the thread's
//   own latest message as the mailbox has it now, never from a model, and
//   is shown on the card before the press. The page may only choose among
//   those people (send.ts `recipientsFor`). The connector
//   refuses a recipient who isn't on that message (Microsoft), and the
//   thread's headers come from the same read (Google).
// - Sending twice: one key for each state of a thread and each attempt
//   (`replyKeyOf`), whatever the words, so a press repeated while the
//   first is under way, or after its answer was lost, never sends again.
// - The audit log: connect records each call, with the person it acts for,
//   in the transaction that keeps its answer.

/** Someone's address as it compares, in lower case, or null for what doesn't parse as one. */
export const addressIn = (value: string | null | undefined): string | null => {
  const parsed = z.email().max(254).safeParse(value?.trim());
  return parsed.success ? parsed.data.toLowerCase() : null;
};

/** A personal mailbox and calendar suite Home can call. */
export interface HomeSuite {
  connectionId: ConnectionId;
  provider: "google" | "microsoft";
  /** The address of its mailbox. */
  mailbox: string;
  primary?: boolean;
}

/** A tool a person's own connection offers them on Home. */
interface HomeTool {
  connectionId: ConnectionId;
  action: string;
  reads: boolean;
  /** Whether what it is given may reach others: so too while its class is unknown. */
  reachesOthers: boolean;
}

/** What a person's own connections offer Home now: only those they left on. */
export interface HomeReach {
  authority: Authority;
  /** Their own connections as connect holds them, those off for Home too. */
  owners: readonly ConnectionOwner[];
  /** The connections that are on for Home. */
  connections: ReadonlySet<string>;
  /**
   * Every address they send from, in lower case, at a connection that is
   * off too: a reply never goes to the person themself.
   */
  own: ReadonlySet<string>;
  suites: HomeSuite[];
  tools: HomeTool[];
  /** What their skills' needs are met against (skill-needs.ts). */
  held: HeldCapabilities;
}

/** The authority every call of `personId`'s Home is made with. */
export const homeAuthority = (personId: string): Authority =>
  chatAuthority({ agentId: chatAgentId, personId });

/** The suite `owner` is, when Home can use its mail and calendar. */
export const suiteOf = (
  owner: Pick<
    ConnectionOwner,
    "id" | "source" | "provider" | "accountEmail" | "accountName"
  >
): HomeSuite | null => {
  const { source, provider } = owner;
  const mailbox = [owner.accountEmail, owner.accountName].find(
    (address) => z.email().max(254).safeParse(address).success
  );
  return source === "native" &&
    (provider === "google" || provider === "microsoft") &&
    typeof mailbox === "string"
    ? {
        connectionId: connectionIdSchema.parse(owner.id),
        provider,
        mailbox,
        primary: mailbox === owner.accountEmail,
      }
    : null;
};

/**
 * Of `owners`, the addresses `personId` sends from at each that is their
 * own, by connection, in lower case: its account's name and email, the
 * addresses its mailbox receives at and those it may send as, as connect
 * keeps them, each only if it parses as an address.
 */
export const ownAddressesOf = (
  personId: string,
  owners: readonly ConnectionOwner[]
): Map<string, ReadonlySet<string>> =>
  new Map(
    owners.flatMap((owner) =>
      ownedBy(owner, personId)
        ? [
            [
              owner.id,
              new Set(
                [
                  owner.accountName,
                  owner.accountEmail,
                  ...owner.accountAddresses,
                  ...owner.accountSenders,
                ].flatMap((address) => addressIn(address) ?? [])
              ),
            ] as const,
          ]
        : []
    )
  );

/**
 * Tells whether an address is at one of the company's domains, or one below
 * them: those people sign in at and those of `own`, a person's own addresses.
 */
export const companyAddresses = (
  env: Env,
  own: Iterable<string | null>
): ((address: string) => boolean) => {
  const domains = [
    ...(signInConfig(env)?.domains ?? []),
    ...[...own].flatMap((each) => addressIn(each)?.split("@")[1] ?? []),
  ];
  return (address) => {
    const domain = address.split("@")[1] ?? "";
    return domains.some(
      (each) => domain === each || domain.endsWith(`.${each}`)
    );
  };
};

/**
 * Every tool `owner`'s connection names, but the paid ones
 * (`ConnectionOwner.paidTools`): Home has no word for what a call costs, so
 * it looks nothing up with one and offers none to press. Connect refuses
 * one called from here all the same (its calls/call.ts `requireAllowedEffect`).
 */
const toolsOf = (owner: ConnectionOwner) =>
  (owner.source === "native"
    ? [...(nativeClasses.get(owner.provider)?.keys() ?? [])]
    : Object.keys(owner.toolClasses ?? {})
  )
    .filter((action) => owner.paidTools?.includes(action) !== true)
    .map((action) => ({ connectionId: owner.id, action }));

/**
 * What `person`'s Home may call now: their own active connections of
 * entries no admin hid that are on for Home (`connections`, when the caller
 * read them already), each with the tools the gate lets it call
 * (connections/tool-classes.ts). A listing only: every call is checked again.
 */
export const readHomeReach = async (
  env: Env,
  person: Omit<Identity, "expiresAt">,
  connections?: HomeConnections
): Promise<HomeReach> => {
  const authority = homeAuthority(person.userId);
  const { usable, enabled } =
    connections ?? (await homeConnectionsOf(env, person));
  const found = await connectionOwnersOf(env, [...usable.keys()]);
  const theirs = found.filter(
    (owner) => owner.status === "active" && ownedBy(owner, person.userId)
  );
  const owners = theirs.filter(({ id }) =>
    enabled.has(connectionIdSchema.parse(id))
  );

  const [others, on] = await Promise.all([
    toolsClassedOn(
      env,
      new Map(owners.map((owner) => [owner.id, owner])),
      owners.filter((owner) => !toSuite(owner)).flatMap(toolsOf)
    ),
    classesOn(env),
  ]);
  const onHome = (owner: ConnectionOwner, action: string): boolean => {
    if (!toSuite(owner)) {
      return others.has(toolKey({ connectionId: owner.id, action }));
    }
    const toolClass = checkedClassOf(owner.provider, action);
    return (
      toolClass !== undefined && toolClass !== "never" && on.includes(toolClass)
    );
  };
  const tools = owners.flatMap((owner) =>
    toolsOf(owner)
      .filter(
        ({ action }) =>
          classOf(owner, action) !== "never" && onHome(owner, action)
      )
      .map(({ action }) => ({
        connectionId: connectionIdSchema.parse(owner.id),
        action,
        reads: readsOnly(owner, action),
        reachesOthers:
          (classOf(owner, action) ?? "reach-others") === "reach-others",
      }))
  );
  return {
    authority,
    owners: theirs,
    connections: new Set(owners.map(({ id }) => id)),
    own: new Set([
      ...[...ownAddressesOf(person.userId, theirs).values()].flatMap((each) => [
        ...each,
      ]),
      // Theirs too where no mailbox of it is connected.
      ...[person.email].flatMap((each) => addressIn(each) ?? []),
    ]),
    suites: owners.flatMap((owner) => suiteOf(owner) ?? []),
    tools,
    held: heldOn(owners, tools),
  };
};

/** One call of a person's Home, its answer as JSON. */
export const homeCall = async (
  env: Env,
  {
    personId,
    connectionId,
    action,
    input,
    files,
    press,
    beforeSend,
  }: {
    personId: string;
    connectionId: ConnectionId;
    action: string;
    input: Record<string, unknown>;
    files?: ReplyFiles | undefined;
    /** The key of what the person pressed; null for a lookup. */
    press: string | null;
    beforeSend?: () => Promise<void>;
  }
): Promise<unknown> => {
  const call = press === null ? { action } : { action, idempotencyKey: press };
  const { capability } = await signedHomeCall(
    env,
    { authority: homeAuthority(personId), connectionId, press: press !== null },
    call
  );
  await beforeSend?.();
  const { output, pending } = await env.CONNECT.call({
    capability,
    connectionId,
    ...call,
    input: z
      .json()
      .parse(files ? { ...input, attachments: files.entries } : input),
    ...(files ? { attachments: files.bytes } : {}),
  });
  if (pending !== undefined) {
    // Connect holds nothing of Home's: an answer that says so did nothing.
    throw connectErrors.create("connect.action_failed");
  }
  return JSON.parse(output);
};

/** A cached signature still needs the inbox read permission. The feed
 * and send already checked the mailbox is active, personal and enabled. */
export const requireSignatureRead = async (
  env: Env,
  personId: string,
  connectionId: ConnectionId
) => {
  await requireToolClassOn(
    env,
    homeAuthority(personId),
    { type: "connection", connectionId },
    homeReadPermission(homeSignatureRead),
    { onHome: true }
  );
};

/** Read only the primary signature. Parse bounded HTML with the same parser
 * as Calendar. Mail is sent as text, never with remote images or markup. */
export const gmailSignature = async (
  env: Env,
  personId: string,
  connectionId: ConnectionId
): Promise<string | null> => {
  const html = z
    .string()
    .max(20_000)
    .nullable()
    .parse(
      await homeCall(env, {
        personId,
        connectionId,
        action: homeSignatureRead,
        input: {},
        press: null,
      })
    );
  if (html === null || html === "") {
    return null;
  }
  // Imported here, as it pulls in an HTML parser only a signature needs.
  const { htmlToPlainText } = await import("./html-text.ts");
  const text = htmlToPlainText(html, true)
    .toWellFormed()
    .split("\n")
    .map((line) =>
      line
        .replaceAll(/[\p{Cc}\p{Bidi_Control}]/gu, "")
        .replaceAll(/\s+/gu, " ")
        .trim()
    )
    .filter(Boolean)
    .join("\n");
  return text || null;
};

/** The signature `person`'s mailbox has for its mail; null for none, as always for Outlook, which gives none. */
export const mailboxSignature = async (
  env: Env,
  personId: string,
  { provider, connectionId }: Pick<HomeSuite, "provider" | "connectionId">
): Promise<string | null> =>
  provider === "google"
    ? await workspace(env, personalWorkspaceId(personId)).homeSignature(
        personId,
        connectionId
      )
    : null;

/** `body` as it goes out: with its mailbox's signature under it, where there is one. */
export const signed = (body: string, signature: string | null): string =>
  signature === null ? body : `${body}\n\n${signature}`;

/** The latest message of a thread as its mailbox has it now. */
export interface LatestMessage {
  /** The message, at its provider. */
  id: string;
  /** The same message however its provider files it. */
  identity: string;
  at: number;
  /** Whether the person sent it. */
  own: boolean;
  from: string | null;
  replyTo: string[];
  to: string[];
  cc: string[];
  subject: string;
  /** Its Message-ID and those before it (Google). */
  messageId: string | null;
  references: string[];
  /** Whether it names someone whose address can't be read, so nobody knows who else has it. */
  unreadable: boolean;
  /** Everyone on each message of the thread, by when it came. */
  conversation: { at: number; people: string[] }[];
}

const gmailThreadSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      labelIds: z.array(z.string()).nullish(),
      internalDate: z.string().nullish(),
      payload: z
        .object({
          headers: z
            .array(z.object({ name: z.string(), value: z.string() }))
            .nullish(),
        })
        .nullish(),
    })
  ),
});

const graphRecipient = z
  .object({
    emailAddress: z.object({ address: z.string().nullish() }).nullish(),
  })
  .nullish();

const graphMessagesSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      internetMessageId: z.string().nullish(),
      subject: z.string().nullish(),
      isDraft: z.boolean().nullish(),
      receivedDateTime: z.string().nullish(),
      from: graphRecipient,
      replyTo: z.array(graphRecipient).nullish(),
      toRecipients: z.array(graphRecipient).nullish(),
      ccRecipients: z.array(graphRecipient).nullish(),
    })
  ),
});

const graphAddresses = (
  people: readonly z.output<typeof graphRecipient>[] | null | undefined
): string[] =>
  (people ?? []).flatMap(
    (each) => addressIn(each?.emailAddress?.address) ?? []
  );

/** `addresses` as Graph takes the people of a message. */
const asGraph = (addresses: readonly string[]) =>
  addresses.map((address) => ({ emailAddress: { address } }));

/** Mailbox folders whose messages are no part of a conversation. */
const notSent: ReadonlySet<string> = new Set(["DRAFT", "TRASH", "SPAM"]);

/** The shape of a Message-ID a reply may name, as the Gmail connector takes it (its `messageIdArg`). */
const messageIdShape = /^<[!-;=?A-~]+@[!-;=?A-~]+>$/u;

/**
 * The last of `messages`, or the person's own before it when only absence
 * notices came since, which answer nothing.
 */
const lastOf = <T>(
  messages: readonly T[],
  isOwn: (message: T) => boolean,
  subjectOf: (message: T) => string
): T | undefined => {
  const written = messages.findLast(
    (message) => !automaticSubject(subjectOf(message))
  );
  return written !== undefined && isOwn(written) ? written : messages.at(-1);
};

const latestOnGmail = async (
  output: unknown
): Promise<Omit<LatestMessage, "own"> & { sent: boolean }> => {
  const { messages } = gmailThreadSchema.parse(output);
  const kept = messages.filter(
    ({ labelIds }) => !(labelIds ?? []).some((label) => notSent.has(label))
  );
  type Message = (typeof kept)[number];
  const headerOf = ({ payload }: Message, wanted: string): string =>
    payload?.headers?.find(({ name }) => name.toLowerCase() === wanted)
      ?.value ?? "";
  const isSent = ({ labelIds }: Message) => (labelIds ?? []).includes("SENT");
  const latest = lastOf(kept, isSent, (message) =>
    headerOf(message, "subject")
  );
  if (latest === undefined) {
    throw connectErrors.create("connect.action_failed");
  }
  // Imported here, as it pulls in a mail parser core doesn't start with.
  const { addressesOf } =
    await import("@grasp-os/runtime/connector/mail-addresses");
  const header = (wanted: string, message = latest): string =>
    headerOf(message, wanted);
  const named = (wanted: string, message = latest) =>
    addressesOf(header(wanted, message)).map(({ address }) =>
      addressIn(address)
    );
  const people = (wanted: string, message = latest): string[] =>
    named(wanted, message).filter((address) => address !== null);
  const messageId = header("message-id").trim();
  return {
    id: latest.id,
    identity: latest.id,
    at: Number(latest.internalDate ?? Number.NaN),
    sent: isSent(latest),
    from: people("from")[0] ?? null,
    replyTo: people("reply-to"),
    to: people("to"),
    cc: people("cc"),
    unreadable: ["from", "reply-to", "to", "cc"].some((name) => {
      const each = named(name);
      return (
        header(name).trim() !== "" && (each.length === 0 || each.includes(null))
      );
    }),
    subject: header("subject"),
    messageId: messageId === "" ? null : messageId,
    // One an old client garbled is left out: the rest still keep the thread.
    references: (header("references").match(/<[^<>\s]+>/gu) ?? []).filter(
      (id) => id.length >= 5 && id.length <= 512 && messageIdShape.test(id)
    ),
    conversation: kept.map((message) => ({
      at: Number(message.internalDate ?? Number.NaN),
      people: ["from", "to", "cc"].flatMap((name) => people(name, message)),
    })),
  };
};

const latestOnGraph = (
  output: unknown,
  own: ReadonlySet<string>
): Omit<LatestMessage, "own"> => {
  // The latest first.
  const kept = graphMessagesSchema
    .parse(output)
    .items.filter(({ isDraft }) => isDraft !== true);
  type Message = (typeof kept)[number];
  const isOwn = ({ from }: Message) =>
    own.has(addressIn(from?.emailAddress?.address) ?? "");
  const identityOf = (message: Message | undefined) =>
    message?.internetMessageId?.trim() ?? "";
  const last = lastOf(kept.toReversed(), isOwn, ({ subject }) => subject ?? "");
  const identity = identityOf(last);
  // Of one of theirs that came to themselves too, the one they sent.
  const latest =
    last !== undefined && isOwn(last)
      ? kept.findLast((message) => identityOf(message) === identity)
      : last;
  if (latest === undefined || identity === "") {
    // Without it, whether a later read gives the same message can't be told.
    throw connectErrors.create("connect.action_failed");
  }
  const from = addressIn(latest.from?.emailAddress?.address);
  return {
    id: latest.id,
    // Its `id` changes when it is moved to another folder; this never does.
    identity,
    at: Date.parse(latest.receivedDateTime ?? ""),
    from,
    replyTo: graphAddresses(latest.replyTo),
    to: graphAddresses(latest.toRecipients),
    cc: graphAddresses(latest.ccRecipients),
    unreadable: [
      latest.from,
      ...(latest.replyTo ?? []),
      ...(latest.toRecipients ?? []),
      ...(latest.ccRecipients ?? []),
    ].some(
      (each) =>
        each !== null &&
        each !== undefined &&
        addressIn(each.emailAddress?.address) === null
    ),
    subject: latest.subject ?? "",
    messageId: null,
    references: [],
    conversation: kept.map((message) => ({
      at: Date.parse(message.receivedDateTime ?? ""),
      people: graphAddresses([
        message.from,
        ...(message.toRecipients ?? []),
        ...(message.ccRecipients ?? []),
      ]),
    })),
  };
};

/** A tool's failure, with what its connector said of it. */
const failedOutputSchema = z.object({
  details: z.object({ output: z.string() }),
});

/** A connector's word that the fault is in the one item asked for (`ToolErrorCode`). */
const itemFaultSchema = z.object({
  error: z.object({ code: z.enum(["invalid", "not_found", "gone"]) }),
});

/**
 * Whether `error`, of reading one thread (`latestOf`), is that thread's
 * alone: its provider has no such thread or refuses the request for it, or
 * what it answered holds no message to answer. Anything else (the provider
 * is down or limits its rate, the connection stopped working, its reading
 * is switched off, connect failed) is the mailbox's, and meets every other
 * thread of it too.
 */
export const isThreadsOwn = (error: unknown): boolean => {
  const code = connectErrors.codeOf(error);
  if (error instanceof z.ZodError || code === "connect.answer_too_large") {
    return true;
  }
  if (code !== "connect.action_failed") {
    return false;
  }
  const { data } = failedOutputSchema.safeParse(error);
  // With no word of a connector's, it is `latestOf`'s own.
  if (data === undefined) {
    return true;
  }
  try {
    return itemFaultSchema.safeParse(JSON.parse(data.details.output)).success;
  } catch {
    return false;
  }
};

/** The latest message of `thread` in `suite`'s mailbox, read now: no draft, nothing thrown away. */
export const latestOf = async (
  env: Env,
  personId: string,
  suite: HomeSuite,
  thread: string,
  own: ReadonlySet<string>
): Promise<LatestMessage> => {
  const { connectionId, mailbox } = suite;
  if (suite.provider === "google") {
    const { sent, ...latest } = await latestOnGmail(
      await homeCall(env, {
        personId,
        connectionId,
        action: "gmail.users.threads.get",
        input: { userId: mailbox, id: thread },
        press: null,
      })
    );
    return { ...latest, own: sent };
  }
  const latest = latestOnGraph(
    await homeCall(env, {
      personId,
      connectionId,
      action: "users.messages.list",
      input: { mailbox, conversationId: thread },
      press: null,
    }),
    own
  );
  return { ...latest, own: latest.from !== null && own.has(latest.from) };
};

/**
 * Who a reply to `latest` goes to: whom it asks to answer, or else its
 * sender, and after the person's own message whom that went to; with
 * `all`, also everyone else on it but the person themself (`own`); and
 * with `introduced`, the introducer in Bcc and the people they introduced
 * in To. One with more people than a mail takes goes to its sender alone.
 * Null when it names nobody to answer.
 */
export const recipientsOf = (
  latest: Pick<LatestMessage, "from" | "own" | "replyTo" | "to" | "cc">,
  own: ReadonlySet<string>,
  { all, introduced }: { all: boolean; introduced: boolean }
): HomeRecipients | null => {
  const asked = (latest.own ? latest.to : latest.replyTo).filter(
    (address) => !own.has(address)
  );
  const senders = [
    ...new Set(
      asked.length > 0 || latest.own
        ? asked
        : [latest.from].filter((one) => one !== null)
    ),
  ];
  if (senders.length === 0 || senders.length > maxReplyRecipients) {
    return null;
  }
  const plain = { to: senders, cc: [], bcc: [] };
  if (!all && !introduced) {
    return plain;
  }
  const rest = (addresses: readonly string[], taken: readonly string[]) =>
    [...new Set(addresses)].filter(
      (address) => !own.has(address) && !taken.includes(address)
    );
  const others = rest(latest.to, senders);
  const copied = rest(latest.cc, [...senders, ...others]);
  if (
    senders.length + others.length > maxReplyRecipients ||
    copied.length > maxReplyRecipients
  ) {
    return plain;
  }
  return introduced && others.length > 0
    ? { to: others, cc: copied, bcc: senders }
    : { to: [...senders, ...others], cc: copied, bcc: [] };
};

/** The key a reply to `latest` is sent with, the `attempt`-th after sends that surely failed. */
const replyKeyOf = async (
  personId: string,
  suite: HomeSuite,
  thread: string,
  latest: LatestMessage,
  attempt: number
): Promise<string> =>
  `home-reply:${await sha256Hex(
    JSON.stringify([
      personId,
      suite.connectionId,
      thread,
      latest.identity,
      attempt,
    ])
  )}`;

/** The tool a reply from `suite` goes through. */
export const sendActionOf = ({
  provider,
}: Pick<HomeSuite, "provider">):
  | "gmail.users.messages.send"
  | "users.messages.reply" =>
  provider === "google" ? "gmail.users.messages.send" : "users.messages.reply";

/** Most earlier messages a reply names, the latest of them, as the mail tool takes. */
const referencesMax = 100;

/** Sends `body` as the person's reply to `latest`, in its thread, to exactly `recipients`. */
export const sendInThread = async (
  env: Env,
  personId: string,
  suite: HomeSuite,
  {
    thread,
    latest,
    recipients,
    body,
    files,
    attempt,
  }: {
    thread: string;
    latest: LatestMessage;
    recipients: HomeRecipients;
    body: string;
    files: ReplyFiles | undefined;
    attempt: number;
  }
): Promise<void> => {
  const press = await replyKeyOf(personId, suite, thread, latest, attempt);
  const { connectionId, mailbox } = suite;
  if (suite.provider === "google") {
    const { messageId } = latest;
    if (messageId === null) {
      // Without it no reply can go in the thread.
      throw connectErrors.create("connect.action_failed");
    }
    await homeCall(env, {
      personId,
      connectionId,
      action: sendActionOf(suite),
      files,
      input: {
        userId: mailbox,
        subject: /^re\s?:/iu.test(latest.subject)
          ? latest.subject
          : `Re: ${latest.subject}`,
        body,
        ...recipients,
        threadId: thread,
        inReplyTo: messageId,
        references: [
          ...latest.references.filter((each) => each !== messageId),
          messageId,
        ].slice(-referencesMax),
      },
      press,
    });
    return;
  }

  await homeCall(env, {
    personId,
    connectionId,
    action: sendActionOf(suite),
    files,
    input: {
      mailbox,
      message: latest.id,
      // Whose replies may reach more than the sender: one with a Cc always
      // is to all, whoever it names.
      replyAll:
        recipients.cc.length > 0 ||
        [...recipients.to, ...recipients.bcc].some(
          (address) =>
            address !== latest.from && !latest.replyTo.includes(address)
        ),
      toRecipients: asGraph(recipients.to),
      ccRecipients: asGraph(recipients.cc),
      bccRecipients: asGraph(recipients.bcc),
      body,
    },
    press,
  });
};

/** A time the person's calendar is taken, or one offered, in milliseconds. */
export interface TimeSpan {
  start: number;
  end: number;
}

/** Most pages of one calendar read for one look at free time. */
const busyPagesMax = 4;

export const busySpans = (
  bounds: { start: string; end: string }[],
  zone: string
): TimeSpan[] => {
  const at = (value: string) =>
    value.length === 10 ? dayStart(value, zone) : Date.parse(value);
  return bounds.map(({ start, end }) => ({ start: at(start), end: at(end) }));
};

/**
 * When one calendar of `provider` is taken between `from` and `until`,
 * page by page as `read` answers them: an event that leaves the time free
 * takes none, one lasting all day takes the company's day. Throws when it
 * can't be read whole, so no time is ever taken for free because a read
 * failed.
 */
export const readBusyTimes = async (
  provider: HomeSuite["provider"],
  { from, until }: { from: Date; until: Date },
  timeZone: string,
  read: (
    action: string,
    input: Record<string, number | string>
  ) => Promise<ReturnType<typeof busyOn>>
): Promise<TimeSpan[]> => {
  const busy: TimeSpan[] = [];
  let next: string | null = null;
  for (let page = 0; page < busyPagesMax; page += 1) {
    const answer: ReturnType<typeof busyOn> =
      provider === "google"
        ? // oxlint-disable-next-line no-await-in-loop -- each page names the next
          await read("calendar.calendars.primary.events.list", {
            timeMin: from.toISOString(),
            timeMax: until.toISOString(),
            maxResults: 100,
            ...(next === null ? {} : { pageToken: next }),
          })
        : // oxlint-disable-next-line no-await-in-loop -- each page names the next
          await read("me.calendarView.list", {
            startDateTime: from.toISOString(),
            endDateTime: until.toISOString(),
            top: 50,
            ...(next === null ? {} : { next }),
          });
    busy.push(...busySpans(answer.busy, timeZone));
    ({ next } = answer);
    if (next === null) {
      if (busy.some(({ start, end }) => !(start <= end))) {
        throw connectErrors.create("connect.action_failed");
      }
      return busy;
    }
  }
  throw connectErrors.create("connect.answer_too_large");
};

/** When the own calendars of `suites` are taken in `window` (`readBusyTimes`). */
export const busyTimesOf = async (
  env: Env,
  personId: string,
  suites: readonly HomeSuite[],
  window: { from: Date; until: Date },
  timeZone: string
): Promise<TimeSpan[]> => {
  const read = await Promise.all(
    suites.map(
      async ({ provider, connectionId }) =>
        await readBusyTimes(provider, window, timeZone, async (action, input) =>
          busyOn(
            provider,
            await homeCall(env, {
              personId,
              connectionId,
              action,
              input,
              press: null,
            })
          )
        )
    )
  );
  return read.flat();
};

/** Whether `slot` overlaps any of `busy`. */
export const isTaken = (slot: TimeSpan, busy: readonly TimeSpan[]): boolean =>
  busy.some(({ start, end }) => start < slot.end && slot.start < end);

/**
 * Whether times a draft offers can still be: all of them to come, and free
 * in what `read` finds taken. One look over all of them: a draft offers
 * none further apart than was read ahead for it. `read` answers null when
 * the calendars couldn't be read, so no time is taken for free by that.
 */
export const offerStands = async (
  slots: readonly { start: string; end: string }[],
  now: Date,
  read: (window: { from: Date; until: Date }) => Promise<TimeSpan[] | null>
): Promise<"free" | "taken" | "unread"> => {
  const spans = slots.map(({ start, end }) => ({
    start: Date.parse(start),
    end: Date.parse(end),
  }));
  if (spans.some(({ start }) => start <= now.getTime())) {
    return "taken";
  }
  const taken = await read({
    from: new Date(Math.min(...spans.map(({ start }) => start))),
    until: new Date(Math.max(...spans.map(({ end }) => end))),
  });
  if (taken === null) {
    return "unread";
  }
  return spans.some((slot) => isTaken(slot, taken)) ? "taken" : "free";
};

/** When Home offers a meeting: on the hour, in a working day. */
const offered = { cron: "0 9-16 * * 1-5", lengthMs: 30 * 60 * 1000 };

/** How far ahead Home offers a meeting, and how soon at the earliest. */
export const offerWindow = {
  ahead: 8 * 24 * 60 * 60 * 1000,
  soonest: 2 * 60 * 60 * 1000,
};

/** Most free times a draft chooses from. */
const offersMax = 8;

/**
 * Times after `now` that `busy` leaves free, in working hours in
 * `timeZone`, spread over the days: a morning's and an afternoon's first.
 */
export const freeSlotsOf = (
  busy: readonly TimeSpan[],
  now: Date,
  timeZone: string
): { start: string; end: string }[] => {
  const local = new Intl.DateTimeFormat("en-US", {
    timeZone,
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h12",
  });
  const free: { start: string; end: string }[] = [];
  const halves = new Set<string>();
  const until = now.getTime() + offerWindow.ahead;
  let at = nextScheduledRun(
    { cron: offered.cron, timeZone },
    new Date(now.getTime() + offerWindow.soonest)
  );
  while (
    at !== undefined &&
    at.getTime() + offered.lengthMs <= until &&
    free.length < offersMax
  ) {
    const slot = { start: at.getTime(), end: at.getTime() + offered.lengthMs };
    const half = local
      .formatToParts(at)
      .filter(({ type }) => type === "day" || type === "dayPeriod")
      .map(({ value }) => value)
      .join(" ");
    if (!halves.has(half) && !isTaken(slot, busy)) {
      halves.add(half);
      free.push({
        start: new Date(slot.start).toISOString(),
        end: new Date(slot.end).toISOString(),
      });
    }
    at = nextScheduledRun({ cron: offered.cron, timeZone }, at);
  }
  return free;
};

/** Free times as a draft reads them: the instant, and how it reads where the person works. */
export const readableSlots = (
  slots: readonly { start: string; end: string }[],
  timeZone: string,
  locale = "en-GB"
) => {
  const local = new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  return slots.map((slot) => ({
    ...slot,
    local: local.format(new Date(slot.start)),
  }));
};

/** A tool's input schema, as far as a lookup fills one in. */
const inputSchema = z.object({
  properties: z.record(z.string(), z.unknown()).default({}),
  required: z.array(z.string()).default([]),
});

/** One field of a tool's input, as far as a lookup fills it in: none of it when it isn't said so. */
const fieldOf = (said: unknown) =>
  z
    .object({
      type: z.unknown(),
      default: z.unknown(),
      const: z.unknown(),
      enum: z.array(z.unknown()),
    })
    .partial()
    .safeParse(said).data ?? {};

/** What a lookup's search words are called in an input. */
const searchWords = new Set([
  "query",
  "q",
  "search",
  "searchquery",
  "searchterm",
  "term",
  "text",
  "keyword",
  "name",
]);

/** The check of an input against `schema`, a tool's JSON Schema as text. Throws for one Zod can't read. */
export const inputCheckOf = (schema: string): z.ZodType => {
  const json = z.record(z.string(), z.unknown()).parse(JSON.parse(schema));
  // SAFETY: `fromJSONSchema` walks whatever object it is given, and throws
  // on a keyword it doesn't know.
  return z.fromJSONSchema(json);
};

/**
 * The input a lookup of `words` gives a tool whose input is `schema` (JSON
 * Schema, as text), beside the `fixed` input its skill gives it, or null
 * when the tool takes no search words, or needs anything neither the skill
 * nor the schema says: nothing is guessed, and no model fills it in.
 */
export const lookupInputOf = (
  schema: string,
  words: string,
  fixed: Readonly<Record<string, unknown>> = {}
): Record<string, unknown> | null => {
  let parsed: z.output<typeof inputSchema>;
  let accepts: z.ZodType;
  try {
    parsed = inputSchema.parse(JSON.parse(schema));
    accepts = inputCheckOf(schema);
  } catch {
    return null;
  }
  const { properties, required } = parsed;
  const field = Object.entries(properties).find(
    ([name, said]) =>
      fieldOf(said).type === "string" &&
      searchWords.has(name.toLowerCase().replaceAll(/[^a-z]/gu, ""))
  )?.[0];
  if (field === undefined) {
    return null;
  }
  const input: Record<string, unknown> = { ...fixed, [field]: words };
  for (const name of required) {
    if (!Object.hasOwn(input, name)) {
      const {
        default: usual,
        const: only,
        enum: each,
      } = fieldOf(properties[name]);
      input[name] = usual ?? only ?? (each?.length === 1 ? each[0] : undefined);
    }
  }
  return accepts.safeParse(input).success ? input : null;
};
