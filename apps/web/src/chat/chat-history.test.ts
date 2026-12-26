import type { ChatSummary } from "@grasp-os/shared/chat";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { groupChats, messageTime, whenShort } from "./chat-history.ts";

// The person's chats as the ⌘K window and the empty chat show core's list:
// by when each was last used, so an old chat someone just continued is
// under Today, not where it was started; and the time as short as a row
// has room for.

const now = new Date(2026, 9, 29, 15, 30);

/** `days` days before now, at `hour`, as core sends a time. */
const daysBack = (days: number, hour = 9): string =>
  new Date(2026, 9, 29 - days, hour).toISOString();

const chat = (title: string, lastAt: string): ChatSummary => ({
  id: title,
  title,
  createdAt: daysBack(40),
  lastAt,
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
});

describe("chat history", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("groups chats by when they were last used, the latest first", () => {
    const groups = groupChats(
      [
        chat("Started long ago, continued now", daysBack(0, 14)),
        chat("Last week", daysBack(3)),
        chat("This morning", daysBack(0, 8)),
        chat("Last month", daysBack(30)),
        chat("A week ago", daysBack(7)),
      ],
      now
    );
    expect(
      groups.map((group) => [group.period, group.chats.map(({ id }) => id)])
    ).toStrictEqual([
      ["today", ["Started long ago, continued now", "This morning"]],
      ["week", ["Last week"]],
      ["earlier", ["A week ago", "Last month"]],
    ]);
  });

  it("says when a chat was last used as short as a row has room for", () => {
    expect({
      today: whenShort(daysBack(0, 14), now, "en-GB"),
      thisWeek: whenShort(daysBack(2), now, "en-GB"),
      earlier: whenShort(daysBack(30), now, "en-GB"),
    }).toStrictEqual({
      today: "14:00",
      thisWeek: "Tue",
      earlier: "29 Sept",
    });
  });

  it.each([
    ["2026-09-30", "4 weeks ago"],
    ["2026-09-29", "1 month ago"],
    ["2026-08-30", "1 month ago"],
    ["2025-10-30", "11 months ago"],
    ["2025-10-29", "1 year ago"],
  ])("counts whole calendar units from %s as %s", (day, expected) => {
    const sent = new Date(`${day}T23:00:00`).toISOString();
    expect(messageTime(sent, "en", now)).toBe(expected);
  });

  it.each([
    ["en", "yesterday", "4 weeks ago"],
    ["de", "gestern", "vor 4 Wochen"],
    ["nl", "gisteren", "4 weken geleden"],
    ["es", "ayer", "hace 4 semanas"],
    ["fr", "hier", "il y a 4 semaines"],
  ])("shows relative message ages in %s", (locale, yesterday, weeks) => {
    expect(messageTime(daysBack(1), locale, now)).toBe(yesterday);
    expect(messageTime(daysBack(28), locale, now)).toBe(weeks);
  });

  it("counts local days across the spring and autumn clock changes", () => {
    // In Amsterdam these days last 23 and 25 hours respectively; where CI
    // runs, no clock ever changes.
    vi.stubEnv("TZ", "Europe/Amsterdam");
    expect(new Date(2026, 2, 29).getTimezoneOffset()).toBe(-60);
    for (const [month, day] of [
      [2, 29],
      [9, 25],
    ] as const) {
      const sent = new Date(2026, month, day, 1).toISOString();
      expect(messageTime(sent, "en", new Date(2026, month, day + 1, 1))).toBe(
        "yesterday"
      );
      expect(messageTime(sent, "en", new Date(2026, month, day + 7, 1))).toBe(
        "1 week ago"
      );
    }
  });

  it("shows the clock time when the sender is just ahead across midnight", () => {
    const sent = new Date(2026, 9, 30, 0, 1).toISOString();
    expect(messageTime(sent, "en-GB", new Date(2026, 9, 29, 23, 59))).toBe(
      "00:01"
    );
  });
});
