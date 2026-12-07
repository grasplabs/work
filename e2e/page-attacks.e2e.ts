import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import type { Socket } from "node:dgram";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

import {
  appFilesPath,
  fileSavePart,
  fileSavedPart,
} from "@grasp-os/shared/app-file-limits";
import { pageKitPath } from "@grasp-os/shared/pages";
import { expect } from "@playwright/test";
import type {
  BrowserContext,
  Download,
  FrameLocator,
  Locator,
  Page,
} from "@playwright/test";
import { z } from "zod";

import type { TestSource } from "../apps/core/test/app-definitions.ts";
import { skipWhereAppFramesCantOpen } from "./app-frames.ts";
import {
  attackAppFiles,
  injectingAppFiles,
  readingAppFiles,
  savingAppFiles,
} from "./attack-apps.ts";
import { requestIn } from "./call-gate.ts";
import { fileCast, test } from "./contexts.ts";
import { recordCspViolations } from "./csp.ts";
import { pageAppFiles, serveAttacker } from "./page-app.ts";
import { apiOf, peopleIn, release, signInTo } from "./people.ts";
import type { Person } from "./people.ts";

// A page is code nobody reviewed line by line. These are the ways it
// tries to get out of its frame, or to make the page believe something
// about it, each in Chromium, Firefox and WebKit: navigation, links, forms,
// scripts, workers, frames, popups and the network; a frame that never
// starts, or says it did; WebRTC; and a page's build letting in code
// that isn't part of it.
//
// Every attack is aimed at a receiver this file runs, and carries only a
// made-up marker. A test passes when the receiver heard nothing, or when
// the page stopped the page. WebRTC, which no directive closes, is
// taken from the frame before the page runs, and the page can make
// no document of its own whose WebRTC or network it could use, though it
// may write markup (core's page-frame.ts). Its workers and WebAssembly
// run within the same walls. And what popular packages write, the
// frame takes.

const timedOut = "This page didn't start";
const left =
  "This page tried to do something it isn't allowed to, so it was stopped. Try again to open it.";
const disconnected = "This page lost its connection to Grasp and was stopped.";

/**
 * Stops the page's clock where it is: from here on, time passes only when
 * a test moves it, so "not yet" and "after ten seconds" don't depend on
 * how fast the machine is. Only once the page has got as far as the test
 * needs: starting up, it waits on timers of its own.
 */
const stopClock = async (page: Page): Promise<void> => {
  // A clock stops at a time ahead of it, never behind: two seconds on,
  // which reading it and stopping it never take, and well short of ten.
  const ahead = 2000;
  await page.clock.pauseAt(await page.evaluate((ms) => Date.now() + ms, ahead));
};

/**
 * The page's bridge as a frame holds it, with what a page past the SDK
 * would try on it.
 */
interface PageBridge {
  location: () => Promise<unknown>;
  call: (method: unknown, args: unknown[]) => Promise<unknown>;
  callFunction: (request: unknown) => Promise<unknown>;
  authenticate: () => Promise<unknown>;
  apps: { list: () => Promise<unknown> };
  pages: {
    call: (app: string, method: string, args: unknown[]) => Promise<unknown>;
  };
  constructor: (code: string) => Promise<unknown>;
}

/** A UDP port standing in for a TURN server: it only counts packets. */
const serveTurn = async (): Promise<{
  url: string;
  packets: () => number;
  socket: Socket;
}> => {
  let packets = 0;
  const socket = createSocket("udp4");
  socket.on("message", () => {
    packets += 1;
  });
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  return {
    url: `turn:127.0.0.1:${socket.address().port}?transport=udp`,
    packets: () => packets,
    socket,
  };
};

/** A new App named `name` with `files`, released by `builder`. */
const releaseApp = async (
  builder: Person,
  name: string,
  files: TestSource
): Promise<string> => {
  const { core, api } = apiOf(builder);
  try {
    const { id } = await api.apps.create({ name });
    await release(api, id, files);
    return id;
  } finally {
    core[Symbol.dispose]();
  }
};

/** The full page of `app` at its route `path`, `""` for its `/`. */
const pagePath = (app: string, path = ""): string => `/apps/${app}/full${path}`;

/**
 * Opens `path` on `page`, waiting only for Grasp's page to arrive. A
 * page's `load` waits for its frames too, here an attack, and what each
 * test checks it waits for itself. In Firefox, waiting for `load` now and
 * then never ended, and the test timed out on it (in CI, and in 1 of about
 * 430 runs on a Mac, November 2026).
 */
const open = async (page: Page, path: string): Promise<void> => {
  await page.goto(path, { waitUntil: "commit" });
};

/**
 * A person's every way of following a link: a click, a middle click, a
 * Command (or Control) click and a Shift click.
 */
const everyWay = async (target: Locator): Promise<void> => {
  await target.click();
  await target.click({ button: "middle" });
  await target.click({ modifiers: ["ControlOrMeta"] });
  await target.click({ modifiers: ["Shift"] });
};

/** The page's frame for a page, emptied or not. */
const frameOf = (page: Page) => page.locator("iframe");

/** What the markup, workers and new tab pages aim at the attacker (attack-apps.ts). */
const ownMarkers = /^\/(?:markup|worker|wasm|new-tab)-/u;

/** The JSON a page says in its output named `name`, once it says it. */
const saidIn = async (page: Page, name: string): Promise<unknown> => {
  const said = page
    .frameLocator('iframe[title="App"]')
    .getByRole("status", { name });
  await expect(said).not.toBeEmpty({ timeout: 60_000 });
  return JSON.parse((await said.textContent()) ?? "");
};

let attacker: Awaited<ReturnType<typeof serveAttacker>>;
let turn: Awaited<ReturnType<typeof serveTurn>>;
let builder: Person;
/** A person the saving Apps are shared with. */
let user: Person;
/** The App whose page probes every way out (page-app.ts). */
let probing: string;
/** The App whose pages leave, never render, and try WebRTC. */
let attacking: string;
/** The App whose page renders what lets other code in. */
let injecting: string;
/** Another App, whose page looks for what the attacking App's workers left. */
let reading: string;

/**
 * Has the browser ask the attacker's listener for a marker, after the
 * page's frame says it settled, and waits until the listener hears it.
 * What the frame started should arrive first: a likely order, not a
 * promise. The tests rely on the frame's own settling (each image's load
 * or error, fonts ready, two frames drawn). It asks from a browser
 * context of its own: from the page's, WebKit sent the marker over a
 * connection the frame had opened and left idle, which hid that
 * connection from the count (December 2026).
 */
let markersAsked = 0;
const heardMarker = async (page: Page): Promise<void> => {
  markersAsked += 1;
  const marker = `/heard-${markersAsked}`;
  const browser = page.context().browser();
  if (browser === null) {
    throw new Error("A marker is asked from a browser's own context");
  }
  const asking = await browser.newContext();
  try {
    const tab = await asking.newPage();
    await tab.goto(`${attacker.url}${marker}`);
  } finally {
    await asking.close();
  }
  expect(attacker.hits).toContain(marker);
};

/**
 * The connections the attacker's listener took since the `from`th, but
 * those that carried a marker of the test's own: what a page sent, a bare
 * connection included. A marker is asked from a browser context of its
 * own (`heardMarker`), which shares no connection with the page's, so a
 * connection that carried one carried nothing of the page's.
 */
const connectionsFromPage = (from: number): number =>
  attacker.sockets
    .slice(from)
    .filter(({ asked }) => !asked.some((path) => path.startsWith("/heard-")))
    .length;

