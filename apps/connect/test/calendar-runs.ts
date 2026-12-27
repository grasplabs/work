import { env } from "cloudflare:workers";
import { expect } from "vite-plus/test";

import { accessTokenFor } from "../src/credentials/tokens.ts";
import { trackRunners } from "./connect.ts";
import type { SentRequest } from "./internet.ts";

interface Calendar {
  type: string;
  sent: SentRequest[];
  connect: () => Promise<{ connectionId: string; owner: string }>;
  publish: (from: string, next: string, id: string, title: string) => void;
  page: (
    connectionId: string,
    mode: "listing" | "changes",
    cursor: string | null,
    loader: WorkerLoader
  ) => Promise<{ records: unknown[]; cursor: string | null }>;
  held: (connectionId: string, ids: string[]) => Promise<void>;
}

/**
 * Two accounts have different meetings under the same IDs. Each listing,
 * eleven changes and a content read used to start 13 Workers per account.
 */
export const checkCalendarRuns = async (calendar: Calendar) => {
  const { via, loader, loads } = trackRunners();
  const readCalendar = async () => {
    const { connectionId, owner } = await calendar.connect();
    const token = await accessTokenFor(env, connectionId);
    const before = calendar.sent.length;
    let cursor: string | null = null;
    const title = `Meeting with ${owner}`;
    for (let index = 0; index < 12; index += 1) {
      const id = `meeting-${index}`;
      calendar.publish(
        index === 0 ? "" : `t${index}`,
        `t${index + 1}`,
        id,
        title
      );
      // oxlint-disable-next-line no-await-in-loop -- each change follows the preceding checkpoint
      const page = await calendar.page(
        connectionId,
        index === 0 ? "listing" : "changes",
        cursor,
        loader
      );
      expect(page.records).toMatchObject([
        { id, title, readers: [{ id: owner }] },
      ]);
      ({ cursor } = page);
    }
    const ids = ["meeting-11"];
    await calendar.held(connectionId, ids);
    const { contents } = await via.readSyncContent({
      connectionId,
      type: calendar.type,
      place: "",
      ids,
    });
    expect(contents).toMatchObject([
      { id: "meeting-11", content: { type: "text" } },
    ]);
    const content = contents[0]?.content;
    expect(content && "text" in content ? content.text : null).toContain(title);
    const sent = calendar.sent.slice(before);
    expect(
      new Set(sent.map(({ headers }) => headers.authorization))
    ).toStrictEqual(new Set([`Bearer ${token}`]));
  };
  await readCalendar();
  await readCalendar();
  return loads();
};
