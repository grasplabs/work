import { appsFrameSource } from "@grasp-os/shared/app-addresses";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageSignedOutPath } from "@grasp-os/shared/pages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { testApp } from "./app-definitions.ts";
import { release } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { guardNetwork } from "./network-guard.ts";
import {
  cookieOf,
  frameDocument,
  fromFrame,
  loadFrame,
  modulePartsOf,
  policyOf,
  routed,
  routedTo,
} from "./page-frames.ts";
import { clientOrigin, testAppsOrigin } from "./sign-in-config.ts";
import { callAuth, signedInApi } from "./sign-in.ts";

// Every App's frame at the App's own address (app-hosts.ts), from its
// threat model. Who may open it is decided where the page opens it, over
// its connection, as before; what is new is the address, apart from
// Grasp's and every other App's, and how the frame proves there who it is
// for: a one-time code core hands the page, turned into the frame's own
// cookie. The ways it can fail:
//
// - A code used twice, used late, or used on another App's address, or
//   by anything but a frame's document: a request of the frame's own
//   script, a tab.
// - A cookie that outlives the person's session, or that another App's
//   address, or another site, can use: modules served to a request that
//   isn't the address's own, or without the cookie of a session that
//   stands.
// - An App's address serving another App's modules, or letting another
//   App's frame delete them.
// - A frame whose policy lets it reach anything but its own address, be
//   framed by anything but Grasp, or run anything but its build.
// - What an App kept in this browser reaching the next person who opens it.
// - The address answering a tab, a service worker, or a host no App has.
// - Any of it reaching outside the install: on-prem runs air-gapped, with
//   its own DNS and certificate authority, so serving an App must call
//   nothing (this file's network guard fails any call that leaves).

const idp = mockIdp();
guardNetwork();

