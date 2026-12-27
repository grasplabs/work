import type { ContractAction } from "@grasp-os/runtime/host";

import type { SampleAnswersOf, SampleStory } from "./sample-answers.ts";
import { fileContent } from "./sample-google.ts";
import {
  htmlOf,
  namedIn,
  pageFrom,
  previewOf,
  sampleLink,
  sampleRefusal,
} from "./sample-mailbox.ts";
import type {
  SampleMail,
  SampleMeeting,
  SamplePerson,
} from "./sample-mailbox.ts";
import { searchMatches } from "./sample-search.ts";

// The made-up mailbox and calendar as Microsoft's tools answer them
// (@grasp-os/connector-microsoft-365's platform/mail.ts and calendar.ts, whose
// defaults, order and refusals these keep): the same request gives an App's
// draft an answer of the same shape as its live version gets.

type Messages = "microsoft-365.users.messages@1";
type MessageList = ContractAction<Messages, "list">;
type GraphMessage = MessageList["output"]["items"][number];
type FolderList = ContractAction<
  "microsoft-365.me.mailFolders.messages@1",
  "list"
>;
type View = ContractAction<"microsoft-365.users.calendarView@1", "list">;
type ViewEvent = View["output"]["items"][number];

/** Where a page's `next` goes on: `%24skip=25`, as Graph's position reads. */
const startOf = (next: string | undefined): number => {
  if (next === undefined) {
    return 0;
  }
  const skip = new URLSearchParams(next).get("$skip") ?? "";
  if (!/^\d{1,6}$/u.test(skip)) {
    throw sampleRefusal();
  }
  return Number(skip);
};

const nextOf = (start: number | null): string | null =>
  start === null
    ? null
    : new URLSearchParams([["$skip", String(start)]]).toString();

const recipientOf = ({ name, address }: SamplePerson) => ({
  emailAddress: { name, address },
});

/** A moment as Graph writes it: to the second, in UTC. */
const secondOf = (at: number): string =>
  new Date(at).toISOString().replace(".000Z", "Z");

/** Each folder's ID, by the well-known name Graph takes in its place. */
const folders = {
  inbox: "sample-folder-inbox",
  sentitems: "sample-folder-sent",
  archive: "sample-folder-archive",
  drafts: "sample-folder-drafts",
  deleteditems: "sample-folder-deleted",
  junkemail: "sample-folder-junk",
} as const;

const folderOf = ({ folder }: SampleMail): string =>
  folders[folder === "sent" ? "sentitems" : folder];

/** The folder `named`, by its ID or its well-known name. */
const folderNamed = (named: string): string => {
  const found = Object.entries(folders).find(
    ([name, id]) => id === named || name === named.toLowerCase()
  );
  if (found === undefined) {
    throw sampleRefusal();
  }
  return found[1];
};

const summaryOf = (mail: SampleMail) => ({
  id: mail.id,
  subject: mail.subject,
  bodyPreview: previewOf(mail, 255),
  from: recipientOf(mail.from),
  toRecipients: mail.to.map(recipientOf),
  ccRecipients: mail.cc.map(recipientOf),
  receivedDateTime: secondOf(mail.at),
  sentDateTime: secondOf(mail.at),
  isRead: !mail.unread,
  isDraft: false,
  hasAttachments: mail.files.length > 0,
  importance: mail.important ? "high" : "normal",
  flag: { flagStatus: mail.starred ? "flagged" : "notFlagged" },
  parentFolderId: folderOf(mail),
  conversationId: mail.thread,
  internetMessageId: `<${mail.id}@example.com>`,
  webLink: sampleLink("mail", mail.id),
});

