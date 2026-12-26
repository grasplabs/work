import { eventAbout, mailAbout } from "@grasp-os/runtime/connector";
import { addressesOf } from "@grasp-os/runtime/connector/mail-addresses";
import { fromBase64Url } from "@grasp-os/shared/encoding";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import type { BriefItem } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import PostalMime from "postal-mime";
import { z } from "zod";

import { addSource } from "../src/brain/index.ts";
import {
  askedAnd,
  consentCode,
  stephenGoogleUrl,
  stephenGraphUrl,
} from "./connect-providers.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import { acmeTenant, signInConfig } from "./sign-in-config.ts";
import { routed } from "./sign-in.ts";
import type { signedInApi } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// A person with a Gmail of their own on Home (home-mail.test.ts): the real
// connect behind core, Google's APIs as stephen-google-fake.ts answers
// them, and the same mail in the mailbox and in the person's Brain, where
// their own sync keeps it.

/** Whether the company lets Grasp write to others. */
export const reachingOthers = async (on: boolean): Promise<void> => {
  await env.DB.prepare(
    on
      ? "INSERT OR REPLACE INTO tool_class_settings (tool_class, who, teams, changed_by, changed_at) VALUES ('reach-others', 'everyone', '[]', 'test-admin', ?)"
      : "DELETE FROM tool_class_settings WHERE tool_class = 'reach-others' AND changed_at <= ?"
  )
    .bind(Date.now())
    .run();
};

type Person = Awaited<ReturnType<typeof signedInApi>>;

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** Sets or reads a mailbox in the test provider. */
const mailboxWorld = async (url: string, body?: unknown): Promise<Response> => {
  const fetcher = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(fetcher)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return await fetcher.fetch(
    url,
    body === undefined
      ? undefined
      : { method: "POST", body: JSON.stringify(body) }
  );
};

const google = async (body?: unknown) =>
  await mailboxWorld(stephenGoogleUrl, body);

/** What a person lets Grasp do at Google, all of it their consent asks for. */
const rights = [
  "openid",
  ...[
    "userinfo.email",
    "userinfo.profile",
    "gmail.readonly",
    "gmail.compose",
    "gmail.send",
    "gmail.modify",
    "calendar.events.readonly",
    "calendar.events",
    "calendar.calendarlist.readonly",
    "drive.readonly",
    "drive.file",
  ].map((right) => `https://www.googleapis.com/auth/${right}`),
].join(" ");

/** A mail in a person's mailbox. */
export interface Mail {
  thread: string;
  from: string;
  to?: string;
  cc?: string;
  replyTo?: string;
  /** Its References header, as the sender's mail program wrote it. */
  references?: string;
  autoSubmitted?: string;
  subject: string;
  body: string;
  /** How long ago it came, in minutes. */
  ago: number;
  /** Whether its mailbox says they sent it, by its From unless given: Outlook can't say (null) outside Sent Items. */
  sent?: boolean | null;
}

const sentSchema = z.object({
  writes: z.array(
    z.object({ method: z.string(), path: z.string(), body: z.string() })
  ),
});

const headersSchema = z.object({
  headers: z.array(z.object({ name: z.string(), value: z.string() })),
});

/** The text `base64` holds, over however many lines. */
const textOf = (base64: string): string =>
  new TextDecoder().decode(
    fromBase64Url(
      base64.replaceAll(/[\s=]/gu, "").replaceAll("+", "-").replaceAll("/", "_")
    )
  );

/** A header's value, its one encoded word (RFC 2047) read. */
const plain = (value: string): string => {
  const encoded = /^=\?UTF-8\?B\?(?<text>[^?]+)\?=$/u.exec(value)?.groups?.text;
  return encoded === undefined ? value : textOf(encoded);
};

/** `raw`, a mail as Gmail takes it, read: its headers in lower case, and its text. */
const readMail = (raw: string) => {
  const [head = "", ...rest] = new TextDecoder()
    .decode(fromBase64Url(raw))
    .split("\r\n\r\n");
  const headers = Object.fromEntries(
    head
      .replaceAll(/\r\n[ \t]/gu, " ")
      .split("\r\n")
      .map((line) => {
        const at = line.indexOf(":");
        return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()];
      })
  );
  const text = rest.join("\r\n\r\n").trim();
  return {
    to: headers.to,
    cc: headers.cc,
    bcc: headers.bcc,
    subject: plain(headers.subject ?? ""),
    inReplyTo: headers["in-reply-to"],
    references: headers.references,
    text:
      headers["content-transfer-encoding"] === "base64"
        ? textOf(text).replaceAll("\r\n", "\n")
        : text,
  };
};

