import {
  compilerVersion,
  kitModuleName,
  pageRuntime,
} from "@grasp-os/compiler";
import { appFilesPath } from "@grasp-os/shared/app-file-limits";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageKitPath } from "@grasp-os/shared/pages";
import type {
  AppErrorEntry,
  AppErrorLog,
  AppVersionPush,
} from "@grasp-os/shared/pages";
import type { Role } from "@grasp-os/shared/roles";
import { valueDepth } from "@grasp-os/shared/value-depth";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { frameKey } from "../src/apps/pages/frame/staged.ts";
import {
  deleteExpired,
  stageFrame,
  sweepPageFrames,
} from "../src/apps/pages/frame/staging.ts";
import { PagesRpc } from "../src/apps/pages/rpc.ts";
import { versionPages } from "../src/apps/versions/builds.ts";
import { appObject } from "../src/platform/durable-objects.ts";
import { release } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import {
  allowsScript,
  appModulesOf,
  enteredFrame,
  frameApi,
  frameDocument,
  fromFrame,
  kitAddressesOf,
  kitModulesOf,
  loadFrame,
  modulePartsOf,
  openedStaged,
  policyOf,
  reported,
  sessionOf,
} from "./page-frames.ts";
import type { AppFrame, Framed, LoadedFrame } from "./page-frames.ts";
import type { RawSettled } from "./sign-in.ts";
import {
  firstVersion,
  followedVersion,
  openRawRpc,
  outcome,
  signedInApi,
} from "./sign-in.ts";

// What the frontend's page host reaches for an App's pages, taken from
// the side of the page: App code nobody reviewed line by line, which the
// page passes on as it is. It tries to call more than its server, as
// someone it isn't, to forge the platform's errors, and to get a way into
// the App or the platform out of a callback. The sample App runs for real.
//
// And it asks and reports without end: a page someone changed passes on
// whatever it likes, on as many connections as it likes, so only what
// core keeps and counts bounds it. Each person's requests and reports of
// an App are counted in the App's own host, the size of a call in bytes.

const idp = mockIdp();

const pageCode = `import { createFileRoute } from "@tanstack/react-router";
import { useRetryFailed } from "@grasp-os/sdk/app/react";
import { Button } from "@grasp-os/app-kit/components/button";

function Notes() {
  const retry = useRetryFailed();
  return (
    <main className="flex flex-col gap-2 p-4">
      <p>Notes</p>
      <Button onClick={retry}>Add a note</Button>
    </main>
  );
}
export const Route = createFileRoute("/")({ component: Notes });
`;

const sampleFiles = {
  "src/routes/index.tsx": pageCode,
};

/** A signed-in person's API, on a connection of their own. */
const personApi = async (role: Role) => await signedInApi(idp, role);

type Person = Awaited<ReturnType<typeof personApi>>;

/** A new App running the sample, released by `builder`. */
const sampleApp = async (builder: Person): Promise<string> => {
  const { id } = await builder.api.apps.create({ name: "Notes" });
  await release(builder, id, sampleFiles);
  return id;
};

/**
 * `value` as whatever a call takes: what a caller that isn't type-checked
 * (a page made to pass on anything) can send, which core must refuse.
 */
const unchecked = (value: unknown): never =>
  // SAFETY: invalid on purpose; Cap'n Web checks no types, so core must.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** A page's callback that ignores what it gets. */
const noop = (): void => {
  // Nothing to update.
};

/**
 * Runs `run` with the clock stopped, moved on only by `advance`: what a
 * person may ask or report in a minute is then exact, not a matter of how
 * long the test took.
 */
const atStoppedClock = async <T>(
  run: (advance: (ms: number) => void) => Promise<T>
): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  try {
    return await run((ms) => {
      vi.setSystemTime(Date.now() + ms);
    });
  } finally {
    vi.useRealTimers();
  }
};

/** Follows a query of the App over `frame`'s socket, and lets go of it again. */
const followAndRelease = async (
  frame: Awaited<ReturnType<typeof frameApi>>
): Promise<void> => {
  const subscription = await frame.watchQuery("{}", noop);
  await subscription.release();
};

/** `person`'s page of `app` opened, and its frame entered at the App's address. */
const openFrame = async (person: Person, app: string): Promise<AppFrame> =>
  await enteredFrame(await person.api.pages.open(app));

/** An entry as an App's log stores it, reported `count` times. */
const keptEntry = (message: string, count: number): AppErrorEntry => ({
  at: "2026-12-01T00:00:00.000Z",
  version: 1,
  path: "/",
  kind: "error",
  message,
  count,
});

/**
 * The `number`th of records an App's log may hold that are no entry of
 * it: a page's report as stored before reports were counted, a line of
 * an App's server code, and entries short of a part or with one more.
 */
const notAnEntry = (number: number): unknown => {
  const shapes = [
    {
      at: "2026-09-01T00:00:00.000Z",
      source: "page",
      version: 1,
      path: "/",
      kind: "error",
      message: `Problem ${number}`,
    },
    { ...keptEntry(`Problem ${number}`, 1), source: "page" },
    {
      at: "2026-10-20T00:00:00.000Z",
      source: "server",
      version: 1,
      level: "log",
      message: `A server line with secret-${number}`,
      method: "notes.list",
    },
    { ...keptEntry(`Problem ${number}`, 1), path: undefined },
    { ...keptEntry(`Problem ${number}`, 1), count: 0 },
    "Problem",
  ];
  return shapes[number % shapes.length];
};

/** What a log says of each entry, newest first: its message and count. */
const countsOf = ({ entries }: AppErrorLog) =>
  entries.map(({ message, count }) => ({ message, count }));

/**
 * Runs `run` on what the App's host has stored: what a test can't reach
 * through `/rpc`, which is what was written, and when.
 */
const inAppStorage = async <T>(
  app: string,
  run: (storage: DurableObjectStorage) => Promise<T>
): Promise<T> =>
  await runInDurableObject(
    appObject(env, appIdSchema.parse(app)),
    async (_host, state) => await run(state.storage)
  );

