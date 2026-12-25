import { v } from "@grasp-os/runtime/connector";
import type { ContractAction } from "@grasp-os/runtime/host";
import { toBase64 } from "@grasp-os/shared/encoding";

import type { SampleAnswersOf, SampleStory } from "./sample-answers.ts";
import {
  htmlOf,
  namedIn,
  pageFrom,
  previewOf,
  sampleLabel,
  sampleLink,
  sampleRefusal,
} from "./sample-mailbox.ts";
import type {
  SampleMail,
  SampleMeeting,
  SamplePerson,
} from "./sample-mailbox.ts";
import { searchMatches } from "./sample-search.ts";

// The made-up mailbox and calendar as Google's tools answer them
// (@grasp-os/connector-google-workspace's gmail.ts and calendar.ts, whose
// defaults, order and refusals these keep): the same request gives an App's
// draft an answer of the same shape as its live version gets.

type Messages = "google-workspace.gmail.users.messages@1";
type GmailList = ContractAction<Messages, "list">;
type GmailMessage = GmailList["output"]["items"][number];
type Events = "google-workspace.calendar.calendars.events@1";
type GoogleEvent = ContractAction<Events, "list">["output"]["items"][number];
type EventDetail = ContractAction<Events, "get">["output"];

// The connector's own rule (its google.ts `checkAddressed`), of the same `v`.
// Its package runs in an isolate of its own, so core can't load it.
const address = v.string().email();

/** Refuses Google's aliases (`me`, `primary`), as its tools do. */
const checkAddressed = (value: string): void => {
  if (address["~standard"].validate(value).issues !== undefined) {
    throw sampleRefusal();
  }
};

/** Where a page token goes on: one a page before it gave. */
const tokenPattern = /^sample-(?<start>\d{1,6})$/u;

const startOf = (pageToken: string | undefined): number => {
  if (pageToken === undefined) {
    return 0;
  }
  const start = tokenPattern.exec(pageToken)?.groups?.start;
  if (start === undefined) {
    throw sampleRefusal();
  }
  return Number(start);
};

const tokenOf = (next: number | null): string | null =>
  next === null ? null : `sample-${next}`;

const written = ({ name, address: at }: SamplePerson): string =>
  `${name} <${at}>`;

const messageId = (id: string): string => `<${id}@example.com>`;

const labelsOf = (mail: SampleMail): string[] => [
  ...(mail.folder === "inbox" ? ["INBOX"] : []),
  ...(mail.folder === "sent" ? ["SENT"] : []),
  ...(mail.unread ? ["UNREAD"] : []),
  ...(mail.starred ? ["STARRED"] : []),
  ...(mail.important ? ["IMPORTANT"] : []),
  ...(mail.category === undefined
    ? []
    : [`CATEGORY_${mail.category.toUpperCase()}`]),
  ...(mail.labelled ? [sampleLabel.id] : []),
];

const mimeTypeOf = (mail: SampleMail): string => {
  if (mail.files.length > 0) {
    return "multipart/mixed";
  }
  return mail.htmlOnly ? "text/html" : "multipart/alternative";
};

const summaryOf = (
  mail: SampleMail,
  more: { name: string; value: string }[] = []
): GmailMessage => ({
  id: mail.id,
  threadId: mail.thread,
  labelIds: labelsOf(mail),
  snippet: previewOf(mail, 200),
  internalDate: String(mail.at),
  payload: {
    mimeType: mimeTypeOf(mail),
    headers: [
      { name: "Subject", value: mail.subject },
      { name: "From", value: written(mail.from) },
      { name: "To", value: mail.to.map(written).join(", ") },
      ...(mail.cc.length === 0
        ? []
        : [{ name: "Cc", value: mail.cc.map(written).join(", ") }]),
      { name: "Date", value: new Date(mail.at).toUTCString() },
      { name: "Message-ID", value: messageId(mail.id) },
      ...more,
    ],
  },
});

