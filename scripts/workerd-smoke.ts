/**
 * On-prem smoke run: bundles core as it ships, minified, checks the bundle
 * still does what it did (workerd-minified-checks.ts), and serves it on plain workerd
 * (no Wrangler, no Miniflare), checks it answers, and waits for its built-in
 * content to install: it fails on any failure core or workerd logs before
 * that. Then opens the frontend through the on-prem profile's assets
 * service, and delivers signed raw mail to core's ingress, as the router
 * does in the cloud and a mail bridge on-prem. Keeps the code on-prem
 * ready: only platform APIs that also run on workerd.
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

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
import { pageKitPath } from "../packages/shared/src/page-limits.ts";
import { routerSecretHeader } from "../packages/shared/src/router.ts";
import { writeAssetsService } from "./workerd-assets.ts";
import { d1DatabasesOf, writeD1Service } from "./workerd-d1.ts";
import { bundledModules, checkMinified } from "./workerd-minified-checks.ts";
import { writeR2Service } from "./workerd-r2.ts";
import { nativeWorkerd, startSandboxSupervisor } from "./workerd-sandbox.ts";
import type { SandboxSupervisor } from "./workerd-sandbox.ts";
import {
  coreWranglerConfig,
  smokeConfig,
  smokeHostname,
} from "./workerd-smoke-config.ts";
import { coreStarted, installedOnWorkerd } from "./workerd-smoke-start.ts";
import type { KnownGap } from "./workerd-smoke-start.ts";

const ROUTER_SECRET = "smoke-router-secret";
const ATTEMPTS = 50;
const RETRY_DELAY_MS = 100;
const INSTALL_TIMEOUT_MS = 120_000;

/**
 * What the on-prem profile can't do yet, so the install can't complete:
 * each would excuse exactly its own failure (its event, error and the
 * function that threw it), and the run says so. None now: the install must
 * be complete.
 */
const knownGaps: KnownGap[] = [];
const core = path.join(import.meta.dirname, "../apps/core");
const out = mkdtempSync(path.join(tmpdir(), "grasp-os-workerd-"));

// The same build and bundle core's release runs, so what's served below
// is what ships.
execFileSync("vp", ["run", "build"], { cwd: core, stdio: "inherit" });
await bundleCore(out);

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

// The on-prem profile's D1 service, and core's D1 migrations for it.
writeD1Service(out, d1DatabasesOf(coreWranglerConfig));
// And its R2 service, and its assets service (over apps/web/dist, which
// `vp run --filter @grasp-os/web build` fills and core's build adds the
// compiler to).
writeR2Service(out);
writeAssetsService(out);

// Durable Objects keep their SQLite databases on disk, as on-prem. Removed
// with the rest of `out`.
const storage = path.join(out, "storage");
mkdirSync(storage);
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
 * signed for the client's own address, core takes it to its email
 * triggers; signed with any other key, it refuses it. A fresh deployment
 * has no workflow receiving mail, so what core takes bounces with
 * `receiveEmail`'s reason, as Email Routing would bounce it.
 */
const mailDelivered = async (origin: string): Promise<void> => {
  const own = await mailIngressRequest(
    origin,
    ROUTER_SECRET,
    rawMail(`invoices@${smokeHostname}`)
  );
  await expectAnswer("signed mail to the client", await fetch(own.request), {
    status: mailRejectedStatus,
    body: JSON.stringify({ reason: "No such address." }),
  });

  // The same message, signed with a key derived from another secret.
  const forged = await mailIngressRequest(
    origin,
    ROUTER_SECRET,
    rawMail(`invoices@${smokeHostname}`)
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
 * A file of the kit, as a frame imports it through core and the on-prem
 * assets service: compressed as the release built it, under the length
 * of what it built, to a client that takes Brotli, and as it is to one
 * that doesn't, each decoding to the bytes its name is the hash of.
 * Node's `fetch` decodes Brotli.
 */
const kitServed = async (origin: string): Promise<void> => {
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
  for (const accept of ["gzip, deflate, br", "gzip, deflate"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const response = await fetch(new URL(`${pageKitPath}/${file}.js`, origin), {
      headers: {
        [routerSecretHeader]: ROUTER_SECRET,
        "accept-encoding": accept,
      },
    });
    // oxlint-disable-next-line no-await-in-loop -- see above
    const bytes = Buffer.from(await response.arrayBuffer());
    const encoding = response.headers.get("content-encoding");
    const length = Number(response.headers.get("content-length"));
    const served = {
      named: createHash("sha256").update(bytes).digest("hex") === file,
      encoding,
      length:
        encoding === "br" ? length === twinBytes : length === bytes.length,
    };
    const expected = {
      named: true,
      encoding: accept.includes("br") ? "br" : null,
      length: true,
    };
    if (!response.ok || JSON.stringify(served) !== JSON.stringify(expected)) {
      throw new Error(
        `the kit's file ${file} for ${accept}: core answered ${String(response.status)} ${JSON.stringify(served)}`
      );
    }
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
      modules,
      storage,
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

  await coreStarted(coreProcess, {
    url: `http://127.0.0.1:${PORT}/health`,
    headers: { [routerSecretHeader]: ROUTER_SECRET },
    fetch,
    attempts: ATTEMPTS,
    retryDelayMs: RETRY_DELAY_MS,
  });
  const excused = await installedOnWorkerd(
    coreProcess,
    { [Symbol.asyncIterator]: () => lines },
    knownGaps,
    INSTALL_TIMEOUT_MS
  );
  for (const { why } of excused) {
    console.warn(`known on-prem gap: ${why}`);
  }
  await frontendServed(`http://127.0.0.1:${PORT}`);
  await kitServed(`http://127.0.0.1:${PORT}`);
  await mailDelivered(`http://127.0.0.1:${PORT}`);
  console.info(
    excused.length === 0
      ? "core runs on workerd, its built-in content installed, it serves the frontend and the kit, and it takes signed mail"
      : "core runs on workerd, its built-in content installed but for the known gaps above, it serves the frontend and the kit, and it takes signed mail"
  );
} finally {
  server?.kill();
  await sandbox?.stop();
  rmSync(out, { force: true, recursive: true });
}
