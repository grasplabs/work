/**
 * On-prem smoke run: bundles core as it ships, minified, checks the bundle
 * still does what it did (workerd-minified-checks.ts), and serves it on plain workerd
 * (no Wrangler, no Miniflare), checks it answers, and waits for its built-in
 * content to install: it fails on any failure core or workerd logs before
 * that. Then opens the frontend through the on-prem profile's assets
 * service, and an App's address of the install's own name, and delivers
 * signed raw mail to core's ingress, as the router
 * does in the cloud and a mail bridge on-prem. Connect, built as it ships,
 * runs beside core with an install's three networks (workerd-smoke-config
 * .ts), and the run waits for core's clock to reach it over core's
 * `CONNECT` binding: every task of core's clock run, those that call
 * connect among them, and connect's own clock armed by one of them and
 * every one of its tasks run on its D1, with nothing failing meanwhile.
 * Keeps the code on-prem ready: only platform APIs that also run on
 * workerd.
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { brotliDecompressSync } from "node:zlib";

import { z } from "zod";

import { bundleCore } from "../apps/core/bundle.ts";
import { brotliTwinPath } from "../packages/compiler/src/brotli.ts";
import { compilerAssets, kitFilePath } from "../packages/compiler/src/kit.ts";
import {
  mailIngressRequest,
  mailRejectedStatus,
  mailSignatureHeader,
  signMail,
} from "../packages/shared/src/mail-ingress.ts";
import type { RawMail } from "../packages/shared/src/mail-ingress.ts";
import {
  pageCheckPath,
  pageKitPath,
} from "../packages/shared/src/page-limits.ts";
import { routerSecretHeader } from "../packages/shared/src/router.ts";
import { writeAssetsService } from "./workerd-assets.ts";
import { d1DatabasesOf, writeD1Service } from "./workerd-d1.ts";
import { bundledModules, checkMinified } from "./workerd-minified-checks.ts";
import { writeR2Service } from "./workerd-r2.ts";
import { nativeWorkerd, startSandboxSupervisor } from "./workerd-sandbox.ts";
import type { SandboxSupervisor } from "./workerd-sandbox.ts";
import {
  connectWranglerConfig,
  coreWranglerConfig,
  smokeAppsOrigin,
  smokeConfig,
  smokeInbox,
} from "./workerd-smoke-config.ts";
import {
  checkedOnWorkerd,
  coreStarted,
  installedOnWorkerd,
} from "./workerd-smoke-start.ts";
import type { KnownGap } from "./workerd-smoke-start.ts";

const ROUTER_SECRET = "smoke-router-secret";
const ATTEMPTS = 50;
const RETRY_DELAY_MS = 100;
const INSTALL_TIMEOUT_MS = 120_000;
/**
 * How long core's and connect's clocks may take to run once: core arms its
 * own clock on its first request and runs its tasks a second later, one of
 * which arms connect's, whose tasks run a second after that.
 */
const CLOCKS_TIMEOUT_MS = 60_000;

/**
 * What the on-prem profile can't do yet, so the install can't complete:
 * each would excuse exactly its own failure (its event, error and the
 * function that threw it), and the run says so. None now: the install must
 * be complete.
 */
const knownGaps: KnownGap[] = [];
const core = path.dirname(coreWranglerConfig);
const connect = path.dirname(connectWranglerConfig);
const out = mkdtempSync(path.join(tmpdir(), "grasp-os-workerd-"));
// Connect's bundle, in a directory of its own beside core's.
const connectOut = path.join(out, "connect");

// The same build and bundle core's release runs, so what's served below
// is what ships. First: bundling core empties `out`.
execFileSync("vp", ["run", "build"], { cwd: core, stdio: "inherit" });
await bundleCore(out);
// And connect's, which its release bundles with Wrangler's dry run.
execFileSync("vp", ["run", "build"], { cwd: connect, stdio: "inherit" });
execFileSync("wrangler", ["deploy", "--dry-run", "--outdir", connectOut], {
  cwd: connect,
  stdio: "inherit",
});

