import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorPayloadSchema } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import {
  pageBuildHeader,
  pageEnterPath,
  pageEnteredPath,
  pageLivePath,
  pageLiveProtocol,
  pageOpenPath,
  pageProblemsPath,
} from "@grasp-os/shared/pages";
import type {
  PageBuild,
  PageFrameApi,
  PageFrameOpen,
  QuerySnapshotPush,
} from "@grasp-os/shared/pages";
import { routerSecretHeader } from "@grasp-os/shared/router";
import type { Identity } from "@grasp-os/shared/rpc";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { newWebSocketRpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { parse } from "es-module-lexer/js";
import { onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { moduleCheckMs, openFrame } from "../src/apps/pages/address-route.ts";
import { appAddress } from "../src/apps/pages/addresses.ts";
import type { FrameRun } from "../src/apps/pages/delivery.ts";
import { PageFrameRpc } from "../src/apps/pages/frame-rpc.ts";
import { sealedPagesPath } from "../src/apps/pages/frame/builds.ts";
import type { FrameCode } from "../src/apps/pages/frame/builds.ts";
import { frameKey } from "../src/apps/pages/frame/staged.ts";
import {
  pageReads,
  QuerySubscriptions,
} from "../src/apps/pages/query-subscriptions.ts";
import core from "../src/index.ts";
import { closeWhenTestEnds, untilAnswered } from "./open-sockets.ts";

// What a browser loads for a page's frame, through core's own routes, at
// the App's own address (apps/pages/address-route.ts): the frame's document
// for a build, opened with its one-time code, its policy, and each module it
// names, asked for as the frame asks, with the cookie the document set.

/**
 * `modules` as a build's kit (`FrameCode`): each a file of its own, named
 * by the hash of its code, as a build that loads no file of the release's.
 */
export const kitOf = async (
  modules: Record<string, string>
): Promise<Pick<FrameCode, "kit" | "kitCode" | "lazyKit">> => {
  const files = await Promise.all(
    Object.entries(modules).map(
      async ([name, code]) => [name, await sha256Hex(code), code] as const
    )
  );
  return {
    kit: Object.fromEntries(files.map(([name, file]) => [name, file])),
    kitCode: Object.fromEntries(files.map(([, file, code]) => [file, code])),
    lazyKit: [],
  };
};

/** A build's kit when it loads none of it. */
export const noKit: Pick<FrameCode, "kit" | "kitCode" | "lazyKit"> = {
  kit: {},
  kitCode: {},
  lazyKit: [],
};

/** A request to core as the router sends it, for `path`. */
export const routed = async (
  path: string,
  headers: Record<string, string> = {}
): Promise<Response> =>
  await exports.default.fetch(`https://core${path}`, {
    headers: { ...headers, [routerSecretHeader]: env.ROUTER_SECRET },
  });

/**
 * A request to core for `address`, as the router sends it, with
 * `headers`: what a browser sends an App's address (`Sec-Fetch-*`, the
 * cookie) is the test's to say.
 */
export const routedTo = async (
  address: string,
  headers: Record<string, string> = {},
  init: RequestInit = {}
): Promise<Response> =>
  await exports.default.fetch(address, {
    redirect: "manual",
    ...init,
    headers: { ...headers, [routerSecretHeader]: env.ROUTER_SECRET },
  });

/**
 * The person and session behind `cookie`, a sign-in's session cookie
 * (sign-in.ts): what a frame's code is bound to.
 */
export const sessionOf = async (
  cookie: string
): Promise<{ userId: string; sessionId: string }> => {
  const [token = ""] = decodeURIComponent(
    cookie.slice(cookie.indexOf("=") + 1)
  ).split(".", 1);
  const row = await env.DB.prepare(
    "SELECT id, user_id FROM sessions WHERE token = ?"
  )
    .bind(token)
    .first<{ id: string; user_id: string }>();
  if (row === null) {
    throw new Error("No session for that cookie");
  }
  return { userId: row.user_id, sessionId: row.id };
};

/**
 * The build staged as `artifact` (`stageFrame`, for App `app`), as an
 * open hands it to `by`'s page at the App's draft's address: staged builds
 * are a preview's alone. Taking the draft's updates or not (`updates`).
 */
export const openedStaged = async (
  by: { userId: string; sessionId: string },
  app: string,
  artifact: string,
  { updates = false }: { updates?: boolean } = {}
): Promise<Framed> => ({
  artifact,
  frame: await openFrame(env, by, {
    app: appIdSchema.parse(app),
    kind: "draft",
    frame: artifact,
    artifact,
    updates,
  }),
});

/**
 * Moves the clock on past the moment a module's check that passed is kept
 * (apps/pages/address-route.ts `moduleChecks`): the next module asked for
 * reads who asks, and where its file stands, again. The clock runs as it did
 * once the test ends.
 */
export const pastModuleChecks = (): void => {
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + moduleCheckMs });
};