/** `mail`, come at `at` to `mailbox`, in `person`'s Brain, as the sync of `connectionId` keeps it. */
export const syncedMail = async (
  person: Person,
  connectionId: string,
  mailbox: string,
  {
    id,
    at,
    mail: {
      thread,
      from,
      to = mailbox,
      subject: about,
      body,
      autoSubmitted,
      sent = from === mailbox,
    },
    bodyLength = body.length,
  }: { id: string; at: number; mail: Mail; bodyLength?: number }
): Promise<void> => {
  const [sender] = addressesOf(from);
  const facts = mailAbout(
    {
      at,
      title: about,
      thread,
      sent,
      inInbox: from !== mailbox,
      category: null,
      from: sender?.address ?? null,
      fromName: sender?.name ?? null,
      link: null,
      bodyLength,
      to: to.split(", "),
    },
    autoSubmitted === undefined
      ? []
      : [{ name: "Auto-Submitted", value: autoSubmitted }]
  );
  if (facts === undefined) {
    throw new Error("A mail with a time has facts");
  }
  await addSource(env, {
    source: { producer: "sync", id: `${connectionId}/1/${id}` },
    change: crypto.randomUUID(),
    text: `${about.slice(0, syncItemLimits.titleLength)}\n\nFrom: ${from}\nTo: ${to}\nSubject: ${about}\n\n${body}`,
    readers: { kind: "owner", personId: person.userId },
    group: { producer: "sync", id: connectionId },
    about: facts,
  });
};

type EventRead = Parameters<typeof eventAbout>[0];

/** A meeting in the calendar of `connectionId`, as its sync keeps it for `person`. */
export const syncedMeeting = async (
  person: Person,
  connectionId: string,
  {
    from,
    until,
    ...read
  }: Pick<EventRead, "attendees" | "title"> &
    Partial<Pick<EventRead, "myResponse" | "organizer">> & {
      from: Date;
      until: Date;
    }
): Promise<void> => {
  const about = eventAbout({
    at: from.getTime(),
    end: until.getTime(),
    allDay: false,
    html: false,
    bodyLength: 0,
    organizer: null,
    pending: false,
    myResponse: null,
    joinUrl: null,
    eventUrl: null,
    location: null,
    ...read,
  });
  await addSource(env, {
    source: {
      producer: "sync",
      id: `${connectionId}/1/${crypto.randomUUID()}`,
    },
    change: crypto.randomUUID(),
    text: `${read.title}\n\n`,
    readers: { kind: "owner", personId: person.userId },
    group: { producer: "sync", id: connectionId },
    ...(about === undefined ? {} : { about }),
  });
};

/**
 * `person`'s own Gmail, connected by their own consent, on their Home. Its
 * mail comes so long before `clock`: the moment it is received, unless a
 * test runs Home at a time of its own.
 */
