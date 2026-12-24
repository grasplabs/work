import { chatIdSchema } from "@grasp-os/shared/ids";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type {
  RoutineItem,
  WaitingFeed,
  WaitingItem,
} from "@grasp-os/shared/waiting";
import { describe, expect, it } from "vite-plus/test";

import type { Directory } from "../directory.ts";
import {
  appMessage,
  at,
  briefReply,
  chatOfAda,
  heldAction,
  heldWrite,
} from "./home-fixtures.ts";
import { countOpenHomeItems, homeItemsOf } from "./home-items.ts";

// Home's items from core's feed of what waits: each on the body its kind
// takes, whatever vendor it is about; what waits now, urgent first and
// then the newest, apart from what the person put off (the soonest back
// first) or dismissed; only notices dismissible; and the count of what
// waits now, which the sidebar shows too.

const directory: Directory = {
  people: new Map(),
  teams: new Map(),
  apps: new Map(),
};

/** A write held at `when`, `urgent` or not, by its own ID. */
const write = (id: string, when: string, urgent: boolean): WaitingItem => ({
  ...heldWrite(heldAction({ id })),
  at: when,
  urgent,
});

/** Each item's ID, in order. */
const ids = (items: { id: string }[]) => items.map(({ id }) => id);

const feedOf = (
  items: WaitingItem[],
  itemStates: WaitingFeed["itemStates"] = {}
): WaitingFeed => ({
  readAt: at,
  items,
  itemStates,
  unread: [],
  unreadNotifications: 0,
});

/** A teammate that changed hands, or has none to look after it. */
const handover = (ownerId: string | null): WaitingItem => ({
  kind: "teammateHandover",
  id: `teammateHandover:${ownerId}`,
  at,
  urgent: false,
  waitsOn: { type: "person", userId: "owner" },
  verdicts: [],
  teammate: {
    teammateId: teammateIdSchema.parse(
      "tm_78aa2446-832b-43c7-8fa4-bfab4ca198be"
    ),
    generation: 2,
    name: "Ada",
    hue: "leaf",
    shape: "oval",
    variant: null,
    starter: "answers",
    ownerId,
    waiting: ownerId === null ? null : 3,
  },
});

/** A mail that came at noon on `day` of November 2026 on this device's clock: the 9th is a Monday. */
const mail = (
  hexChar: string,
  title: string,
  day: number,
  more: Parameters<typeof briefReply>[2] = {}
): WaitingItem =>
  briefReply(hexChar, title, {
    priority: 4,
    sentAt: new Date(2026, 10, day, 12, 0).toISOString(),
    ...more,
  });

