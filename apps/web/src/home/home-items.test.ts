import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { WaitingFeed, WaitingItem } from "@grasp-os/shared/waiting";
import { describe, expect, it } from "vite-plus/test";

import type { Directory } from "../directory.ts";
import { appMessage, at, heldAction, heldWrite } from "./home-fixtures.ts";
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
    starter: "answers",
    ownerId,
    waiting: ownerId === null ? null : 3,
  },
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
        starter: "answers",
        ownerId: "owner",
        ownerName: "Owner",
        reviewerRole: "owner",
        requester: null,
        copied: null,
        contact: null,
        subject: "Question",
        teammateId,
        generation: 1,
        revision: 1,
        draftId: state,
        failure: null,
        dueAt: null,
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
});