/** Whether `mail` has every label in `labelIds`. */
const hasLabels = (
  mail: SampleMail,
  labelIds: readonly string[] = []
): boolean => {
  const labels = new Set(labelsOf(mail));
  return labelIds.every((label) => labels.has(label));
};

/** A page of messages, as both of Gmail's lists answer one. */
const listed = (
  {
    labelIds,
    q,
    maxResults = 10,
    pageToken,
  }: Omit<GmailList["input"], "userId">,
  { mail, now }: SampleStory
): GmailList["output"] => {
  const matches = q === undefined ? undefined : searchMatches(q, now);
  const { items, next } = pageFrom(
    mail.filter(
      (each) => hasLabels(each, labelIds) && (matches?.(each) ?? true)
    ),
    startOf(pageToken),
    maxResults
  );
  return { items: items.map((each) => summaryOf(each)), next: tokenOf(next) };
};

/** What `mail` says, as the type preferred, or the one it has. */
const bodyOf = (
  mail: SampleMail,
  preferred: "text" | "html"
): ContractAction<Messages, "get">["output"]["body"] => {
  if (mail.text === "") {
    return null;
  }
  return mail.htmlOnly || preferred === "html"
    ? { contentType: "html", content: htmlOf(mail) }
    : { contentType: "text", content: mail.text };
};

const systemLabels = [
  "INBOX",
  "SENT",
  "DRAFT",
  "TRASH",
  "SPAM",
  "UNREAD",
  "STARRED",
  "IMPORTANT",
  "CATEGORY_PERSONAL",
  "CATEGORY_SOCIAL",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_UPDATES",
  "CATEGORY_FORUMS",
];

/** A meeting's start and end, in UTC, or its dates when it is all day. */
const timesOf = ({
  start,
  end,
  allDay,
  timeZone,
}: SampleMeeting): Pick<GoogleEvent, "start" | "end"> => {
  if (allDay !== undefined) {
    return { start: { date: allDay.start }, end: { date: allDay.end } };
  }
  const time = (at: number) => ({
    dateTime: new Date(at).toISOString().replace(".000Z", "Z"),
    timeZone,
  });
  return { start: time(start), end: time(end) };
};

const personOf = ({ name, address: email }: SamplePerson) => ({
  email,
  displayName: name,
});

const statusOf = ({ cancelled, answer }: SampleMeeting): string => {
  if (cancelled) {
    return "cancelled";
  }
  return answer === "tentative" ? "tentative" : "confirmed";
};

const eventOf = (meeting: SampleMeeting): GoogleEvent => ({
  id: meeting.id,
  status: statusOf(meeting),
  htmlLink: sampleLink("event", meeting.id),
  ...(meeting.title === null ? {} : { summary: meeting.title }),
  ...(meeting.place === null ? {} : { location: meeting.place }),
  ...timesOf(meeting),
  organizer: personOf(meeting.organizer),
  ...(meeting.series === undefined ? {} : { recurringEventId: meeting.series }),
  ...(meeting.free ? { transparency: "transparent" } : {}),
});

const responses = {
  accepted: "accepted",
  tentative: "tentative",
  declined: "declined",
  none: "needsAction",
} as const;

const detailOf = (
  meeting: SampleMeeting,
  owner: SamplePerson
): EventDetail => ({
  ...eventOf(meeting),
  ...(meeting.notes === "" ? {} : { description: meeting.notes }),
  ...(meeting.guests.length === 0
    ? {}
    : {
        attendees: [
          { ...personOf(owner), responseStatus: responses[meeting.answer] },
          ...meeting.guests.map(({ person, answer }) => ({
            ...personOf(person),
            responseStatus: responses[answer],
          })),
        ],
      }),
  ...(meeting.online ? { hangoutLink: sampleLink("meeting", meeting.id) } : {}),
});