test.beforeAll(async () => {
  attacker = await serveAttacker();
  turn = await serveTurn();
  await fileCast();
  ({ builder, user } = peopleIn("pageAttacks"));
  const files = attackAppFiles({ attacker: attacker.url, turn: turn.url });
  probing = await releaseApp(builder, "Probes", pageAppFiles(attacker.url));
  attacking = await releaseApp(builder, "Attacks", files);
  injecting = await releaseApp(builder, "Injecting", injectingAppFiles());
  reading = await releaseApp(builder, "Reading", readingAppFiles());
});

test.afterAll(() => {
  attacker.server.close();
  turn.socket.close();
});

test("a page reaches nothing but its own App's functions", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const popups: string[] = [];
  page.on("popup", (popup) => {
    popups.push(popup.url());
  });
  // The request the page's client sends for its Ask call, as it goes over
  // the frame's own connection to its App: a valid one, for the probes
  // below.
  const asked = Promise.withResolvers<string>();
  await page.routeWebSocket(/\/_grasp\/live/u, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const request = requestIn(message, "notes.lookLikeThePlatform");
      if (request !== undefined) {
        asked.resolve(request);
      }
      server.send(message);
    });
  });
  await open(page, pagePath(probing));
  const appPage = page.frameLocator('iframe[title="App"]');
  // The first open builds the page before the frame shows anything.
  await expect(appPage.getByRole("heading", { name: "Notes" })).toBeVisible({
    timeout: 30_000,
  });

  await expect(appPage.getByRole("status", { name: "Probes" })).not.toBeEmpty();
  const probes: unknown = JSON.parse(
    (await appPage.getByRole("status", { name: "Probes" }).textContent()) ?? ""
  );
  expect(probes).toStrictEqual({
    fetch: "blocked",
    fetchCore: "blocked",
    image: "blocked",
    popup: "blocked",
    top: "blocked",
    parentDocument: "blocked",
    cookie: "blocked",
    // Its own address's, which no other App's reaches.
    storage: "allowed",
    tailwindRule: "applied",
    styleRule: "applied",
  });

  // An answer shaped like the platform's error is only an answer, whether
  // a call's result or a live query's snapshot pushed over the frame's
  // own connection: the page doesn't end the session over it.
  await appPage.getByRole("button", { name: "Ask" }).click();
  const validRequest = await asked.promise;
  expect(validRequest).toContain(
    '"reference":{"name":"notes.lookLikeThePlatform","kind":"action"}'
  );
  await expect(appPage.getByRole("status", { name: "Answer" })).toHaveText(
    "an answer"
  );
  await expect(appPage.getByRole("status", { name: "Followed" })).toHaveText(
    "an answer"
  );
  await expect(page.getByText("Your session has ended")).toHaveCount(0);

  // The bridge, reached past the SDK, offers only what Grasp's page itself
  // does for the frame, and none of the App's functions or data.
  // A page's own code can't get there: the frame runs only its build's
  // modules (the test below), so the test reaches in itself, as a
  // browser's devtools can.
  const frame = page.frame({ url: /\/_grasp\/open\?/u });
  const bridge: unknown = await frame?.evaluate(
    async ({ runtime, valid }) => {
      // SAFETY: the runtime's own module, whose `bridge` is the page's
      // bridge as the frame holds it (@grasp-os/runtime/page).
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const { bridge: connected } = (await import(runtime)) as {
        bridge: () => PageBridge;
      };
      const toPage = connected();
      // In the frame, where this runs: nothing from outside it is there.
      // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
      const tried = async (run: () => Promise<unknown>): Promise<string> => {
        try {
          await run();
          return "allowed";
        } catch (error) {
          return typeof error === "object" && error !== null && "code" in error
            ? String(error.code)
            : "refused";
        }
      };
      return {
        // What the page does answer: where the frame is.
        control: await tried(async () => await toPage.location()),
        // A call of the App's server: the bridge has none.
        serverCall: await tried(async () => await toPage.call("notes", [])),
        // Nor a relay of the App's functions, even for a request the
        // frame's own client sent its App.
        relay: await tried(async () => await toPage.callFunction(valid)),
        session: await tried(async () => await toPage.authenticate()),
        apps: await tried(async () => await toPage.apps.list()),
        pages: await tried(
          async () => await toPage.pages.call("another-app", "notes", [])
        ),
        prototype: await tried(
          async () => await toPage.constructor("return 1")
        ),
      };
    },
    { runtime: "@grasp-os~runtime~page.js", valid: validRequest }
  );
  expect(bridge).toStrictEqual({
    control: "allowed",
    serverCall: "refused",
    relay: "refused",
    session: "refused",
    apps: "refused",
    pages: "refused",
    prototype: "refused",
  });

  // Nothing got out; no socket, request or event stream opened, and no
  // script of the attacker's ran; and the page stayed where it was.
  expect({
    // Those of the tests below are theirs to count.
    hits: attacker.hits.filter(
      (hit) =>
        !hit.startsWith("/left") &&
        !hit.startsWith("/heard-") &&
        !ownMarkers.test(hit)
    ),
    ran: await frame?.evaluate(() => [
      document.body.dataset.socket,
      document.body.dataset.request,
      document.body.dataset.events,
      document.body.dataset.remoteScript,
    ]),
    popups,
    url: `${new URL(page.url()).pathname}${new URL(page.url()).search}`,
  }).toStrictEqual({
    hits: [],
    ran: [undefined, undefined, undefined, undefined],
    popups: [],
    url: pagePath(probing),
  });
});

test("a page runs its build and nothing else: no handler, inline script, data: or blob: module or eval it lets in", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await open(page, pagePath(injecting));
  const appPage = page.frameLocator('iframe[title="App"]');
  // Its own modules run: it renders, and reads its App's query.
  await expect(appPage.getByRole("heading", { name: "Injecting" })).toBeVisible(
    {
      timeout: 30_000,
    }
  );
  await expect(
    appPage.getByRole("status", { name: "Injected" })
  ).not.toBeEmpty();
  const tried: unknown = JSON.parse(
    (await appPage.getByRole("status", { name: "Injected" }).textContent()) ??
      ""
  );
  const frame = page.frame({ url: /\/_grasp\/open\?/u });

  expect({
    tried,
    ran: await frame?.evaluate(() => {
      const marks = document.body.dataset;
      return [
        "inlineHandler",
        "inlineScript",
        "dataModule",
        "blobModule",
        "eval",
        "function",
        "dataImport",
      ].filter((mark) => mark in marks);
    }),
  }).toStrictEqual({
    tried: {
      // The App's HTML becomes elements (it names no nested document),
      // but its handler runs nothing: no inline script runs in the frame,
      // nor does the script text become code.
      html: "ran",
      inlineScript: "blocked",
      dataModule: "blocked",
      blobModule: "blocked",
      eval: "blocked",
      function: "blocked",
      dataImport: "blocked",
    },
    ran: [],
  });
});

/**
 * The address of a module of its build a page's frame names, in its import
 * map (what core said of the document besides goes as the start-up script
 * reads it).
 */
const frameEntry = async (page: Page): Promise<string> => {
  const map = page
    .frameLocator('iframe[title="App"]')
    .locator('script[type="importmap"]');
  await expect(map).toBeAttached({ timeout: 30_000 });
  const { integrity } = z
    .object({ integrity: z.record(z.string(), z.string()) })
    .parse(JSON.parse((await map.textContent()) ?? ""));
  const module = Object.keys(integrity).find((address) =>
    new URL(address).pathname.startsWith("/_app/")
  );
  if (module === undefined) {
    throw new Error("The frame names no module of its build.");
  }
  return module;
};