export const ownGmail = async (person: Person, clock?: Date) => {
  // Their own account: the address they sign in with.
  const [subject = ""] = String(person.person.email).toLowerCase().split("@");
  const mailbox = `${subject}@acme.test`;
  const { url } = await person.api.connections.start({
    provider: "google",
    scope: "personal",
  });
  const asked = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(asked, signInConfig.google.hostedDomain, subject, rights),
    state: asked.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const listed = await person.api.connections.list();
  const connection = listed.find(({ accountName }) => accountName === mailbox);
  if (connection === undefined) {
    throw new Error("Expected the person's Gmail");
  }
  const { id: connectionId } = connection;
  const messages: Record<string, unknown>[] = [];
  const world: {
    mailbox: string;
    signature?: string;
    events: unknown[];
    messages: unknown[];
    down: number | null;
  } = {
    mailbox,
    events: [],
    messages,
    down: null,
  };
  const set = async () => {
    await google(world);
  };
  await set();

  /** The Message-ID of each mail, by its conversation, the latest. */
  const latest = new Map<string, string>();

  return {
    connectionId,
    setSignature: async (signature: string) => {
      world.signature = signature;
      await set();
    },
    mailbox,
    /** The Message-ID of the latest mail of `thread`. */
    latestId: (thread: string) => latest.get(thread),
    /** A mail arrives: in the mailbox, and, unless `unsynced`, in their Brain. */
    receive: async (
      {
        thread,
        from,
        to = mailbox,
        cc,
        replyTo,
        references,
        autoSubmitted,
        subject: about,
        body,
        ago,
        sent,
      }: Mail,
      { unsynced = false } = {}
    ): Promise<void> => {
      const at = (clock?.getTime() ?? Date.now()) - ago * 60_000;
      const id = `m-${crypto.randomUUID()}`;
      latest.set(thread, `<${id}@mail.test>`);
      messages.push({
        id,
        threadId: thread,
        labelIds: from === mailbox ? ["SENT"] : ["INBOX"],
        internalDate: String(at),
        payload: {
          mimeType: "text/plain",
          headers: [
            ["From", from],
            ...(autoSubmitted === undefined
              ? []
              : [["Auto-Submitted", autoSubmitted]]),
            ["To", to],
            ...(cc === undefined ? [] : [["Cc", cc]]),
            ...(replyTo === undefined ? [] : [["Reply-To", replyTo]]),
            ...(references === undefined ? [] : [["References", references]]),
            ["Subject", about],
            ["Message-ID", `<${id}@mail.test>`],
          ].map(([name, value]) => ({ name, value })),
        },
      });
      await set();
      if (unsynced) {
        return;
      }
      await syncedMail(person, connectionId, mailbox, {
        id,
        at,
        mail: {
          thread,
          from,
          to,
          subject: about,
          body,
          ago,
          ...(autoSubmitted === undefined ? {} : { autoSubmitted }),
          ...(sent === undefined ? {} : { sent }),
        },
      });
    },
    /** Their calendar holds these from now on. */
    calendar: async (
      events: readonly { start: string; end: string }[]
    ): Promise<void> => {
      world.events = events.map(({ start, end }, index) => ({
        id: `event-${index}`,
        status: "confirmed",
        summary: "Taken",
        start: { dateTime: start },
        end: { dateTime: end },
      }));
      await set();
    },
    /** The latest mail of `thread` names `cc` in Cc from the next read of the calendar on. */
    readdressedAfterCalendar: async (
      thread: string,
      cc: string
    ): Promise<void> => {
      const messageId = latest.get(thread);
      await google({
        ...world,
        messagesAfterEvents: messages.map((message) => {
          const { headers } = headersSchema.parse(message.payload);
          return headers.some(({ value }) => value === messageId)
            ? {
                ...message,
                payload: {
                  headers: headers.map((header) =>
                    header.name === "Cc" ? { ...header, value: cc } : header
                  ),
                },
              }
            : message;
        }),
      });
    },
    /** Google fails the next read of the conversation `thread`: it refuses it, or by `status`. */
    failRead: async (thread: string, status = 400): Promise<void> => {
      await google({ failNext: thread, failStatus: status });
    },
    /** Google fails every request for the mailbox by `status`; null once it answers again. */
    down: async (status: number | null): Promise<void> => {
      world.down = status;
      await set();
    },
    /**
     * Google fails the next mail sent from this mailbox, never another's:
     * after taking it (a lost answer), or refusing it.
     */
    failSend: async (how: "lost" | "refused"): Promise<void> => {
      await google({
        failNext: `${encodeURIComponent(mailbox)}/messages/send`,
        failStatus: how === "lost" ? 503 : 400,
      });
    },
    /** The mails Google was given to send from this mailbox, in order. */
    sent: async () => {
      const answer = await google();
      const { writes } = sentSchema.parse(await answer.json());
      return writes
        .filter(({ path }) => decodeURIComponent(path).includes(mailbox))
        .map(({ body }) => {
          const { raw, threadId } = z
            .object({ raw: z.string(), threadId: z.string().optional() })
            .parse(JSON.parse(body));
          return { thread: threadId, ...readMail(raw) };
        });
    },
  };
};

/** One message in the person's own Outlook and in their synced mail; what they reply to it, as Graph was given it. */
export const ownOutlook = async (person: Person, mail: Mail) => {
  const subject = String(person.person.oid);
  const mailbox = `${subject}@acme.test`;
  const { url } = await person.api.connections.start({
    provider: "microsoft",
    scope: "personal",
  });
  const asked = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      asked,
      acmeTenant,
      subject,
      askedAnd(
        asked,
        "Mail.ReadWrite Mail.Send Mail.ReadWrite.Shared Mail.Send.Shared"
      )
    ),
    state: asked.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: person.session },
  });
  const accounts = await person.api.connections.list();
  const account = accounts.find((each) => each.accountName === mailbox);
  if (!account) {
    throw new Error("Expected the person's Outlook");
  }
  const id = `message${crypto.randomUUID()}`;
  const at = Date.now() - mail.ago * 60_000;
  const message = {
    id,
    conversationId: mail.thread,
    internetMessageId: `<${id}@mail.test>`,
    subject: mail.subject,
    receivedDateTime: new Date(at).toISOString(),
    from: { emailAddress: { address: mail.from } },
    toRecipients: [{ emailAddress: { address: mail.to ?? mailbox } }],
    ccRecipients:
      mail.cc === undefined ? [] : [{ emailAddress: { address: mail.cc } }],
  };
  // One they sent to themselves too is in their inbox as well, a moment later.
  const copy =
    mail.cc === mailbox ? { id: `${id}copy`, at: at + 2000 } : undefined;
  await mailboxWorld(stephenGraphUrl, {
    mailbox,
    messages: [
      ...(copy === undefined
        ? []
        : [
            {
              ...message,
              id: copy.id,
              receivedDateTime: new Date(copy.at).toISOString(),
            },
          ]),
      message,
    ],
  });
  await syncedMail(person, account.id, mailbox, { id, at, mail });
  if (copy !== undefined) {
    await syncedMail(person, account.id, mailbox, {
      ...copy,
      mail: { ...mail, sent: null },
    });
  }
  return async () => {
    const response = await mailboxWorld(stephenGraphUrl);
    const { writes } = sentSchema.parse(await response.json());
    return await Promise.all(
      writes
        .filter(({ path }) => path.endsWith(`/messages/${id}/reply`))
        .map(async ({ body }): Promise<unknown> =>
          body.startsWith("{")
            ? JSON.parse(body)
            : await PostalMime.parse(atob(body))
        )
    );
  };
};

