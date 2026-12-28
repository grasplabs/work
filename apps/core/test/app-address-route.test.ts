import { appsFrameSource } from "@grasp-os/shared/app-addresses";
import { appIdSchema } from "@grasp-os/shared/ids";
import { pageSignedOutPath } from "@grasp-os/shared/pages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import bootstrap from "#frame-bootstrap";

import { appAddress } from "../src/apps/pages/addresses.ts";
import { frameCodesSweptPerOpen } from "../src/apps/pages/frame-codes.ts";
import { frameKey } from "../src/apps/pages/frame/staged.ts";
import { testApp } from "./app-definitions.ts";
import { release } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { guardNetwork } from "./network-guard.ts";
import type { Framed } from "./page-frames.ts";
import {
  bindingFor,
  bindingOf,
  cookieOf,
  enterFrame,
  sealFrame,
  sealSchema,
  frameDocument,
  fromFrame,
  loadFrame,
  markOf,
  moduleKeyOf,
  modulePartsOf,
  pastModuleChecks,
  policyOf,
  routed,
  routedTo,
} from "./page-frames.ts";
import { clientOrigin, testAppsOrigin } from "./sign-in-config.ts";
import {
  callAuth,
  openRpc,
  signedIn as signedInAgain,
  signedInApi,
  signedInWithRole,
} from "./sign-in.ts";