// A port nothing listens on now, picked by the OS and closed again for
// workerd to take, so no other server answers the health check.
const freePort = async (): Promise<number> => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (address === null || typeof address === "string") {
    throw new Error("no free port for workerd");
  }
  return address.port;
};
const PORT = await freePort();

// Core's chunks, its Durable Object migrations, the Grasp skills and
// oxc-parse.wasm are bundled next to index.js (`bundledModules`).
const modules = [
  `(name = "index.js", esModule = embed "index.js")`,
  ...bundledModules(out),
];
await checkMinified(out);

// The on-prem profile's D1 service, and core's and connect's D1 migrations
// for it.
writeD1Service(out, [
  ...d1DatabasesOf(coreWranglerConfig),
  ...d1DatabasesOf(connectWranglerConfig),
]);
// And its R2 service, and its assets service (over apps/web/dist, which
// `vp run --filter @grasp-os/web build` fills and core's build adds the
// compiler to).
writeR2Service(out);
writeAssetsService(out);

// Durable Objects keep their SQLite databases on disk, as on-prem. Removed
// with the rest of `out`.
const storage = path.join(out, "storage");
mkdirSync(storage);
// And connect's, apart from core's: both have a class named `Clock`.
const connectStorage = path.join(out, "connect-storage");
mkdirSync(connectStorage);
// And the R2 service its objects' bodies, as files.
const files = path.join(out, "files");
mkdirSync(files);

/** A message to `to`, as Email Routing hands it over, sent now. */
const rawMail = (to: string): RawMail => ({
  to,
  from: "ben@example.com",
  raw: new TextEncoder().encode(
    [
      "From: Ben <ben@example.com>",
      `To: ${to}`,
      "Subject: Invoice INV-7",
      "Message-ID: <inv-7@example.com>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Please pay by Friday.",
      "",
    ].join("\r\n")
  ),
  sentAt: new Date().toISOString(),
});

/** Throws, saying what core answered instead, unless it's `expected`. */
const expectAnswer = async (
  what: string,
  response: Response,
  expected: { status: number; body: string }
): Promise<void> => {
  const answer = { status: response.status, body: await response.text() };
  if (answer.status !== expected.status || answer.body !== expected.body) {
    throw new Error(
      `${what}: core answered ${JSON.stringify(answer)}, not ${JSON.stringify(expected)}`
    );
  }
};

/**
 * Delivers raw mail to core's ingress as the router's mail sorter sends it
 * (@grasp-os/shared/mail-ingress), and as an on-prem mail bridge would:
 * signed for its inbox with a tag (`smokeInbox`), core takes it to its
 * email triggers; signed with any other key, it refuses it. A fresh deployment
 * has no workflow receiving mail, so what core takes bounces with
 * `receiveEmail`'s reason, as Email Routing would bounce it.
 */
const mailDelivered = async (origin: string): Promise<void> => {
  const own = await mailIngressRequest(
    origin,
    ROUTER_SECRET,
    rawMail(smokeInbox.replace("@", "+invoices@"))
  );
  await expectAnswer("signed mail to the client", await fetch(own.request), {
    status: mailRejectedStatus,
    body: JSON.stringify({ reason: "No such address." }),
  });

  // The same message, signed with a key derived from another secret.
  const forged = await mailIngressRequest(
    origin,
    ROUTER_SECRET,
    rawMail(smokeInbox.replace("@", "+invoices@"))
  );
  forged.request.headers.set(
    mailSignatureHeader,
    await signMail("not-the-router-secret", forged.mail)
  );
  const refused = await fetch(forged.request);
  if (refused.status !== 403) {
    throw new Error(
      `mail signed with another key: core answered ${String(refused.status)}, not 403`
    );
  }
  await refused.body?.cancel();
};