/** How many of `outcomes` ended as `code`. */
const ended = (outcomes: string[], code: string): number =>
  outcomes.filter((result) => result === code).length;

/** `nestedArrays(depth)` as Cap'n Web writes it: each array as `[[...]]`. */
const wireArrays = (depth: number): unknown => {
  let value: unknown = "bottom";
  for (let level = 1; level < depth; level += 1) {
    value = [[value]];
  }
  return value;
};

/** Whether `value` is an object with a `code`, as an error's own properties travel. */
const isCoded = (value: unknown): value is { code: unknown } =>
  typeof value === "object" && value !== null && "code" in value;

/**
 * How a raw call settled: what it answered, or the code of its error
 * (Cap'n Web writes one as `["error", name, message, stack?, own]`).
 */
const rawOutcome = ([kind, , value]: RawSettled): unknown => {
  if (kind === "resolve") {
    return { answered: value };
  }
  const own = Array.isArray(value) ? value.find(isCoded) : undefined;
  return own?.code ?? value;
};

const minuteMs = 60_000;

const day = 24 * 60 * minuteMs;

/** The rule the closing page's class makes, `</script>` and all. */
const probeRule = /--probe:\s*'<\/script>'/u;

/** The status core answers `frame`'s request for `address`, its own. */
const statusFrom = async (
  frame: LoadedFrame | null,
  address: string
): Promise<number> => {
  const response = await fromFrame(address, frame?.cookie ?? "");
  await response.body?.cancel();
  return response.status;
};

/** The status core answers a frame's document with. */
const frameStatus = async (framed: Framed): Promise<number> => {
  const response = await frameDocument(framed);
  return response.status;
};

/** Runs the clock's sweep at `ahead` until it has read everything once. */
const sweptAt = async (ahead: number): Promise<void> => {
  const at = new Date(Date.now() + ahead);
  for (let run = 0; run < 2; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another, as the clock runs
    await sweepPageFrames(env, at);
  }
};

/**
 * The first `count` of lucide-react's icons the release's kit knows, by
 * the name a page imports each by (`InboxIcon`).
 */
const iconNames = async (count: number): Promise<string[]> => {
  const response = await env.ASSETS.fetch(
    `https://assets/_compiler/${compilerVersion}/kit.json`
  );
  const { icons } = z
    .object({ icons: z.record(z.string(), z.string()) })
    .parse(await response.json());
  return Object.keys(icons)
    .filter((name) => name.endsWith("Icon") && !name.startsWith("Lucide"))
    .toSorted()
    .slice(0, count);
};

/** A page that draws each of `icons`. */
const iconsPage = (icons: readonly string[]): string =>
  `import { createFileRoute } from "@tanstack/react-router";
import { ${icons.join(", ")} } from "lucide-react";

function Icons() {
  return <main>${icons.map((icon) => `<${icon} />`).join("")}</main>;
}
export const Route = createFileRoute("/")({ component: Icons });
`;

/** The App's own modules' addresses of `frame`. */
const appAddresses = (frame: LoadedFrame): string[] =>
  appModulesOf(frame).map((name) => frame.addresses[name] ?? "");