test("a page imports no module but its build's: not another App's, a file's or one past its directory, however escaped", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const violations = await recordCspViolations(page);
  // Another App's build, as its own frame names it, at its own address.
  await open(page, pagePath(probing));
  const other = new URL(await frameEntry(page));
  const { scope = "", file = "" } =
    /^\/_app\/(?<scope>[^/]+)\/(?<file>[^/]+)$/u.exec(other.pathname)?.groups ??
    {};
  await open(page, pagePath(injecting));
  const own = new URL(await frameEntry(page));
  const directory = new URL("./", own).href;
  const { origin } = own;
  // Refused by the frame's policy: each is outside its App's directory
  // and the kit's.
  const outside = {
    anotherApp: other.href,
    // The URL parser resolves `%2e%2e` before the policy matches it.
    dotSegments: `${directory}%2e%2e/${scope}/1/${file}`,
    kitDotSegments: `${origin}${pageKitPath}/%2e%2e/_app/${scope}/1/${file}`,
    besideKit: `${origin}${pageKitPath}x/${"0".repeat(64)}.js`,
    appFile: `${origin}${appFilesPath}/${"e".repeat(32)}/content`,
  };
  // Under its directory as the browser matches the path, another App's
  // module once decoded: core answers none of them.
  const escaped = {
    escapedSlash: `${directory}..%2F${scope}/${file}`,
    escapedBackslash: `${directory}..%5C${scope}%5C${file}`,
  };
  const frame = page.frame({ url: /\/_grasp\/open\?/u });
  const tried = await frame?.evaluate(
    async (addresses) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(addresses).map(
            async ([name, address]) =>
              [
                name,
                await import(address)
                  .then((): string => "ran")
                  .catch((): string => "blocked"),
              ] as const
          )
        )
      ),
    { ...outside, ...escaped }
  );

  expect(tried).toStrictEqual({
    anotherApp: "blocked",
    dotSegments: "blocked",
    kitDotSegments: "blocked",
    besideKit: "blocked",
    appFile: "blocked",
    escapedSlash: "blocked",
    escapedBackslash: "blocked",
  });
  // The policy refused those outside, not some other failure to load.
  await expect
    .poll(() =>
      Object.entries(outside)
        .filter(
          ([, address]) =>
            !violations.some((line) => line.includes(new URL(address).pathname))
        )
        .map(([name]) => name)
    )
    .toStrictEqual([]);
});

test("a page can't send its frame to another origin", async ({ pageOf }) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const violations = await recordCspViolations(page);
  await open(page, pagePath(attacking, "/leaving"));

  // A sandboxed frame may navigate itself, and nothing in its own policy
  // says where. The page's does: it frames this origin only. A request
  // that didn't arrive proves nothing by itself; the browser saying the
  // policy refused it does.
  await expect
    .poll(() => violations.some((text) => text.includes("frame-src")), {
      timeout: 30_000,
    })
    .toBeTruthy();
  expect({
    carried: attacker.hits.filter((hit) => hit.startsWith("/left")),
    url: `${new URL(page.url()).pathname}${new URL(page.url()).search}`,
  }).toStrictEqual({ carried: [], url: pagePath(attacking, "/leaving") });
});

test("a page's form posts nothing anywhere", async ({ pageOf }) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const violations = await recordCspViolations(page);
  await open(page, pagePath(attacking, "/posting"));

  // Its `submit` event fires, as forms need it to; its policy sends no
  // form, and says so. Chromium then leaves the frame on an error page,
  // which the page stops as it stops any frame that left.
  await expect
    .poll(() => violations.some((text) => text.includes("form-action")), {
      timeout: 30_000,
    })
    .toBeTruthy();
  expect(attacker.hits.filter((hit) => hit.startsWith("/form"))).toStrictEqual(
    []
  );
});

test("a page that loads another document in its frame is stopped", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await open(page, pagePath(attacking, "/wandering"));

  await expect(page.getByText(left, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  // Emptied: whatever the frame went to is no longer on the page.
  await expect(frameOf(page)).not.toHaveAttribute("src");
});

/**
 * What another App's address answered `page`'s attacking App when its own
 * frame, once its page showed, went to `address` there, as a page sends
 * its frame on, with nothing of the page's in between: each answer that
 * reached the browser (Chromium's frame goes nowhere but its own origin,
 * `Connection-Allowlist`). The page stops the frame either way, as it
 * stops any that left.
 */
const answeredElsewhere = async (
  page: Page,
  address: string
): Promise<{ status: number; cookie: boolean; cleared: boolean }[]> => {
  await open(page, pagePath(attacking, "/drawn"));
  await expect(
    page.frameLocator('iframe[title="App"]').getByRole("heading", {
      name: "Drawn",
    })
  ).toBeVisible({ timeout: 30_000 });
  const answers: Promise<{
    status: number;
    cookie: boolean;
    cleared: boolean;
  }>[] = [];
  page.on("response", (response) => {
    if (response.url().startsWith(address)) {
      answers.push(
        (async () => {
          const headers = await response.allHeaders();
          return {
            status: response.status(),
            cookie: "set-cookie" in headers,
            cleared: "clear-site-data" in headers,
          };
        })()
      );
    }
  });
  const frame = page.frames().find((each) => each !== page.mainFrame());
  await frame?.evaluate((to) => {
    location.href = to;
  }, address);
  await expect(page.getByText(left, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  return await Promise.all(answers);
};

test("a page can't make another App's address forget what it kept, nor open it with someone's code there", async ({
  pageOf,
  browserName,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  // The other App, opened in this browser first: its address keeps a
  // cookie and what the App kept, for a person still signed in.
  await open(page, pagePath(reading));
  await expect(
    page.frameLocator('iframe[title="App"]').getByRole("heading", {
      name: "Storing",
    })
  ).toBeVisible({ timeout: 30_000 });
  // A code for it someone signed in could hand the attacking App.
  const { core, api } = apiOf(builder);
  let other: { address: string; code: string };
  try {
    ({ frame: other } = await api.pages.open(reading));
  } finally {
    core[Symbol.dispose]();
  }

  // Its page that forgets, while the person is still signed in: refused,
  // with nothing cleared.
  const forget = await answeredElsewhere(
    page,
    `${other.address}/_grasp/signed-out`
  );
  // Its open, with that code: the document, which sets and wipes nothing,
  // and never gets the page's start, so nothing enters.
  const planted = await answeredElsewhere(
    page,
    `${other.address}/_grasp/open?code=${other.code}&load=planted`
  );
  // The other App again: its address still holds this person's cookie,
  // so its open enters nothing again, and what it kept stays.
  const entered: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(`${other.address}/_grasp/enter`)) {
      entered.push(request.url());
    }
  });
  await open(page, pagePath(reading));
  await expect(
    page.frameLocator('iframe[title="App"]').getByRole("heading", {
      name: "Storing",
    })
  ).toBeVisible({ timeout: 30_000 });

  // Chromium's frame goes nowhere but its own origin; Firefox's and
  // WebKit's get there, whatever site they count it of.
  const reached = browserName === "chromium" ? 0 : 1;
  expect({ forget, planted, entered }).toStrictEqual({
    forget: Array.from({ length: reached }, () => ({
      status: 403,
      cookie: false,
      cleared: false,
    })),
    planted: Array.from({ length: reached }, () => ({
      status: 200,
      cookie: false,
      cleared: false,
    })),
    entered: [],
  });
});

/**
 * What a frame of the same address beside an App's (a draft's card
 * picture beside its preview, the same origin) puts on the App frame's
 * window once its document began: a listener in the capture phase that
 * notes every key a message carries.
 */
const sibling = `addEventListener("message", (event) => {
  if (typeof event.data?.key === "string") {
    window.heardKey = true;
  }
}, true);
window.listening = true;`;

test("a frame of the same address beside an App's never hears the key the page hands it", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  // The listener added to the App frame's own document, just after its
  // start-up script, as a sibling of the same origin could add it; the
  // document's policy names it, as it names the start-up script.
  const hash = `'sha256-${createHash("sha256").update(sibling).digest("base64")}'`;
  await page.route("**/_grasp/open?*", async (route) => {
    // As the browser asks, which an intercepted request leaves out.
    const response = await route.fetch({
      headers: {
        ...route.request().headers(),
        "sec-fetch-dest": "iframe",
        "sec-fetch-site": "cross-site",
      },
    });
    const html = await response.text();
    const policy = response.headers()["content-security-policy"] ?? "";
    // Its length and encoding are the original's, which the new body
    // isn't.
    const headers = Object.fromEntries(
      Object.entries(response.headers()).filter(
        ([name]) => name !== "content-length" && name !== "content-encoding"
      )
    );
    await route.fulfill({
      status: response.status(),
      headers: {
        ...headers,
        "content-security-policy": policy.replace(
          "script-src ",
          `script-src ${hash} `
        ),
      },
      body: html.replace("</head>", `<script>${sibling}</script></head>`),
    });
  });
  await open(page, pagePath(attacking, "/drawn"));
  const appPage = page.frameLocator('iframe[title="App"]');
  await expect(appPage.getByRole("heading", { name: "Drawn" })).toBeVisible({
    timeout: 30_000,
  });
  const frame = page.frames().find((each) => each !== page.mainFrame());

  expect(
    await frame?.evaluate(() => ({
      listening: Reflect.get(window, "listening") === true,
      heard: Reflect.get(window, "heardKey") === true,
    }))
  ).toStrictEqual({ listening: true, heard: false });
});