export const outlookSends = async (mailbox: string) => {
  const response = await mailboxWorld(stephenGraphUrl);
  const { writes } = sentSchema.parse(await response.json());
  return writes
    .filter(({ path }) =>
      decodeURIComponent(path).endsWith(`/users/${mailbox}/sendMail`)
    )
    .map(({ body }): unknown => JSON.parse(body));
};

/** The mail cards of `person`'s Home, as their feed lists them. */
export const cardsOf = async (person: Person): Promise<BriefItem[]> => {
  const { items } = await person.api.waiting.list();
  return items.filter(
    (item): item is BriefItem =>
      item.kind === "brief" && item.entry.kind === "reply"
  );
};

/** The text of a request to the model, unescaped once. */
export const askedText = ({ body }: SentRequest): string =>
  (JSON.stringify(body) ?? "")
    .replaceAll(String.raw`\n`, "\n")
    .replaceAll(String.raw`\"`, '"');

const isDraft = (request: SentRequest): boolean =>
  askedText(request).includes("# Home draft");

/** Whether a Soul is asked for a reply. */
const isSouls = (request: SentRequest): boolean =>
  askedText(request).includes("Write one plain-text email");

/** What a call takes of a working day's mail: the triage of a dozen mails, and one draft. */
const usual = {
  triage: { inputTokens: 4000, outputTokens: 500 },
  draft: { inputTokens: 4000, outputTokens: 400 },
};

const asReply = (
  value: unknown,
  tokens: (typeof usual)["draft"]
): ProviderReply => ({ text: JSON.stringify(value), ...tokens });

/** A triage's card of thread `id`, with what else the model says of it. */
export const triaged = (id: string, more: Record<string, unknown> = {}) => ({
  type: "needs_reply",
  source: { kind: "thread", id },
  title: "Answer the open question",
  summary: "They ask for an answer from you.",
  priority: 3,
  ...more,
});

/** A sure draft of a reply saying `body`, with what else the model says. */
export const drafted = (body: string, more: Record<string, unknown> = {}) => ({
  cardType: "needs_reply",
  confidence: "high",
  title: "Answer the open question",
  summary: "They ask for an answer from you.",
  primaryDraft: { mode: "reply", body },
  ...more,
});

/** The draft of each mail, by its subject. */
export const draftsOf =
  (drafts: Record<string, Record<string, unknown>>) =>
  (asked: string): Record<string, unknown> =>
    Object.entries(drafts).find(([subject]) =>
      asked.includes(`"subject":"${subject}"`)
    )?.[1] ?? {};

/**
 * The organization's model, answering each triage with `triage` and each
 * draft with `draft`, given the text of the request; what it was asked.
 */
export const homeModel = async ({
  triage,
  draft,
  rewrite,
  soul,
}: {
  /** What a Soul's own writer answers. */
  soul?: (asked: string) => unknown;
  rewrite?: (asked: string) => unknown;
  triage: (asked: string) => {
    cards: unknown[];
    resolvesCardIds?: string[];
  };
  /** At once, or once whatever it waits for has come. */
  draft: (asked: string) => unknown;
}) => {
  const answerTo = async (request: SentRequest): Promise<unknown> => {
    const asked = askedText(request);
    if (asked.includes("Rewrite the supplied email")) {
      return rewrite?.(asked) ?? null;
    }
    if (isDraft(request)) {
      return await draft(asked);
    }
    if (isSouls(request)) {
      return soul?.(asked) ?? null;
    }
    return asked.includes("# Home triage") ? triage(asked) : null;
  };
  const provider = await answeringProvider(async (requests) => {
    const last = requests.at(-1);
    const answer = last === undefined ? null : await answerTo(last);
    return last === undefined || answer === null
      ? undefined
      : asReply(answer, isDraft(last) ? usual.draft : usual.triage);
  });
  return {
    triages: () =>
      provider.requests
        .map(askedText)
        .filter((asked) => asked.includes("# Home triage")),
    drafts: () => provider.requests.filter(isDraft).map(askedText),
    souls: () => provider.requests.filter(isSouls).map(askedText),
  };
};