/** A script the page loads from the frontend's own files. */
const pageScript = /<script[^>]*\ssrc="(?<src>\/[^"]+\.js)"/u;

/**
 * Opens the frontend as a browser does, through core and the on-prem
 * assets service: its index page, the same page at one of the frontend's
 * own routes (the single-page-app fallback core's entry relies on), and a
 * script the page loads, typed as JavaScript.
 */
const frontendServed = async (origin: string): Promise<void> => {
  const headers = { [routerSecretHeader]: ROUTER_SECRET };
  const page = async (pathname: string) => {
    const response = await fetch(new URL(pathname, origin), { headers });
    const type = response.headers.get("content-type") ?? "";
    const body = await response.text();
    if (!(response.ok && type.startsWith("text/html"))) {
      throw new Error(
        `the frontend at ${pathname}: core answered ${String(response.status)} ${type}, not its index page`
      );
    }
    return body;
  };
  const index = await page("/");
  if ((await page("/workflows")) !== index) {
    throw new Error("the frontend's own route: not its index page");
  }
  const src = pageScript.exec(index)?.groups?.src;
  if (src === undefined) {
    throw new Error("the frontend's index page loads no script of its own");
  }
  const script = await fetch(new URL(src, origin), { headers });
  await script.body?.cancel();
  const type = script.headers.get("content-type") ?? "";
  if (!(script.ok && type.includes("javascript"))) {
    throw new Error(
      `the frontend's script ${src}: core answered ${String(script.status)} ${type}`
    );
  }
};

/**
 * What core on `port` answers for `path` at `host`, one of the install's
 * Apps' addresses, as an App's frame asks it (`Sec-Fetch-Site:
 * same-origin`): its status, headers and the bytes it sent, as they came.
 * Node's `fetch` takes no Host of the caller's, so it goes over `http`
 * itself, to this machine, as the install's own DNS sends it there.
 */
const askedAt = async (
  port: number,
  host: string,
  pathname: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: IncomingHttpHeaders; bytes: Buffer }> => {
  const answered = Promise.withResolvers<{
    status: number;
    headers: IncomingHttpHeaders;
    bytes: Buffer;
  }>();
  const asked = httpRequest(
    {
      host: "127.0.0.1",
      port,
      path: pathname,
      headers: {
        host,
        [routerSecretHeader]: ROUTER_SECRET,
        "sec-fetch-site": "same-origin",
        ...headers,
      },
    },
    (answer) => {
      const chunks: Buffer[] = [];
      answer.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      answer.on("end", () => {
        answered.resolve({
          status: answer.statusCode ?? 0,
          headers: answer.headers,
          bytes: Buffer.concat(chunks),
        });
      });
      answer.on("error", answered.reject);
    }
  );
  asked.on("error", answered.reject);
  asked.end();
  return await answered.promise;
};

/**
 * An App's address of the install, on plain workerd: a frame of Grasp's
 * own page reaches it there (its check page, which the install's settings
 * frame), as the install's one wildcard name, DNS record and certificate
 * serve it, with nothing outside the install.
 */
const appAddressServed = async (port: number): Promise<void> => {
  const { host } = new URL(smokeAppsOrigin.replace("*", "check"));
  const answer = await askedAt(port, host, pageCheckPath, {
    "sec-fetch-dest": "iframe",
  });
  const page = answer.bytes.toString("utf-8");
  if (answer.status !== 200 || !page.includes("grasp:app-reached")) {
    throw new Error(
      `an App's address of the install: core answered ${String(answer.status)}, not its check page`
    );
  }
};

/**
 * A file of the kit, as a frame imports it through core and the on-prem
 * assets service, at an App's address of the install: compressed as the
 * release built it, under the length of what it built, to a client that
 * takes Brotli, and as it is to one that doesn't, each decoding to the
 * bytes its name is the hash of.
 */