/** App `app`'s published address, its origin, as its frames are opened at. */
export const addressOf = async (app: string): Promise<string> => {
  const { origin } = await appAddress(env, appIdSchema.parse(app), "published");
  return origin;
};

/** The cookie a frame's entry set, as the frame sends it back. */
export const cookieOf = (response: Response): string =>
  (response.headers.get("set-cookie") ?? "").split(";", 1)[0] ?? "";

/**
 * A request for `address` as a frame's document asks its own App's
 * address for a module or a kit file: same-origin, with its `cookie`.
 */
export const fromFrame = async (
  address: string,
  cookie: string,
  headers: Record<string, string> = {}
): Promise<Response> =>
  await routedTo(address, {
    cookie,
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "script",
    ...headers,
  });

const whitespace = /\s+/u;

/**
 * The directives of a response's Content Security Policy, by name. As in
 * browsers, the first of a repeated directive counts.
 */
export const policyOf = (response: Response): Map<string, string[]> => {
  const header = response.headers.get("content-security-policy") ?? "";
  const directives = new Map<string, string[]>();
  for (const directive of header.split(";")) {
    const [name = "", ...sources] = directive.trim().split(whitespace);
    const key = name.toLowerCase();
    if (key !== "" && !directives.has(key)) {
      directives.set(key, sources);
    }
  }
  return directives;
};

const importMapPattern = /<script type="importmap">(?<json>.*?)<\/script>/su;
const pagePattern =
  /<script type="application\/json" id="page">(?<json>.*?)<\/script>/su;
