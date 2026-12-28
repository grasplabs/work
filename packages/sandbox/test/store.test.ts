/**
 * App package files on the on-prem sandbox (src/store.ts): core
 * stores each file once on the supervisor, by its SHA-256, and a call
 * names its files, which the supervisor links into the folder of the
 * call's own process. A stand-in core (apps/core/test/workerd/
 * session-worker.ts) runs the same `runInSession` and `storedOnHost` core
 * runs.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { IncomingMessage, request as httpRequest } from "node:http";
import type { ClientRequest } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import {
  sandboxCallIdHeader,
  sandboxCpuHeader,
  sandboxDeadlineHeader,
  sandboxOwnerHeader,
  sandboxWaitHeader,
} from "../../../apps/core/src/sandbox/headers.ts";
import { serveStandIn } from "../../../scripts/workerd/workerd-stand-in.ts";
import { cleanUp } from "../../../scripts/workerd/workerd-test-server.ts";
import { nativeWorkerd } from "../src/host-files.ts";
import { maxFileBytes, sha256Pattern, storeBytes } from "../src/store.ts";
import { startSandboxSupervisor } from "../src/supervisor.ts";
import type { SandboxSupervisor } from "../src/supervisor.ts";
import { runIn } from "./session-cases.ts";

/** A package file as large as one may be, all of its bytes `mark`. */
const fileOf = (mark: number): { sha256: string; bytes: Buffer } => {
  const bytes = Buffer.alloc(maxFileBytes, mark);
  return { sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
};

describe("App package files on the on-prem sandbox", () => {
  let supervisor: SandboxSupervisor;
  let coreUrl: string;

  beforeAll(async () => {
    supervisor = await startSandboxSupervisor({
      workerd: nativeWorkerd,
      processes: 2,
      log: () => {},
    });
    coreUrl = await serveStandIn("session-worker.ts", supervisor.socket);
  }, 120_000);

  afterAll(async () => {
    await supervisor.stop();
    cleanUp();
  });

  const run = runIn(() => coreUrl);

  /** What the supervisor answers `method` of `at`, as core asks it. */
  const asked = async (
    method: string,
    at: string,
    body?: Buffer | string
  ): Promise<{ status: number; text: string }> => {
    const request = httpRequest({
      socketPath: supervisor.socket,
      path: at,
      method,
      headers:
        body === undefined
          ? {}
          : { "content-length": String(Buffer.byteLength(body)) },
    });
    request.end(body);
    const answered: unknown[] = await once(request, "response");
    const response = answered.at(0);
    if (!(response instanceof IncomingMessage)) {
      throw new TypeError("The supervisor answered nothing");
    }
    let text = "";
    for await (const chunk of response) {
      text += String(chunk);
    }
    return { status: response.statusCode ?? 0, text };
  };

  /** Stores `file` as core does. */
  const stored = async (file: {
    sha256: string;
    bytes: Buffer;
  }): Promise<number> => {
    const answer = await asked("PUT", `/files/${file.sha256}`, file.bytes);
    return answer.status;
  };

  /** Which of `files` the supervisor says it lacks, as core asks before a call. */
  const lacking = async (
    files: readonly { sha256: string }[]
  ): Promise<unknown> => {
    const { text } = await asked(
      "POST",
      "/files",
      JSON.stringify(
        files.map(({ sha256 }) => ({ sha256, size: maxFileBytes }))
      )
    );
    return JSON.parse(text);
  };

  /** A session opened as core opens one, its socket left to the test. */
  const opened = async (id: string): Promise<Socket> => {
    const upgrade = httpRequest({
      socketPath: supervisor.socket,
      path: "/session",
      headers: {
        connection: "upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        [sandboxDeadlineHeader]: "10000",
        [sandboxCpuHeader]: "5000",
        [sandboxWaitHeader]: "3000",
        [sandboxCallIdHeader]: id,
        [sandboxOwnerHeader]: "app-files",
      },
    });
    upgrade.end();
    const upgraded: unknown[] = await once(upgrade, "upgrade");
    const socket = upgraded.at(1);
    if (!(socket instanceof Socket)) {
      throw new TypeError("The upgrade gave no socket");
    }
    return socket;
  };

  it("runs a call whose package file core stored on the supervisor, the call naming it by its SHA-256", async () => {
    const before = supervisor.stats().store.received;
    const outcome = await run("packaged");

    expect({
      status: outcome.status,
      value: outcome.value,
      received: supervisor.stats().store.received - before,
    }).toStrictEqual({ status: "ok", value: "by reference", received: 1 });
  });

  it("runs a second call of a package file from what the supervisor kept: core sends it no more", async () => {
    const first = await run("packagedTwice");
    const afterFirst = supervisor.stats().store.received;
    const second = await run("packagedTwice");

    expect({
      values: [first.value, second.value],
      sentAgain: supervisor.stats().store.received - afterFirst,
    }).toStrictEqual({ values: ["kept", "kept"], sentAgain: 0 });
  });

  it("keeps a live call's package files past its bound, letting go of the oldest others, and lets go of them once the call is over", async () => {
    const id = crypto.randomUUID();
    const socket = await opened(id);
    const kept = fileOf(255);
    const keptStored = await stored(kept);
    const linked = await asked(
      "POST",
      `/link/${id}`,
      JSON.stringify([kept.sha256])
    );
    // As many as fill the store: one more than fits beside the call's.
    const others = Array.from({ length: storeBytes / maxFileBytes }, (_, at) =>
      fileOf(at)
    );
    for (const file of others) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another, as core stores them
      await stored(file);
    }
    const [oldest] = others;
    if (oldest === undefined) {
      throw new TypeError("No file to store");
    }
    // The call's file is older than all of them: only it being in use
    // spares it, and the oldest of the others goes in its place.
    const whileLive = await lacking([oldest]);
    await asked("POST", `/end/${id}`);
    socket.destroy();
    await expect
      .poll(() => supervisor.stats().store.inUse, {
        timeout: 10_000,
        interval: 50,
      })
      .toBe(0);
    await stored(fileOf(254));
    const afterwards = await lacking([kept]);

    expect({
      keptStored,
      linked: linked.status,
      whileLive,
      afterwards,
    }).toStrictEqual({
      keptStored: 200,
      linked: 200,
      whileLive: { missing: [oldest.sha256] },
      afterwards: { missing: [kept.sha256] },
    });
  }, 60_000);

  /** A PUT of `file` begun as core begins one, its body sent by the test. */
  const putting = (file: {
    sha256: string;
    bytes: Buffer;
  }): { body: ClientRequest; status: Promise<number> } => {
    const body = httpRequest({
      socketPath: supervisor.socket,
      path: `/files/${file.sha256}`,
      method: "PUT",
      headers: { "content-length": String(file.bytes.byteLength) },
    });
    const status = once(body, "response").then(([response]) => {
      if (!(response instanceof IncomingMessage)) {
        throw new TypeError("The supervisor answered nothing");
      }
      response.resume();
      return response.statusCode ?? 0;
    });
    return { body, status };
  };

  /** What the store says it holds, against what is on its disk. */
  const held = (): { counted: number; onDisk: number; parts: number } => {
    const folder = path.join(supervisor.dir, "files");
    const names = readdirSync(folder);
    return {
      counted: supervisor.stats().store.bytes,
      onDisk: names
        .filter((name) => sha256Pattern.test(name))
        .reduce((sum, name) => sum + statSync(path.join(folder, name)).size, 0),
      parts: names.filter((name) => name.endsWith(".part")).length,
    };
  };

  it("keeps one copy of a file core sends twice at once, its bytes counted once", async () => {
    const file = fileOf(201);
    const half = file.bytes.byteLength / 2;
    const twice = [putting(file), putting(file)];
    for (const { body } of twice) {
      body.write(file.bytes.subarray(0, half));
    }
    for (const { body } of twice) {
      body.end(file.bytes.subarray(half));
    }
    const [first, second] = twice;
    const statuses = await Promise.all([first?.status, second?.status]);

    expect({ statuses, held: held() }).toStrictEqual({
      statuses: [200, 200],
      held: { counted: held().onDisk, onDisk: held().onDisk, parts: 0 },
    });
  }, 60_000);

  it("answers a file its disk fails to take as the sandbox being unavailable, not as bytes other than named, and takes it once the disk does", async () => {
    const file = fileOf(203);
    const folder = path.join(supervisor.dir, "files");
    const { mode } = statSync(folder);
    // Its folder can't be written: as a disk out of space or failing.
    chmodSync(folder, 0o500);
    let failing: number;
    try {
      failing = await stored(file);
    } finally {
      chmodSync(folder, mode);
    }
    const afterFailing = held();
    const again = await stored(file);

    expect({ failing, afterFailing, again }).toStrictEqual({
      failing: 503,
      afterFailing: {
        counted: afterFailing.onDisk,
        onDisk: afterFailing.onDisk,
        parts: 0,
      },
      again: 200,
    });
  }, 60_000);

  it("answers a file its disk fails to keep once written as unavailable, though its part file can't be removed either, and takes it once the disk does", async () => {
    const file = fileOf(204);
    const folder = path.join(supervisor.dir, "files");
    const { mode } = statSync(folder);
    const half = file.bytes.byteLength / 2;
    const sending = putting(file);
    sending.body.write(file.bytes.subarray(0, half));
    // Its part file being written: the disk then takes no other change.
    await vi.waitFor(() => {
      expect(held().parts).toBe(1);
    });
    chmodSync(folder, 0o500);
    let failing: number;
    try {
      sending.body.end(file.bytes.subarray(half));
      failing = await sending.status;
    } finally {
      chmodSync(folder, mode);
    }
    const left = held().parts;
    // What a supervisor starting next clears with its folder.
    for (const name of readdirSync(folder)) {
      if (name.endsWith(".part")) {
        rmSync(path.join(folder, name), { force: true });
      }
    }
    const again = await stored(file);

    expect({ failing, left, again }).toStrictEqual({
      failing: 503,
      left: 1,
      again: 200,
    });
  }, 60_000);

  it("never holds more than its bound while files come in at once, and keeps a file sent again once it was let go of", async () => {
    // Full: every file it held before is the oldest, and goes first.
    const filling = Array.from({ length: storeBytes / maxFileBytes }, (_, at) =>
      fileOf(100 + at)
    );
    for (const file of filling) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another, as core stores them
      await stored(file);
    }
    const coming = [fileOf(150), fileOf(151)].map((file) => putting(file));
    const half = maxFileBytes / 2;
    for (const [at, { body }] of coming.entries()) {
      body.write(fileOf(150 + at).bytes.subarray(0, half));
    }
    for (const [at, { body }] of coming.entries()) {
      body.end(fileOf(150 + at).bytes.subarray(half));
    }
    const [one, other] = coming;
    const statuses = await Promise.all([one?.status, other?.status]);
    const atOnce = held();
    // The two oldest went for them; the oldest is sent again at once.
    const [oldest] = filling;
    if (oldest === undefined) {
      throw new TypeError("No file to store");
    }
    const goneBefore = await lacking([oldest]);
    const again = await stored(oldest);
    const afterwards = await lacking([oldest]);

    expect({
      statuses,
      withinBound: atOnce.counted <= storeBytes,
      atOnce,
      goneBefore,
      again,
      afterwards,
      held: held(),
    }).toStrictEqual({
      statuses: [200, 200],
      withinBound: true,
      atOnce: { counted: atOnce.onDisk, onDisk: atOnce.onDisk, parts: 0 },
      goneBefore: { missing: [oldest.sha256] },
      again: 200,
      afterwards: { missing: [] },
      held: { counted: held().onDisk, onDisk: held().onDisk, parts: 0 },
    });
  }, 120_000);

  it("lets go of a session's files once it ends, however its links came: twice at once, and after it ended", async () => {
    const id = crypto.randomUUID();
    const socket = await opened(id);
    const file = fileOf(202);
    await stored(file);
    const linkIt = async (): Promise<number> => {
      const answer = await asked(
        "POST",
        `/link/${id}`,
        JSON.stringify([file.sha256])
      );
      return answer.status;
    };
    const atOnce = await Promise.all([linkIt(), linkIt()]);
    await asked("POST", `/end/${id}`);
    socket.destroy();
    await expect
      .poll(() => supervisor.stats().store.inUse, {
        timeout: 10_000,
        interval: 50,
      })
      .toBe(0);
    const afterEnd = await linkIt();

    expect({
      atOnce,
      afterEnd,
      inUse: supervisor.stats().store.inUse,
    }).toStrictEqual({ atOnce: [200, 200], afterEnd: 404, inUse: 0 });
  }, 60_000);

  it("clears as it starts what a supervisor that crashed left behind, its package files with it", async () => {
    const parent = mkdtempSync(path.join(tmpdir(), "gs-"));
    const left = path.join(parent, "grasp-sandbox-crashed");
    mkdirSync(path.join(left, "files"), { recursive: true });
    writeFileSync(path.join(left, "files", "a".repeat(64)), "left behind");
    // Its socket, left where it listened as its process was killed.
    const crashed = spawn(
      process.execPath,
      [
        "-e",
        'require("node:net").createServer().listen(process.argv[1], () => console.log("listening"))',
        path.join(left, "supervisor.sock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] }
    );
    await once(crashed.stdout, "data");
    crashed.kill("SIGKILL");
    await once(crashed, "exit");
    const next = await startSandboxSupervisor({
      workerd: nativeWorkerd,
      processes: 1,
      parent,
      log: () => {},
    });
    try {
      expect({
        leftBehind: existsSync(left),
        its: existsSync(next.dir),
      }).toStrictEqual({ leftBehind: false, its: true });
    } finally {
      await next.stop();
      rmSync(parent, { force: true, recursive: true });
    }
  }, 60_000);

  it("starts beside a crashed supervisor's folder it can't clear, and leaves alone a folder of its name whose socket isn't one", async () => {
    const parent = mkdtempSync(path.join(tmpdir(), "gs-"));
    const crashedLeft = path.join(parent, "grasp-sandbox-locked");
    const locked = path.join(crashedLeft, "files", "locked");
    mkdirSync(locked, { recursive: true });
    writeFileSync(path.join(locked, "a".repeat(64)), "left behind");
    const crashed = spawn(
      process.execPath,
      [
        "-e",
        'require("node:net").createServer().listen(process.argv[1], () => console.log("listening"))',
        path.join(crashedLeft, "supervisor.sock"),
      ],
      { stdio: ["ignore", "pipe", "inherit"] }
    );
    await once(crashed.stdout, "data");
    crashed.kill("SIGKILL");
    await once(crashed, "exit");
    // Its files can't be removed: their folder can't be written.
    chmodSync(locked, 0o500);
    const notOne = path.join(parent, "grasp-sandbox-not-one");
    mkdirSync(notOne);
    writeFileSync(path.join(notOne, "supervisor.sock"), "a file");
    const logged: unknown[] = [];
    try {
      const next = await startSandboxSupervisor({
        workerd: nativeWorkerd,
        processes: 1,
        parent,
        log: (event) => {
          logged.push(event.event);
        },
      });
      await next.stop();

      expect({
        notOne: existsSync(notOne),
        kept: logged.includes("sandbox.leftover_kept"),
      }).toStrictEqual({ notOne: true, kept: true });
    } finally {
      chmodSync(locked, 0o700);
      rmSync(parent, { force: true, recursive: true });
    }
  }, 60_000);
});