/**
 * A page of the events in a range, as both of Calendar's lists answer one:
 * a cancelled one is left out, as Google leaves it.
 */
const eventsIn = (
  {
    timeMin,
    timeMax,
    maxResults = 25,
    pageToken,
  }: Omit<ContractAction<Events, "list">["input"], "calendarId">,
  { meetings }: SampleStory
): ContractAction<Events, "list">["output"] => {
  const from = Date.parse(timeMin);
  const until = Date.parse(timeMax);
  if (until <= from) {
    throw sampleRefusal();
  }
  const { items, next } = pageFrom(
    meetings.filter(
      ({ start, end, cancelled }) => !cancelled && end > from && start < until
    ),
    startOf(pageToken),
    maxResults
  );
  return { items: items.map(eventOf), next: tokenOf(next) };
};

/** A text's bytes as UTF-8; refused when they are none, as a read is. */
const textIn = (bytes: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: false,
    }).decode(bytes);
  } catch {
    throw sampleRefusal();
  }
};

/** A file's content as it was asked for. */
export const fileContent = (
  bytes: Uint8Array,
  as: "text" | "base64" = "base64"
) => ({
  encoding: as,
  content: as === "text" ? textIn(bytes) : toBase64(bytes),
});

export const googleAnswers: SampleAnswersOf<"google-workspace"> = {
  "google-workspace.gmail.users.messages@1": {
    list: ({ userId, ...args }, story) => {
      checkAddressed(userId);
      return listed(args, story);
    },
    get: ({ userId, id, bodyType = "text" }, { mail }) => {
      checkAddressed(userId);
      const found = namedIn(mail, id);
      return {
        ...summaryOf(found),
        body: bodyOf(found, bodyType),
        attachments: found.files.map((file) => ({
          partId: file.id,
          filename: file.name,
          mimeType: file.type,
          size: file.bytes.byteLength,
          isInline: false,
        })),
      };
    },
  },
  "google-workspace.gmail.users.me.messages@1": { list: listed },
  "google-workspace.gmail.users.messages.attachments@1": {
    get: ({ userId, messageId: message, partId, as }, { mail }) => {
      checkAddressed(userId);
      const file = namedIn(namedIn(mail, message).files, partId);
      return {
        id: `${message}/${partId}`,
        messageId: message,
        partId,
        name: file.name,
        contentType: file.type,
        size: file.bytes.byteLength,
        ...fileContent(file.bytes, as),
      };
    },
  },
  "google-workspace.gmail.users.threads@1": {
    get: ({ userId, id }, { mail }) => {
      checkAddressed(userId);
      const messages = mail.filter(({ thread }) => thread === id).toReversed();
      if (messages.length === 0) {
        throw sampleRefusal();
      }
      return {
        id,
        messages: messages.map((each, index) =>
          summaryOf(
            each,
            index === 0
              ? []
              : [
                  {
                    name: "References",
                    value: messages
                      .slice(0, index)
                      .map((earlier) => messageId(earlier.id))
                      .join(" "),
                  },
                ]
          )
        ),
      };
    },
  },
  "google-workspace.gmail.users.labels@1": {
    list: ({ userId }) => {
      checkAddressed(userId);
      return {
        items: [
          ...systemLabels.map((name) => ({ id: name, name, type: "system" })),
          { ...sampleLabel, type: "user" },
        ],
        next: null,
      };
    },
  },
  "google-workspace.calendar.calendars.events@1": {
    list: ({ calendarId, ...range }, story) => {
      checkAddressed(calendarId);
      return eventsIn(range, story);
    },
    get: ({ calendarId, eventId }, { meetings, owner }) => {
      checkAddressed(calendarId);
      return detailOf(namedIn(meetings, eventId), owner);
    },
  },
  "google-workspace.calendar.calendars.primary.events@1": {
    list: eventsIn,
    get: ({ eventId }, { meetings, owner }) =>
      detailOf(namedIn(meetings, eventId), owner),
  },
};
