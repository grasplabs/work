/**
 * Where the e2e stack runs, apart from `vp run dev`'s and from every other
 * checkout's, so a run always starts empty, as in CI, and never tests a
 * server another worktree started.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");

/**
 * Ports from 20000 up, eight per checkout, picked by its path: parallel
 * worktrees each get their own, and none is dev's (8787 to 8789). Two
 * checkouts that land on the same eight fail loudly, as Playwright never
 * reuses a server (playwright.config.ts); `E2E_PORT` then moves one.
 *
 * All below 32768, where Linux starts handing out ephemeral ports (the
 * local end of an outgoing connection, or a port 0 a process listens on):
 * the stack's own servers start at once and connect to each other, and
 * one took the fake AI providers' port as its local end before they
 * listened on it (EADDRINUSE on a CI runner, November 2026). macOS starts
 * at 49152.
 */
const firstPort = 20_000;
const ephemeralPorts = 32_768;
const portsEach = 8;
const portBlocks = Math.floor((ephemeralPorts - firstPort) / portsEach);
const hashed =
  firstPort +
  portsEach *
    (createHash("sha256").update(root).digest().readUInt32BE(0) % portBlocks);

const portOf = (value: string | undefined): number => {
  if (value === undefined) {
    return hashed;
  }
  const port = Number(value);
  // Its whole block below the ephemeral ports too, so an override can't
  // bring the race back.
  const highest = ephemeralPorts - portsEach;
  if (!Number.isInteger(port) || port < 1024 || port > highest) {
    throw new Error(
      `E2E_PORT must be a port from 1024 to ${highest}, below the ephemeral ports from ${ephemeralPorts}, not "${value}"`
    );
  }
  return port;
};

export const corePort = portOf(process.env.E2E_PORT);

/**
 * How many tests a stack runs at once (playwright.config.ts's `workers`),
 * locally as in CI's parts (scripts/test-runs/e2e-parts.ts): one local dev server
 * serves every test, and more at once slow it past the tests' waits
 * (pages, live updates).
 */
export const workersPerStack = 2;
export const idpPort = corePort + 1;
/** The fake AI providers' (e2e/model-fake.ts). */
export const modelFakePort = corePort + 2;
/**
 * Each wrangler's inspector: core's (with connect's), and the IdP's. Left
 * to wrangler, both took the first free port from 9229 as they started at
 * once, and one then found it taken (November 2026).
 */
export const coreInspectorPort = corePort + 3;
export const idpInspectorPort = corePort + 4;
/**
 * The admin's dev server (playwright.admin.config.ts), on a stack of its
 * own, in this checkout's block like the rest.
 */
export const adminPort = corePort + 5;
/**
 * Core itself (with connect), behind the router's stand-in
 * (e2e/router-stand-in.ts), which takes the origin's port.
 */
export const routedCorePort = corePort + 6;
/**
 * The package builder, run as a Node process (packages/builder/src/
 * serve.ts), which core reaches through its stand-in Worker
 * (`builderConfig`).
 */
export const builderPort = corePort + 7;

/**
 * The secret the router's stand-in and core share
 * (apps/core/src/http/router-secret.ts).
 */
export const coreRouterSecret = "e2e-router-secret";

/**
 * The stack's origin, over HTTPS as a client's is: its router's stand-in
 * (e2e/router-stand-in.ts) answers with HTTP/2, which browsers speak only
 * over TLS.
 */
export const origin = `https://localhost:${corePort}`;
export const idpOrigin = `http://localhost:${idpPort}`;
export const modelFakeOrigin = `http://localhost:${modelFakePort}`;

/**
 * Where the origin's certificate is for a run, outside the checkout, so
 * no key is ever committed: set by the process that makes it
 * (`makeOriginCertificate`), and so passed to every process it starts.
 */
const certificateDirVariable = "E2E_CERTIFICATE_DIR";

/**
 * The origin's certificate and its key, self-signed for `localhost`, made
 * as a run starts (playwright.config.ts) by the first process to load it,
 * Playwright's own, and read by every process that one starts
 * (`originCertificate`), which finds it set. A folder of its own for each
 * run, which only its owner can read, removed as that process exits or
 * is stopped with Ctrl+C (Playwright handles only SIGINT): a run killed
 * otherwise (SIGTERM, SIGHUP, SIGKILL) leaves it in the user's temporary
 * folder. A second load of the config elsewhere (a listing of the tests,
 * another run) makes its own and leaves this run's certificate as the
 * stack holds it. Browsers take it as Playwright tells them to (`ignoreHTTPSErrors`);
 * Node, which the tests and their setup reach the stack with too, trusts
 * it (playwright.config.ts). By OpenSSL's command, which CI's runners and
 * macOS have: Node makes keys but no certificates. A key of RSA, which
 * LibreSSL's (macOS) writes as every TLS client reads it.
 */