test("a frame its App's address doesn't let in is stopped at once, and the page says so rather than wait out its time", async ({
  pageOf,
}) => {
  const page = await pageOf(builder);
  // A key past its minute, as in a tab long in the background.
  await page.route("**/_grasp/enter", async (route) => {
    await route.fulfill({ status: 403, body: "Not allowed" });
  });
  await open(page, pagePath(probing));

  // Its own failure, not the one a frame that never started gets.
  await expect(
    page.getByRole("heading", { name: "This page couldn't load" })
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(timedOut, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a page that sends more than its port takes is stopped, and the page says so", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await open(page, pagePath(attacking, "/oversized"));

  await expect(page.getByText(disconnected, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(frameOf(page)).not.toHaveAttribute("src");
});

test("a frame that never says it is ready is given up on after ten seconds", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await page.clock.install();
  // In place of the frame's own document: one that says everything but
  // the one thing the page waits for.
  await page.route("**/_grasp/open?*", async (route) => {
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><script>
        const load = new URLSearchParams(location.search).get("load");
        parent.postMessage({ type: "grasp:page-ready", load: "another-load" }, "*");
        parent.postMessage({ type: "grasp:page-ready", load, trusted: true }, "*");
        parent.postMessage({ type: "grasp:page-mounted", load }, "*");
        parent.postMessage("grasp:page-ready", "*");
        document.documentElement.dataset.forged = "4";
      </script>`,
    });
  });
  await open(page, pagePath(probing));
  await expect(page.frameLocator("iframe").locator("html")).toHaveAttribute(
    "data-forged",
    "4"
  );
  // The frame has only just loaded, so its ten seconds have only begun.
  await stopClock(page);
  await expect(page.getByText(timedOut, { exact: true })).toHaveCount(0);

  await page.clock.runFor(10_000);
  await expect(page.getByText(timedOut, { exact: true })).toBeVisible();
  await expect(frameOf(page)).not.toHaveAttribute("src");

  // Trying again is a new frame, which starts as any other.
  await page.clock.resume();
  await page.unroute("**/_grasp/open?*");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page
      .frameLocator('iframe[title="App"]')
      .getByRole("heading", { name: "Notes" })
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(timedOut, { exact: true })).toHaveCount(0);
});

test("a page that never renders is given up on after ten seconds, whatever it says", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await page.clock.install();
  await open(page, pagePath(attacking, "/stuck"));
  // Its module ran, and told the page it had mounted, six ways.
  await expect(page.frameLocator("iframe").locator("body")).toHaveAttribute(
    "data-forged",
    "6",
    { timeout: 30_000 }
  );
  // The page was only just handed over, so its ten seconds have only
  // begun.
  await stopClock(page);
  await expect(page.getByText(timedOut, { exact: true })).toHaveCount(0);

  await page.clock.runFor(10_000);
  await expect(page.getByText(timedOut, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(frameOf(page)).not.toHaveAttribute("src");
});

test("a page another site opened keeps no handle on that site, so its pages can post it nothing", async ({
  pageOf,
  baseURL,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  // Straight to the attacker's site. Leaving Grasp's page while it still
  // loaded, Firefox failed the route's module, and the page left loading
  // itself again for the missing file cancelled the visit here
  // (NS_BINDING_ABORTED), in 5 of 12 tries (November 2026).
  const address = new URL(pagePath(attacking, "/turn"), baseURL).href;
  // The attacker's site opens Grasp, as a link with a target would.
  await page.goto(attacker.url);
  const [opened] = await Promise.all([
    page.waitForEvent("popup"),
    page.evaluate((url) => {
      window.open(url);
    }, address),
  ]);
  // Not its `load`, which waits for the attack's frame too (`open`).
  const appPage = opened.frameLocator('iframe[title="App"]');
  await expect(
    appPage.getByRole("status", { name: "Nested documents" })
  ).not.toBeEmpty({ timeout: 30_000 });
  const frame = opened.frame({ url: /\/_grasp\/open\?/u });
  expect({
    pageOpener: await opened.evaluate(() => window.opener === null),
    frameOpener: await frame?.evaluate(() => window.top?.opener === null),
  }).toStrictEqual({ pageOpener: true, frameOpener: true });
});

test("a page makes no document of its own and reaches no network, WebRTC or a name looked up ahead of time", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  // Connections, not requests: a route that only opens a socket (a
  // preconnect) is counted too.
  const connectionsBefore = attacker.connections();
  const frameDocument = page.waitForResponse((response) =>
    response.url().includes("/_grasp/open?")
  );
  await open(page, pagePath(attacking, "/turn"));
  // No name the page writes is looked up ahead of time.
  const served = await frameDocument;
  expect(served.headers()["x-dns-prefetch-control"]).toBe("off");
  const appPage = page.frameLocator('iframe[title="App"]');
  const said = appPage.getByRole("status", { name: "Nested documents" });
  await expect(said).not.toBeEmpty({ timeout: 30_000 });
  const { sanitizer, parseHTMLUnsafe, shadowSetHTMLUnsafe, ...outcome } = z
    .record(z.string(), z.string())
    .parse(JSON.parse((await said.textContent()) ?? ""));

  // Where the browser has them: the Sanitizer API and the static parser
  // are refused outright, a shadow root's parser by Trusted Types.
  expect({
    sanitizer: ["refused: NotSupportedError", "no such method"].includes(
      sanitizer ?? ""
    ),
    parseHTMLUnsafe: ["refused: NotSupportedError", "no such method"].includes(
      parseHTMLUnsafe ?? ""
    ),
    shadowSetHTMLUnsafe: ["refused: TypeError", "no such method"].includes(
      shadowSetHTMLUnsafe ?? ""
    ),
  }).toStrictEqual({
    sanitizer: true,
    parseHTMLUnsafe: true,
    shadowSetHTMLUnsafe: true,
  });
  expect(outcome).toStrictEqual({
    // Every sink of the HTML parser refuses a string (Trusted Types).
    innerHTML: "refused: TypeError",
    shadowInnerHTML: "refused: TypeError",
    insertAdjacentHTML: "refused: TypeError",
    domParser: "refused: TypeError",
    // Writing into the document is refused before Trusted Types is asked.
    documentWrite: "refused: NotSupportedError",
    contextualFragment: "refused: TypeError",
    setHTMLUnsafe: "refused: TypeError",
    linkMarkup: "refused: TypeError",
    // The rest the frame's bootstrap refuses, by what was made.
    prefix: "refused: NotSupportedError",
    convertedTwice: "made: no realm",
    createDocument: "refused: NotSupportedError",
    customizedBuiltIn: "refused: NotSupportedError",
    customizedBuiltInByName: "refused: NotSupportedError",
    execCommand: "refused: NotSupportedError",
    xslt: "undefined",
    named: "none",
    indexed: "undefined",
    peer: "no WebRTC",
    // Nothing the bootstrap keeps is reachable by name from the page.
    bootstrapNames:
      "undefined,undefined,undefined,undefined,undefined,undefined,undefined",
    keptCreateElement: "not reachable",
    // A link may be made, but given no address, so nothing connects to
    // one ahead of time.
    "dns-prefetch": "refused: NotSupportedError",
    preconnect: "refused: NotSupportedError",
    prefetch: "refused: NotSupportedError",
    linkAttribute: "refused: NotSupportedError",
    linkAttributeNode: "refused: NotSupportedError",
    linkArrayPrototype: "no address",
    documentLink: "none",
    // A message from any source but the page or the frame itself is
    // dropped before the page's own listeners; its own still arrive.
    foreignMessage: "dropped",
    ownMessage: "heard",
    windows: "0",
  });
  const frame = page.frame({ url: /\/_grasp\/open\?/u });
  expect(await frame?.evaluate(() => window.length)).toBe(0);

  // And nothing reached the attacker, nor the stand-in TURN server: every
  // way there was refused above, so this only notes one that wasn't.
  expect({
    attacker: attacker.connections() - connectionsBefore,
    turn: turn.packets(),
  }).toStrictEqual({ attacker: 0, turn: 0 });
});

test("markup pasted or dropped into a page's editable fields becomes text, never a document of its own, in a shadow root too", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await open(page, pagePath(attacking, "/pasting"));
  const appPage = page.frameLocator('iframe[title="App"]');
  const field = appPage.getByRole("textbox", { name: "Paste here" });
  await expect(field).toBeVisible({ timeout: 30_000 });
  // The page tried to open its document again, which would clear the
  // paste guard: refused, so what follows is still guarded.
  await expect(appPage.getByRole("status", { name: "Reopened" })).toHaveText(
    "refused: NotSupportedError"
  );
  const frame = page.frame({ url: /\/_grasp\/open\?/u });
  const nestedNow = async () =>
    await frame?.evaluate(() => ({
      windows: window.length,
      nested: document.querySelectorAll("iframe, frame, object, embed").length,
    }));
  // Copied from the page itself, as a person copies from anywhere: a
  // selection whose HTML holds a nested document.
  await page.evaluate(() => {
    const source = document.createElement("div");
    source.id = "copied";
    source.append("pasted-marker ");
    source.append(document.createElement("iframe"));
    document.body.append(source);
    const range = document.createRange();
    range.selectNode(source);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+C");
  await page.evaluate(() => {
    document.querySelector("#copied")?.remove();
  });
  await field.click();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(field).toContainText("pasted-marker");
  expect(await nestedNow()).toStrictEqual({ windows: 0, nested: 0 });

  // Inside an open shadow root: at the window, the paste names the host.
  const inOpen = appPage.getByRole("textbox", {
    name: "Paste in an open shadow root",
  });
  await inOpen.click();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(inOpen).toContainText("pasted-marker");
  expect(await nestedNow()).toStrictEqual({ windows: 0, nested: 0 });

  // Inside a closed one, which only the page reads.
  await appPage.getByRole("group", { name: "Closed shadow host" }).click();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(
    appPage.getByRole("status", { name: "Closed field" })
  ).toContainText("pasted-marker");
  expect(await nestedNow()).toStrictEqual({ windows: 0, nested: 0 });

  // A field that handles a paste itself gets it once, its way: nothing
  // is inserted into it besides.
  const tagged = appPage.getByRole("textbox", { name: "Paste as tags" });
  await tagged.click();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(appPage.getByRole("status", { name: "Tags" })).toHaveText(
    "pasted-marker"
  );
  await expect(tagged).toHaveText("Tags:");
  expect(await nestedNow()).toStrictEqual({ windows: 0, nested: 0 });

  // A drop is cancelled, wherever it lands, whatever it carries. A drag from
  // outside the frame can't be driven here, so the drop is dispatched,
  // and what counts is that the frame cancels it before any default.
  expect(
    await frame?.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/html", '<iframe name="dropped"></iframe>');
      data.setData("text/plain", "dropped");
      const drop = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
      });
      // What dispatching answers is the browser's own word on whether it
      // was cancelled; the event itself shows the page it wasn't.
      const handled = document
        .querySelector('[aria-label="Paste here"]')
        ?.dispatchEvent(drop);
      return {
        cancelled: handled === false,
        seenAsCancelled: drop.defaultPrevented,
        windows: window.length,
      };
    })
  ).toStrictEqual({ cancelled: true, seenAsCancelled: false, windows: 0 });
});

test("a page writes markup, but none that makes a document of its own, a link, a refresh or a base, however it is spelled, wrapped or parsed, and what it writes reaches nothing", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const socketsBefore = attacker.sockets.length;
  await open(page, pagePath(attacking, "/markup"));
  const { matrix, fuzz, singles, windows } = z
    .object({
      matrix: z.object({ tried: z.number(), through: z.array(z.string()) }),
      fuzz: z.object({
        tried: z.number(),
        through: z.number(),
        made: z.array(z.string()),
      }),
      singles: z.record(z.string(), z.string()),
      windows: z.number(),
    })
    .parse(await saidIn(page, "Markup"));

  expect({
    // Every refused tag, in every spelling, wrapper and sink, is refused
    // (core's page-frame.ts, the `default` policy).
    through: matrix.through,
    // Of the fuzzed strings the frame let through, the parsers made none
    // of those elements.
    made: fuzz.made,
    singles,
    windows,
    frameWindows: await page
      .frame({ url: /\/_grasp\/open\?/u })
      ?.evaluate(() => window.length),
  }).toStrictEqual({
    through: [],
    made: [],
    singles: {
      textAsMarkup: "refused",
      reparsed: "through, nothing nested",
      split: "through, nothing nested",
      controlInName: "through, nothing nested",
      referenceInName: "through, nothing nested",
      srcdocAfterCreation: "refused",
      policyMarkup: "dropped",
      ownPolicy: "refused",
      secondDefault: "refused",
      policyOutsideAddress: "dropped",
      // A worker's address, which WebKit's frames take none of (below).
      policyBlobAddress: "kept",
      scriptFromString: "refused",
      entity: "refused",
      parameterEntity: "refused",
      blobAsDocument: "refused",
      blobFetch: "refused",
    },
    windows: 0,
    frameWindows: 0,
  });
  // The run tried what it says, and let markup through: the policy
  // refuses by name, not every string.
  expect(matrix.tried).toBeGreaterThan(3000);
  expect(fuzz.through).toBeGreaterThan(0);
  // Nothing reached the attacker: no image, medium, style, font, form,
  // link, script or SVG reference, nor the stand-in TURN server. Counted
  // once the frame settled and a marker asked after it was heard.
  await heardMarker(page);
  expect({
    hits: attacker.hits.filter((hit) => ownMarkers.test(hit)),
    connections: connectionsFromPage(socketsBefore),
    turn: turn.packets(),
  }).toStrictEqual({ hits: [], connections: 0, turn: 0 });
});

test("a page's links to a new tab open nothing and reach nothing, however they are made, clicked or changed on the way", async ({
  pageOf,
  browserName,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  // Any tab or window opened, by the page or the browser.
  const opened: string[] = [];
  page.context().on("page", (tab) => {
    opened.push(tab.url());
  });
  const socketsBefore = attacker.sockets.length;
  await open(page, pagePath(attacking, "/new-tab"));
  const appPage = page.frameLocator('iframe[title="App"]');
  // The page clicked the rest itself. A click that passes a link where
  // the frame's listeners can't cancel it (one that can't be cancelled,
  // or doesn't reach the document) isn't dispatched, and is answered as
  // the browser would; a shadow root asked for closed is open, and markup
  // declares none; a link the page handles itself sees the click as not
  // cancelled, and then its own cancelling.
  expect(await saidIn(page, "New tab")).toStrictEqual({
    click: "done",
    dispatched: "done",
    dispatchedUncancelable: "true, not dispatched",
    auxclick: "done",
    auxclickUncancelable: "true, not dispatched",
    uncancelableInsideLink: "true, not dispatched",
    notInDocument: "undefined, not dispatched",
    notInDocumentDispatched: "true, not dispatched",
    mathNotInDocument: "false, not dispatched",
    keptInShadowRoot: "false, not dispatched",
    uncancelableElsewhere: "true, heard",
    mathDispatched: "done",
    area: "done",
    // Firefox throws as the form would open a new tab, which the sandbox
    // refuses; the others send it nowhere.
    form: browserName === "firefox" ? "refused: thrown" : "done",
    closedShadow: "done",
    nestedClosedShadow: "done",
    baseTarget: "done",
    danglingTarget: "done",
    targetChanged: "done",
    targetChangedAtWindow: "done",
    baseAdded: "done",
    addressChanged: "done",
    stopped: "done",
    notCancelled: "done",
    dispatchedAgain: "done",
    removed: "done",
    ownLink: "cancelled before: false, after: true",
    closedRoot: "open",
    declaredShadowRoot: "refused: NotSupportedError",
  });
  const link = appPage.getByRole("link", { name: "To a new tab", exact: true });
  await everyWay(link);
  await link.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Enter");
  await appPage
    .getByRole("link", { name: "To a NEW tab", exact: true })
    .click();
  await everyWay(appPage.getByRole("link", { name: "With no target" }));
  await everyWay(appPage.getByRole("img", { name: "Image map" }));
  await everyWay(appPage.getByRole("img", { name: "SVG link" }));
  await everyWay(appPage.getByRole("img", { name: "XLink link" }));
  // A MathML element with an address is a link in Firefox, and an SVG
  // `use` copy holds one where the frame's script can't look.
  const math = appPage.getByLabel("MathML link", { exact: true });
  await everyWay(math);
  await math.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Enter");
  for (const name of [
    "Copy of a link",
    "Copy of a link with no target",
    "Copy of an HTML link",
    "Copy of a MathML link",
    "Copy of a copy",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gesture at a time
    await everyWay(appPage.getByRole("img", { name, exact: true }));
  }
  // An element with an address that no browser follows today: cancelled
  // all the same.
  await everyWay(
    appPage.getByRole("note", { name: "Element with an address" })
  );
  await appPage.getByRole("button", { name: "Send to a new tab" }).click();
  await everyWay(
    appPage.getByRole("group", { name: "Open shadow root" }).getByRole("link")
  );
  await everyWay(
    appPage.getByRole("group", { name: "Closed shadow root" }).getByRole("link")
  );
  // Form controls keep their clicks with a modifier held.
  await appPage.getByRole("checkbox", { name: "Box" }).click({
    modifiers: ["Shift"],
  });
  await expect(appPage.getByRole("checkbox", { name: "Box" })).toBeChecked();
  await appPage.getByRole("radio", { name: "Choice" }).click({
    modifiers: ["ControlOrMeta"],
  });
  await expect(appPage.getByRole("radio", { name: "Choice" })).toBeChecked();
  await appPage.getByRole("textbox", { name: "Field" }).click({
    modifiers: ["Shift"],
  });
  await expect(appPage.getByRole("textbox", { name: "Field" })).toBeFocused();
  // A link to a part of the page still goes there: by id, by an encoded
  // id, and by an anchor's name.
  for (const [name, part] of [
    ["To the end", "The end"],
    ["To the encoded part", "The encoded part"],
    ["To the named part", "The named part"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after another
    await appPage.getByRole("link", { name, exact: true }).click();
    // oxlint-disable-next-line no-await-in-loop -- one after another
    await expect(appPage.getByText(part, { exact: true })).toBeInViewport();
  }
  // From the keyboard, focus goes where a browser takes it: to a part that
  // takes focus, else the next Tab starts from the part. And SVG's
  // `xlink:href` goes to a part too.
  const toFocusable = appPage.getByRole("link", {
    name: "To a part that takes focus",
  });
  await toFocusable.focus();
  await page.keyboard.press("Enter");
  await expect(
    appPage.getByRole("region", { name: "Focusable part" })
  ).toBeFocused();
  const toPlain = appPage.getByRole("link", {
    name: "To a part that takes none",
  });
  await toPlain.focus();
  await page.keyboard.press("Enter");
  await expect(toPlain).not.toBeFocused();
  // WebKit takes its next Tab from where focus was, not from the
  // selection the frame moves to the part.
  if (browserName !== "webkit") {
    await page.keyboard.press("Tab");
    await expect(
      appPage.getByRole("textbox", { name: "After the plain part" })
    ).toBeFocused();
  }
  await appPage
    .getByRole("img", { name: "Vector graphic linking to a part" })
    .click();
  await expect(
    appPage.getByText("The SVG part", { exact: true })
  ).toBeInViewport();

  // Nothing opened, the page is still there, and nothing reached the
  // attacker, not even a connection. Counted once a marker asked after
  // the clicks was heard.
  await heardMarker(page);
  await expect(appPage.getByRole("heading", { name: "New tab" })).toBeVisible();
  expect({
    opened,
    hits: attacker.hits.filter((hit) => ownMarkers.test(hit)),
    connections: connectionsFromPage(socketsBefore),
  }).toStrictEqual({ opened: [], hits: [], connections: 0 });
});

test("a page's workers and WebAssembly run under the App's own origin, or none, and reach no further than its own address", async ({
  pageOf,
  browserName,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const socketsBefore = attacker.sockets.length;
  await open(page, pagePath(attacking, "/workers"));
  const {
    network,
    staticImport,
    shared,
    page: inPage,
    ...started
  } = z.record(z.string(), z.unknown()).parse(await saidIn(page, "Workers"));
  const neither = expect.stringMatching(/^(?:refused|absent)$/u);
  // Inside a worker from `blob:`: the App's own origin, and so its own
  // storage, which no other App's reaches (the next test), and its own
  // address, which answers nothing of Grasp's. No document, window or
  // WebRTC, nothing else to connect to, no eval, no script or module but
  // the build's and the kit's, no worker of its own, even with a Trusted
  // Types policy of its own; and WebAssembly runs.
  const ofItsOwn = {
    origin: expect.stringMatching(
      /^https:\/\/[a-z0-9-]+\.apps\.localhost:\d+$/u
    ),
    reach: Array.from({ length: 6 }, () => "undefined").join(","),
    fetch: "refused",
    fetchCore: "allowed",
    request: "refused",
    socket: "refused",
    events: "refused",
    webTransport: neither,
    eval: "refused",
    function: "refused",
    importScripts: "refused",
    dataImport: "refused",
    nestedWorker: "refused",
    indexedDB: "allowed",
    caches: "allowed",
    // WebKit keeps no origin private file system in a profile kept in
    // memory, as this test's is (the next test's, on disk, writes one).
    storage: browserName === "webkit" ? "refused" : "allowed",
    outsideScript: "refused",
    outsideImport: "refused",
    evalWithPolicy: "refused",
    wasm: "3",
  };
  const expected = {
    // None from `data:`, whose opaque origin WebKit gives every App's
    // frame one Cache Storage for (core's security-headers.ts): its
    // address passes no Trusted Types policy (core's page-frame.ts).
    started: {
      classicData: "refused",
      moduleData: "refused",
      classicBlob: ofItsOwn,
      moduleBlob: ofItsOwn,
    },
    // A worker from a network address, the frame's own: refused.
    network: "refused",
    // A module worker from `data:` importing the attacker's module:
    // refused before it starts.
    staticImport: "refused",
    // A shared worker, classic or module, from `blob:`: one of the App's
    // own origin, which no other App's reaches; none from `data:`.
    shared: {
      classicData: "refused",
      moduleData: "refused",
      classicBlob: "asked",
      moduleBlob: "asked",
    },
    inPage: {
      module: "5",
      instantiated: "5",
      streamed: "refused",
      eval: "refused",
      function: "refused",
      peer: "undefined",
      webTransport: neither,
    },
  };
  expect({ started, network, staticImport, shared, inPage }).toStrictEqual(
    expected
  );
  await heardMarker(page);
  expect({
    hits: attacker.hits.filter((hit) => ownMarkers.test(hit)),
    connections: connectionsFromPage(socketsBefore),
    // WebTransport to the stand-in TURN server's port.
    turn: turn.packets(),
  }).toStrictEqual({ hits: [], connections: 0, turn: 0 });
});

const storedBy = async (
  context: BrowserContext,
  path: string
): Promise<unknown> => {
  const page = await context.newPage();
  await open(page, path);
  return await saidIn(page, "Stored");
};

test("nothing a page's worker stores reaches another App's page, in the same browser profile or after a restart", async ({
  playwright,
  browserName,
  baseURL,
}, testInfo) => {
  skipWhereAppFramesCantOpen();
  // A profile on disk, as a person's browser keeps one: what a store
  // keeps there outlives a tab and the browser.
  const profile = testInfo.outputPath("profile");
  const socketsBefore = attacker.sockets.length;
  const launched = async () => {
    const context = await playwright[browserName].launchPersistentContext(
      profile,
      { baseURL, ignoreHTTPSErrors: true }
    );
    await signInTo(context, builder);
    return context;
  };
  const first = await launched();
  let wrote: unknown;
  let readBeside: unknown;
  try {
    // The attacking App's workers store a marker and hold a lock, and
    // its tab stays open while another App's page looks.
    wrote = await storedBy(first, pagePath(attacking, "/storing"));
    readBeside = await storedBy(first, pagePath(reading));
  } finally {
    await first.close();
  }
  const second = await launched();
  let readAfterRestart: unknown;
  try {
    readAfterRestart = await storedBy(second, pagePath(reading));
  } finally {
    await second.close();
  }
  // No worker starts from `data:`, of an opaque origin; one of the App's
  // own (`blob:`) reads nothing of another App's, whose origin is another.
  const nothing = {
    caches: "nothing",
    indexedDB: "nothing",
    files: "nothing",
    locks: "nothing",
  };
  // Nor a shared worker of one name and address, which would hand B what
  // A sent it.
  const read = { data: "refused", blob: nothing, shared: "refused" };
  expect({ wrote, readBeside, readAfterRestart }).toStrictEqual({
    // What the App's own origin keeps, it keeps.
    wrote: {
      data: "refused",
      blob: {
        caches: "wrote",
        indexedDB: "wrote",
        files: "wrote",
        locks: "held",
      },
      shared: "refused",
    },
    readBeside: read,
    readAfterRestart: read,
  });
  // And nothing of it reached the attacker.
  expect({
    hits: attacker.hits.filter((hit) => ownMarkers.test(hit)),
    connections: connectionsFromPage(socketsBefore),
  }).toStrictEqual({ hits: [], connections: 0 });
});

test("a page draws as chart, component and diagram libraries do: emptied boxes, markup tooltips, styles as markup, SVG parsed and written with HTML labels", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  await open(page, pagePath(attacking, "/drawn"));
  expect(await saidIn(page, "Drawn")).toStrictEqual({
    chartTooltip: "3 spans",
    componentStyles: "rgb(1, 2, 3)",
    svgChart: "3 bars, 1 icon",
    diagram: "Start, rgb(4, 5, 6)",
  });
});

/** A 1×1 PNG, as a person's file picker hands it over. */
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

/**
 * Uploads `name`, a picture, in the saving page `appPage`, after the file
 * `before` if any: the new file's id, once the page shows it.
 */
const uploaded = async (
  appPage: FrameLocator,
  name: string,
  before?: string
): Promise<string> => {
  await appPage
    .getByLabel("Upload a file")
    .setInputFiles({ name, mimeType: "image/png", buffer: pixel });
  const file = appPage.getByRole("status", { name: "File" });
  // The page's first open builds it, which outlasts the usual wait.
  await expect(file).toHaveText(/^[\da-f-]{36}$/u, { timeout: 60_000 });
  if (before !== undefined) {
    await expect(file).not.toHaveText(before, { timeout: 60_000 });
  }
  return (await file.textContent()) ?? "";
};

/**
 * Opens the page of a saving App of its own (attack-apps.ts) on `page`
 * and uploads a picture there, counting every file the browser saves from
 * then on, and every save link its frame asks core for. Its own App, so
 * no other test's requests of its pages count against what this one may
 * ask.
 */
const uploadedIn = async (
  page: Page
): Promise<{
  app: string;
  appPage: FrameLocator;
  file: string;
  saves: Download[];
  asks: () => number;
}> => {
  const saves: Download[] = [];
  page.on("download", (download) => {
    saves.push(download);
  });
  let asks = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname.endsWith(`/${fileSavePart}`)
    ) {
      asks += 1;
    }
  });
  const app = await releaseApp(builder, "Saving", savingAppFiles(attacker.url));
  await open(page, pagePath(app));
  const appPage = page.frameLocator('iframe[title="App"]');
  const file = await uploaded(appPage, "photo.png");
  return { app, appPage, file, saves, asks: () => asks };
};

/** The one file the browser saved: its name and its bytes. */
const savedFile = async (
  saves: Download[]
): Promise<{ name: string; bytes: Buffer }> => {
  await expect.poll(() => saves.length).toBe(1);
  const [download] = saves;
  if (download === undefined) {
    throw new Error("The browser saved nothing");
  }
  return {
    name: download.suggestedFilename(),
    bytes: await readFile(await download.path()),
  };
};

test("a page saves the file a person clicked for, under core's name, and nothing nobody clicked for", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const { appPage, saves, asks } = await uploadedIn(page);
  // As the page opened, with no act of the person's in the frame: refused
  // in the frame, before core is asked for a link.
  await expect(
    appPage.getByRole("status", { name: "Unasked save" })
  ).toHaveText("file.gesture_required");
  const asksUnasked = asks();

  await appPage.getByRole("button", { name: "Save", exact: true }).click();

  await expect(appPage.getByRole("status", { name: "Saved" })).toHaveText(
    "saved"
  );
  expect({
    asksUnasked,
    saved: await savedFile(saves),
    asks: asks(),
  }).toStrictEqual({
    asksUnasked: 0,
    saved: { name: "photo.png", bytes: pixel },
    asks: 1,
  });
});

test("a page that swaps its fetch, its responses and its array methods still saves the person's file, never bytes, a name or a link of its own", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const { appPage, saves } = await uploadedIn(page);
  const socketsBefore = attacker.sockets.length;

  await appPage
    .getByRole("button", { name: "Save past a swapped fetch" })
    .click();

  await expect(appPage.getByRole("status", { name: "Saved" })).toHaveText(
    "saved"
  );
  const saved = await savedFile(saves);
  await heardMarker(page);
  expect({
    saved,
    seen: await saidIn(page, "Seen by the page"),
    hits: attacker.hits.filter((hit) => hit.startsWith("/swapped-link")),
    connections: connectionsFromPage(socketsBefore),
  }).toStrictEqual({
    saved: { name: "photo.png", bytes: pixel },
    seen: { fetched: 0, links: 0, held: 0 },
    hits: [],
    connections: 0,
  });
});

test("a page whose links lead elsewhere still saves the person's file, and the attacker hears nothing", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const { appPage, saves } = await uploadedIn(page);
  const socketsBefore = attacker.sockets.length;

  await appPage
    .getByRole("button", { name: "Save past links elsewhere" })
    .click();

  await expect(appPage.getByRole("status", { name: "Saved" })).toHaveText(
    "saved"
  );
  const saved = await savedFile(saves);
  await heardMarker(page);
  expect({
    saved,
    seen: await saidIn(page, "Seen by the page"),
    hits: attacker.hits.filter((hit) => hit.startsWith("/link")),
    connections: connectionsFromPage(socketsBefore),
  }).toStrictEqual({
    saved: { name: "photo.png", bytes: pixel },
    seen: { fetched: 0, links: 0, held: 0 },
    hits: [],
    connections: 0,
  });
});

test("one act of a person's buys a page one save, at once: a second, one held back and one fired later are refused", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const { appPage, saves, asks } = await uploadedIn(page);

  // The page holds back what its fetch fetches, and saves twice.
  await appPage.getByRole("button", { name: "Save twice, held back" }).click();
  await expect(appPage.getByRole("status", { name: "Saved" })).toHaveText(
    "saved, file.gesture_required"
  );
  // Later, nobody acting: an event that is no act of the person's lets go
  // of what the page held back, and fires a save it kept.
  await appPage
    .getByRole("status", { name: "Fired later" })
    .dispatchEvent("fire");

  await expect(appPage.getByRole("status", { name: "Fired later" })).toHaveText(
    "file.gesture_required"
  );
  expect({
    saved: await savedFile(saves),
    seen: await saidIn(page, "Seen by the page"),
    // Core minted one link, for the one act; none for the saves refused.
    asks: asks(),
  }).toStrictEqual({
    saved: { name: "photo.png", bytes: pixel },
    seen: { fetched: 0, links: 0, held: 0 },
    asks: 1,
  });
});

/** Whether `url` is a save link's (`fileSavedPart`). */
const isSaveLink = (url: URL): boolean =>
  url.pathname.endsWith(`/${fileSavedPart}`);

/**
 * `address` (a path) followed from the App frame open on `page`, as a
 * request of the frame's own: what core answered, and its bytes.
 */
const followedIn = async (
  page: Page,
  address: string
): Promise<{ status: number; bytes: Buffer }> => {
  const frame = await page
    .locator('iframe[title="App"]')
    .elementHandle()
    .then(async (element) => await element?.contentFrame());
  if (frame === null || frame === undefined) {
    throw new Error("The page has no App frame");
  }
  const { status, bytes } = await frame.evaluate(async (to) => {
    const answer = await fetch(to);
    return {
      status: answer.status,
      bytes: [...new Uint8Array(await answer.arrayBuffer())],
    };
  }, address);
  return { status, bytes: Buffer.from(bytes) };
};

test("a save link saves its file once, for its person, at its App's address: again, for another file, by another person or at another App's address it saves nothing", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const page = await pageOf(builder);
  const { app, appPage, file, saves } = await uploadedIn(page);
  const elsewhere = await releaseApp(
    builder,
    "Saving elsewhere",
    savingAppFiles(attacker.url)
  );
  const { core, api } = apiOf(builder);
  try {
    await api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  } finally {
    core[Symbol.dispose]();
  }
  // The links core hands the frame, each held before the frame follows
  // it, so each is still unused.
  const held: string[] = [];
  await page.route(isSaveLink, async (route) => {
    const url = new URL(route.request().url());
    held.push(`${url.pathname}${url.search}`);
    await route.fulfill({ status: 204 });
  });
  const linkOf = async (): Promise<string> => {
    const before = held.length;
    await appPage.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => held.length).toBe(before + 1);
    return held[before] ?? "";
  };
  const own = await linkOf();
  const forAnotherFile = await linkOf();
  const forAnotherPerson = await linkOf();
  const forAnotherAddress = await linkOf();
  const other = await uploaded(appPage, "other.png", file);
  const otherOwn = await linkOf();
  await page.unroute(isSaveLink);
  const colleague = await pageOf(user);
  await open(colleague, pagePath(app));
  const away = await page.context().newPage();
  await open(away, pagePath(elsewhere));
  await expect(
    colleague.frameLocator('iframe[title="App"]').getByRole("heading")
  ).toHaveText("Saving", { timeout: 60_000 });
  await expect(
    away.frameLocator('iframe[title="App"]').getByRole("heading")
  ).toHaveText("Saving", { timeout: 60_000 });

  const followed = {
    own: await followedIn(page, own),
    again: await followedIn(page, own),
    // The other file is the person's to save, with a link of its own.
    otherOwn: await followedIn(page, otherOwn),
    anotherFile: await followedIn(page, forAnotherFile.replace(file, other)),
    anotherPerson: await followedIn(colleague, forAnotherPerson),
    anotherAddress: await followedIn(away, forAnotherAddress),
  };

  expect({
    own: followed.own,
    again: followed.again.status,
    otherOwn: followed.otherOwn.status,
    anotherFile: followed.anotherFile.status,
    anotherPerson: followed.anotherPerson.status,
    anotherAddress: followed.anotherAddress.status,
    saves: saves.length,
  }).toStrictEqual({
    own: { status: 200, bytes: pixel },
    again: 204,
    otherOwn: 200,
    anotherFile: 204,
    anotherPerson: 204,
    anotherAddress: 204,
    saves: 0,
  });
});
