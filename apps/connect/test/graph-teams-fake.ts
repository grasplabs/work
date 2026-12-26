/**
 * Graph's Teams chats, the person's calendar as a calendar view reads it,
 * their online meetings and the meetings' transcripts, as the Microsoft
 * 365 connector reaches them, beside the rest of the fake Graph
 * (graph-api.ts). A calendar holds the meetings once `holdMeetings` puts
 * them there; graph-api.ts's calendar routes ask `meetingsAnswer` first.
 * Every route is the signed-in user's own, under `/me`, as Graph answers
 * a delegated `Chat.Read` or `OnlineMeetings.Read` token: a token of no
 * one is refused. One chat, of two
 * colleagues, answers without the person among its members, as a chat
 * whose ID was read somewhere would if Graph let it through.
 */
import {
  calendarEvents,
  chat,
  chatIds,
  chatMessages,
  dottedEvent,
  financeLead,
  member,
  meetingIds,
  onlineMeetings,
  reviewEarlierVtt,
  reviewTranscripts,
  reviewVtt,
  transcriptIds,
} from "./fixtures/graph-teams.ts";
import { graphAccessDenied, notFound } from "./fixtures/graph.ts";
import type { Part } from "./graph-api.ts";
import { json } from "./internet.ts";
import type { ProviderRoute } from "./internet.ts";

export const teamsParts = ["chat", "event", "meeting", "transcript"] as const;

type Route = (
  method: string,
  path: string,
  answer: ProviderRoute<Part>["answer"]
) => ProviderRoute<Part>;

/** The mailboxes whose calendar holds the meetings. Cleared before each test. */
const meetingCalendars = new Set<string>();

/** Messages posted in the person's own chat during a test, newest first. */
const postedMessages: unknown[] = [];

export const resetTeams = (): void => {
  meetingCalendars.clear();
  postedMessages.length = 0;
};

/** Has a colleague post a message of `html` in the person's own chat, newest. */
export const postInChat = (html: string): void => {
  postedMessages.unshift({
    id: String(1_729_439_000_000 + postedMessages.length),
    messageType: "message",
    createdDateTime: "2026-10-20T15:50:00.000Z",
    deletedDateTime: null,
    from: { user: { id: financeLead.userId, displayName: "Lisa Meyer" } },
    body: { contentType: "html", content: html },
  });
};

/** Makes `mailbox`'s calendar hold the meetings, in place of the usual events. */
export const holdMeetings = (mailbox: string): void => {
  meetingCalendars.add(mailbox.toLowerCase());
};

/**
 * Graph's answer to a calendar view (no `event`) or an event's read of a
 * calendar holding the meetings, or `undefined` for any other calendar.
 */
export const meetingsAnswer = (
  mailbox: string,
  query: URLSearchParams,
  event?: string
): Response | undefined => {
  if (!meetingCalendars.has(decodeURIComponent(mailbox).toLowerCase())) {
    return undefined;
  }
  if (event !== undefined) {
    const found = [...calendarEvents, dottedEvent].find(
      (each) => each.id === decodeURIComponent(event)
    );
    return found === undefined ? json(notFound, 404) : json(found);
  }
  // A calendar view needs its window.
  if (!(query.has("startDateTime") && query.has("endDateTime"))) {
    return json({ error: { code: "ErrorInvalidParameter" } }, 400);
  }
  return json({ value: calendarEvents });
};

/** A join URL in a `$filter` Graph takes on online meetings. */
const joinUrlFilter = /^JoinWebUrl eq '(?<url>(?:[^']|'')*)'$/u;

/** The person's own chat, they and the finance lead its members. */
const ownChat = (email: string) =>
  chat(chatIds.own, [member("You", email.toLowerCase()), financeLead]);

const me = String.raw`^/v1\.0/me`;

/**
 * The routes, under `/me`, given how graph-api.ts makes one and whose a
 * request's token is (`holderOf`: the address of its account, if any).
 */
export const teamsRoutes = (
  route: Route,
  holderOf: (request: Request) => string | undefined
): ProviderRoute<Part>[] => {
  const theirChat = chat(chatIds.theirs, [
    financeLead,
    member("Tom de Vries", "tom.devries@acme.test"),
  ]);
  const chatOf = (email: string, id: string) => {
    if (id === chatIds.own) {
      return ownChat(email);
    }
    return id === chatIds.theirs ? theirChat : undefined;
  };
  const meeting = `${me}/onlineMeetings/(?<meeting>[^/]+)`;
  return [
    route("GET", `${me}/chats`, ({ request }) => {
      const email = holderOf(request);
      return email === undefined
        ? json(graphAccessDenied, 403)
        : json({ value: [ownChat(email)] });
    }),
    route("GET", `${me}/chats/(?<chat>[^/]+)`, ({ chat: id, request }) => {
      const email = holderOf(request);
      if (email === undefined) {
        return json(graphAccessDenied, 403);
      }
      const found = chatOf(email, decodeURIComponent(id));
      return found === undefined ? json(notFound, 404) : json(found);
    }),
    route(
      "GET",
      `${me}/chats/(?<chat>[^/]+)/messages`,
      ({ chat: id, request }) => {
        const email = holderOf(request);
        if (email === undefined) {
          return json(graphAccessDenied, 403);
        }
        return chatOf(email, decodeURIComponent(id)) === undefined
          ? json(notFound, 404)
          : json({ value: [...postedMessages, ...chatMessages] });
      }
    ),
    route("GET", `${me}/onlineMeetings`, ({ query, request }) => {
      if (holderOf(request) === undefined) {
        return json(graphAccessDenied, 403);
      }
      const url = joinUrlFilter
        .exec(query.get("$filter") ?? "")
        ?.groups?.url?.replaceAll("''", "'");
      // Graph lists online meetings only by a join URL, or a meeting ID.
      if (url === undefined) {
        return json({ error: { code: "BadRequest" } }, 400);
      }
      const found = onlineMeetings.get(url);
      return json({ value: found === undefined ? [] : [found] });
    }),
    route(
      "GET",
      `${meeting}/transcripts`,
      ({ meeting: id, query, request }) => {
        if (holderOf(request) === undefined) {
          return json(graphAccessDenied, 403);
        }
        // A transcript a page.
        const at = Number(query.get("skipToken") ?? 0);
        const found = id === meetingIds.review ? reviewTranscripts : [];
        return json({
          value: found.slice(at, at + 1),
          ...(at + 1 < found.length
            ? {
                "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/onlineMeetings/${id}/transcripts?skipToken=${at + 1}`,
              }
            : {}),
        });
      }
    ),
    route(
      "GET",
      `${meeting}/transcripts/(?<transcript>[^/]+)/content`,
      ({ meeting: id, transcript, query, request }) => {
        if (holderOf(request) === undefined) {
          return json(graphAccessDenied, 403);
        }
        const vtt = {
          [transcriptIds.review]: reviewVtt,
          [transcriptIds.reviewEarlier]: reviewEarlierVtt,
        }[transcript];
        if (id !== meetingIds.review || vtt === undefined) {
          return json(notFound, 404);
        }
        // Without `$format=text/vtt` Graph answers in Word's format.
        if (query.get("$format") !== "text/vtt") {
          return json({ error: { code: "BadRequest" } }, 400);
        }
        return new Response(vtt, {
          headers: { "content-type": "text/vtt" },
        });
      }
    ),
  ];
};