const kitServed = async (port: number): Promise<void> => {
  const version = /"(?<version>[0-9a-f]+)"/u.exec(
    readFileSync(
      path.join(import.meta.dirname, "../packages/compiler/dist/version.js"),
      "utf-8"
    )
  )?.groups?.version;
  const release = path.join(
    import.meta.dirname,
    "../apps/web/dist",
    compilerAssets.directory(version ?? "")
  );
  const [file = ""] = Object.values(
    z
      .object({ files: z.record(z.string(), z.string()) })
      .parse(
        JSON.parse(
          readFileSync(path.join(release, compilerAssets.kitFiles), "utf-8")
        )
      ).files
  );
  const twinBytes = statSync(
    path.join(release, brotliTwinPath(kitFilePath(file)))
  ).size;
  const { host } = new URL(smokeAppsOrigin.replace("*", "check"));
  for (const accept of ["gzip, deflate, br", "gzip, deflate"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const response = await askedAt(port, host, `${pageKitPath}/${file}.js`, {
      "accept-encoding": accept,
    });
    const encoding = response.headers["content-encoding"] ?? null;
    const bytes =
      encoding === "br" ? brotliDecompressSync(response.bytes) : response.bytes;
    const length = Number(response.headers["content-length"]);
    const served = {
      named: createHash("sha256").update(bytes).digest("hex") === file,
      encoding,
      length:
        encoding === "br"
          ? length === twinBytes
          : length === response.bytes.length,
    };
    const expected = {
      named: true,
      encoding: accept.includes("br") ? "br" : null,
      length: true,
    };
    if (
      response.status !== 200 ||
      JSON.stringify(served) !== JSON.stringify(expected)
    ) {
      throw new Error(
        `the kit's file ${file} for ${accept}: core answered ${String(response.status)} ${JSON.stringify(served)}`
      );
    }
  }
};

/** A task's row in a clock's own database (@grasp-os/workerflow/clock). */
const clockTaskSchema = z.object({
  name: z.string(),
  outcome: z.string().nullable(),
});

/** SQLite's `SQLITE_BUSY`: a writer holds the database for now. */
const sqliteBusy = 5;

/**
 * Whether reading a clock's database failed only because it isn't ready:
 * its table not made yet (it comes with the clock's first alarm), or a
 * write in progress. Anything else is the smoke's failure.
 */
const notReadYet = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message === "no such table: clock_schedule" ||
    Reflect.get(error, "errcode") === sqliteBusy);

/**
 * The tasks the clock whose Durable Objects are in `objects` has recorded
 * in its object's database on disk, read only: none until something armed
 * it and its alarm ran.
 */
const clockTasksIn = (objects: string): z.infer<typeof clockTaskSchema>[] => {
  const dir = path.join(objects, "Clock");
  const file = existsSync(dir)
    ? readdirSync(dir).find((name) => name.endsWith(".sqlite"))
    : undefined;
  if (file === undefined) {
    return [];
  }
  const db = new DatabaseSync(path.join(dir, file), { readOnly: true });
  try {
    return z
      .array(clockTaskSchema)
      .parse(db.prepare("SELECT name, outcome FROM clock_schedule").all());
  } catch (error) {
    if (notReadYet(error)) {
      return [];
    }
    throw error;
  } finally {
    db.close();
  }
};

/**
 * Resolves once core reached connect over its `CONNECT` binding and both
 * ran on plain workerd: core's clock ran every one of its tasks once, among
 * them those that call connect (its `connect.clock` task calls connect's
 * `ensureClock`, the only call that arms connect's clock here; others take
 * connect's audit events and connector events and read its reader groups),
 * and connect's clock ran every one of its own, on its D1. Rejects on a
 * task that failed.
 */