describe("Home's items", () => {
  it("shows writing work but counts only drafts ready for review", () => {
    const teammateId = teammateIdSchema.parse(
      "tm_78aa2446-832b-43c7-8fa4-bfab4ca198be"
    );
    const entry = (state: "review" | "writing"): WaitingItem => ({
      kind: "teammateDraft",
      id: `teammateDraft:${state}`,
      at,
      urgent: false,
      waitsOn: { type: "person", userId: "owner" },
      verdicts: [],
      draft: {
        state,
        name: "Ada",
        hue: "leaf",
        shape: "oval",
        variant: null,
        starter: "answers",
        ownerId: "owner",
        ownerName: "Owner",
        reviewerRole: "owner",
        requester: null,
        copied: null,
        contact: null,
        outside: false,
        subject: "Question",
        teammateId,
        generation: 1,
        revision: 1,
        draftId: state,
        failure: null,
      },
    });
    const feed = feedOf([entry("writing"), entry("review")]);
    const { openItems } = homeItemsOf({ feed, directory });
    expect({
      shown: openItems.map((item) => item.body),
      count: countOpenHomeItems(feed),
    }).toStrictEqual({ shown: ["teammateDraft", "teammateDraft"], count: 1 });
  });

  it("says which teammate changed hands, by its name, until it is seen to", () => {
    const feed = feedOf([handover(null), handover("owner")]);
    const { openItems } = homeItemsOf({ feed, directory });
    expect(
      openItems.map(({ title, body, dismissible }) => ({
        title,
        body,
        dismissible,
      }))
    ).toStrictEqual([
      {
        title: "Ada has no owner",
        body: "teammateHandover",
        dismissible: false,
      },
      {
        title: "Ada is yours now",
        body: "teammateHandover",
        dismissible: false,
      },
    ]);
    expect(countOpenHomeItems(feed)).toBe(2);
  });

  it("says how a routine went by its name, and opens its answer or, where it has none, its teammate", () => {
    const teammateId = teammateIdSchema.parse(
      "tm_78aa2446-832b-43c7-8fa4-bfab4ca198be"
    );
    const chatId = chatIdSchema.parse("chat-1");
    const routine = (
      outcome: RoutineItem["routine"]["outcome"]
    ): RoutineItem => ({
      kind: "routine",
      id: `routine:1:${JSON.stringify(outcome)}`,
      at,
      urgent: false,
      waitsOn: { type: "person", userId: "owner" },
      verdicts: [],
      routine: { routineId: "1", teammateId, name: "Inbox", at, outcome },
      teammate: {
        teammateId,
        name: "Ada",
        hue: "leaf",
        shape: "oval",
        variant: null,
        starter: "answers",
      },
    });
    const code = "teammate.paused";
    const { openItems } = homeItemsOf({
      feed: feedOf([
        routine({ state: "done", chatId }),
        routine({ state: "stopped", chatId }),
        routine({ state: "asks", chatId }),
        routine({ state: "refused", code, off: false }),
        routine({ state: "refused", code, off: true }),
      ]),
      directory,
    });
    expect(
      openItems
        .map(({ title, context, target }) => ({ title, context, target }))
        .toSorted((a, b) => a.title.localeCompare(b.title, "en"))
    ).toStrictEqual([
      {
        title: "Inbox didn’t run",
        context: "Ada",
        target: { kind: "teammate", teammate: teammateId },
      },
      {
        title: "Inbox is ready",
        context: "Ada",
        target: { kind: "chat", chat: chatId },
      },
      {
        title: "Inbox stopped before it was done",
        context: "Ada",
        target: { kind: "chat", chat: chatId },
      },
      {
        title: "Inbox waits for your answer",
        context: "Ada",
        target: { kind: "chat", chat: chatId },
      },
      {
        title: "Inbox was switched off",
        context: "Ada",
        target: { kind: "teammate", teammate: teammateId },
      },
    ]);
  });

  it("says how a chat with a Soul stands by the Soul's name, under it what was asked, and opens the chat", () => {
    const { openItems } = homeItemsOf({
      feed: feedOf([
        chatOfAda("chat-1"),
        chatOfAda("chat-2", "stopped"),
        chatOfAda("chat-3", "asks"),
        { ...chatOfAda("chat-4"), teammate: null },
      ]),
      directory,
    });
    expect(
      openItems
        .map(({ title, context, target, dismissible }) => ({
          title,
          context,
          target,
          dismissible,
        }))
        .toSorted((a, b) => a.context.localeCompare(b.context, "en"))
    ).toStrictEqual(
      [
        { title: "Ada is done", chat: "chat-1" },
        { title: "Ada stopped before it was done", chat: "chat-2" },
        { title: "Ada waits for your answer", chat: "chat-3" },
        // Its Soul is gone since: Grasp answers for it.
        { title: "Grasp is done", chat: "chat-4" },
      ].map(({ title, chat }) => ({
        title,
        context: chat,
        target: { kind: "chat", chat },
        dismissible: true,
      }))
    );
  });

  it("draws each kind on its body, from the source core names, whatever the vendor", () => {
    const { openItems } = homeItemsOf({
      feed: feedOf([heldWrite(), appMessage("note-1", "Invoices overdue")]),
      directory,
    });

    expect(
      openItems.map(({ id, body, source, dismissible }) => ({
        id,
        body,
        source: source?.id,
        dismissible,
      }))
    ).toStrictEqual([
      {
        id: "heldWrite:write-1",
        body: "action",
        source: "custom-erp-mcp",
        dismissible: false,
      },
      {
        id: "appMessage:note-1",
        body: "notice",
        source: undefined,
        dismissible: true,
      },
    ]);
  });

  it("puts the urgent first, then the newest, apart from what was put off or dismissed, and counts only what waits now", () => {
    const feed = feedOf(
      [
        write("old", "2026-11-17T08:00:00.000Z", false),
        write("new", "2026-11-17T10:00:00.000Z", false),
        write("urgent", "2026-11-17T07:00:00.000Z", true),
        write("later", at, false),
        write("sooner", at, false),
        appMessage("gone", "Invoices overdue"),
      ],
      {
        "heldWrite:later": {
          status: "snoozed",
          snoozeUntil: "2026-11-18T09:00:00.000Z",
          updatedAt: at,
        },
        "heldWrite:sooner": {
          status: "snoozed",
          snoozeUntil: "2026-11-17T12:00:00.000Z",
          updatedAt: at,
        },
        "appMessage:gone": { status: "dismissed", updatedAt: at },
      }
    );
    const { openItems, snoozedItems, dismissedItems } = homeItemsOf({
      feed,
      directory,
    });

    expect({
      open: ids(openItems),
      snoozed: ids(snoozedItems),
      dismissed: ids(dismissedItems),
      count: countOpenHomeItems(feed),
    }).toStrictEqual({
      open: ["heldWrite:urgent", "heldWrite:new", "heldWrite:old"],
      snoozed: ["heldWrite:sooner", "heldWrite:later"],
      dismissed: ["appMessage:gone"],
      count: 3,
    });
  });

  it("brings a mail that waits three working days for its answer up over newer ones, the longest first, and says since how many days", () => {
    const { openItems } = homeItemsOf({
      feed: {
        ...feedOf([
          mail("1", "today, needs a decision", 17, { priority: 3 }),
          mail("2", "today, escalated", 17, { priority: 2 }),
          mail("3", "since Friday", 13),
          mail("4", "since Thursday", 12),
          mail("5", "since the Monday before", 9),
          mail("6", "may be left", 9, { priority: 5 }),
          mail("7", "blocks today", 17, { priority: 1 }),
          mail("8", "the other side's turn", 9, {
            followUpOn: new Date(2026, 10, 12, 0, 0).toISOString(),
          }),
        ]),
        readAt: new Date(2026, 10, 17, 12, 30).toISOString(),
      },
      directory,
    });

    expect(
      openItems.map(({ title, waited }) => ({ title, waited }))
    ).toStrictEqual([
      { title: "blocks today", waited: undefined },
      { title: "since the Monday before", waited: 8 },
      { title: "since Thursday", waited: 5 },
      { title: "today, escalated", waited: undefined },
      { title: "today, needs a decision", waited: undefined },
      { title: "since Friday", waited: undefined },
      { title: "the other side's turn", waited: undefined },
      { title: "may be left", waited: undefined },
    ]);
  });
});