const preloadPattern =
  /<link rel="modulepreload" href="(?<href>[^"]+)" integrity="(?<integrity>[^"]+)" \/>/gu;
const inlineScriptPattern =
  /<script(?<attributes>[^>]*)>(?<text>.*?)<\/script>/gsu;

/** A CSP hash source for an inline script with exactly `text`. */
const hashSource = async (text: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  );
  return `'sha256-${btoa(String.fromCodePoint(...digest))}'`;
};

/** A frame's document, read as a browser reads it, and what it loads. */
export interface LoadedFrame {
  status: number;
  /** The cookie its entry set, which its requests carry. */
  cookie: string;
  /** Its build's mark (`buildMarkOf`), which its socket and requests name. */
  build: string | undefined;
  /** Whether it entered, forgetting what the address kept first. */
  wipe: boolean;
  /** The frame's policy, by directive. */
  policy: Map<string, string[]>;
  /** What the document says it runs: `entry` is its page module's address. */
  page: {
    artifact: string;
    entry: string;
    runtime: string;
    css: string;
    host: string;
    entered: boolean;
    preload: { address: string; integrity: string }[];
  };
  /** The page's module, by name. */
  entry: string;
  /**
   * Each module it loads, by name, with the code its address serves: the
   * kit's its import map names, and the App's, which import each other
   * by address beside the page's own.
   */
  modules: Record<string, string>;
  /** Each module's address, by name. */
  addresses: Record<string, string>;
  /**
   * The files of the App's packages it loads, by the address its import
   * map points each at, with the code each address serves.
   */
  packages: Record<string, string>;
  /**
   * Its import map's package entries: each package file's address, as the
   * App's modules import it beside their own, with where the map points it.
   */
  packageMap: Record<string, string>;
  /** The approved graph its packages are of, if any. */
  packageGraph: string | null;
  /** The import map's Subresource Integrity, by address. */
  integrity: Record<string, string>;
  /** What the document asks for as it is read (`modulepreload`): each address's integrity. */
  preloads: Record<string, string>;
  /** The hash sources of the scripts a browser would run inline in it. */
  inline: string[];
}

const jsonIn = (pattern: RegExp, html: string): unknown =>
  JSON.parse(pattern.exec(html)?.groups?.json ?? "null");

/** What a page frames a build with: its hash, and where to open it once. */
export interface Framed {
  artifact: string;
  frame: PageFrameOpen;
}

/** The value a frame's document `html` hands its start-up script to enter with, if any. */
export const bindingOf = (html: string): string | undefined => {
  const page = z
    .object({ binding: z.string().optional() })
    .safeParse(jsonIn(pagePattern, html));
  return page.success ? page.data.binding : undefined;
};

/**
 * The mark a frame's document `html` keeps in its tab (core's
 * apps/pages/address-route.ts `tabMarkOf`).
 */
export const markOf = (html: string): string | undefined => {
  const page = z
    .object({ mark: z.string() })
    .safeParse(jsonIn(pagePattern, html));
  return page.success ? page.data.mark : undefined;
};

/** What each frame's document was handed to enter with, by the frame's key. */
const bindings = new Map<string, string>();

/** What `framed`'s document was handed to enter with, once it was opened (`frameDocument`). */
export const bindingFor = ({ frame }: Pick<Framed, "frame">): string =>
  bindings.get(frame.key) ?? "";

/**
 * The frame's document for a build, as the page frames it: once, with its
 * code, as a frame (`Sec-Fetch-Dest: iframe`), with `cookie`, the one the
 * browser kept for the App's address, if any.
 */
export const frameDocument = async (
  { frame }: Pick<Framed, "frame">,
  {
    extra = {},
    cookie,
  }: { extra?: Record<string, string>; cookie?: string } = {}
): Promise<Response> => {
  const query = new URLSearchParams({
    code: frame.code,
    load: "test",
    ...extra,
  }).toString();
  const response = await routedTo(`${frame.address}${pageOpenPath}?${query}`, {
    "sec-fetch-dest": "iframe",
    "sec-fetch-site": "cross-site",
    ...(cookie === undefined ? {} : { cookie }),
  });
  // What the document's start-up script holds to enter with, kept for the
  // entry as that script keeps it (`enterFrame`, `sealFrame`).
  const binding = response.ok
    ? bindingOf(await response.clone().text())
    : undefined;
  if (binding !== undefined) {
    bindings.set(frame.key, binding);
  }
  return response;
};

/**
 * A frame's document entering its App's address with the key the page
 * handed it (`pageEnterPath`), as its bootstrap posts it: same-origin,
 * with `cookie`, the one the browser kept for the address, if any.
 */
export const enterFrame = async (
  { frame }: Pick<Framed, "frame">,
  {
    cookie,
    key = frame.key,
    binding = bindings.get(frame.key) ?? "",
  }: { cookie?: string; key?: string; binding?: string } = {}
): Promise<Response> =>
  await routedTo(
    `${frame.address}${pageEnterPath}`,
    {
      "content-type": "application/json",
      "sec-fetch-dest": "empty",
      "sec-fetch-site": "same-origin",
      ...(cookie === undefined ? {} : { cookie }),
    },
    { method: "POST", body: JSON.stringify({ key, binding }) }
  );

/**
 * The entry finished with the seal its enter answered (`pageEnteredPath`),
 * as the bootstrap posts it once it forgot what the address kept.
 */
export const sealFrame = async (
  { frame }: Pick<Framed, "frame">,
  seal: string,
  {
    cookie,
    binding = bindings.get(frame.key) ?? "",
  }: { cookie?: string; binding?: string } = {}
): Promise<Response> =>
  await routedTo(
    `${frame.address}${pageEnteredPath}`,
    {
      "content-type": "application/json",
      "sec-fetch-dest": "empty",
      "sec-fetch-site": "same-origin",
      ...(cookie === undefined ? {} : { cookie }),
    },
    { method: "POST", body: JSON.stringify({ seal, binding }) }
  );

/** What an enter answers: the seal that finishes it. */
export const sealSchema = z.strictObject({ seal: z.string() });

const modulePathPattern =
  /^\/_app\/(?<scope>[^/]+)\/(?:\d+\/)?(?<hash>[^/]+)\.js$/u;

/** One module's address in parts: what a frame asks core for. */
export interface ModuleParts {
  scope: string;
  hash: string;
}

/** A module's address, `/_app/<scope>/<hash>.js`, in parts. */
export const modulePartsOf = (address: string): ModuleParts => {
  const url = new URL(address);
  const { scope = "", hash = "" } =
    modulePathPattern.exec(url.pathname)?.groups ?? {};
  return { scope, hash };
};

/**
 * A frame's App modules by name, as their addresses (a staged manifest's
 * `app`, a sealed build's `addresses`), and its packages' files.
 */
const frameModulesSchema = z.object({
  app: z.record(z.string(), z.string()).optional(),
  addresses: z.record(z.string(), z.string()).default({}),
  packages: z
    .record(
      z.string(),
      z.object({ sha256: z.string(), type: z.string().optional() })
    )
    .default({}),
  packageGraph: z.string().optional(),
});

/**
 * The build `artifact` a release sealed, as its build's artifact holds it
 * (apps/versions/releases.ts `sealedPages`): a published frame stages nothing.
 */
const sealedBuild = async (artifact: string): Promise<unknown> => {
  const named = await env.DB.prepare(
    `SELECT json_extract(artifact.value, '$.sha256') AS sha256
       FROM release_manifests,
            json_each(release_manifests.manifest, '$.artifacts') AS artifact
      WHERE json_extract(artifact.value, '$.path') = ?
      LIMIT 1`
  )
    .bind(sealedPagesPath(artifact))
    .first<{ sha256: string }>();
  const kept =
    named === null
      ? null
      : await env.DB.prepare(
          "SELECT generation FROM sealed_artifacts WHERE sha256 = ?"
        )
          .bind(named.sha256)
          .first<{ generation: string }>();
  if (named === null || kept === null) {
    return undefined;
  }
  const stored = await env.FILES.get(
    `artifacts/${named.sha256}/${kept.generation}`
  );
  return await stored?.json();
};

/**
 * The App's modules of the build the frame's page module `entry` is of,
 * by name, as their addresses: what its frame's document names only by
 * the page's own, read from the manifest core staged for a preview, under
 * its scope or else its artifact, or else from the build its release
 * sealed (a published one's).
 */
const frameAppModules = async (
  artifact: string,
  entry: string
): Promise<{
  app: Record<string, string>;
  packages: Record<string, string>;
  packageGraph: string | null;
}> => {
  const { scope } = modulePartsOf(entry);
  const staged =
    (await env.FILES.get(frameKey(scope))) ??
    (await env.FILES.get(frameKey(artifact)));
  const read: unknown =
    staged === null ? await sealedBuild(artifact) : await staged.json();
  const { app, addresses, packages, packageGraph } = frameModulesSchema.parse(
    read ?? {}
  );
  return {
    app: app ?? addresses,
    // Its modules alone, which the App's modules import: a stylesheet and
    // what one points at are served at their SHA-256 (`pageCss`).
    packages: Object.fromEntries(
      Object.entries(packages).flatMap(([address, { sha256, type }]) =>
        type === undefined ? [[address, sha256]] : []
      )
    ),
    packageGraph: packageGraph ?? null,
  };
};

/** The path core serves a module at, from its parts. */
export const modulePath = ({ scope, hash }: ModuleParts): string =>
  `/_app/${scope}/${hash}.js`;

/** Where a module is staged in R2, from its address. */
export const moduleKeyOf = (address: string): string => {
  const { scope, hash } = modulePartsOf(address);
  return `page-modules/${scope}/${hash}.js`;
};

/** A path and query of an absolute address, as core is asked for it. */
export const pathOf = (address: string): string => {
  const { pathname, search } = new URL(address);
  return `${pathname}${search}`;
};

/**
 * The mark of its build a frame's document `html` hands its runtime (core's
 * apps/pages/address-route.ts `frameMarkOf`), if any.
 */
export const buildMarkOf = (html: string): string | undefined => {
  const page = z
    .object({ build: z.string() })
    .safeParse(jsonIn(pagePattern, html));
  return page.success ? page.data.build : undefined;
};

/**
 * As a frame's bootstrap does once the page started it: enters the App's
 * address, unless the open carried the cookie already (`entered`). The
 * cookie the frame's requests then carry; null when the entry was refused.
 */
const enteredCookie = async (
  framed: Framed,
  entered: boolean,
  kept: string | undefined
): Promise<string | null> => {
  if (entered) {
    return kept ?? "";
  }
  const entering = await enterFrame(framed, { cookie: kept });
  if (entering.status !== 200) {
    return null;
  }
  const { seal } = sealSchema.parse(await entering.json());
  const sealed = await sealFrame(framed, seal, { cookie: kept });
  return sealed.status === 200 ? cookieOf(sealed) : null;
};

/**
 * A frame running at its App's address, as its runtime holds it: the
 * address, the cookie its entry set, and the mark of the build its
 * document was handed, which it sends with its socket and requests.
 */
export interface AppFrame {
  readonly address: string;
  readonly cookie: string;
  readonly build: string | undefined;
}

/**
 * `framed`'s document, opened and entered as the page and the frame's
 * bootstrap do, with `cookie`, the one the browser kept for the App's
 * address, if any: the frame its runtime then runs in.
 */
export const enteredFrame = async (
  framed: Framed,
  { cookie: kept }: { cookie?: string } = {}
): Promise<AppFrame> => {
  const response = await frameDocument(framed, { cookie: kept });
  if (response.status !== 200) {
    throw new Error(`The frame's document was refused: ${response.status}`);
  }
  const html = await response.text();
  const { entered } = z
    .object({ entered: z.boolean() })
    .parse(jsonIn(pagePattern, html));
  const cookie = await enteredCookie(framed, entered, kept);
  if (cookie === null) {
    throw new Error("The frame's entry was refused");
  }
  return { address: framed.frame.address, cookie, build: buildMarkOf(html) };
};

/**
 * A request of `frame`'s own to its App's address, at `path`, as its
 * runtime sends one: same-origin, with its cookie and its build's mark;
 * `headers` may say otherwise (null: none). Answered by core as
 * `coreEnv` has it.
 */
export const fromOwnFrame = async (
  frame: AppFrame,
  path: string,
  init: RequestInit = {},
  headers: Record<string, string | null> = {},
  coreEnv: Env = env
): Promise<Response> => {
  const sent = new Headers({
    cookie: frame.cookie,
    origin: frame.address,
    "sec-fetch-site": "same-origin",
    "sec-fetch-dest": "empty",
    ...(frame.build === undefined ? {} : { [pageBuildHeader]: frame.build }),
  });
  for (const [name, value] of new Headers(init.headers)) {
    sent.set(name, value);
  }
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) {
      sent.delete(name);
    } else {
      sent.set(name, value);
    }
  }
  sent.set(routerSecretHeader, env.ROUTER_SECRET);
  const request = new Request(`${frame.address}${path}`, {
    redirect: "manual",
    ...init,
    headers: sent,
  });
  return await untilAnswered(
    `${request.method} ${path}`,
    core.fetch(request, coreEnv, createExecutionContext())
  );
};

