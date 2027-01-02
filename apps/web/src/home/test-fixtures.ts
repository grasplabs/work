import type { PendingAction } from "@grasp-os/shared/held-actions";
import type {
  BriefAttendee,
  BriefResponse,
  HomePrepared,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import {
  appIdSchema,
  chatIdSchema,
  connectionIdSchema,
} from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Card } from "@grasp-os/shared/teammates";
import type {
  BriefItem,
  HeldWriteItem,
  RoutineItem,
  TeammateChatItem,
  TeammateDraftItem,
  WaitingItem,
} from "@grasp-os/shared/waiting";

// What waits, in Home's tests (test-home.tsx): a person, an admin, a
// write held for the person's yes from a connection of no vendor Grasp
// knows by name, an App's message, and a routine a Soul answered.

export const at = "2026-11-17T09:00:00.000Z";

export const person: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna Jansen",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-01T09:00:00.000Z",
};

export const admin: Identity = { ...person, role: "admin" };

const app = appIdSchema.parse("app-invoices");

/** A write an App holds for the person's yes, as connect lists it. */
export const heldAction = (
  more: Partial<PendingAction> = {}
): PendingAction => ({
  id: "write-1",
  subject: { type: "app", appId: app },
  appVersion: 3,
  mode: "interactive",
  context: { type: "app", appId: app },
  permissionId: "permission-1",
  connectionId: "connection-1",
  connectionName: "Custom ERP (ops@acme.test)",
  resource: null,
  action: "create_invoice",
  description: { title: "Create an invoice", fields: [], complete: true },
  idempotencyKey: "key-1",
  input: '{"amount":42}',
  inputHash: "a".repeat(64),
  requestedAt: at,
  binding: null,
  ...more,
});

/** The held write `action`, as Home's feed lists it, from a connection of any vendor's. */
export const heldWrite = (
  action: PendingAction = heldAction()
): HeldWriteItem => ({
  kind: "heldWrite",
  id: `heldWrite:${action.id}`,
  at,
  urgent: true,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: ["approve", "decline"],
  action,
  source: {
    id: "custom-erp-mcp",
    name: "Custom ERP",
    logo: null,
    account: "ops@acme.test",
  },
});

/** An App's message to the person: something to know, dismissed rather than decided. */
export const appMessage = (id: string, title: string): WaitingItem => ({
  kind: "appMessage",
  id: `appMessage:${id}`,
  at,
  urgent: false,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: [],
  notification: {
    id,
    type: "app_message",
    app,
    appName: "Invoices",
    title,
    body: "Three invoices are overdue.",
    at,
    read: false,
  },
});

const ada = teammateIdSchema.parse("tm_78aa2446-832b-43c7-8fa4-bfab4ca198be");

const adasFace = {
  teammateId: ada,
  name: "Ada",
  hue: "leaf",
  shape: "oval",
  variant: null,
  starter: "answers",
} as const;

/** Chat `title` of the person's with Ada, by how it stands since they left it. */
export const chatOfAda = (
  title: string,
  state: TeammateChatItem["chat"]["state"] = "done"
): TeammateChatItem => ({
  kind: "teammateChat",
  id: `teammateChat:${title}`,
  at,
  urgent: false,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: [],
  chat: {
    chatId: chatIdSchema.parse(title),
    teammateId: ada,
    title,
    at,
    state,
  },
  teammate: adasFace,
});

/** The person's routine `name`, which Ada answered in chat `name`, or stopped in. */
export const routineAnswered = (
  name: string,
  state: "done" | "stopped" = "done"
): RoutineItem => ({
  kind: "routine",
  id: `routine:${name}`,
  at,
  urgent: false,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: [],
  routine: {
    routineId: name,
    teammateId: ada,
    name,
    at,
    outcome: { state, chatId: chatIdSchema.parse(name) },
  },
  teammate: adasFace,
});

/** A reply of Ada's to a customer, as far on its way as `delivery` says. */
export const replyOfAda = (
  delivery?: TeammateDraftItem["draft"]["delivery"]
): TeammateDraftItem => ({
  kind: "teammateDraft",
  id: "teammateDraft:draft-1",
  at,
  urgent: false,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: [],
  draft: {
    teammateId: ada,
    generation: 1,
    draftId: "draft-1",
    revision: 1,
    name: "Ada",
    hue: "leaf",
    shape: "oval",
    variant: null,
    starter: "answers",
    ownerId: person.userId,
    ownerName: null,
    reviewerRole: "owner",
    requester: null,
    copied: null,
    subject: "Opening hours",
    contact: "jess@client.test",
    outside: true,
    failure: null,
    state: "review",
    ...(delivery === undefined ? {} : { delivery }),
  },
});

/** What core gives of the draft Home lists as `draft`, once it is read. */
export const cardOf = (
  { contact, state, ...draft }: TeammateDraftItem["draft"],
  changed: Partial<Card> = {}
): Card => ({
  ...draft,
  state,
  threadId: "thread-1",
  to: contact,
  task: "Jess asks",
  body: "Hello Jess",
  block: "",
  lines: [],
  questions: [],
  uncounted: [],
  unmatched: [],
  priceFiles: [],
  unreadableFiles: [],
  missing: null,
  noReplyReason: null,
  reasons: [],
  failureCode: null,
  sources: [],
  slots: [],
  notes: [],
  timesUntil: null,
  mailsRead: [],
  actions: [],
  updatedAt: at,
  requestedAt: at,
  settled: null,
  ...changed,
});

