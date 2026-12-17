import type { WaitingFeed, WaitingItem } from "@grasp-os/shared/waiting";
import { describe, expect, it } from "vite-plus/test";

import type { Directory } from "../directory.ts";
import {
  appMessage,
  at,
  briefMeeting,
  briefReply,
  heldAction,
  heldWrite,
} from "./home-fixtures.ts";
import {
  countOpenHomeItems,
  homeItemsOf,
  greetingCounts,
  openWaitingItems,
} from "./home-items.ts";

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

describe("Home's items", () => {
  it("counts only upcoming meetings and actual replies still waiting in the stack", () => {
    const later = briefMeeting("a", "Later");
    const gone = briefReply("b", "Gone");
    const feed = feedOf(
      [
        later,
        gone,
        briefMeeting("c", "Starting now", { start: at }),
        briefMeeting("d", "Declined", { myResponse: "declined" }),
        briefMeeting("e", "Upcoming"),
        briefReply("f", "First"),
        briefReply("1", "Second"),
        briefReply("2", "Decide", { card: "needs_decision" }),
        briefReply("3", "Act", { card: "needs_action" }),
        heldWrite(),
      ],
      {
        [later.id]: {
          status: "snoozed",
          updatedAt: at,
          snoozeUntil: "2026-11-18T09:00:00.000Z",
        },
        [gone.id]: { status: "dismissed", updatedAt: at },
      }
    );
    const items = openWaitingItems(feed);
    expect(greetingCounts(items, new Date(at))).toStrictEqual({
      open: 8,
      replies: 2,
      meetings: 1,
    });
    expect(
      greetingCounts(items, new Date("2026-11-17T10:00:00.000Z"))
    ).toStrictEqual({ open: 8, replies: 2, meetings: 0 });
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

  it("names a held write by its tool's title, or by its name's words where it gives none, as the chat's card does", () => {
    const { openItems } = homeItemsOf({
      feed: feedOf([
        heldWrite(heldAction({ id: "titled" })),
        heldWrite(
          heldAction({
            id: "untitled",
            action: "create_customer",
            description: undefined,
          })
        ),
      ]),
      directory,
    });
    expect(
      Object.fromEntries(openItems.map(({ id, title }) => [id, title]))
    ).toStrictEqual({
      "heldWrite:titled": "Create an invoice",
      "heldWrite:untitled": "Create customer",
    });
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
});