/**
 * A problem `frame`'s page ran into, reported as its runtime does
 * (`pageProblemsPath`), at `path`: what core answered, `ok` or the code
 * it refused it with.
 */
export const reported = async (
  frame: AppFrame,
  problem: unknown,
  path: unknown = "/"
): Promise<string> => {
  const response = await fromOwnFrame(frame, pageProblemsPath, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, problem }),
  });
  if (response.ok) {
    await response.body?.cancel();
    return "ok";
  }
  return errorPayloadSchema.parse(await response.json()).code;
};

/**
 * `frame`'s socket to its App (`pageLivePath`), as its start-up script
 * opens it: from its own address, with its cookie and its build's mark
 * offered beside core's subprotocol (`pageLiveProtocol`); `origin`,
 * `cookie` and `build` (null: none) may say otherwise. `closed` is the
 * code core closed it with, `reason` its reason, and `protocol` the
 * subprotocol core answered with.
 */
export const frameSocket = async (
  frame: AppFrame,
  {
    origin = frame.address,
    cookie = frame.cookie,
    build = frame.build ?? null,
    coreEnv = env,
  }: {
    origin?: string;
    cookie?: string;
    build?: string | null;
    coreEnv?: Env;
  } = {}
) => {
  const url = new URL(pageLivePath, frame.address);
  const response = await core.fetch(
    new Request(url, {
      headers: {
        upgrade: "websocket",
        origin,
        cookie,
        "sec-websocket-protocol":
          build === null ? pageLiveProtocol : `${pageLiveProtocol}, ${build}`,
        [routerSecretHeader]: env.ROUTER_SECRET,
      },
    }),
    coreEnv,
    createExecutionContext()
  );
  const socket = response.webSocket;
  if (socket === null) {
    throw new Error(`Expected a WebSocket, got ${response.status}`);
  }
  const closed = Promise.withResolvers<number>();
  const reason = Promise.withResolvers<string>();
  socket.addEventListener("close", (event) => {
    closed.resolve(event.code);
    reason.resolve(event.reason);
  });
  socket.accept();
  closeWhenTestEnds(socket);
  const api = newWebSocketRpcSession<PageFrameApi>(socket);
  return {
    api,
    socket,
    closed: closed.promise,
    reason: reason.promise,
    protocol: response.headers.get("sec-websocket-protocol"),
  };
};