const files = testApp(
  { name: "Own address", tables: {} },
  {
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Desk = () => <p>Desk</p>;
export const Route = createFileRoute("/")({ component: Desk });
`,
  }
);

/** A builder's App, published with `files`. */
const published = async () => {
  const builder = await signedInApi(idp, "builder");
  const { id } = await builder.api.apps.create({ name: "Own address" });
  await release(builder, id, files);
  return { builder, app: appIdSchema.parse(id) };
};

/** `address` with its path, at the origin of `origin`. */
const at = (origin: string, path: string): string => `${origin}${path}`;

/** Where a frame opens with `code`. */
const openPath = (code: string): string =>
  `/_grasp/open?code=${code}&load=test`;

/** The status core answers `address` with, asked as `fromFrame` asks. */
const statusFromFrame = async (
  address: string,
  cookie: string,
  headers: Record<string, string> = {}
): Promise<number> => {
  const response = await fromFrame(address, cookie, headers);
  await response.body?.cancel();
  return response.status;
};

describe("an App at its own address", { timeout: 120_000 }, () => {
  it("opens its published pages and its draft's at addresses of their own, apart from Grasp's, each a label of the deployment's Apps' domain", async () => {
    const { builder, app } = await published();

    const page = await builder.api.pages.open(app);
    const preview = await builder.api.apps.preview.open(app);
    const again = await builder.api.pages.open(app);
    const suffix = testAppsOrigin.slice("https://*".length);

    expect({
      published: new URL(page.frame.address).hostname.endsWith(suffix),
      draft: new URL(preview.frame.address).hostname.startsWith("draft-"),
      apart: page.frame.address !== preview.frame.address,
      notGrasp: page.frame.address !== clientOrigin,
      // The same App's address every time; a new code every time.
      same: again.frame.address === page.frame.address,
      fresh: again.frame.code !== page.frame.code,
    }).toStrictEqual({
      published: true,
      draft: true,
      apart: true,
      notGrasp: true,
      same: true,
      fresh: true,
    });
  });

  it("opens a frame's document once, with its code, only as a frame of its own App's address", async () => {
    const { builder, app } = await published();
    const other = await published();
    const first = await builder.api.pages.open(app);
    const second = await builder.api.pages.open(app);
    const elsewhere = await builder.api.pages.open(app);

    // Asked as a tab, or by the frame's own script: no document, and the
    // code is left for the frame.
    const asTab = await routedTo(
      at(first.frame.address, openPath(first.frame.code)),
      {
        "sec-fetch-dest": "document",
      }
    );
    const byScript = await routedTo(
      at(first.frame.address, openPath(first.frame.code)),
      { "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin" }
    );
    const opened = await frameDocument(first);
    const twice = await frameDocument(first);
    // Another App's address knows nothing of this App's codes.
    const otherOpen = await other.builder.api.pages.open(other.app);
    const otherAddress = otherOpen.frame.address;
    const onAnother = await routedTo(
      at(otherAddress, openPath(second.frame.code)),
      { "sec-fetch-dest": "iframe" }
    );
    // Nor its draft's address, a host of its own.
    const draft = await builder.api.apps.preview.open(app);
    const onDraft = await routedTo(
      at(draft.frame.address, openPath(elsewhere.frame.code)),
      { "sec-fetch-dest": "iframe" }
    );

    expect({
      asTab: asTab.status,
      tabTo: asTab.headers.get("location"),
      byScript: byScript.status,
      opened: opened.status,
      twice: twice.status,
      onAnother: onAnother.status,
      onDraft: onDraft.status,
    }).toStrictEqual({
      asTab: 303,
      tabTo: `${clientOrigin}/apps/${app}`,
      byScript: 404,
      opened: 200,
      twice: 403,
      onAnother: 403,
      onDraft: 403,
    });
  });

  it("opens nothing with a code past its minute", async () => {
    const { builder, app } = await published();
    const bundle = await builder.api.pages.open(app);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    try {
      const late = await frameDocument(bundle);
      expect(late.status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the frame a cookie only its App's address keeps, which no script reads and a browser keeps under Grasp's site alone", async () => {
    const { builder, app } = await published();
    const opened = await frameDocument(await builder.api.pages.open(app));

    const attributes = (opened.headers.get("set-cookie") ?? "")
      .split(";")
      .slice(1)
      .map((part) => part.trim())
      .toSorted();

    expect({
      name: cookieOf(opened).split("=", 1)[0],
      attributes,
    }).toStrictEqual({
      name: "__Host-grasp-app",
      // Kept as long as browsers keep any, past a restart: the session it
      // names decides whether it holds.
      attributes: [
        "HttpOnly",
        "Max-Age=34560000",
        "Partitioned",
        "Path=/",
        "SameSite=None",
        "Secure",
      ],
    });
  });

  it("serves the App's modules only to its own frame's requests, with the cookie of a session that still stands", async () => {
    const { builder, app } = await published();
    const frame = await loadFrame(await builder.api.pages.open(app));
    const entry = frame?.page.entry ?? "";
    const otherApp = await published();
    const otherFrame = await loadFrame(
      await otherApp.builder.api.pages.open(otherApp.app)
    );
    const otherOrigin = new URL(otherFrame?.page.entry ?? "").origin;
    const [, cookieValue = ""] = (frame?.cookie ?? "").split("=");

    const cookie = frame?.cookie ?? "";
    const statuses = {
      own: await statusFromFrame(entry, cookie),
      noCookie: await statusFromFrame(entry, ""),
      forged: await statusFromFrame(entry, `__Host-grasp-app=${cookieValue}x`),
      // Another App's frame, or a page of another site, asking for it.
      sameSite: await statusFromFrame(entry, cookie, {
        "sec-fetch-site": "same-site",
      }),
      crossSite: await statusFromFrame(entry, cookie, {
        "sec-fetch-site": "cross-site",
      }),
      // This App's cookie on another App's address: bound to its host.
      cookieElsewhere: await statusFromFrame(
        `${otherOrigin}${new URL(entry).pathname}`,
        cookie
      ),
    };
    await callAuth("/sign-out", builder.session, {});
    const signedOut = await statusFromFrame(entry, cookie);

    expect({ ...statuses, signedOut }).toStrictEqual({
      own: 200,
      noCookie: 403,
      forged: 403,
      sameSite: 403,
      crossSite: 403,
      cookieElsewhere: 403,
      signedOut: 403,
    });
  });

  it("serves no other App's module at an App's address, and leaves it where it was", async () => {
    const one = await published();
    const two = await published();
    const first = await loadFrame(await one.builder.api.pages.open(one.app));
    const second = await loadFrame(await two.builder.api.pages.open(two.app));
    const { scope, hash } = modulePartsOf(second?.page.entry ?? "");
    const asked = `${new URL(first?.page.entry ?? "").origin}/_app/${scope}/${hash}.js`;

    const foreign = await fromFrame(asked, first?.cookie ?? "");
    const stillThere = await fromFrame(
      second?.page.entry ?? "",
      second?.cookie ?? ""
    );

    expect({
      foreign: foreign.status,
      stillThere: stillThere.status,
    }).toStrictEqual({ foreign: 404, stillThere: 200 });
  });

  it("runs its build alone, reaches its own address alone, and lets only Grasp's own address frame it", async () => {
    const { builder, app } = await published();
    const bundle = await builder.api.pages.open(app);
    const opened = await frameDocument(bundle);
    const policy = policyOf(opened);
    const origin = bundle.frame.address;

    expect({
      sandbox: policy.get("sandbox"),
      connect: policy.get("connect-src"),
      frames: policy.get("frame-src"),
      forms: policy.get("form-action"),
      ancestors: policy.get("frame-ancestors"),
      // Only the kit's and its build's directories, at its own address.
      scripts: (policy.get("script-src") ?? []).filter(
        (source) => !source.startsWith("'")
      ),
      allowlist: opened.headers.get("connection-allowlist"),
      cached: opened.headers.get("cache-control"),
    }).toStrictEqual({
      sandbox: [
        "allow-scripts",
        "allow-same-origin",
        "allow-forms",
        "allow-downloads",
        "allow-modals",
      ],
      connect: ["'self'"],
      frames: ["'none'"],
      forms: ["'none'"],
      ancestors: [clientOrigin],
      scripts: [
        `${origin}/_kit/`,
        expect.stringMatching(
          new RegExp(
            `^${origin.replaceAll(".", "\\.")}/_app/[0-9a-f]{64}/$`,
            "u"
          )
        ),
      ],
      allowlist: "(response-origin)",
      cached: "no-store",
    });
  });

  it("forgets what the App kept in this browser before its page runs for a session that didn't keep it", async () => {
    const { builder, app } = await published();
    const someoneElse = await signedInApi(idp, "admin");

    const first = await loadFrame(await builder.api.pages.open(app));
    const second = await frameDocument(await builder.api.pages.open(app), {
      cookie: first?.cookie ?? "",
    });
    const secondPage = await second.text();
    // Another person, in the same browser, with the first's cookie still kept.
    const other = await frameDocument(await someoneElse.api.pages.open(app), {
      cookie: first?.cookie ?? "",
    });
    const otherPage = await other.text();

    expect({
      first: first?.page.wipe,
      sameSession: /"wipe":false/u.test(secondPage),
      otherSession: /"wipe":true/u.test(otherPage),
    }).toStrictEqual({ first: true, sameSession: true, otherSession: true });
  });

  it("sends a tab opened at an App's address to the App in Grasp, and answers a host no App has with nothing", async () => {
    const { builder, app } = await published();
    const opened = await builder.api.pages.open(app);
    const { address } = opened.frame;

    const tab = await routedTo(`${address}/anywhere?x=1`, {
      "sec-fetch-dest": "document",
    });
    const unknown = await routedTo(
      testAppsOrigin.replace("*", "abcdefghijklmnop"),
      { "sec-fetch-dest": "document" }
    );

    expect({
      tab: tab.status,
      to: tab.headers.get("location"),
      unknown: unknown.status,
    }).toStrictEqual({
      tab: 303,
      to: `${clientOrigin}/apps/${app}`,
      unknown: 404,
    });
  });

  it("answers no script to a service worker's request, which could go on serving code after the App changed", async () => {
    const { builder, app } = await published();
    const frame = await loadFrame(await builder.api.pages.open(app));

    const asked = await fromFrame(
      frame?.page.entry ?? "",
      frame?.cookie ?? "",
      {
        "service-worker": "script",
      }
    );

    expect(asked.status).toBe(403);
  });

  it("forgets, at sign-out, the cookie and what the App kept, for Grasp's own page alone to ask", async () => {
    const { builder, app } = await published();
    const opened = await builder.api.pages.open(app);
    const { address } = opened.frame;

    const forgot = await routedTo(`${address}${pageSignedOutPath}`, {
      "sec-fetch-dest": "iframe",
    });
    const page = await forgot.text();

    expect({
      status: forgot.status,
      cookie: forgot.headers.get("set-cookie"),
      ancestors: policyOf(forgot).get("frame-ancestors"),
      wipes: page.includes("indexedDB.databases()"),
      says: page.includes("grasp:app-forgotten"),
    }).toStrictEqual({
      status: 200,
      cookie:
        "__Host-grasp-app=; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age=0",
      ancestors: [clientOrigin],
      wipes: true,
      says: true,
    });
  });

  it("lets Grasp's own page frame the Apps' addresses and nothing else", async () => {
    const product = await routed("/");

    expect(policyOf(product).get("frame-src")).toStrictEqual([
      appsFrameSource(env.APPS_ORIGIN ?? ""),
    ]);
  });
});