const briefConn = connectionIdSchema.parse("connection-google");

/** A meeting from the person's Home brief, as core's waiting feed lists it. */
export const briefMeeting = (
  hexChar: string,
  title: string,
  {
    start = "2026-11-17T10:00:00.000Z",
    end = "2026-11-17T10:30:00.000Z",
    organizer = "Thomas Vermeer",
    attendees = [
      { name: "Thomas Vermeer", response: "accepted" },
      { name: "Sophie Bakker", response: "accepted" },
      { name: "Daan de Jong", response: "tentative" },
    ],
    myResponse,
    pending = false,
    location = null,
    joinUrl = null,
    eventUrl = null,
    description = null,
  }: {
    start?: string;
    end?: string | null;
    organizer?: string | null;
    attendees?: readonly (string | BriefAttendee)[];
    myResponse?: BriefResponse | null;
    pending?: boolean;
    location?: string | null;
    joinUrl?: string | null;
    eventUrl?: string | null;
    description?: string | null;
  } = {}
): BriefItem => {
  const defaultResponse: BriefResponse = pending ? "pending" : "accepted";
  return {
    kind: "brief",
    id: `brief:${hexChar.repeat(64)}`,
    at: start,
    urgent: false,
    waitsOn: { type: "person", userId: person.userId },
    verdicts: [],
    prepared: null,
    state: null,
    sending: "none",
    source: {
      id: "google-calendar",
      name: "Google Calendar",
      logo: null,
      account: "anna@acme.test",
    },
    entry: {
      kind: "meeting",
      key: `event:${briefConn}/${hexChar}`,
      text: title,
      at: start,
      end,
      organizer,
      attendees: attendees.map((each) =>
        typeof each === "string" ? { name: each, response: "accepted" } : each
      ),
      myResponse: myResponse === undefined ? defaultResponse : myResponse,
      pending,
      location,
      joinUrl,
      eventUrl,
      description,
      cites: [
        { key: `sync:${briefConn}/1/${hexChar}`, connectionId: briefConn },
      ],
    },
  };
};

/** A mail thread from the person's Home brief, as core's waiting feed lists it. */
export const briefReply = (
  hexChar: string,
  title: string,
  {
    sentAt = "2026-11-17T08:15:00.000Z",
    from = "Lena de Vries",
    subject = "Renewal contract",
    summary = "Lena asks you to send the signed PDF before Friday.",
    mailUrl = `https://mail.google.com/mail/?authuser=anna%40acme.test#all/thread-${hexChar}`,
    messages = 2,
    prepared = null,
    sending = "on",
    ...triaged
  }: {
    sentAt?: string;
    from?: string | null;
    subject?: string | null;
    summary?: string | null;
    mailUrl?: string | null;
    messages?: number;
    prepared?: HomePrepared | null;
    sending?: BriefItem["sending"];
  } & Partial<
    Pick<
      ReplyBriefEntry,
      | "dismissLabel"
      | "card"
      | "priority"
      | "related"
      | "latestAt"
      | "snippet"
      | "followUpOn"
    >
  > = {}
): BriefItem => ({
  kind: "brief",
  id: `brief:${hexChar.repeat(64)}`,
  at: sentAt,
  urgent: false,
  waitsOn: { type: "person", userId: person.userId },
  verdicts: [],
  prepared,
  state: "state-1",
  sending,
  source: {
    id: "gmail",
    name: "Gmail",
    logo: null,
    account: "anna@acme.test",
  },
  entry: {
    kind: "reply",
    key: `mail:${briefConn}/${hexChar.repeat(64)}`,
    card: "needs_reply",
    priority: 2,
    consultSkills: [],
    skills: "",
    needsCalendar: false,
    needsBrain: false,
    earlier: [],
    written: [],
    declineSuitable: false,
    thread: `thread-${hexChar}`,
    latestAt: sentAt,
    snippet: null,
    version: 1,
    bodyLength: triaged.snippet?.length ?? 0,
    people: ["lena@client.test"],
    related: [],
    dismissLabel: null,
    ...triaged,
    text: title,
    at: sentAt,
    from,
    subject,
    summary,
    mailUrl,
    messages,
    cites: [{ key: `sync:${briefConn}/1/${hexChar}`, connectionId: briefConn }],
  },
});

/** What core prepared for a mail: a sure reply to its sender, unless `more` says otherwise. */
export const preparedReply = (
  more: Partial<HomePrepared> = {}
): HomePrepared => ({
  revision: "draft-1",
  confidence: "high",
  whyContext: null,
  recommendation: null,
  reply: "Hi Lena,\n\nThe signed contract is attached.\n\nAnna",
  decline: null,
  options: [],
  ask: null,
  slots: [],
  followUps: [],
  recipients: { to: ["lena@client.test"], cc: [], bcc: [] },
  sender: "lena@client.test",
  sources: [],
  ...more,
});