/** The code core closes `frame`'s socket with, opened as `frameSocket` says. */
export const closedWith = async (
  frame: AppFrame,
  options: Parameters<typeof frameSocket>[1] = {}
): Promise<number> => {
  const { closed } = await frameSocket(frame, options);
  return await closed;
};

/** `frame`'s socket to its App: the way its calls and live queries go. */
export const frameApi = async (
  frame: AppFrame,
  options: Parameters<typeof frameSocket>[1] = {}
): Promise<RpcStub<PageFrameApi>> => {
  const { api } = await frameSocket(frame, options);
  return api;
};

/** What `frame`'s mark names (`<artifact>.<version, or d>.<MAC>`), if it has one. */
const markedRun = (frame: AppFrame): FrameRun | undefined => {
  if (frame.build === undefined) {
    return undefined;
  }
  const [artifact = "", target = ""] = frame.build.split(".");
  return target === "d"
    ? { kind: "draft", artifact }
    : { kind: "release", build: { artifact, version: Number(target) } };
};

/** A call over a socket of `frame`'s own to its App, opened for it. */
export const frameCall = async (
  frame: AppFrame,
  request: string
): Promise<unknown> => {
  const api = await frameApi(frame);
  return await api.call(request);
};

/** Follows a live query over a socket of `frame`'s own to its App, opened for it. */
export const frameWatch = async (
  frame: AppFrame,
  request: string,
  onSnapshot: (push: QuerySnapshotPush) => unknown
) => {
  const api = await frameApi(frame);
  return await api.watchQuery(request, onSnapshot);
};