/** A page of `mail`, filtered or searched, never both, as Graph's lists are. */
const listed = (
  mail: readonly SampleMail[],
  {
    search,
    isRead,
    flag,
    receivedDateTime,
    conversationId,
    top = 25,
    next,
  }: Omit<MessageList["input"], "mailbox">,
  { now }: SampleStory
): MessageList["output"] => {
  const filtered = [isRead, flag, receivedDateTime, conversationId].some(
    (filter) => filter !== undefined
  );
  if (search !== undefined && (filtered || /["\\]/u.test(search))) {
    throw sampleRefusal();
  }
  const matches = search === undefined ? undefined : searchMatches(search, now);
  const since =
    receivedDateTime === undefined ? undefined : Date.parse(receivedDateTime);
  const page = pageFrom(
    mail.filter(
      (each) =>
        (matches?.(each) ?? true) &&
        (isRead === undefined || isRead !== each.unread) &&
        (flag === undefined ||
          flag.flagStatus === (each.starred ? "flagged" : "notFlagged")) &&
        (since === undefined || each.at >= since) &&
        (conversationId === undefined || each.thread === conversationId)
    ),
    startOf(next),
    top
  );
  return {
    items: page.items.map((each): GraphMessage => ({
      ...summaryOf(each),
      // One conversation's messages come with their own text.
      ...(conversationId === undefined
        ? {}
        : {
            uniqueBody: { contentType: "text", content: each.text },
            replyTo: [],
          }),
    })),
    next: nextOf(page.next),
  };
};

/** A page of one folder's messages, as both of Graph's folder lists answer one. */
const inFolder = (
  { folder, ...filters }: FolderList["input"],
  story: SampleStory
): FolderList["output"] => {
  const id = folderNamed(folder);
  return listed(
    story.mail.filter((each) => folderOf(each) === id),
    filters,
    story
  );
};

/** A start or an end as Graph writes it, in UTC: midnight on `date` when all day. */
const graphTime = (at: number, date: string | undefined) => ({
  dateTime: `${
    date === undefined
      ? new Date(at).toISOString().slice(0, "2026-12-19T09:30:00".length)
      : `${date}T00:00:00`
  }.0000000`,
  timeZone: "UTC",
});

/** A meeting's start and end. */
const timesOf = ({ start, end, allDay }: SampleMeeting) => ({
  start: graphTime(start, allDay?.start),
  end: graphTime(end, allDay?.end),
});

const showAsOf = ({ free, answer }: SampleMeeting): string => {
  if (free) {
    return "free";
  }
  return answer === "accepted" ? "busy" : "tentative";
};

/** When a meeting is and whether it takes the person's time. */
const busyOf = (meeting: SampleMeeting) => ({
  ...timesOf(meeting),
  isAllDay: meeting.allDay !== undefined,
  isCancelled: meeting.cancelled,
  showAs: meeting.cancelled ? "free" : showAsOf(meeting),
});

const responses = {
  accepted: "accepted",
  tentative: "tentativelyAccepted",
  declined: "declined",
  none: "notResponded",
} as const;

const meetingOf = (meeting: SampleMeeting) => ({
  id: meeting.id,
  subject: meeting.title ?? "",
  bodyPreview: meeting.notes,
  ...busyOf(meeting),
  location: { displayName: meeting.place ?? "" },
  organizer: recipientOf(meeting.organizer),
  webLink: sampleLink("event", meeting.id),
  onlineMeeting: meeting.online
    ? { joinUrl: sampleLink("meeting", meeting.id) }
    : null,
});

const viewEventOf = (
  meeting: SampleMeeting,
  owner: SamplePerson
): ViewEvent => ({
  ...meetingOf(meeting),
  isOnlineMeeting: meeting.online,
  responseStatus: {
    response:
      meeting.organizer === owner ? "organizer" : responses[meeting.answer],
  },
});

const dayMs = 24 * 60 * 60 * 1000;

/** The meetings in a range, of at most `maxDays` when it has a bound. */
const inRange = (
  { meetings }: SampleStory,
  range: { startDateTime: string; endDateTime: string },
  maxDays = Number.POSITIVE_INFINITY
): SampleMeeting[] => {
  const from = Date.parse(range.startDateTime);
  const until = Date.parse(range.endDateTime);
  if (until <= from || until - from > maxDays * dayMs) {
    throw sampleRefusal();
  }
  return meetings.filter(({ start, end }) => end > from && start < until);
};

export const microsoftAnswers: SampleAnswersOf<"microsoft-365"> = {
  "microsoft-365.users.messages@1": {
    list: (args, story) => listed(story.mail, args, story),
    get: ({ message, bodyType = "text" }, { mail }) => {
      const found = namedIn(mail, message);
      return {
        ...summaryOf(found),
        body: {
          contentType: bodyType,
          content:
            bodyType === "html" && found.text !== ""
              ? htmlOf(found)
              : found.text,
        },
        bccRecipients: [],
        replyTo: [],
        attachments: found.files.map((file) => ({
          "@odata.type": "#microsoft.graph.fileAttachment",
          id: file.id,
          name: file.name,
          contentType: file.type,
          size: file.bytes.byteLength,
          isInline: false,
        })),
      };
    },
  },
  "microsoft-365.users.messages.attachments@1": {
    get: ({ message, attachment, as }, { mail }) => {
      const file = namedIn(namedIn(mail, message).files, attachment);
      return {
        id: file.id,
        name: file.name,
        contentType: file.type,
        size: file.bytes.byteLength,
        ...fileContent(file.bytes, as),
      };
    },
  },
  "microsoft-365.users.mailFolders.messages@1": {
    list: inFolder,
  },
  "microsoft-365.me.mailFolders.messages@1": {
    list: inFolder,
  },
  "microsoft-365.users.calendarView@1": {
    list: ({ isOnlineMeeting, top = 25, next, ...range }, story) => {
      // As the connector does: a page is read, then narrowed to the Teams
      // meetings the person was in.
      const page = pageFrom(inRange(story, range), startOf(next), top);
      return {
        items: page.items
          .filter(
            ({ online, cancelled, answer }) =>
              isOnlineMeeting === undefined ||
              (online && !cancelled && answer !== "declined")
          )
          .map((meeting) => viewEventOf(meeting, story.owner)),
        next: nextOf(page.next),
      };
    },
  },
  "microsoft-365.users.events@1": {
    get: ({ event }, { meetings, owner }) => {
      const meeting = namedIn(meetings, event);
      return {
        ...meetingOf(meeting),
        body: { contentType: "text", content: meeting.notes },
        attendees: [
          ...(meeting.organizer === owner || meeting.guests.length === 0
            ? []
            : [{ person: owner, answer: meeting.answer }]),
          ...meeting.guests,
        ].map(({ person, answer }) => ({
          type: "required",
          status: { response: responses[answer] },
          ...recipientOf(person),
        })),
      };
    },
  },
  "microsoft-365.me.calendarView@1": {
    list: ({ top = 25, next, ...range }, story) => {
      const page = pageFrom(inRange(story, range, 31), startOf(next), top);
      return { items: page.items.map(busyOf), next: nextOf(page.next) };
    },
  },
};