const clocksRan = async (signal: AbortSignal): Promise<void> => {
  const clocks = { core: storage, connect: connectStorage };
  while (!signal.aborted) {
    const ran = Object.entries(clocks).map(([worker, dir]) => {
      const tasks = clockTasksIn(dir);
      const failed = tasks.filter(({ outcome }) => outcome === "failed");
      if (failed.length > 0) {
        throw new Error(
          `${worker}'s clock tasks failed: ${failed.map(({ name }) => name).join(", ")}`
        );
      }
      return tasks.length > 0 && tasks.every(({ outcome }) => outcome === "ok");
    });
    if (ran.every(Boolean)) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- polled one after the other
    await sleep(RETRY_DELAY_MS);
  }
};

// Everything from here runs inside the scope that stops the sandbox
// supervisor and core and removes `out`, however the run ends.
let sandbox: SandboxSupervisor | undefined;
let server: ChildProcess | undefined;
try {
  // The sandbox supervisor core's SANDBOX_HOST reaches, with its pool of
  // workerd processes, as on-prem runs it beside core.
  sandbox = await startSandboxSupervisor({ workerd: nativeWorkerd });

  writeFileSync(
    path.join(out, "config.capnp"),
    smokeConfig({
      port: PORT,
      sandboxSocket: sandbox.socket,
      routerSecret: ROUTER_SECRET,
      // Fresh for the run, as an install makes its own: 32 random bytes.
      capabilitySigningKey: randomBytes(32).toString("base64"),
      tokenEncryptionKey: randomBytes(32).toString("base64"),
      modules,
      // Connect's index.js, and what its bundle writes beside it (its
      // Durable Objects' migrations), as core's (`bundledModules`).
      connectModules: [
        `(name = "index.js", esModule = embed "connect/index.js")`,
        ...bundledModules(connectOut).map((entry) =>
          entry.replace(/embed "/u, 'embed "connect/')
        ),
      ],
      storage,
      connectStorage,
      files,
    })
  );

  const coreProcess = spawn(
    "workerd",
    ["serve", path.join(out, "config.capnp")],
    {
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  server = coreProcess;

  // Everything workerd writes, line by line, both shown and checked.
  const output = new PassThrough();
  for (const stream of [coreProcess.stdout, coreProcess.stderr]) {
    createInterface({ input: stream }).on("line", (line) => {
      console.info(line);
      output.write(`${line}\n`);
    });
  }
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  // Read by one check after another: none may close it when it stops.
  const workerdLines = {
    [Symbol.asyncIterator]: () => ({ next: async () => await lines.next() }),
  };

  await coreStarted(coreProcess, {
    url: `http://127.0.0.1:${PORT}/health`,
    headers: { [routerSecretHeader]: ROUTER_SECRET },
    fetch,
    attempts: ATTEMPTS,
    retryDelayMs: RETRY_DELAY_MS,
  });
  const excused = await installedOnWorkerd(
    coreProcess,
    workerdLines,
    knownGaps,
    INSTALL_TIMEOUT_MS
  );
  for (const { why } of excused) {
    console.warn(`known on-prem gap: ${why}`);
  }
  await frontendServed(`http://127.0.0.1:${PORT}`);
  await appAddressServed(PORT);
  await kitServed(PORT);
  await mailDelivered(`http://127.0.0.1:${PORT}`);
  await checkedOnWorkerd(
    coreProcess,
    workerdLines,
    knownGaps,
    "core's and connect's clocks had run",
    clocksRan,
    CLOCKS_TIMEOUT_MS
  );
  console.info(
    excused.length === 0
      ? "core runs on workerd, its built-in content installed, it serves the frontend, and the kit at an App's address of the install's own name, it takes signed mail, and it reaches connect, which runs beside it on its three networks"
      : "core runs on workerd, its built-in content installed but for the known gaps above, it serves the frontend, and the kit at an App's address of the install's own name, it takes signed mail, and it reaches connect, which runs beside it on its three networks"
  );
} finally {
  server?.kill();
  await sandbox?.stop();
  rmSync(out, { force: true, recursive: true });
}
