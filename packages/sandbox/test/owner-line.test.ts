/**
 * An owner's line on the on-prem sandbox, on plain workerd: sessions of
 * one owner past its share of the pool wait for a place in the order they
 * came, each up to its own wait, and are refused at once only past the
 * line's bound (src/owner-places.ts). Sessions opened as core
 * opens them, each held while its socket is open.
 */
import { once } from "node:events";
import { IncomingMessage, request as httpRequest } from "node:http";
import { Socket } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  sandboxCallIdHeader,
  sandboxCpuHeader,
  sandboxDeadlineHeader,
  sandboxOwnerHeader,
  sandboxWaitHeader,
} from "../../../apps/core/src/sandbox/headers.ts";
import { cleanUp } from "../../../scripts/workerd/workerd-test-server.ts";
import { nativeWorkerd } from "../src/host-files.ts";
import { startSandboxSupervisor } from "../src/supervisor.ts";
import type { SandboxSupervisor } from "../src/supervisor.ts";

/** A session asked for: how it was answered, once it is, and how its caller leaves. */
interface Asked {
  answered: Promise<{ status: number; socket?: Socket }>;
  leave: () => void;
}

describe("an owner's line on the on-prem sandbox", () => {
  let supervisor: SandboxSupervisor;

  beforeAll(async () => {
    // Two processes: an owner's share is one, and its line holds
    // ⌊6 × 1 / 2⌋ = 3 of its sessions.
    supervisor = await startSandboxSupervisor({
      workerd: nativeWorkerd,
      processes: 2,
      maxWaiting: 6,
      log: () => {},
    });
  }, 120_000);

  afterAll(async () => {
    await supervisor.stop();
    cleanUp();
  });

  /** A session of `owner` asked for, waiting up to `waitMs` for a place. */
  const ask = (owner: string, waitMs = 20_000): Asked => {
    const upgrade = httpRequest({
      socketPath: supervisor.socket,
      path: "/session",
      headers: {
        connection: "upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        [sandboxDeadlineHeader]: "60000",
        [sandboxCpuHeader]: "5000",
        [sandboxWaitHeader]: String(waitMs),
        [sandboxCallIdHeader]: crypto.randomUUID(),
        [sandboxOwnerHeader]: owner,
      },
    });
    // A caller that leaves ends its own request: nothing hears of it.
    upgrade.on("error", () => {});
    upgrade.end();
    const answered = Promise.race([
      once(upgrade, "upgrade").then((args: unknown[]) => ({
        args,
        upgraded: true,
      })),
      once(upgrade, "response").then((args: unknown[]) => ({
        args,
        upgraded: false,
      })),
    ]).then(({ args: [first, second], upgraded }) => {
      if (upgraded && second instanceof Socket) {
        return { status: 101, socket: second };
      }
      if (first instanceof IncomingMessage) {
        first.resume();
        return { status: first.statusCode ?? 0 };
      }
      throw new TypeError("The session got no answer");
    });
    return {
      answered,
      leave: () => {
        answered.catch(() => {});
        upgrade.destroy();
      },
    };
  };

  /** Asks for a session of `owner` that waits, once the line holds `before` of them. */
  const waiting = async (
    owner: string,
    before: number,
    waitMs?: number
  ): Promise<Asked> => {
    const asked = ask(owner, waitMs);
    await expect
      .poll(() => supervisor.stats().waitingForOwners)
      .toBe(before + 1);
    return asked;
  };

  /** Lets go of every session the supervisor still holds, as a test ends. */
  const holdsNone = async (): Promise<void> => {
    await expect
      .poll(() => supervisor.stats().ownerPlaces, { timeout: 10_000 })
      .toBe(0);
  };

  it("serves an owner's sessions past its share in the order they came, each once the one before it ends, none refused", async () => {
    const held = await ask("app-order").answered;
    const named = ["first", "second", "third"];
    const turns: Promise<{ name: string; status: number; socket?: Socket }>[] =
      [];
    for (const name of named) {
      // oxlint-disable-next-line no-await-in-loop -- each after the one before is in the line
      const asked = await waiting("app-order", turns.length);
      turns.push(asked.answered.then((answer) => ({ name, ...answer })));
    }
    const served: string[] = [];
    const statuses: number[] = [];
    let ending = held.socket;
    while (served.length < named.length) {
      ending?.destroy();
      // oxlint-disable-next-line no-await-in-loop -- the next one served once the one before ends
      const next = await Promise.race(
        turns.filter((_, at) => !served.includes(named[at] ?? ""))
      );
      served.push(next.name);
      statuses.push(next.status);
      ending = next.socket;
    }
    ending?.destroy();
    await holdsNone();

    expect({ held: held.status, served, statuses }).toStrictEqual({
      held: 101,
      served: named,
      statuses: [101, 101, 101],
    });
  }, 60_000);

  it("tells a session whose wait for its owner's room ends that the App is busy", async () => {
    const held = await ask("app-wait").answered;
    const lateAsked = await waiting("app-wait", 0, 300);
    const late = await lateAsked.answered;
    held.socket?.destroy();
    await holdsNone();

    expect({ held: held.status, late: late.status }).toStrictEqual({
      held: 101,
      late: 429,
    });
  }, 60_000);

  it("gives the place of a session whose caller left the line to the next in it", async () => {
    const held = await ask("app-leave").answered;
    const leaving = await waiting("app-leave", 0);
    const next = await waiting("app-leave", 1);
    leaving.leave();
    await expect.poll(() => supervisor.stats().waitingForOwners).toBe(1);
    held.socket?.destroy();
    const turn = await next.answered;
    turn.socket?.destroy();
    await holdsNone();

    expect({ held: held.status, turn: turn.status }).toStrictEqual({
      held: 101,
      turn: 101,
    });
  }, 60_000);

  it("refuses at once a session past its owner's line, and serves those in it", async () => {
    const held = await ask("app-bound").answered;
    const inLine = [
      await waiting("app-bound", 0),
      await waiting("app-bound", 1),
      await waiting("app-bound", 2),
    ];
    // Answered while every place stays held and every wait runs on.
    const past = await ask("app-bound").answered;
    let ending = held.socket;
    const statuses: number[] = [];
    for (const asked of inLine) {
      ending?.destroy();
      // oxlint-disable-next-line no-await-in-loop -- each served once the one before ends
      const turn = await asked.answered;
      statuses.push(turn.status);
      ending = turn.socket;
    }
    ending?.destroy();
    await holdsNone();

    expect({ held: held.status, past: past.status, statuses }).toStrictEqual({
      held: 101,
      past: 429,
      statuses: [101, 101, 101],
    });
  }, 60_000);
});