describe("pages", { timeout: 60_000 }, () => {
  it("opens a page at the App's current version, with only the kit modules it needs", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    const bundle = await builder.api.pages.open(app);
    const again = await builder.api.pages.open(app);
    const frame = await loadFrame(bundle);
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    const kit = kitModulesOf(frame);
    expect({
      // Core's own name for the code it hands a frame: the same for the
      // same code, whoever opens it and whenever.
      artifact:
        /^[0-9a-f]{64}$/u.test(bundle.artifact) &&
        again.artifact === bundle.artifact,
      app: bundle.app,
      version: bundle.version,
      frame: frame.page.artifact,
      runtime: frame.page.runtime,
      entry: appModulesOf(frame).includes(frame.entry),
      kit: {
        runtime: Object.hasOwn(kit, frame.page.runtime),
        hooks: Object.hasOwn(kit, kitModuleName("@grasp-os/sdk/app/react")),
        button: Object.hasOwn(
          kit,
          kitModuleName("@grasp-os/app-kit/components/button")
        ),
        unused: Object.hasOwn(
          kit,
          kitModuleName("@grasp-os/app-kit/components/dialog")
        ),
        empty: Object.values(frame.modules).some((code) => code === ""),
      },
      theme: frame.page.css.includes("--primary:"),
    }).toStrictEqual({
      artifact: true,
      app,
      version: 1,
      frame: bundle.artifact,
      runtime: kitModuleName(pageRuntime),
      entry: true,
      kit: {
        runtime: true,
        hooks: true,
        button: true,
        unused: false,
        empty: false,
      },
      theme: true,
    });
  });

  it("loads stylesheets and fonts only inline, from data: and from its build's own directory, where its packages' are served, never from another site; images, sounds and videos from blob: and any https address too, never plain http", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await loadFrame(await builder.api.pages.open(app));
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    const { origin } = new URL(frame.page.entry);
    const own = `${origin}/_app/${modulePartsOf(frame.page.entry).scope}/`;
    const loads = ["style-src", "font-src", "img-src", "media-src"].map(
      (directive) => frame.policy.get(directive)
    );
    expect(loads).toStrictEqual([
      ["data:", "'unsafe-inline'", own],
      ["data:", own],
      ["data:", "blob:", "https:", own],
      ["data:", "blob:", "https:", own],
    ]);
  });

  it("runs in its frame the modules of the build core opened and no other script", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const bundle = await builder.api.pages.open(app);
    const frame = await loadFrame(bundle);
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    const scripts = frame.policy.get("script-src") ?? [];
    const { origin } = new URL(frame.page.entry);
    const kitAddresses = [...new Set(Object.values(kitAddressesOf(frame)))];
    // A build core never staged, opened as if it had been.
    const missing = await frameDocument(
      await openedStaged(await sessionOf(builder.session), app, "0".repeat(64))
    );

    expect({
      // The document's own inline scripts by hash, the build's App
      // modules by the directory that holds them (its own, by its
      // artifact), the kit's files by theirs, and nothing else: no
      // inline script or handler the page writes, no data: or blob:
      // module, no eval. WebAssembly compiles, which runs no JavaScript.
      scripts: scripts.toSorted(),
      // Workers from blob: addresses, under the App's own origin, importing
      // from the same two directories; none from data:, whose opaque
      // origin WebKit gives every App's frame one Cache Storage for.
      workers: frame.policy.get("worker-src")?.toSorted(),
      kit: kitAddresses.every((address) =>
        /^\/_kit\/[0-9a-f]{64}\.js$/u.test(new URL(address).pathname)
      ),
      served: Object.values(frame.addresses).every((address) =>
        allowsScript(frame, address)
      ),
      // A build core never staged runs nothing, and no cache keeps the
      // miss, which the next open may repair.
      missing: {
        status: missing.status,
        // Runs nothing, in an origin of none.
        policy: Object.fromEntries(policyOf(missing)),
        cache: missing.headers.get("cache-control"),
      },
    }).toStrictEqual({
      scripts: [
        ...frame.inline,
        `${origin}${pageKitPath}/`,
        `${origin}/_app/${bundle.artifact}/`,
        "'wasm-unsafe-eval'",
      ].toSorted(),
      workers: [
        "blob:",
        `${origin}${pageKitPath}/`,
        `${origin}/_app/${bundle.artifact}/`,
      ].toSorted(),
      kit: true,
      served: true,
      missing: {
        status: 404,
        policy: {
          sandbox: [],
          "default-src": ["'none'"],
          "frame-ancestors": ["'none'"],
        },
        cache: "no-store",
      },
    });
  });

  it("names the kit by its directory, a policy of a few hundred bytes however many kit files a page loads", async () => {
    const builder = await personApi("builder");
    const small = await loadFrame(
      await builder.api.pages.open(await sampleApp(builder))
    );
    const icons = await iconNames(400);
    const { id: drawn } = await builder.api.apps.create({ name: "Icons" });
    await release(builder, drawn, { "src/routes/index.tsx": iconsPage(icons) });
    const bundle = await builder.api.pages.open(drawn);
    const large = await loadFrame(bundle);
    const document = await frameDocument(bundle);
    const header = document.headers.get("content-security-policy");
    if (small === null || large === null || header === null) {
      throw new Error("Opened pages have frames");
    }
    const files = [...new Set(Object.values(kitAddressesOf(large)))];
    const { origin } = new URL(large.page.entry);
    expect({
      // Every icon bundled into the build's own modules, none a kit file.
      icons: Object.keys(kitAddressesOf(large)).filter((name) =>
        name.includes("~icons~")
      ).length,
      served: files.every((address) => allowsScript(large, address)),
      // The same sources as a page of one button, and far under what
      // proxies (4 KB) and Node (16 KB) take of a header.
      scripts: large.policy.get("script-src")?.length,
      kit: large.policy
        .get("script-src")
        ?.filter((source) => source.startsWith(`${origin}${pageKitPath}`)),
      bounded: header.length < 1024,
    }).toStrictEqual({
      icons: 0,
      served: true,
      scripts: small.policy.get("script-src")?.length,
      kit: [`${origin}${pageKitPath}/`],
      bounded: true,
    });
  });

  it("lets a frame run no other build's module and nothing on its origin outside the kit: an older version's, another App's, a file's", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const older = await loadFrame(await builder.api.pages.open(app));
    await release(builder, app, {
      "src/routes/index.tsx": pageCode.replace("<p>Notes</p>", "<p>Later</p>"),
    });
    const current = await loadFrame(await builder.api.pages.open(app));
    const { id: plain } = await builder.api.apps.create({ name: "Plain" });
    await release(builder, plain, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

function Plain() {
  return <main>Plain</main>;
}
export const Route = createFileRoute("/")({ component: Plain });
`,
    });
    const another = await loadFrame(await builder.api.pages.open(plain));
    if (older === null || current === null || another === null) {
      throw new Error("Opened pages have frames");
    }
    const { origin } = new URL(current.page.entry);
    const own = new URL("./", current.page.entry).href;
    const { scope, hash } = modulePartsOf(older.page.entry);
    const allowed = (addresses: string[]): boolean[] =>
      addresses.map((address) => allowsScript(current, address));
    expect({
      own: allowed(Object.values(current.addresses)).every(Boolean),
      older: allowed(appAddresses(older)).some(Boolean),
      another: allowed(appAddresses(another)).some(Boolean),
      // Any file of the kit's at its own address: the platform's own
      // public code (apps/pages/frame/document.ts), what core serves under it.
      kit: allowed([
        ...Object.values(kitAddressesOf(another)).map(
          (address) => `${origin}${new URL(address).pathname}`
        ),
        `${origin}${pageKitPath}/${"0".repeat(64)}.js`,
      ]).every(Boolean),
      // Up out of its directory, or the kit's, as the URL parser resolves
      // it before a browser matches the policy.
      dotSegments: allowed(
        ["%2e%2e", "%2E%2E", ".%2e", "%2e."].flatMap((dots) => [
          `${own}${dots}/${scope}/${hash}.js`,
          `${origin}${pageKitPath}/${dots}/_app/${scope}/${hash}.js`,
        ])
      ).some(Boolean),
      // Beside the kit's directory: the kit's code where the release
      // keeps it, a path that only starts as the kit's, the kit's path
      // without its slash.
      besideKit: allowed([
        `${origin}/_compiler/${"0".repeat(16)}/kit/${"0".repeat(64)}.js`,
        `${origin}${pageKitPath}x/${"0".repeat(64)}.js`,
        `${origin}${pageKitPath}`,
      ]).some(Boolean),
      file: allowed([
        `${origin}${appFilesPath}/files/files/${"e".repeat(32)}/content`,
      ]).some(Boolean),
    }).toStrictEqual({
      own: true,
      older: false,
      another: false,
      kit: true,
      dotSegments: false,
      besideKit: false,
      file: false,
    });
  });

  it("answers nothing under a frame's directories but its own modules, however the path is escaped, and redirects nowhere", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const older = await loadFrame(await builder.api.pages.open(app));
    await release(builder, app, {
      "src/routes/index.tsx": pageCode.replace("<p>Notes</p>", "<p>Later</p>"),
    });
    const current = await loadFrame(await builder.api.pages.open(app));
    if (older === null || current === null) {
      throw new Error("Opened pages have frames");
    }
    const other = modulePartsOf(older.page.entry);
    const otherCode = older.modules[older.entry] ?? "";
    const { origin } = new URL(current.page.entry);
    const directories = [
      ...new Set(
        Object.values(current.addresses).map(
          (address) => new URL("./", address).pathname
        )
      ),
    ];
    // Each passes as under the directory, matched as the browser writes
    // the path; decoded, most are the older build's module, asked by the
    // frame itself, with its cookie.
    const escapes = [
      `..%2F${other.scope}/${other.hash}.js`,
      `..%2f${other.scope}/${other.hash}.js`,
      `..%5C${other.scope}%5C${other.hash}.js`,
      `%2E%2E%2F${other.scope}%2F${other.hash}.js`,
      `x/..%2F..%2F${other.scope}/${other.hash}.js`,
      `%2F${other.hash}.js`,
      `${other.hash}.js/`,
      `${other.hash}%2Ejs`,
      "",
    ];
    const answers = await Promise.all(
      directories.flatMap((directory) =>
        escapes.map(async (escape) => {
          const response = await fromFrame(
            `${origin}${directory}${escape}`,
            current.cookie
          );
          return {
            refused: [403, 404].includes(response.status),
            location: response.headers.get("location"),
            other: (await response.text()) === otherCode,
          };
        })
      )
    );
    expect(directories).toHaveLength(2);
    expect(answers).toStrictEqual(
      answers.map(() => ({ refused: true, location: null, other: false }))
    );
  });

  it("serves a build's frame so markup its page writes is parsed only through the frame's own policy, and no name looked up ahead of time", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const served = await frameDocument(await builder.api.pages.open(app));
    const policy = policyOf(served);

    expect({
      status: served.status,
      trustedTypes: policy.get("require-trusted-types-for"),
      policies: policy.get("trusted-types"),
      prefetch: served.headers.get("x-dns-prefetch-control"),
    }).toStrictEqual({
      status: 200,
      trustedTypes: ["'script'"],
      policies: ["default"],
      prefetch: "off",
    });
  });

  it("keeps what a frame is handed inside its own script elements, whatever the CSS holds", async () => {
    const builder = await personApi("builder");
    const { id: app } = await builder.api.apps.create({ name: "Closing" });
    await release(builder, app, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

function Notes() {
  // A class is read wherever the source holds it, so the CSS has the
  // rule, though the class checks refuse it in a className.
  return <p className="p-2 text-sm" title=" [--probe:'</script>'] ">Notes</p>;
}
export const Route = createFileRoute("/")({ component: Notes });
`,
    });
    const response = await frameDocument(await builder.api.pages.open(app));
    const html = await response.text();
    const frame = await loadFrame(await builder.api.pages.open(app));

    expect({
      // Only the document's own three script elements end.
      ends: html.split("</script>").length - 1,
      css: probeRule.test(frame?.page.css ?? ""),
    }).toStrictEqual({ ends: 3, css: true });
  });

  it("says the page's language in a frame's document, only one the page speaks, and English otherwise", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const langOf = async (lang?: string): Promise<string | undefined> => {
      const response = await frameDocument(
        await builder.api.pages.open(app),
        lang === undefined ? {} : { extra: { lang } }
      );
      return /<html lang="(?<lang>[^"]*)">/u.exec(await response.text())?.groups
        ?.lang;
    };
    expect({
      german: await langOf("de"),
      french: await langOf("fr"),
      unknown: await langOf("ja"),
      injected: await langOf('de"><script>'),
      none: await langOf(),
    }).toStrictEqual({
      german: "de",
      french: "fr",
      unknown: "en",
      injected: "en",
      none: "en",
    });
  });

  it("deletes staged builds the clock finds past their days, and stages a build in use again before then", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const by = await sessionOf(builder.session);
    // Staged as a version opened read-only is, at each open: in a scope of
    // its own build, held by no preview, so the sweep takes it once past
    // its days.
    const { code } = await versionPages(
      env,
      sampleFiles,
      1,
      "app-test",
      "preview"
    );
    const staged = "5".repeat(64);
    const opened = async (): Promise<Framed> => {
      await stageFrame(env, staged, code, { app });
      return await openedStaged(by, app, staged);
    };
    const frame = await loadFrame(await opened());
    if (frame === null) {
      throw new Error("An opened page has a frame");
    }
    const [module] = appAddresses(frame);
    if (module === undefined) {
      throw new Error("The page loads modules");
    }
    /** The build as staged now, opened without staging it. */
    const asStaged = async (): Promise<number> =>
      await frameStatus(await openedStaged(by, app, staged));

    await sweptAt(day);
    const young = {
      frame: await asStaged(),
      module: await statusFrom(frame, module),
    };
    await sweptAt(31 * day);
    const old = {
      frame: await asStaged(),
      module: await statusFrom(frame, module),
    };
    // Opened again, it is staged again and loads.
    const reopened = await loadFrame(await opened());

    // The sweep's race: it lists, an open stages the build again, then
    // the sweep deletes what it listed as old, fresh modules included (R2
    // deletes take no condition). The clock the sweep goes by is moved on,
    // so what was staged again still looks old to it.
    const listedBefore = await env.FILES.list({ prefix: "page-modules/" });
    await stageFrame(env, staged, code, {
      app,
      now: new Date(Date.now() + 16 * day),
    });
    await deleteExpired(
      env,
      listedBefore.objects,
      new Date(Date.now() + 31 * day)
    );
    // The frame finds its module gone: the build's manifest goes with it,
    // so the next open stages it all again.
    const raced = await loadFrame(await openedStaged(by, app, staged));
    const racedModule = (raced === null ? [] : appAddresses(raced))[0] ?? "";
    const racedStatus = await statusFrom(raced, racedModule);
    const healed = await loadFrame(await opened());
    const healedModule =
      (healed === null ? undefined : appAddresses(healed)[0]) ?? "";

    expect({
      young,
      old,
      reopened: reopened !== null,
      raced: racedStatus,
      healed: healed !== null,
      healedModule: await statusFrom(healed, healedModule),
    }).toStrictEqual({
      young: { frame: 200, module: 200 },
      old: { frame: 404, module: 404 },
      reopened: true,
      raced: 404,
      healed: true,
      healedModule: 200,
    });
  });

  it("deletes a manifest of an older format past its days though a preview's scope holds it, and keeps the current format's it holds", async () => {
    const current = frameKey("9".repeat(64));
    // The same build's manifest under the format before.
    const older = current.replace(
      /\.v(?<format>\d+)\.json$/u,
      (_, format: string) => `.v${Number(format) - 1}.json`
    );
    const held = { customMetadata: { held: "preview" } };
    await env.FILES.put(current, "{}", held);
    await env.FILES.put(older, "{}", held);
    const { objects } = await env.FILES.list({
      prefix: "page-frames/",
      include: ["customMetadata"],
    });
    await deleteExpired(
      env,
      objects.filter(({ key }) => key === current || key === older),
      new Date(Date.now() + 31 * day)
    );

    expect({
      current: (await env.FILES.head(current)) !== null,
      older: (await env.FILES.head(older)) !== null,
    }).toStrictEqual({ current: true, older: false });
  });

  it("opens only an App's pages, of a current version that builds", async () => {
    const builder = await personApi("builder");
    const { id: empty } = await builder.api.apps.create({ name: "Empty" });
    const { id: broken } = await builder.api.apps.create({ name: "Broken" });
    const refused = await Promise.all([
      outcome(builder.api.pages.open(empty)),
      // A version whose page doesn't build never becomes current to open.
      outcome(
        release(builder, broken, {
          "src/routes/index.tsx":
            'import { createFileRoute } from "@tanstack/react-router";\nimport leftPad from "left-pad";\n\nexport const Route = createFileRoute("/")({ component: () => leftPad });\n',
        })
      ),
      outcome(builder.api.pages.open("no-such-app")),
    ]);
    expect(refused).toStrictEqual([
      "app.not_running",
      "page.build_failed",
      "app.not_found",
    ]);
  });

  it("tells a page each version of the App made current, until its person lost the App", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const user = await personApi("user");
    await builder.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const followed = await followedVersion(
      async (onVersion) => await user.api.pages.watchVersion(app, onVersion)
    );
    /** The next push that isn't the same version again (a look's). */
    const nextVersion = async (seen: number): Promise<AppVersionPush> => {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one push after another
        const push = await followed.next();
        if (push.type !== "current" || push.version !== seen) {
          return push;
        }
      }
    };
    const first = await followed.next();
    await release(builder, app, {
      "src/routes/index.tsx": `${pageCode}// v2\n`,
    });
    const second = await nextVersion(1);
    await builder.api.apps.members.remove(app, {
      type: "person",
      id: user.userId,
    });
    const last = await nextVersion(2);
    expect({
      first,
      // Whichever event brought it: making a version current may take
      // back what an earlier approval granted too, which looks again.
      second: second.type === "current" ? second.version : second,
      last: last.type === "refused" ? last.error.code : last,
    }).toStrictEqual({
      first: { type: "current", version: 1, recheck: false },
      second: 2,
      last: "app.not_found",
    });
  });

  it("reads the version again, as its person, when the App's host says another was made current", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const followed = await followedVersion(
      async (onVersion) => await builder.api.pages.watchVersion(app, onVersion)
    );
    // Its first push, then the look once the connection follows the App.
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one push after another
      const push = await followed.next();
      if (push.type === "current" && push.recheck) {
        break;
      }
    }
    await appObject(env, appIdSchema.parse(app)).versionChanged();
    await expect(followed.next()).resolves.toStrictEqual({
      type: "current",
      version: 1,
      recheck: false,
    });
  });

  it("follows at most 20 Apps' versions on one connection", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    // Another App, as one App's twenty follows spend its burst of requests.
    const other = await sampleApp(builder);
    const held = await Promise.all(
      Array.from(
        { length: 20 },
        async () =>
          await followedVersion(
            async (onVersion) =>
              await builder.api.pages.watchVersion(app, onVersion)
          )
      )
    );
    const over = await outcome(
      firstVersion(
        async (onVersion) =>
          await builder.api.pages.watchVersion(other, onVersion)
      )
    );
    await held[0]?.release();
    const freed = await firstVersion(
      async (onVersion) =>
        await builder.api.pages.watchVersion(other, onVersion)
    );
    expect({ over, freed }).toStrictEqual({
      over: "page.too_many_subscriptions",
      freed: { type: "current", version: 1, recheck: false },
    });
  });

  it("keeps the newest problems a page reports in the App's error log, held to size", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    await reported(frame, {
      kind: "error",
      message: "Invoice 7 has no total",
      stack: "at Notes (app~src~routes~notes.js:3:9)",
    });
    await reported(frame, { kind: "console", message: "x".repeat(10_000) });
    const refused = await Promise.all([
      reported(frame, { kind: "alert", message: "not a kind" }),
      reported(frame, { kind: "error", message: "x", userId: "someone-else" }),
      // Code core didn't serve: no build, so no version to report at.
      reported(
        { ...frame, build: undefined },
        { kind: "error", message: "no version of the App's" }
      ),
    ]);

    const { entries, suppressed } = await builder.api.pages.errors(app);
    const [newest, oldest, ...rest] = entries;
    expect({
      suppressed,
      newest,
      oldest,
      rest,
      refused,
      dated: !Number.isNaN(Date.parse(oldest?.at ?? "")),
    }).toMatchObject({
      suppressed: 0,
      dated: true,
      newest: {
        kind: "console",
        version: 1,
        path: "/",
        message: "x".repeat(2000),
        count: 1,
      },
      oldest: {
        kind: "error",
        message: "Invoice 7 has no total",
        stack: "at Notes (app~src~routes~notes.js:3:9)",
      },
      rest: [],
      refused: ["page.invalid", "page.invalid", "page.invalid"],
    });
  });

  it("keeps only the newest hundred different problems", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    const log = await atStoppedClock(async (advance) => {
      for (let count = 1; count <= 101; count += 1) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await reported(frame, { kind: "error", message: `Problem ${count}` });
        // Twenty a minute is all one person's pages may report.
        if (count % 20 === 0) {
          advance(minuteMs);
        }
      }
      return await builder.api.pages.errors(app);
    });
    expect({
      entries: log.entries.length,
      newest: log.entries[0]?.message,
      oldest: log.entries.at(-1)?.message,
      suppressed: log.suppressed,
    }).toStrictEqual({
      entries: 100,
      newest: "Problem 101",
      oldest: "Problem 2",
      suppressed: 0,
    });
  });

  it("keeps the reports an App already has, and numbers the next after them", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    await inAppStorage(app, async (storage) => {
      await storage.put({
        "error-log-count": 7,
        "error-log:000000000006": keptEntry("An older problem", 2),
        "error-log:000000000007": keptEntry("An old problem", 1),
      });
    });

    const frame = await openFrame(builder, app);
    await reported(frame, { kind: "error", message: "A new problem" });
    await reported(frame, { kind: "error", message: "An older problem" });

    expect({
      entries: countsOf(await builder.api.pages.errors(app)),
      stored: await inAppStorage(app, async (storage) => {
        const kept = await storage.list({ prefix: "error-log:" });
        return [...kept.keys()];
      }),
    }).toStrictEqual({
      entries: [
        // Seen again: once more of the entry it had, now the newest.
        { message: "An older problem", count: 3 },
        { message: "A new problem", count: 1 },
        { message: "An old problem", count: 1 },
      ],
      stored: [
        "error-log:000000000007",
        "error-log:000000000008",
        "error-log:000000000009",
      ],
    });
  });

  it("reads only whole entries of the log, and drops anything else it holds as it is next written", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    // A full log of which one record is an entry: the others are of no
    // shape the log writes.
    await inAppStorage(app, async (storage) => {
      await storage.put({
        "error-log-count": 100,
        "error-log:000000000001": keptEntry("A page's problem", 4),
        ...Object.fromEntries(
          Array.from({ length: 99 }, (_, index) => [
            `error-log:${String(index + 2).padStart(12, "0")}`,
            notAnEntry(index + 2),
          ])
        ),
      });
    });
    const before = await builder.api.pages.errors(app);

    const frame = await openFrame(builder, app);
    // What a report of no count said: a new entry, counted from one.
    await reported(frame, { kind: "error", message: "Problem 96" });
    const after = await builder.api.pages.errors(app);

    expect({
      before: countsOf(before),
      after: countsOf(after),
      leaked: JSON.stringify([before, after]).includes("secret-"),
      stored: await inAppStorage(app, async (storage) => {
        const kept = await storage.list({ prefix: "error-log:" });
        return [...kept.keys()];
      }),
    }).toStrictEqual({
      before: [{ message: "A page's problem", count: 4 }],
      after: [
        { message: "Problem 96", count: 1 },
        { message: "A page's problem", count: 4 },
      ],
      leaked: false,
      stored: ["error-log:000000000001", "error-log:000000000101"],
    });
  });

  it("writes the count of dropped reports once a minute at most, however often the log is read, and reads all of them", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    const report = async (): Promise<string> =>
      await reported(frame, { kind: "error", message: "Rendered too often" });
    const stored = async (): Promise<number | undefined> =>
      await inAppStorage(
        app,
        async (storage) => await storage.get<number>("error-log-suppressed")
      );

    const result = await atStoppedClock(async (advance) => {
      for (let kept = 0; kept < 20; kept += 1) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await report();
      }
      // The first one dropped is written at once; the rest of the minute
      // are only counted, read or not.
      const read: number[] = [];
      const written: (number | undefined)[] = [];
      for (let dropped = 0; dropped < 6; dropped += 1) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await report();
        // oxlint-disable-next-line no-await-in-loop -- in order
        const log = await builder.api.pages.errors(app);
        read.push(log.suppressed);
        // oxlint-disable-next-line no-await-in-loop -- in order
        written.push(await stored());
      }
      // A minute on, the person may report twenty more, and the next
      // one dropped writes what was counted meanwhile.
      advance(minuteMs);
      for (let later = 0; later < 21; later += 1) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await report();
      }
      const log = await builder.api.pages.errors(app);
      return {
        read,
        written,
        readLater: log.suppressed,
        writtenLater: await stored(),
      };
    });

    expect(result).toStrictEqual({
      read: [1, 2, 3, 4, 5, 6],
      written: [1, 1, 1, 1, 1, 1],
      readLater: 7,
      writtenLater: 7,
    });
  });

  it("keeps the same problem once, counted, as the newest", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    const loop = { kind: "error", message: "Rendered too often" } as const;
    for (const problem of [
      loop,
      loop,
      { kind: "error", message: "Invoice 7 has no total" } as const,
      loop,
      // The same words from elsewhere are another problem.
      { ...loop, stack: "at Notes (app~src~routes~notes.js:3:9)" },
      { ...loop, kind: "console" } as const,
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await reported(frame, problem);
    }

    const { entries } = await builder.api.pages.errors(app);
    expect(
      entries.map((entry) => ({
        kind: entry.kind,
        message: entry.message,
        stack: entry.stack,
        count: entry.count,
      }))
    ).toStrictEqual([
      { kind: "console", message: loop.message, stack: undefined, count: 1 },
      {
        kind: "error",
        message: loop.message,
        stack: "at Notes (app~src~routes~notes.js:3:9)",
        count: 1,
      },
      { kind: "error", message: loop.message, stack: undefined, count: 3 },
      {
        kind: "error",
        message: "Invoice 7 has no total",
        stack: undefined,
        count: 1,
      },
    ]);
  });

  it("keeps a platform refusal once by its code, its message and stack header in the platform's English, whatever language its viewers saw it in", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);
    for (const problem of [
      {
        kind: "rejection",
        message: "Je hebt geen toegang tot deze gegevens.",
        stack:
          "GraspError: Je hebt geen toegang tot deze gegevens.\n    at Notes (app~src~routes~notes.js:3:9)",
        code: "data.access_denied",
      },
      {
        kind: "rejection",
        message: "Sie haben keinen Zugriff auf diese Daten.",
        stack:
          "GraspError: Sie haben keinen Zugriff auf diese Daten.\n    at Notes (app~src~routes~notes.js:3:9)",
        code: "data.access_denied",
      },
      // An App's own code is kept as it is, its words with it.
      { kind: "rejection", message: "No total.", code: "invoice.no_total" },
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await reported(frame, problem);
    }

    const { entries } = await builder.api.pages.errors(app);
    expect(
      entries.map((entry) => ({
        code: entry.code,
        message: entry.message,
        stack: entry.stack,
        count: entry.count,
      }))
    ).toStrictEqual([
      {
        code: "invoice.no_total",
        message: "No total.",
        stack: undefined,
        count: 1,
      },
      {
        code: "data.access_denied",
        message: "You don't have access to this data.",
        stack:
          "GraspError: You don't have access to this data.\n    at Notes (app~src~routes~notes.js:3:9)",
        count: 2,
      },
    ]);
  });

  it("keeps twenty of one person's flood of reports a minute, from any number of frames, and counts the rest in one number", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    // The same person again, in a frame of their own: a second tab, or a
    // page changed to open more.
    const first = await openFrame(builder, app);
    const second = await openFrame(builder, app);

    const result = await atStoppedClock(async (advance) => {
      const flood = await Promise.all(
        Array.from(
          { length: 300 },
          async (_value, index) =>
            await reported(index % 2 === 0 ? first : second, {
              kind: "error",
              message: `Problem ${index}`,
            })
        )
      );
      const afterFlood = await builder.api.pages.errors(app);
      advance(minuteMs);
      const nextMinute = await Promise.all(
        Array.from(
          { length: 30 },
          async (_value, index) =>
            await reported(first, {
              kind: "error",
              message: `Later problem ${index}`,
            })
        )
      );
      return {
        flood,
        afterFlood,
        nextMinute,
        afterNextMinute: await builder.api.pages.errors(app),
      };
    });

    expect({
      kept: ended(result.flood, "ok"),
      refused: ended(result.flood, "page.rate_limited"),
      entries: result.afterFlood.entries.length,
      suppressed: result.afterFlood.suppressed,
      keptNextMinute: ended(result.nextMinute, "ok"),
      entriesNextMinute: result.afterNextMinute.entries.length,
      suppressedNextMinute: result.afterNextMinute.suppressed,
    }).toStrictEqual({
      kept: 20,
      refused: 280,
      entries: 20,
      suppressed: 280,
      keptNextMinute: 20,
      entriesNextMinute: 40,
      suppressedNextMinute: 290,
    });
  });

  it("counts a report that says nothing valid against what a page may report", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await openFrame(builder, app);

    const result = await atStoppedClock(async () => {
      const malformed = await Promise.all(
        Array.from(
          { length: 20 },
          async (_value, index) =>
            await reported(
              frame,
              { kind: "alert", message: "not a kind", index },
              index % 2 === 0 ? "/" : { version: "one" }
            )
        )
      );
      const valid = await reported(frame, {
        kind: "error",
        message: "Invoice 7 has no total",
      });
      return { malformed, valid, log: await builder.api.pages.errors(app) };
    });

    expect({
      invalid: ended(result.malformed, "page.invalid"),
      valid: result.valid,
      log: result.log,
    }).toStrictEqual({
      invalid: 20,
      valid: "page.rate_limited",
      log: { entries: [], suppressed: 1 },
    });
  });

  it("keeps two hundred reports a minute of an App's pages, whoever sends them", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const problem = { kind: "error", message: "Rendered too often" } as const;
    const people = [builder];
    for (let person = 0; person < 10; person += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one sign-in at a time
      const user = await personApi("user");
      // oxlint-disable-next-line no-await-in-loop -- one sign-in at a time
      await builder.api.apps.members.add(app, {
        type: "person",
        id: user.userId,
        role: "user",
      });
      people.push(user);
    }

    const frames = await Promise.all(
      people.map(async (person) => await openFrame(person, app))
    );
    const result = await atStoppedClock(async () => {
      // Each within what one person may report: twenty.
      const reports = await Promise.all(
        frames.flatMap((frame) =>
          Array.from({ length: 20 }, async () => await reported(frame, problem))
        )
      );
      return { reports, log: await builder.api.pages.errors(app) };
    });

    expect({
      kept: ended(result.reports, "ok"),
      refused: ended(result.reports, "page.rate_limited"),
      entries: result.log.entries.map(({ count }) => count),
      suppressed: result.log.suppressed,
    }).toStrictEqual({
      kept: 200,
      refused: 20,
      entries: [200],
      suppressed: 20,
    });
  });

  it("counts following a query as a request, however often a page lets go again", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);

    const followed = await atStoppedClock(async () => {
      // Opening the page counted one request already, and opening its
      // socket one more.
      const frame = await frameApi(await openFrame(builder, app));
      const results: string[] = [];
      for (let attempt = 0; attempt < 25; attempt += 1) {
        // Let go at once, so never near the twenty a page may hold.
        // oxlint-disable-next-line no-await-in-loop -- follow, let go, follow again
        results.push(await outcome(followAndRelease(frame)));
      }
      return results;
    });

    expect({
      followed: ended(followed, "ok"),
      refused: ended(followed, "page.rate_limited"),
    }).toStrictEqual({ followed: 18, refused: 7 });
  });

  it("refuses a value built from many messages deeper than values may be, before any of core's code runs, and passes one as deep", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    // The build the page names as it relays a decision of its frame's.
    const { artifact, version } = await builder.api.pages.open(app);
    const raw = await openRawRpc(builder.session);
    const session = raw.push(["pipeline", 0, ["authenticate"], []]);
    // A value `base` levels deep, then `levels` more pushes, each an array
    // around the push before: no message is deeper than `base`.
    const built = (base: number, levels: number): number => {
      let pushed = raw.push(wireArrays(base));
      for (let level = 0; level < levels; level += 1) {
        pushed = raw.push([[["pipeline", pushed]]]);
      }
      return pushed;
    };
    const echoed = async (pushed: number): Promise<unknown> =>
      rawOutcome(
        await raw.pull(
          raw.push([
            "pipeline",
            session,
            ["pages", "reviewDecision"],
            [
              app,
              { artifact, version },
              "run-1",
              "review",
              ["pipeline", pushed],
            ],
          ])
        )
      );

    // A decision's answer, passed straight: one level deeper than values nest
    // gets in (page-limits.ts, `rpcArgumentDepth`), to core's own code;
    // one level more doesn't.
    const deepest = await echoed(built(valueDepth - 8, 9));
    const oneMore = await echoed(built(valueDepth - 8, 10));
    // Thousands of levels: refused as such, not by running out of stack.
    const farDeeper = await echoed(built(30, 100));
    const after = await echoed(built(1, 0));
    raw.close();

    expect({ deepest, oneMore, farDeeper, after }).toStrictEqual({
      // Past the connection's checks, refused by core's own code.
      deepest: "decision.not_found",
      // Core's own code would have said `page.invalid`.
      oneMore: "request.too_deep",
      farDeeper: "request.too_deep",
      // The connection goes on.
      after: "decision.not_found",
    });
  });

  it("serves an App's functions only as a frame's call of one request as text: none on the page's connection, and nothing else runs", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    const frame = await frameApi(await openFrame(builder, app));
    // A request that isn't text: refused before core reads it.
    const notText = await outcome(
      frame.call(unchecked([["addNote", "Call Acme"]]))
    );
    // A name and its arguments, as a server's own method would take them:
    // only a request the page's client writes is a call, and this is none.
    const named: unknown = await Reflect.apply(frame.call, frame, [
      "addNote",
      [["Call Acme"]],
    ]);

    expect({
      notText,
      named: z
        .object({
          result: z.object({ error: z.object({ code: z.string() }) }),
        })
        .parse(named).result.error.code,
      connection: "call" in PagesRpc.prototype,
    }).toStrictEqual({
      notText: "page.invalid",
      named: "contract.invalid_request",
      connection: false,
    });
  });

  it("refuses a value a key every object has carries in, a prototype and an error's own among them", async () => {
    const builder = await personApi("builder");
    const app = await sampleApp(builder);
    // The build the page names as it relays a decision of its frame's.
    const { artifact, version } = await builder.api.pages.open(app);
    const raw = await openRawRpc(builder.session);
    const session = raw.push(["pipeline", 0, ["authenticate"], []]);
    // A value 30 levels deep, then 100 pushes each an array around the last.
    let deep = raw.push(wireArrays(30));
    for (let level = 0; level < 100; level += 1) {
      deep = raw.push([[["pipeline", deep]]]);
    }
    const shallow = raw.push({ approved: true });
    // `{ [key]: <a pushed value> }` as a decision's answer: Cap'n Web
    // puts the value in place under the key once the message is checked.
    const echoed = async (key: string, pushed: number): Promise<unknown> =>
      rawOutcome(
        await raw.pull(
          raw.push([
            "pipeline",
            session,
            ["pages", "reviewDecision"],
            [
              app,
              { artifact, version },
              "run-1",
              "review",
              { [key]: ["pipeline", pushed] },
            ],
          ])
        )
      );

    const outcomes = {
      // Its prototype is then the value: refused however shallow.
      protoDeep: await echoed("__proto__", deep),
      protoShallow: await echoed("__proto__", shallow),
      constructorDeep: await echoed("constructor", deep),
      toJSONDeep: await echoed("toJSON", deep),
      // As text: equality compares a `constructor` key as the class.
      constructorShallow: JSON.stringify(await echoed("constructor", shallow)),
      // Cap'n Web gives it `errors` as a property `Object.keys` skips.
      aggregateDeep: rawOutcome(
        await raw.pull(
          raw.push([
            "pipeline",
            session,
            ["pages", "reviewDecision"],
            [
              app,
              { artifact, version },
              "run-1",
              "review",
              [
                "error",
                "AggregateError",
                "m",
                null,
                { errors: ["pipeline", deep] },
              ],
            ],
          ])
        )
      ),
    };
    raw.close();

    expect(outcomes).toStrictEqual({
      protoDeep: "request.unsupported_value",
      protoShallow: "request.unsupported_value",
      constructorDeep: "request.too_deep",
      toJSONDeep: "request.too_deep",
      // Past the connection's checks, refused by core's own code.
      constructorShallow: JSON.stringify("decision.not_found"),
      aggregateDeep: "request.too_deep",
    });
  });
});