export const makeOriginCertificate = (): void => {
  if (process.env[certificateDirVariable] !== undefined) {
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "grasp-e2e-certificate-"));
  // On exit, Ctrl+C's included; not when the process is killed (above).
  process.on("exit", () => {
    rmSync(dir, { recursive: true, force: true });
  });
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1",
        "-keyout",
        path.join(dir, "key.pem"),
        "-out",
        path.join(dir, "cert.pem"),
      ],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
  } catch (error) {
    // What OpenSSL wrote to stderr, or, where it never ran, why not.
    const written =
      error instanceof Error && "stderr" in error ? error.stderr : undefined;
    const stderr =
      Buffer.isBuffer(written) || typeof written === "string"
        ? written.toString().trim()
        : "";
    const said =
      stderr === "" && error instanceof Error ? error.message : stderr;
    throw new Error(
      `The e2e stack makes its HTTPS certificate with the openssl command, which failed: install OpenSSL and run again. It said: ${said}`,
      { cause: error }
    );
  }
  process.env[certificateDirVariable] = dir;
};

/** The run's certificate for the origin, and its key (`makeOriginCertificate`). */
export const originCertificate = (): { key: string; cert: string } => {
  const dir = process.env[certificateDirVariable];
  if (dir === undefined) {
    throw new Error(
      `${certificateDirVariable} isn't set: the origin's certificate is made as Playwright starts a run (playwright.config.ts)`
    );
  }
  return {
    key: readFileSync(path.join(dir, "key.pem"), "utf-8"),
    cert: readFileSync(path.join(dir, "cert.pem"), "utf-8"),
  };
};

/**
 * The stack's local state (D1, Durable Objects, R2, KV), for core and
 * connect together. Emptied each time the stack starts; `vp run dev` keeps
 * its own in `.wrangler/state`.
 */
export const stateDir = path.join(root, "apps/core/.wrangler/e2e-state");

/**
 * The SQLite files of the Durable Objects of `className` in the stack's
 * local state, core's and connect's alike: wrangler keeps each Worker's
 * class in a folder of its own, `<worker>-<class>`. Miniflare's
 * `metadata.sqlite` is among them, so a reader passes over a file without
 * the tables it reads.
 */
export const objectDatabases = async (className: string): Promise<string[]> => {
  const objects = path.join(stateDir, "v3", "do");
  const all = await readdir(objects);
  const folders = all.filter((name) => name.endsWith(`-${className}`));
  const files = await Promise.all(
    folders.map(async (folder) => {
      const names = await readdir(path.join(objects, folder));
      return names
        .filter((name) => name.endsWith(".sqlite"))
        .map((name) => path.join(objects, folder, name));
    })
  );
  return files.flat();
};

/**
 * The stack's empty state with every migration applied, as e2e/build.ts
 * makes it: a prebuilt stack starts from a copy, so it starts empty each
 * time too.
 */
export const migratedStateDir = path.join(
  root,
  "apps/core/.wrangler/e2e-state-migrated"
);

/**
 * The release the prebuilt stack runs, as main builds it to publish
 * (release:build's `--out`, e2e/build.ts).
 */
export const releaseDir = path.join(root, "e2e/dist/release");

/**
 * Core as that release ships it, its modules at their names, with the
 * Wrangler config that runs them without bundling (e2e/build.ts), as the
 * prebuilt stack starts it (`CORE_WRANGLER_CONFIG`, playwright.config.ts).
 */
export const coreBundleDir = path.join(root, "e2e/dist/core");
export const coreConfig = path.join(coreBundleDir, "wrangler.json");

/**
 * Connect's Wrangler config for the stack, written before it starts
 * (e2e/connect-config.ts): connect's own, which sends the AI providers'
 * requests to the fake ones.
 */
export const connectConfig = path.join(
  root,
  "apps/connect/.wrangler/e2e/wrangler.json"
);

/**
 * The package builder's stand-in's Wrangler config for the stack, written
 * before it starts (e2e/builder-config.ts): its own
 * (apps/core/test/builder.wrangler.jsonc), sending each request to the
 * stack's builder (`builderPort`).
 */
export const builderConfig = path.join(
  root,
  "apps/core/.wrangler/e2e/builder.wrangler.json"
);

/**
 * The AI providers the stack's organization connects before any test, as
 * an admin does in Settings (`signInCast`, e2e/people.ts), and the models
 * it chooses: one that doesn't think, its default, and one that does, so
 * the composer offers how hard it thinks. Both have list prices, so AI
 * spend shows what they cost. Connect sends
 * their requests to the stack's fake providers, never to Mistral or
 * Anthropic (e2e/model-fake.ts), which answer an agent's turn in a chat
 * a script opens (e2e/model-scripts.ts) and refuse the key of any other
 * request (401), as a provider refuses one it doesn't know: the chat test
 * shows both, the refusal as the model failing to answer (e2e/chat.e2e.ts).
 */
export const e2eModel = "mistral/mistral-large-2512";
export const e2eThinkingModel = "anthropic/claude-sonnet-4-6";
export const e2eModelKey = "e2e-not-a-real-key";
