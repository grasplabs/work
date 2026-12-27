import { onTestFinished } from "vite-plus/test";

import type { DataStore } from "../src/data-stores/data-store.ts";
import { storeToldSchema, storeWatchUrl } from "../src/data-stores/watches.ts";

/**
 * A live query's socket to a store, opened as core's Worker opens one
 * (apps/pages/query-subscriptions.ts): the tables it was told of, each telling
 * in turn, and the codes it closed with. Closed when the test ends.
 */
export const watchStore = async (
  object: DurableObjectStub<DataStore>,
  storeId: string,
  principal: string,
  readSet: Readonly<Record<string, number>>
) => {
  const answer = await object.fetch(
    storeWatchUrl(storeId, principal, readSet),
    { headers: { Upgrade: "websocket" } }
  );
  const told: string[][] = [];
  const closed: number[] = [];
  const socket = answer.webSocket;
  const close = (): void => {
    try {
      socket?.close(1000, "Done");
    } catch {
      // Closed already.
    }
  };
  if (socket !== null) {
    socket.accept();
    socket.addEventListener("message", ({ data }) => {
      told.push(storeToldSchema.parse(JSON.parse(String(data))).tables);
    });
    socket.addEventListener("close", ({ code }) => {
      closed.push(code);
    });
    onTestFinished(close);
  }
  return { status: answer.status, told, closed, close };
};