/**
 * `frame`'s connection to `app` as core holds it, its person's session
 * read by `check` alone (a reading that never expires, unless `check`
 * says otherwise), over `coreEnv`: what a call costs on top of the
 * connection's own reading of the session, and what a connection whose
 * reading still holds does.
 */
export const heldFrame = (
  frame: AppFrame,
  app: string,
  check: () => Promise<Identity>,
  userId: string,
  coreEnv: Env = env
): PageFrameRpc =>
  new PageFrameRpc({
    env: coreEnv,
    check,
    userId,
    app: appIdSchema.parse(app),
    run: markedRun(frame),
    queries: new QuerySubscriptions(coreEnv, pageReads(coreEnv, check)),
  });

/** The release's build `frame` runs, as the page names it to core (`PagesApi.delivery`). */
export const markedBuild = (frame: AppFrame): PageBuild => {
  const run = markedRun(frame);
  if (run?.kind !== "release") {
    throw new Error("The frame runs no release's build");
  }
  return run.build;
};

/**
 * The frame core serves for a build, with every module it names fetched
 * from its address: what a browser's frame runs. Null when core serves no
 * page for it.
 */
export const loadFrame = async (
  framed: Framed,
  { cookie: kept }: { cookie?: string } = {}
): Promise<LoadedFrame | null> => {
  const response = await frameDocument(framed, { cookie: kept });
  if (response.status !== 200) {
    return null;
  }
  const html = await response.text();
  // SAFETY: core's own document, which writes these shapes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const { imports, integrity = {} } = jsonIn(importMapPattern, html) as {
    imports: Record<string, string>;
    integrity?: Record<string, string>;
  };
  // SAFETY: as above, core's own document.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = jsonIn(pagePattern, html) as LoadedFrame["page"];
  const cookie = await enteredCookie(framed, page.entered, kept);
  if (cookie === null) {
    return null;
  }
  // The App's modules, which import each other by address beside the
  // page's own, by the names core staged them under.
  const staged = await frameAppModules(framed.artifact, page.entry);
  // Where the import map points each package file's address, as the
  // browser resolves it: those addresses are absolute, the kit's names bare.
  const packageMap = Object.fromEntries(
    Object.entries(imports).filter(([name]) => URL.canParse(name))
  );
  const resolved = (address: string): string => packageMap[address] ?? address;
  const addresses = {
    ...Object.fromEntries(
      Object.entries(imports).filter(([name]) => !URL.canParse(name))
    ),
    ...Object.fromEntries(
      Object.entries(staged.app).map(([name, address]) => [
        name,
        // As the page's module imports it: beside it.
        new URL(`${address}.js`, page.entry).href,
      ])
    ),
  };
  // Its packages' files, as its modules import them beside their own
  // addresses, where the import map points each.
  const packages = Object.fromEntries(
    await Promise.all(
      Object.keys(staged.packages).map(async (address) => {
        const at = resolved(new URL(`${address}.js`, page.entry).href);
        const module = await fromFrame(at, cookie);
        return [at, await module.text()] as const;
      })
    )
  );
  // Each address once: a kit file holds many names (a preview's import
  // map names every file of the kit).
  const served = new Map(
    await Promise.all(
      [...new Set(Object.values(addresses))].map(async (address) => {
        // Where the import map points it: a published build's modules are
        // served under names of their own.
        const module = await fromFrame(resolved(address), cookie);
        return [address, await module.text()] as const;
      })
    )
  );
  const modules = Object.fromEntries(
    Object.entries(addresses).map(([name, address]) => [
      name,
      served.get(address) ?? "",
    ])
  );
  const inline = await Promise.all(
    [...html.matchAll(inlineScriptPattern)]
      // A data block is not run, so no policy governs it.
      .filter(
        ({ groups }) =>
          groups?.attributes?.includes("application/json") !== true
      )
      .map(async ({ groups }) => await hashSource(groups?.text ?? ""))
  );
  const [entry = ""] =
    Object.entries(addresses).find(
      ([, address]) => resolved(address) === page.entry
    ) ?? [];
  return {
    status: response.status,
    cookie,
    build: buildMarkOf(html),
    wipe: !page.entered,
    policy: policyOf(response),
    page,
    entry,
    modules,
    addresses,
    packages,
    packageMap,
    packageGraph: staged.packageGraph,
    integrity,
    // The document's links, and the build's own the bootstrap adds once
    // it entered.
    preloads: Object.fromEntries<string>([
      ...Array.from(
        html.matchAll(preloadPattern),
        ({ groups }): [string, string] => [
          groups?.href ?? "",
          groups?.integrity ?? "",
        ]
      ),
      ...page.preload.map((module): [string, string] => [
        module.address,
        module.integrity,
      ]),
    ]),
    inline,
  };
};