// Every App's frame at the App's own address (apps/pages/address-route.ts),
// from its threat model. Who may open it is decided where the page opens it,
// over its connection, as before; what is new is the address, apart from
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
// - A cookie that outlives the person's right to the App: unshared,
//   demoted from building it, the App archived or removed.
// - An App's address serving another App's modules, or letting another
//   App's frame delete them; a published address serving its draft's.
// - Another App's frame opening this address with someone's code, or
//   making it forget what it kept under a person still signed in.
// - Anything on or under the Apps' domain reaching Grasp's own routes,
//   where no router stands in front (on-prem).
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
  { tables: {} },
  {
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Desk = () => <p>Desk</p>;
export const Route = createFileRoute("/")({ component: Desk });
`,
  }
);

/** Statuses in order. */
const byNumber = (a: number, b: number): number => a - b;

/** How many codes past their minute core holds, any test's. */
const expiredCodes = async (): Promise<number> =>
  (await env.DB.prepare(
    "SELECT count(*) AS left FROM app_frame_codes WHERE expires_at <= ?"
  )
    .bind(Date.now())
    .first<number>("left")) ?? 0;

/** The mark `bundle`'s document keeps in its tab. */
const markAt = async (bundle: Framed): Promise<string | undefined> => {
  const document = await frameDocument(bundle);
  return markOf(await document.text());
};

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

/** The status of `bundle`'s document, as its frame opens it. */
const openedStatus = async (bundle: Framed): Promise<number> => {
  const document = await frameDocument(bundle);
  await document.body?.cancel();
  return document.status;
};

/** The status of an enter, its body let go. */
const enteredStatus = async (response: Promise<Response>): Promise<number> => {
  const answered = await response;
  await answered.body?.cancel();
  return answered.status;
};

/** `bundle`'s key posted to the enter of `address`, as a frame there would. */
const keyAt = async (bundle: Framed, address: string): Promise<Response> =>
  await routedTo(
    `${address}/_grasp/enter`,
    { "content-type": "application/json", "sec-fetch-site": "same-origin" },
    {
      method: "POST",
      body: JSON.stringify({
        key: bundle.frame.key,
        binding: bindingFor(bundle),
      }),
    }
  );

/**
 * A frame sent to an address from elsewhere (`site`, null: not said):
 * a navigation, with the cookie the browser keeps for that address.
 */
const sentFrom = (
  cookie: string,
  site: string | null = "cross-site"
): Record<string, string> => ({
  "sec-fetch-dest": "iframe",
  "sec-fetch-mode": "navigate",
  ...(site === null ? {} : { "sec-fetch-site": site }),
  cookie,
});

/** The status and text `address` answers with `headers`. */
const answeredTo = async (
  address: string,
  headers: Record<string, string>
): Promise<[number, string]> => {
  const response = await routedTo(address, headers);
  return [response.status, await response.text()];
};

/** An address's page that forgets, framed with no cookie of its own. */
const forgetAt = async (address: string): Promise<Response> =>
  await routedTo(`${address}${pageSignedOutPath}`, {
    "sec-fetch-dest": "iframe",
  });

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
    const bundle = await builder.api.pages.open(app);
    const document = await frameDocument(bundle);
    await document.body?.cancel();
    const entering = await enterFrame(bundle);
    const { seal } = sealSchema.parse(await entering.json());
    const opened = await sealFrame(bundle, seal);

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
    pastModuleChecks();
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

  it("runs its build alone, limits connections to its own address and https: media, and lets only Grasp's own address frame it", async () => {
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
      allowlist: '(response-origin "https://*")',
      cached: "no-store",
    });
  });

  it("forgets what the App kept in this browser before its page runs for a session that didn't keep it, and enters no open again that its cookie entered already", async () => {
    const { builder, app } = await published();
    const someoneElse = await signedInApi(idp, "admin");

    const first = await loadFrame(await builder.api.pages.open(app));
    // The same session again, with its cookie: entered at its open.
    const again = await loadFrame(await builder.api.pages.open(app), {
      cookie: first?.cookie ?? "",
    });
    // Another person, in the same browser, with the first's cookie still kept.
    const other = await loadFrame(await someoneElse.api.pages.open(app), {
      cookie: first?.cookie ?? "",
    });

    expect({
      first: { entered: first?.page.entered, wipe: first?.wipe },
      again: { entered: again?.page.entered, wipe: again?.wipe },
      other: { entered: other?.page.entered, wipe: other?.wipe },
      // Entered at its open, the document asks for its build's modules as
      // it is read; otherwise its bootstrap does once it entered.
      preloadedOnOpen: {
        first: first?.page.preload.length === 0,
        again: again?.page.preload.length === 0,
      },
    }).toStrictEqual({
      first: { entered: false, wipe: true },
      again: { entered: true, wipe: false },
      other: { entered: false, wipe: true },
      preloadedOnOpen: { first: false, again: true },
    });
  });

  it("opens a document that sets nothing and wipes nothing, whoever's frame opens it from whatever site, and enters only with the page's key from the address itself", async () => {
    const { builder, app } = await published();
    const bundle = await builder.api.pages.open(app);
    const loaded = await loadFrame(await builder.api.pages.open(app));
    const cookie = loaded?.cookie;

    // Another App's frame sent here with this person's code, on an
    // install whose Grasp and Apps share a site (`same-site`), or from
    // another (`cross-site`): the same document, which keeps the cookie
    // the browser has and wipes nothing.
    const opened = await routedTo(
      `${bundle.frame.address}${openPath(bundle.frame.code)}`,
      { "sec-fetch-dest": "iframe", "sec-fetch-site": "same-site", cookie: "" }
    );
    const page = await opened.text();
    // Only the address's own script enters, with the key: never with the
    // code its address carries, nor from another origin.
    const withCode = await enterFrame(bundle, { key: bundle.frame.code });
    const fromElsewhere = await routedTo(
      `${bundle.frame.address}/_grasp/enter`,
      {
        "content-type": "application/json",
        "sec-fetch-site": "same-site",
        cookie: cookie ?? "",
      },
      { method: "POST", body: JSON.stringify({ key: bundle.frame.key }) }
    );
    // With what this document's open handed its start-up script.
    const binding = bindingOf(page) ?? "";
    const entering = await enterFrame(bundle, {
      cookie: cookie ?? "",
      binding,
    });
    const answer = await entering.json();
    const { seal } = sealSchema.parse(answer);
    // Once the frame forgot what the address kept, its seal enters.
    const entered = await sealFrame(bundle, seal, {
      cookie: cookie ?? "",
      binding,
    });
    const twice = await enterFrame(bundle);
    await Promise.all(
      [withCode, fromElsewhere, twice].map(async (response) => {
        await response.body?.cancel();
      })
    );

    expect({
      opened: {
        status: opened.status,
        cookie: opened.headers.get("set-cookie"),
        entered: /"entered":true/u.test(page),
        wipes: page.includes("IDBFactory.prototype"),
      },
      withCode: withCode.status,
      fromElsewhere: fromElsewhere.status,
      // The enter sets no cookie: it has the browser clear this origin's
      // storage, and answers the seal.
      entering: {
        status: entering.status,
        cookie: entering.headers.get("set-cookie"),
        cleared: entering.headers.get("clear-site-data"),
        // The seal alone: nothing else in it.
        sealed: sealSchema.safeParse(answer).success,
      },
      entered: {
        status: entered.status,
        cookie: cookieOf(entered).startsWith("__Host-grasp-app="),
      },
      twice: twice.status,
    }).toStrictEqual({
      opened: { status: 200, cookie: null, entered: false, wipes: true },
      withCode: 403,
      fromElsewhere: 403,
      entering: {
        status: 200,
        cookie: null,
        cleared: '"storage"',
        sealed: true,
      },
      entered: { status: 200, cookie: true },
      twice: 403,
    });
  });

  it("gives an App's address as the browser has it, an origin's default port and all", async () => {
    const { app } = await published();
    const asSet = testAppsOrigin.replace(".test", ".test:443");

    const address = await appAddress(
      { ...env, APPS_ORIGIN: asSet },
      app,
      "published"
    );

    expect(address.origin).toBe(`https://${address.host}`);
    expect(address.host.endsWith(":443")).toBeFalsy();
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

  it("answers a frame sent to an App's address from elsewhere as a host no App has, unless it follows a save's own address from Grasp's page, and logs nothing under the App for it", async () => {
    const { builder, app } = await published();
    const live = await loadFrame(await builder.api.pages.open(app));
    const draft = await loadFrame(await builder.api.apps.preview.open(app));
    const { origin } = new URL(live?.page.entry ?? "");
    const draftOrigin = new URL(draft?.page.entry ?? "").origin;
    const savePath = `/_grasp/files/files/files/${crypto.randomUUID()}/save`;
    const logged = vi.spyOn(console, "info");
    try {
      const answers = {
        noApp: await answeredTo(
          testAppsOrigin.replace("*", "abcdefghijklmnop") + savePath,
          sentFrom("")
        ),
        root: await answeredTo(`${origin}/`, sentFrom(live?.cookie ?? "")),
        elsewhere: await answeredTo(
          `${origin}/anything`,
          sentFrom(live?.cookie ?? "", "same-site")
        ),
        saveFromNoSite: await answeredTo(
          `${origin}${savePath}`,
          sentFrom(live?.cookie ?? "", "none")
        ),
        saveNoSiteSaid: await answeredTo(
          `${origin}${savePath}`,
          sentFrom(live?.cookie ?? "", null)
        ),
        draftSave: await answeredTo(
          `${draftOrigin}${savePath}`,
          sentFrom(draft?.cookie ?? "")
        ),
      };
      const refusedSaves = logged.mock.calls.filter(
        ([fields]: unknown[]) =>
          typeof fields === "object" &&
          fields !== null &&
          Reflect.get(fields, "event") === "app_host.save_refused"
      );

      expect({ answers, refusedSaves }).toStrictEqual({
        answers: {
          noApp: [404, "Not found"],
          root: [404, "Not found"],
          elsewhere: [404, "Not found"],
          saveFromNoSite: [404, "Not found"],
          saveNoSiteSaid: [404, "Not found"],
          draftSave: [404, "Not found"],
        },
        refusedSaves: [],
      });
    } finally {
      logged.mockRestore();
    }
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

  it("forgets, at sign-out, the cookie and what the App kept, only once the session its cookie names has ended", async () => {
    const { builder, app } = await published();
    const frame = await loadFrame(await builder.api.pages.open(app));
    const address = new URL(frame?.page.entry ?? "").origin;
    const forget = async (): Promise<Response> =>
      await routedTo(`${address}${pageSignedOutPath}`, {
        "sec-fetch-dest": "iframe",
        cookie: frame?.cookie ?? "",
      });

    // Another App's frame sent here while the person is signed in.
    const signedIn = await forget();
    await signedIn.body?.cancel();
    await callAuth("/sign-out", builder.session, {});
    const forgot = await forget();
    const page = await forgot.text();

    expect({
      signedIn: {
        status: signedIn.status,
        cookie: signedIn.headers.get("set-cookie"),
        cleared: signedIn.headers.get("clear-site-data"),
      },
      status: forgot.status,
      cookie: forgot.headers.get("set-cookie"),
      cleared: forgot.headers.get("clear-site-data"),
      ancestors: policyOf(forgot).get("frame-ancestors"),
      // The frame's own start-up script, told to forget and say so.
      startUp: page.includes(bootstrap),
      forgets: page.includes('"forget":true'),
    }).toStrictEqual({
      signedIn: { status: 403, cookie: null, cleared: null },
      status: 200,
      cookie:
        "__Host-grasp-app=; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age=0",
      // This origin's storage alone: never `"cookies"`, which would clear
      // every App's and, sharing a registrable domain, Grasp's.
      cleared: '"storage"',
      ancestors: [clientOrigin],
      startUp: true,
      forgets: true,
    });
  });

  it("forgets nothing at an address with no cookie of this browser's, or one no App has", async () => {
    const { builder, app } = await published();
    const { frame } = await builder.api.pages.open(app);
    const unowned = testAppsOrigin.replace("*", "abcdefghijklmnop");

    // An App's frame sent to another App's address, or to an address no
    // App has, where this browser keeps no cookie: nothing goes.
    const noCookie = await forgetAt(frame.address);
    const page = await noCookie.text();
    const nobodys = await forgetAt(unowned);
    await nobodys.body?.cancel();

    expect({
      noCookie: {
        status: noCookie.status,
        cookie: noCookie.headers.get("set-cookie"),
        cleared: noCookie.headers.get("clear-site-data"),
        origin: policyOf(noCookie).get("sandbox"),
        says: page.includes("grasp:app-forgotten"),
      },
      nobodys: nobodys.status,
    }).toStrictEqual({
      noCookie: {
        status: 200,
        cookie: null,
        cleared: null,
        origin: ["allow-scripts"],
        says: true,
      },
      nobodys: 404,
    });
  });

  it("enters only once the frame forgot what its address kept: a frame closed on the way leaves no cookie, and the next open forgets again", async () => {
    const { builder, app } = await published();
    const someoneElse = await signedInApi(idp, "admin");
    const theirs = await loadFrame(await someoneElse.api.pages.open(app));
    const kept = theirs?.cookie ?? "";

    // This person's frame begins to enter, and is closed before it
    // finished forgetting: its seal never comes back.
    const closed = await builder.api.pages.open(app);
    const document = await frameDocument(closed, { cookie: kept });
    await document.body?.cancel();
    const entering = await enterFrame(closed, { cookie: kept });
    await entering.body?.cancel();
    // The browser still holds only the other person's cookie: the next
    // open isn't entered, and forgets first.
    const next = await loadFrame(await builder.api.pages.open(app), {
      cookie: kept,
    });
    // A seal is taken once, on its own address, from the address itself.
    const other = await published();
    const again = await builder.api.pages.open(app);
    const againDocument = await frameDocument(again);
    await againDocument.body?.cancel();
    const begun = await enterFrame(again);
    const { seal } = sealSchema.parse(await begun.json());
    const elsewhere = await sealFrame(
      await other.builder.api.pages.open(other.app),
      seal
    );
    const used = await sealFrame(again, seal);
    const twice = await sealFrame(again, seal);
    const unknown = await sealFrame(again, "A".repeat(16));
    await Promise.all(
      [elsewhere, used, twice, unknown].map(async (response) => {
        await response.body?.cancel();
      })
    );

    expect({
      entering: {
        status: entering.status,
        cookie: entering.headers.get("set-cookie"),
      },
      next: { entered: next?.page.entered, wipe: next?.wipe },
      elsewhere: elsewhere.status,
      used: used.status,
      twice: twice.status,
      unknown: unknown.status,
    }).toStrictEqual({
      entering: { status: 200, cookie: null },
      next: { entered: false, wipe: true },
      elsewhere: 403,
      used: 200,
      twice: 403,
      unknown: 403,
    });
  });

  it("says nothing of an App's address, nor the code its frame opened with, in a referrer", async () => {
    const { builder, app } = await published();
    const opened = await frameDocument(await builder.api.pages.open(app));
    await opened.body?.cancel();

    expect(opened.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("serves a draft's modules at its draft's address alone, and a published build's at its published address alone", async () => {
    const { builder, app } = await published();
    const user = await signedInApi(idp, "user");
    await builder.api.apps.members.add(app, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const draft = await loadFrame(await builder.api.apps.preview.open(app));
    const live = await loadFrame(await user.api.pages.open(app));
    const draftEntry = new URL(draft?.page.entry ?? "");
    const liveEntry = new URL(live?.page.entry ?? "");

    expect({
      // The draft's code, which the preview's scope names, asked at the
      // published address by someone who uses the App.
      draftOnPublished: await statusFromFrame(
        `${liveEntry.origin}${draftEntry.pathname}`,
        live?.cookie ?? ""
      ),
      publishedOnDraft: await statusFromFrame(
        `${draftEntry.origin}${liveEntry.pathname}`,
        draft?.cookie ?? ""
      ),
      draft: await statusFromFrame(draftEntry.href, draft?.cookie ?? ""),
      published: await statusFromFrame(liveEntry.href, live?.cookie ?? ""),
    }).toStrictEqual({
      draftOnPublished: 404,
      publishedOnDraft: 404,
      draft: 200,
      published: 200,
    });
  });

  it("refuses a cookie from before at the next request once its person may no longer use the App there, and an App removed has no address", async () => {
    const { builder, app } = await published();
    const [user, maker] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "builder"),
    ]);
    const share = async (who: { userId: string }, role: "user" | "builder") => {
      await builder.api.apps.members.add(app, {
        type: "person",
        id: who.userId,
        role,
      });
    };
    await share(user, "user");
    await share(maker, "builder");
    const used = await loadFrame(await user.api.pages.open(app));
    const built = await loadFrame(await maker.api.apps.preview.open(app));
    const own = await loadFrame(await builder.api.pages.open(app));
    const statuses = async () => ({
      used: await statusFromFrame(used?.page.entry ?? "", used?.cookie ?? ""),
      built: await statusFromFrame(
        built?.page.entry ?? "",
        built?.cookie ?? ""
      ),
      own: await statusFromFrame(own?.page.entry ?? "", own?.cookie ?? ""),
    });
    const before = await statuses();
    // Unshared, and a builder who now only uses it: their draft's frame.
    await builder.api.apps.members.remove(app, {
      type: "person",
      id: user.userId,
    });
    await share(maker, "user");
    pastModuleChecks();
    const lost = await statuses();
    await builder.api.apps.archive(app);
    pastModuleChecks();
    const archived = await statuses();
    await builder.api.apps.delete(app);
    const entry = new URL(own?.page.entry ?? "");
    // A module's own address too, asked before its moment is past.
    const tabs = await Promise.all(
      [entry.href, entry.origin].map(async (address) => {
        const { status } = await routedTo(address, {
          "sec-fetch-dest": "document",
        });
        return status;
      })
    );
    pastModuleChecks();
    const removed = await statuses();

    expect({
      before,
      lost,
      archived: archived.own,
      removed: removed.own,
      tabs,
    }).toStrictEqual({
      before: { used: 200, built: 200, own: 200 },
      lost: { used: 403, built: 403, own: 200 },
      archived: 403,
      removed: 404,
      tabs: [404, 404],
    });
  });

  it("answers nothing of Grasp's on or under the Apps' domain, as an install with no router in front gets: only an App's exact address", async () => {
    const { builder, app } = await published();
    const opened = await builder.api.pages.open(app);
    const { host } = new URL(opened.frame.address);
    const domain = testAppsOrigin.slice(testAppsOrigin.indexOf(".") + 1);
    const hosts = {
      trailingDot: `${host}.`,
      trailingDots: `${host}..`,
      moreTrailingDots: `${host}...`,
      escapedDots: `${host}%2e%2e`,
      ideographicStops: `${host}\u3002\u3002`,
      extraLabel: `more.${host}`,
      bareDomain: domain,
      emptyLabel: testAppsOrigin.slice("https://*".length),
    };
    const paths = [
      "/health",
      "/api/auth/get-session",
      "/rpc",
      "/",
      "/assets/index-DkT3x9aQ.js",
    ];
    const answered = Object.fromEntries(
      await Promise.all(
        Object.entries(hosts).map(async ([name, asked]) => {
          const statuses = await Promise.all(
            paths.map(async (path) => {
              const response = await routedTo(`https://${asked}${path}`, {
                "sec-fetch-dest": "document",
              });
              await response.body?.cancel();
              return response.status;
            })
          );
          return [name, statuses] as const;
        })
      )
    );
    // The App's own address answers none of Grasp's built files either:
    // a script asked for there without its frame's cookie is refused.
    const ownFile = await routedTo(`https://${host}/assets/index-DkT3x9aQ.js`, {
      "sec-fetch-dest": "script",
    });
    await ownFile.body?.cancel();

    expect(ownFile.status).toBe(403);
    expect(answered).toStrictEqual({
      trailingDot: [404, 404, 404, 404, 404],
      trailingDots: [404, 404, 404, 404, 404],
      moreTrailingDots: [404, 404, 404, 404, 404],
      escapedDots: [404, 404, 404, 404, 404],
      ideographicStops: [404, 404, 404, 404, 404],
      extraLabel: [404, 404, 404, 404, 404],
      bareDomain: [404, 404, 404, 404, 404],
      emptyLabel: [404, 404, 404, 404, 404],
    });
  });

  it("enters only with a key core still holds, for this App's address, from the address itself", async () => {
    const { builder, app } = await published();
    const other = await published();
    const unspent = await builder.api.pages.open(app);
    const late = await builder.api.pages.open(app);
    const foreign = await other.builder.api.pages.open(other.app);
    const draft = await builder.api.apps.preview.open(app);
    const unmarked = await builder.api.pages.open(app);
    // The code its open hasn't used yet, in place of the key.
    const withUnspentCode = await enteredStatus(
      enterFrame(unspent, { key: unspent.frame.code })
    );
    // A key past its minute.
    const lateOpen = await openedStatus(late);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    let pastItsMinute: number;
    try {
      pastItsMinute = await enteredStatus(enterFrame(late));
    } finally {
      vi.useRealTimers();
    }
    // Another App's key, at this App's address; the draft's, at the
    // published address.
    await openedStatus(foreign);
    const anotherApps = await enteredStatus(
      keyAt(foreign, unspent.frame.address)
    );
    await openedStatus(draft);
    const draftsAtPublished = await enteredStatus(
      keyAt(draft, unspent.frame.address)
    );
    // The draft's seal, once it entered, at the published address.
    const sealed = await builder.api.apps.preview.open(app);
    await openedStatus(sealed);
    const draftEntering = await enterFrame(sealed);
    const { seal: draftSeal } = sealSchema.parse(await draftEntering.json());
    const draftSealAtPublished = await enteredStatus(
      routedTo(
        `${unspent.frame.address}/_grasp/entered`,
        { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        {
          method: "POST",
          body: JSON.stringify({
            seal: draftSeal,
            binding: bindingFor(sealed),
          }),
        }
      )
    );
    // Asked with no word on where it came from.
    await openedStatus(unmarked);
    const noSite = await enteredStatus(
      routedTo(
        `${unmarked.frame.address}/_grasp/enter`,
        { "content-type": "application/json" },
        { method: "POST", body: JSON.stringify({ key: unmarked.frame.key }) }
      )
    );
    const stillHeld = await enteredStatus(enterFrame(unmarked));

    expect({
      withUnspentCode,
      lateOpen,
      pastItsMinute,
      anotherApps,
      draftsAtPublished,
      draftSealAtPublished,
      noSite,
      stillHeld,
    }).toStrictEqual({
      withUnspentCode: 403,
      lateOpen: 200,
      pastItsMinute: 403,
      anotherApps: 403,
      draftsAtPublished: 403,
      draftSealAtPublished: 403,
      noSite: 403,
      // Refused unasked, the key was still there for its own frame.
      stillHeld: 200,
    });
  });

  it("takes an open's key away once nothing may enter with it: an open entered already, or one refused", async () => {
    const { builder, app } = await published();
    const first = await loadFrame(await builder.api.pages.open(app));
    const cookie = first?.cookie ?? "";
    const again = await builder.api.pages.open(app);
    const document = await frameDocument(again, { cookie });
    const page = await document.text();
    const afterEntered = await enterFrame(again, { cookie });
    // Refused at its open: another host's code.
    const elsewhere = await builder.api.pages.open(app);
    const draft = await builder.api.apps.preview.open(app);
    const misplaced = await routedTo(
      `${draft.frame.address}${openPath(elsewhere.frame.code)}`,
      { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" }
    );
    const afterRefused = await enterFrame(elsewhere);
    await Promise.all(
      [afterEntered, misplaced, afterRefused].map(async (response) => {
        await response.body?.cancel();
      })
    );

    expect({
      entered: /"entered":true/u.test(page),
      afterEntered: afterEntered.status,
      misplaced: misplaced.status,
      afterRefused: afterRefused.status,
    }).toStrictEqual({
      entered: true,
      afterEntered: 403,
      misplaced: 403,
      afterRefused: 403,
    });
  });

  it("opens and enters nothing for a person unshared or signed out since core handed out the code, entered already or not", async () => {
    const { builder, app } = await published();
    const [unshared, signedOut] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const outcomes = async (
      person: typeof unshared,
      lose: () => Promise<unknown>
    ) => {
      await builder.api.apps.members.add(app, {
        type: "person",
        id: person.userId,
        role: "user",
      });
      const kept = await loadFrame(await person.api.pages.open(app));
      const cookie = kept?.cookie ?? "";
      // Minted while they may still use it: one to open entered, one to
      // open without the cookie, and one opened before they lose it.
      const shortcut = await person.api.pages.open(app);
      const fresh = await person.api.pages.open(app);
      const openedFirst = await person.api.pages.open(app);
      const before = await frameDocument(openedFirst);
      await before.body?.cancel();
      await lose();
      const statuses = await Promise.all([
        frameDocument(shortcut, { cookie }),
        frameDocument(fresh),
        enterFrame(fresh),
        enterFrame(openedFirst, { cookie }),
      ]);
      await Promise.all(
        statuses.map(async (response) => {
          await response.body?.cancel();
        })
      );
      const [entered, notEntered, freshKey, enter] = statuses.map(
        (response) => response.status
      );
      return { opened: before.status, entered, notEntered, freshKey, enter };
    };

    const whenUnshared = await outcomes(unshared, async () => {
      await builder.api.apps.members.remove(app, {
        type: "person",
        id: unshared.userId,
      });
    });
    const whenSignedOut = await outcomes(signedOut, async () => {
      await callAuth("/sign-out", signedOut.session, {});
    });

    const refused = {
      opened: 200,
      entered: 403,
      notEntered: 403,
      freshKey: 403,
      enter: 403,
    };
    expect({ whenUnshared, whenSignedOut }).toStrictEqual({
      whenUnshared: refused,
      whenSignedOut: refused,
    });
  });

  it("tells an admin where Apps open on an install on its own premises alone, never where Grasp hosts it", async () => {
    const admin = await signedInWithRole(idp, "admin");
    const asked = async (
      profile: string | undefined,
      appsOrigin = testAppsOrigin
    ) => {
      const { core } = await openRpc(admin.session, {
        coreEnv: { ...env, RUNTIME_PROFILE: profile, APPS_ORIGIN: appsOrigin },
      });
      return await core.authenticate().orgSettings.appsAddress();
    };

    expect({
      onPremises: await asked("workerd"),
      // Below Grasp's own domain: one site with it, which it says.
      sharingSite: await asked("workerd", "https://*.apps.grasp.test"),
      hosted: await asked("cloudflare"),
    }).toStrictEqual({
      onPremises: { origin: testAppsOrigin, sharesSite: false },
      sharingSite: { origin: "https://*.apps.grasp.test", sharesSite: true },
      hosted: null,
    });
  });

  it("opens a preview whose module went missing, or isn't as core staged it, whole again at its next open, the draft unchanged", async () => {
    const { builder, app } = await published();
    const broken = async (
      spoil: (key: string) => Promise<unknown>
    ): Promise<{ broken: number; again: number }> => {
      const frame = await loadFrame(await builder.api.apps.preview.open(app));
      const entry = frame?.page.entry ?? "";
      await spoil(moduleKeyOf(entry));
      const refused = await statusFromFrame(entry, frame?.cookie ?? "");
      // Tried again: the page opens the preview anew.
      const reopened = await loadFrame(
        await builder.api.apps.preview.open(app)
      );
      return {
        broken: refused,
        again: await statusFromFrame(
          reopened?.page.entry ?? "",
          reopened?.cookie ?? ""
        ),
      };
    };

    const missing = await broken(async (key) => {
      await env.FILES.delete(key);
    });
    const spoiled = await broken(async (key) => {
      const kept = await env.FILES.head(key);
      await env.FILES.put(key, "export default 1;", {
        customMetadata: kept?.customMetadata ?? {},
      });
    });

    expect({ missing, spoiled }).toStrictEqual({
      missing: { broken: 404, again: 200 },
      spoiled: { broken: 404, again: 200 },
    });
  });

  it("answers nothing at an App's address that a frame could be sent to and script at its origin, but the frame's own document", async () => {
    const { builder, app } = await published();
    const someoneElse = await signedInApi(idp, "admin");
    const loaded = await loadFrame(await builder.api.pages.open(app));
    const cookie = loaded?.cookie ?? "";
    const entry = new URL(loaded?.page.entry ?? "");
    const { origin, host } = entry;
    const kitFile =
      Object.values(loaded?.addresses ?? {}).find((address) =>
        address.includes("/_kit/")
      ) ?? "";
    const theirs = await loadFrame(await someoneElse.api.pages.open(app));
    const fresh = await builder.api.pages.open(app);
    const spent = await builder.api.pages.open(app);
    const spentOpen = await frameDocument(spent);
    await spentOpen.body?.cancel();
    const entering = await builder.api.pages.open(app);
    const openedToEnter = await frameDocument(entering);
    await openedToEnter.body?.cancel();
    const begun = await enterFrame(entering);
    const { seal } = sealSchema.parse(await begun.clone().json());
    await callAuth("/sign-out", someoneElse.session, {});
    const asFrame = {
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "same-origin",
    };
    // Another App's build, one of its modules spoiled.
    const spoiled = await published();
    const spoiledFrame = await loadFrame(
      await spoiled.builder.api.pages.open(spoiled.app)
    );
    const spoiledEntry = spoiledFrame?.page.entry ?? "";
    const spoiledKey = moduleKeyOf(spoiledEntry);
    const spoiledKept = await env.FILES.head(spoiledKey);
    await env.FILES.put(spoiledKey, "export default 1;", {
      customMetadata: spoiledKept?.customMetadata ?? {},
    });
    const asked: Record<string, () => Promise<Response>> = {
      frameDocument: async () => await frameDocument(fresh),
      spentCode: async () => await frameDocument(spent),
      noCode: async () =>
        await routedTo(`${origin}/_grasp/open`, { "sec-fetch-dest": "iframe" }),
      openAsTab: async () =>
        await routedTo(`${origin}${openPath(fresh.frame.code)}`, {
          "sec-fetch-dest": "document",
        }),
      enterAsFrame: async () =>
        await routedTo(`${origin}/_grasp/enter`, asFrame),
      enter: async () => await Promise.resolve(begun),
      entered: async () => await sealFrame(entering, seal),
      enteredAsFrame: async () =>
        await routedTo(`${origin}/_grasp/entered`, asFrame),
      forgetNoCookie: async () => await forgetAt(origin),
      forgetSignedIn: async () =>
        await routedTo(`${origin}${pageSignedOutPath}`, {
          "sec-fetch-dest": "iframe",
          cookie,
        }),
      forgetSignedOut: async () =>
        await routedTo(`${origin}${pageSignedOutPath}`, {
          "sec-fetch-dest": "iframe",
          cookie: theirs?.cookie ?? "",
        }),
      kitAsFrame: async () => await routedTo(kitFile, { ...asFrame, cookie }),
      moduleAsFrame: async () =>
        await routedTo(entry.href, { ...asFrame, cookie }),
      moduleMissing: async () =>
        await routedTo(
          `${origin}/_app/${modulePartsOf(entry.href).scope}/${"0".repeat(64)}.js`,
          { ...asFrame, cookie }
        ),
      moduleSpoiled: async () =>
        await routedTo(spoiledEntry, {
          ...asFrame,
          cookie: spoiledFrame?.cookie ?? "",
        }),
      elsewhereAsFrame: async () =>
        await routedTo(`${origin}/anything`, { ...asFrame, cookie }),
      serviceWorker: async () =>
        await routedTo(entry.href, {
          ...asFrame,
          cookie,
          "service-worker": "script",
        }),
      noAppsHost: async () =>
        await routedTo(testAppsOrigin.replace("*", "abcdefghijklmnop"), {
          "sec-fetch-dest": "iframe",
        }),
      trailingDot: async () =>
        await routedTo(`https://${host}./anything`, asFrame),
    };
    const answers = Object.fromEntries(
      await Promise.all(
        Object.entries(asked).map(async ([name, ask]) => {
          const response = await ask();
          const sandbox = policyOf(response).get("sandbox");
          const text = await response.text();
          return [
            name,
            {
              status: response.status,
              // A document of the address's own origin a frame sent here
              // could script: no sandbox, or one that keeps the origin.
              ownOrigin:
                sandbox === undefined || sandbox.includes("allow-same-origin"),
              startUp: text.includes(bootstrap),
              sniffed:
                response.headers.get("x-content-type-options") !== "nosniff",
            },
          ] as const;
        })
      )
    );

    const atOwnOrigin = Object.entries(answers)
      .filter(([, answer]) => answer.ownOrigin || answer.sniffed)
      .map(([name, answer]) => ({ name, startUp: answer.startUp }));
    // The frame's own document, and the page that forgets once the
    // session ended: both the start-up script's, every lock in place.
    expect(atOwnOrigin).toStrictEqual([
      { name: "frameDocument", startUp: true },
      { name: "forgetSignedOut", startUp: true },
    ]);
  });

  it("enters only for the document its own open served, with what that open handed its start-up script, never with a key alone", async () => {
    const { builder, app } = await published();
    const mine = await builder.api.pages.open(app);
    const theirs = await builder.api.pages.open(app);
    const neverOpened = await builder.api.pages.open(app);
    const mineOpened = await frameDocument(mine);
    const theirsOpened = await frameDocument(theirs);
    await Promise.all(
      [mineOpened, theirsOpened].map(async (response) => {
        await response.body?.cancel();
      })
    );

    // A key replayed by an App's code elsewhere: its open never served a
    // document here, or served another one, whose value it hasn't.
    const unbound = await enteredStatus(
      enterFrame(neverOpened, { binding: "A".repeat(16) })
    );
    const otherDocuments = await enteredStatus(
      enterFrame(theirs, { binding: bindingFor(mine) })
    );
    // Its own document's: in, and the seal finishes only with it too.
    const entering = await enterFrame(mine);
    const { seal } = sealSchema.parse(await entering.json());
    const sealElsewhere = await enteredStatus(
      sealFrame(mine, seal, { binding: "C".repeat(16) })
    );
    const theirsStill = await enteredStatus(enterFrame(theirs));

    expect({
      unbound,
      otherDocuments,
      entering: entering.status,
      sealElsewhere,
      theirsStill,
    }).toStrictEqual({
      unbound: 403,
      otherDocuments: 403,
      entering: 200,
      sealElsewhere: 403,
      // Refused with another's value, its own still enters.
      theirsStill: 200,
    });
  });

  it("hands each open the mark of its person's session at its address alone, the same at each of theirs", async () => {
    const { builder, app } = await published();
    const other = await signedInApi(idp, "admin");
    const first = await markAt(await builder.api.pages.open(app));
    const again = await markAt(await builder.api.pages.open(app));
    const draft = await markAt(await builder.api.apps.preview.open(app));
    const theirs = await markAt(await other.api.pages.open(app));
    // The same person, signed in again: a session of its own.
    const later = await openRpc(
      await signedInAgain(idp, "microsoft", builder.person)
    );
    const newSession = await markAt(
      await later.core.authenticate().pages.open(app)
    );

    expect({
      marked: typeof first === "string" && first.length > 0,
      same: again === first,
      draftApart: draft !== first,
      theirsApart: theirs !== first,
      newSessionApart: newSession !== first,
    }).toStrictEqual({
      marked: true,
      same: true,
      draftApart: true,
      theirsApart: true,
      newSessionApart: true,
    });
  });

  it("takes a code, a key and a seal once, however many ask for it at the same moment", async () => {
    const { builder, app } = await published();
    const bundle = await builder.api.pages.open(app);

    const opens = await Promise.all([
      openedStatus(bundle),
      openedStatus(bundle),
    ]);
    const enters = await Promise.all([enterFrame(bundle), enterFrame(bundle)]);
    // Whichever of the two won.
    const answered = await Promise.all(
      enters.map(async (response) =>
        response.ok
          ? sealSchema.parse(await response.json()).seal
          : await response.body?.cancel()
      )
    );
    const seal = answered.find((each) => each !== undefined);
    const seals = await Promise.all([
      enteredStatus(sealFrame(bundle, seal ?? "")),
      enteredStatus(sealFrame(bundle, seal ?? "")),
    ]);

    expect({
      opens: opens.toSorted(byNumber),
      enters: enters.map(({ status }) => status).toSorted(byNumber),
      seals: seals.toSorted(byNumber),
    }).toStrictEqual({
      opens: [200, 403],
      enters: [200, 403],
      seals: [200, 403],
    });
  });

  it("sweeps a bounded number of codes past their minute at each open, never a whole burst at once", async () => {
    const { builder, app } = await published();
    const long = Date.now() - 120_000;
    await env.DB.batch(
      Array.from({ length: frameCodesSweptPerOpen + 50 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO app_frame_codes (hash, use, app_id, user_id, grant, expires_at) VALUES (?, 'enter', ?, 'nobody', '{}', ?)"
        ).bind(`swept-${app}-${index}`, app, long)
      )
    );
    const before = await expiredCodes();
    await builder.api.pages.open(app);
    const afterOne = await expiredCodes();
    await builder.api.pages.open(app);
    const afterTwo = await expiredCodes();

    expect({
      swept: before - afterOne,
      thenSwept: afterOne - afterTwo,
    }).toStrictEqual({
      swept: frameCodesSweptPerOpen,
      thenSwept: Math.min(afterOne, frameCodesSweptPerOpen),
    });
  });

  it("sweeps codes past their minute at each renewal key it hands out, as at each open", async () => {
    const { builder, app } = await published();
    const { frame } = await builder.api.pages.open(app);
    const long = Date.now() - 120_000;
    await env.DB.batch(
      Array.from({ length: frameCodesSweptPerOpen + 50 }, (_, index) =>
        env.DB.prepare(
          "INSERT INTO app_frame_codes (hash, use, app_id, user_id, grant, expires_at) VALUES (?, 'enter', ?, 'nobody', '{}', ?)"
        ).bind(`renewed-${app}-${index}`, app, long)
      )
    );
    const before = await expiredCodes();
    await builder.api.pages.renew(frame.address);

    expect(before - (await expiredCodes())).toBe(frameCodesSweptPerOpen);
  });

  it("takes a build away from nobody for a module it never listed", async () => {
    const { builder, app } = await published();
    const someoneElse = await signedInApi(idp, "admin");
    const loaded = await loadFrame(await builder.api.pages.open(app));
    const entry = new URL(loaded?.page.entry ?? "");
    const { scope } = modulePartsOf(entry.href);
    const preview = await builder.api.apps.preview.open(app);
    const previewFrame = await loadFrame(preview);
    const previewEntry = new URL(previewFrame?.page.entry ?? "");
    const unknown = "0".repeat(64);

    const asked = await statusFromFrame(
      `${entry.origin}/_app/${scope}/${unknown}.js`,
      loaded?.cookie ?? ""
    );
    const askedOfPreview = await statusFromFrame(
      `${previewEntry.origin}/_app/${modulePartsOf(previewEntry.href).scope}/${unknown}.js`,
      previewFrame?.cookie ?? ""
    );
    // Read before anyone opens again, which would stage a dropped one anew.
    const previewKept =
      (await env.FILES.head(frameKey(preview.artifact))) !== null;
    // Someone else opens it all the same.
    const theirs = await loadFrame(await someoneElse.api.pages.open(app));

    expect({
      asked,
      askedOfPreview,
      preview: previewKept,
      theirs: await statusFromFrame(
        theirs?.page.entry ?? "",
        theirs?.cookie ?? ""
      ),
    }).toStrictEqual({
      asked: 404,
      askedOfPreview: 404,
      preview: true,
      theirs: 200,
    });
  });

  it("opens an App's card picture at an address of its own, apart from its draft's", async () => {
    const { builder, app } = await published();
    const draft = await builder.api.apps.preview.open(app);
    const picture = await builder.api.apps.preview.capture(app);
    const draftHost = new URL(draft.frame.address).hostname;
    const pictureHost = new URL(picture?.frame.address ?? "").hostname;

    expect({
      draft: draftHost.startsWith("draft-"),
      picture: pictureHost.startsWith("picture-"),
      apart: draftHost !== pictureHost,
    }).toStrictEqual({ draft: true, picture: true, apart: true });
  });

  it("lets Grasp's own page frame the Apps' addresses and nothing else", async () => {
    const product = await routed("/");

    expect(policyOf(product).get("frame-src")).toStrictEqual([
      appsFrameSource(env.APPS_ORIGIN ?? ""),
    ]);
  });
});
