import { appIdSchema } from "@grasp-os/shared/ids";
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { appFollowUrl, appToldSchema } from "../src/apps/followers.ts";
import type { AppTold } from "../src/apps/followers.ts";
import { appHost } from "../src/platform/durable-objects.ts";

// The connections that follow an App's live queries, as its host object
// knows them (apps/followers.ts): each a socket as core's Worker opens one,
// told what to look at again through the host's sleep, and bounded so a
// person's pages never push out one another's.

/** The App's host, for an App of its own. */
const hostOfNewApp = () => appHost(env, appIdSchema.parse(crypto.randomUUID()));

/**
 * A follower's socket to `host` for `personId`, opened as core's Worker
 * opens one: what it was told, each telling in turn, and how it closed.
 * Closed when the test ends.
 */
const follow = async (
  host: ReturnType<typeof hostOfNewApp>,
  personId: string
) => {
  const answer = await host.fetch(appFollowUrl(personId), {
    headers: { Upgrade: "websocket" },
  });
  const told: AppTold[] = [];
  const closed: number[] = [];
  const socket = answer.webSocket;
  if (socket !== null) {
    socket.accept();
    socket.addEventListener("message", ({ data }) => {
      told.push(appToldSchema.parse(JSON.parse(String(data))));
    });
    socket.addEventListener("close", ({ code }) => {
      closed.push(code);
    });
    onTestFinished(() => {
      try {
        socket.close(1000, "Done");
      } catch {
        // Closed already.
      }
    });
  }
  return { status: answer.status, told, closed };
};

describe("an App's followers", () => {
  it("tells a person's followers of their revocation alone, and everyone of a new version, through the host's sleep", async () => {
    const host = hostOfNewApp();
    const ada = [await follow(host, "ada"), await follow(host, "ada")];
    const grace = await follow(host, "grace");

    // Hibernated: its memory gone, the sockets kept.
    await evictDurableObject(host);
    await expect(host.accessRevoked(["ada"])).resolves.toBe(2);
    await expect(host.versionChanged()).resolves.toBe(3);

    // The version change is told last on every socket: a revocation told
    // to Grace would have arrived before it.
    await vi.waitFor(() => {
      expect([...ada, grace].map(({ told }) => told.length)).toStrictEqual([
        2, 2, 1,
      ]);
    });
    expect({
      ada: ada.map(({ told }) => told),
      grace: grace.told,
    }).toStrictEqual({
      ada: [
        [{ revoked: true }, { versionChanged: true }],
        [{ revoked: true }, { versionChanged: true }],
      ],
      grace: [{ versionChanged: true }],
    });
  });

  it("refuses a person's follower past their bound, letting go of none of theirs, which keep being told", async () => {
    const host = hostOfNewApp();
    const theirs = await Promise.all(
      Array.from({ length: 64 }, async () => await follow(host, "ada"))
    );

    const refused = await follow(host, "ada");
    await host.workflowRunsChanged("ada");

    await vi.waitFor(() => {
      expect(theirs.every(({ told }) => told.length === 1)).toBeTruthy();
    });
    expect({
      refused: refused.status,
      closed: theirs.filter(({ closed }) => closed.length > 0).length,
    }).toStrictEqual({ refused: 429, closed: 0 });
  });
});