/**
 * The code core serves of module `address`, from the module
 * directory of `frame`, the preview's frame: what the frame imports.
 */
export const servedFrom = async (
  frame: LoadedFrame | null,
  address: string
): Promise<{ status: number; code: string }> => {
  const response = await fromFrame(
    new URL(`${address}.js`, frame?.page.entry).href,
    frame?.cookie ?? ""
  );
  return { status: response.status, code: await response.text() };
};

/**
 * The code core serves of every module an update loads (its `modules`,
 * by address), together, from the module directory of `frame`: what the
 * frame imports of it. Its status is the worst of theirs.
 */
export const servedAll = async (
  frame: LoadedFrame | null,
  { modules }: { modules: Record<string, number> }
): Promise<{ status: number; code: string }> => {
  const served = await Promise.all(
    Object.keys(modules).map(
      async (address) => await servedFrom(frame, address)
    )
  );
  return {
    status: Math.max(...served.map(({ status }) => status)),
    code: served.map(({ code }) => code).join("\n"),
  };
};

/** The App's own modules of a frame: the rest are the kit's. */
export const appModulesOf = ({
  modules,
}: Pick<LoadedFrame, "modules">): string[] =>
  Object.keys(modules).filter((name) => name.startsWith("app~"));

/** The kit's modules of a frame, by the names its import map gives them, with their file's code. */
export const kitModulesOf = ({
  modules,
}: LoadedFrame): Record<string, string> =>
  Object.fromEntries(
    Object.entries(modules).filter(([name]) => !name.startsWith("app~"))
  );

/** The kit's file an address names (`/_kit/<file>.js`). */
export const kitFileOf = (address: string): string =>
  /\/_kit\/(?<file>[0-9a-f]{64})\.js$/u.exec(new URL(address).pathname)?.groups
    ?.file ?? "";

/** The addresses of the kit's files a frame's import map names, by name. */
export const kitAddressesOf = ({
  addresses,
}: Pick<LoadedFrame, "addresses">): Record<string, string> =>
  Object.fromEntries(
    Object.entries(addresses).filter(([name]) => !name.startsWith("app~"))
  );

/**
 * The addresses of the kit's files `frame` loads as it starts: those its
 * runtime and its App modules import, and those these import, statically
 * (an `import()` asks for its file only once it runs).
 */
export const kitFilesStarted = (frame: LoadedFrame): string[] => {
  const kit = kitAddressesOf(frame);
  const reached = new Set<string>();
  const follow = (code: string): void => {
    const [imports] = parse(code);
    for (const { specifier, type } of imports) {
      const address =
        typeof specifier === "string" ? kit[specifier] : undefined;
      if (
        type !== "dynamic" &&
        address !== undefined &&
        !reached.has(address)
      ) {
        reached.add(address);
        follow(frame.modules[specifier ?? ""] ?? "");
      }
    }
  };
  follow(`import "${frame.page.runtime}";`);
  for (const name of appModulesOf(frame)) {
    follow(frame.modules[name] ?? "");
  }
  return [...reached];
};

/**
 * Whether `frame`'s policy lets a browser load the script at `address`,
 * as browsers match a source (CSP3): scheme, host and port, then the
 * path, as a prefix when the source ends in `/`, exactly otherwise,
 * never the query. A hash source matches no address.
 */
export const allowsScript = (
  frame: Pick<LoadedFrame, "policy">,
  address: string
): boolean => {
  const { origin, pathname } = new URL(address);
  const path = `${origin}${pathname}`;
  return (frame.policy.get("script-src") ?? []).some((source) =>
    source.endsWith("/") ? path.startsWith(source) : path === source
  );
};

/**
 * A module that is the kit file `own` (`code`) under another name, as an
 * import map points each name of a file at it: its exports, its default
 * among them.
 */
export const reexported = (own: string, code: string): string => {
  const [, named] = parse(code);
  return [
    `export * from "${own}";`,
    ...(named.some(
      (exported) =>
        exported.type !== "reexport-all" && exported.name === "default"
    )
      ? [`export { default } from "${own}";`]
      : []),
  ].join("\n");
};

/**
 * Loads modules into a fresh isolate, as a page does with an import map,
 * and says what `imports` evaluate to there.
 */
export const evaluate = async (
  code: Record<string, string>,
  imports: string[]
): Promise<unknown> => {
  const modules = Object.fromEntries(
    Object.entries(code).map(([name, js]) => [name, { js }])
  );
  const probe = `${imports.map((name, index) => `import * as m${index} from "${name}";`).join("\n")}
export default {
  fetch: () => Response.json({
${imports.map((name, index) => `    "${name}": Object.fromEntries(Object.entries(m${index}).map(([key, value]) => [key, typeof value])),`).join("\n")}
  }),
};`;
  const worker = env.LOADER.load({
    compatibilityDate,
    mainModule: "probe.js",
    modules: { ...modules, "probe.js": probe },
    globalOutbound: null,
  });
  const response = await worker.getEntrypoint().fetch("https://probe/");
  return await response.json();
};

/**
 * What `frame`'s page module evaluates to, its modules loaded as the
 * frame loads them: the kit's by the names its import map gives them,
 * each file once, and the App's at their addresses, which they import
 * each other by.
 */
export const evaluateFrame = async (frame: LoadedFrame): Promise<unknown> => {
  const modules: Record<string, string> = {};
  for (const [name, address] of Object.entries(frame.addresses)) {
    const code = frame.modules[name] ?? "";
    if (name.startsWith("app~")) {
      modules[`${modulePartsOf(address).hash}.js`] = code;
    } else {
      const own = `kit-file~${kitFileOf(address)}.js`;
      modules[own] = code;
      modules[name] = reexported(own, code);
    }
  }
  // By its address, as the App's modules import each other.
  const entry = `${modulePartsOf(frame.addresses[frame.entry] ?? "").hash}.js`;
  const evaluated = await evaluate(modules, [entry]);
  return typeof evaluated === "object" && evaluated !== null
    ? Reflect.get(evaluated, entry)
    : undefined;
};
