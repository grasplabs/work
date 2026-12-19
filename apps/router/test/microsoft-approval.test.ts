import { microsoftApprovalLink } from "@grasp-os/shared/microsoft-approval";
import { authRelayHost } from "@grasp-os/shared/names";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import worker from "../src/index.ts";
import {
  fakeNamespace,
  mapHost,
  routerKeyAdmin,
  testRouterKey,
} from "./fixtures.ts";

// The Microsoft approval link (src/microsoft-approval.ts) on the relay
// host, with a browser that keeps its cookies and Microsoft's answers as
// its documentation gives them. How it could fail, and the tests that
// hold it:
// - Sent anywhere but Microsoft's consent endpoint for Grasp's own apps,
//   or back to anywhere but the router: the full pass checks every
//   address.
// - A callback without a pass, with another browser's, or with a changed
//   state: goes nowhere, nor does one of a pass that ran out or that
//   another took the place of.
// - Such a callback, which anyone can write, said to be more than
//   Microsoft's report: its page says only whether the answer reports an
//   approval, repeats nothing of the address, links nowhere, and sets no
//   cookie.
// - A refusal taken for an approval, or the admin stuck on it: the page
//   says which app, and goes on from there.
// - Microsoft's own words, which anyone can write into the address, shown.
// - A tenant that isn't one, in the address or the page.
// - Anything else the link carries, repeated in the page.
// - The secret of a pass readable by a page, or by another host.
// - Fonts that keep a page from its turn, or an address beside them that
//   serves anything else.
// - The link's addresses taken on an organization's own host.
// - A stage whose apps aren't all configured.

const relay = `https://${authRelayHost("production")}`;
const link = `${relay}/microsoft/approve`;
const callback = `${link}/callback`;
const tenantId = "cccccccc-0000-4000-8000-000000000001";
const startAt = `${link}/start?tenant=${tenantId}`;

const suiteId = "aaaaaaaa-0000-4000-8000-000000000001";
const directoryId = "aaaaaaaa-0000-4000-8000-000000000002";
const documentsId = "aaaaaaaa-0000-4000-8000-000000000003";
const inOrder = [env.ENTRA_CLIENT_ID, suiteId, directoryId, documentsId];

const limiter = (success: boolean): RateLimit => ({
  limit: async () => await Promise.resolve({ success }),
});

/** The router's config with app ids of the test's own, whatever the repository's are. */
const configured = (overrides: Record<string, unknown> = {}): Env => {
  const vars = { ...env, AUTH_RATE_LIMIT: limiter(true) };
  for (const [name, value] of Object.entries({
    MICROSOFT_365_CLIENT_ID: suiteId,
    MICROSOFT_DIRECTORY_CLIENT_ID: directoryId,
    MICROSOFT_DOCUMENTS_CLIENT_ID: documentsId,
    ...overrides,
  })) {
    Reflect.set(vars, name, value);
  }
  return vars;
};

/** A browser of its own: it keeps the cookie it was last given. */
const browser = (language = "en-GB,en;q=0.9", vars: Env = configured()) => {
  let cookie: string | undefined;
  return async (url: string, method = "GET"): Promise<Response> => {
    const response = await worker.fetch(
      new Request(url, {
        method,
        redirect: "manual",
        headers: {
          "accept-language": language,
          ...(cookie === undefined ? {} : { cookie }),
        },
      }),
      vars
    );
    const [set] = response.headers.getSetCookie();
    cookie = set === undefined ? cookie : set.split(";")[0];
    return response;
  };
};

const locationOf = (response: Response): URL => {
  const location = response.headers.get("location");
  if (location === null) {
    throw new Error(`Not sent on: ${response.status}`);
  }
  return new URL(location);
};

/** Microsoft's return from `consent` after an approval. */
const approved = (consent: URL): string => {
  const url = new URL(consent.searchParams.get("redirect_uri") ?? "");
  url.searchParams.set("admin_consent", "True");
  url.searchParams.set("tenant", "bbbbbbbb-0000-4000-8000-000000000001");
  url.searchParams.set("state", consent.searchParams.get("state") ?? "");
  return url.href;
};

/** Microsoft's return after a refusal, which says `admin_consent=True` too. */
const refused = (consent: URL): string => {
  const url = new URL(approved(consent));
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "<b>Call 555-0100</b>");
  return url.href;
};

/** The title of the page for an approval no pass of this browser's started. */
const reported = "Microsoft reported an approval";

/** A page that runs nothing, loads nothing but its own style and this host's fonts, and is never framed. */
const pagePolicy =
  /^default-src 'none'; style-src 'nonce-[0-9a-f-]{36}'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'$/u;

/** What a page says and where its links lead. */
const pageOf = async (response: Response) => {
  const html = await response.text();
  return {
    status: response.status,
    html,
    title: /<h1>(?<title>.*?)<\/h1>/u.exec(html)?.groups?.title,
    /** How each app stands. */
    apps: [...html.matchAll(/<b class="\w+">(?<text>.*?)<\/b>/gu)].map(
      ({ groups }) => groups?.text
    ),
    links: [...html.matchAll(/href="(?<href>.*?)"/gu)].map(
      ({ groups }) =>
        new URL((groups?.href ?? "").replaceAll("&amp;", "&"), link)
    ),
  };
};

const appAt = (consent: URL | undefined): string | null | undefined =>
  consent?.searchParams.get("client_id");

/** What a page's headers keep others from doing with it. */
const guards = ({ headers }: Response) => ({
  policy: pagePolicy.test(headers.get("content-security-policy") ?? ""),
  cached: headers.get("cache-control"),
  indexed: headers.get("x-robots-tag"),
  referrer: headers.get("referrer-policy"),
  sniffed: headers.get("x-content-type-options"),
  https: headers.has("strict-transport-security"),
});

describe("the Microsoft approval link", () => {
  const cores = fakeNamespace(["grasp-core-acme"]);

  afterEach(() => {
    vi.useRealTimers();
  });

  it("leads an admin through the four apps in their tenant, and ends on the last page", async () => {
    const go = browser();
    const opened = await go(microsoftApprovalLink("production", "Contoso.com"));
    const first = await pageOf(opened);
    const [button] = first.links;

    const signIn = locationOf(await go(button?.href ?? ""));
    const suite = locationOf(await go(approved(signIn)));
    const directory = locationOf(await go(approved(suite)));
    const documents = locationOf(await go(approved(directory)));
    const last = await pageOf(await go(approved(documents)));

    expect({
      opened: first.status,
      links: first.links.length,
      asked: [signIn, suite, directory, documents].map((consent) => [
        `${consent.origin}${consent.pathname}`,
        appAt(consent),
        consent.searchParams.get("redirect_uri"),
        [...consent.searchParams.keys()],
      ]),
      last: [last.status, last.title, last.apps, last.links],
    }).toStrictEqual({
      opened: 200,
      links: 1,
      asked: inOrder.map((id) => [
        "https://login.microsoftonline.com/contoso.com/adminconsent",
        id,
        callback,
        ["client_id", "redirect_uri", "state"],
      ]),
      last: [
        200,
        "You went through all four apps",
        ["Approved", "Approved", "Approved", "Approved"],
        [],
      ],
    });
  });

  it("says which app was refused, goes on with the rest, and comes back to it", async () => {
    const go = browser();
    const signIn = locationOf(await go(startAt));
    const suite = locationOf(await go(approved(signIn)));
    const refusal = await pageOf(await go(refused(suite)));
    const [again, next] = refusal.links;

    const documents = locationOf(await go(approved(next ?? signIn)));
    const left = await pageOf(await go(approved(documents)));
    const [leftAgain] = left.links;
    const done = await pageOf(await go(approved(leftAgain ?? signIn)));

    expect({
      tenant: signIn.pathname,
      title: refusal.title,
      apps: refusal.apps,
      offered: [appAt(again), appAt(next)],
      microsoftsWords: /555-0100|access_denied/u.test(refusal.html),
      afterNext: appAt(documents),
      left: [left.title, left.apps, left.links.map(appAt)],
      done: done.title,
    }).toStrictEqual({
      tenant: `/${tenantId}/adminconsent`,
      title: "The app “Microsoft\u00A0365” isn&#39;t approved yet",
      apps: ["Approved", "Not approved", "Still to do", "Still to do"],
      offered: [suiteId, directoryId],
      microsoftsWords: false,
      afterNext: documentsId,
      left: [
        "The app “Microsoft\u00A0365” isn&#39;t approved yet",
        ["Approved", "Not approved", "Approved", "Approved"],
        [suiteId],
      ],
      done: "You went through all four apps",
    });
  });

  it("offers every app still refused after the last one", async () => {
    const go = browser();
    const signIn = locationOf(await go(startAt));
    const first = await pageOf(await go(refused(signIn)));
    const [, suite] = first.links;
    const directory = locationOf(await go(approved(suite ?? signIn)));
    const documents = locationOf(await go(approved(directory)));
    // An answer that says neither is no approval.
    const unsaid = new URL(approved(documents));
    unsaid.searchParams.delete("admin_consent");

    const last = await pageOf(await go(unsaid.href));

    expect([last.title, last.links.map(appAt)]).toStrictEqual([
      "The app “Documents” isn&#39;t approved yet",
      [documentsId, env.ENTRA_CLIENT_ID],
    ]);
  });

  it("goes nowhere for a callback that isn't of this browser's pass", async () => {
    const go = browser();
    const consent = locationOf(await go(`${link}/start?tenant=contoso.com`));
    const other = browser();
    await other(startAt);
    const state = consent.searchParams.get("state") ?? "";
    const [header, payload = "", signature] = state.split(".");
    const changed = btoa(
      atob(payload).replace("contoso.com", "fabrikam.com")
    ).replace(/[=]+$/u, "");
    const withState = (value: string): string => {
      const url = new URL(approved(consent));
      url.searchParams.set("state", value);
      return url.href;
    };
    const unsigned = btoa(JSON.stringify({ alg: "none" })).replace(
      /[=]+$/u,
      ""
    );

    const responses = [
      await browser()(approved(consent)),
      await other(approved(consent)),
      await go(withState([header, changed, signature].join("."))),
      await go(withState(`${unsigned}.${payload}.`)),
      await go(`${approved(consent)}&state=${state}`),
      await go(`${callback}?admin_consent=True`),
      await go(`${callback}?error=access_denied`),
      await go(`${callback}?tenant=${tenantId}`),
    ];

    const pages = await Promise.all(
      responses.map(async (response) => {
        const { status, title, links } = await pageOf(response);
        return [
          status,
          title,
          links,
          response.headers.get("location"),
          response.headers.getSetCookie(),
        ];
      })
    );
    expect({
      refused: pages,
      // The pass itself is still there for its own return.
      own: appAt(locationOf(await go(approved(consent)))),
    }).toStrictEqual({
      refused: [
        ...responses.slice(0, -2).map(() => [200, reported, [], null, []]),
        [200, "This approval didn&#39;t go through", [], null, []],
        [400, "This approval can&#39;t go on", [], null, []],
      ],
      own: suiteId,
    });
  });

  it("says only what Microsoft reported for a return no pass started, and nothing the address carries", async () => {
    const crafted = new URL(callback);
    crafted.search = new URLSearchParams({
      tenant: tenantId,
      state: "forged-state",
      x: '"><script>alert(1)</script>',
    }).toString();
    const withAnswer = (answer: Record<string, string>): string => {
      const url = new URL(crafted);
      for (const [name, value] of Object.entries(answer)) {
        url.searchParams.set(name, value);
      }
      return url.href;
    };
    const microsoftsError = {
      error: "access_denied",
      error_description: "<b>Call 555-0100</b>",
    };

    const responses = await Promise.all(
      [
        withAnswer({ admin_consent: "True" }),
        withAnswer({ admin_consent: "true" }),
        withAnswer({ admin_consent: "True", ...microsoftsError }),
        withAnswer(microsoftsError),
        withAnswer({ admin_consent: "False" }),
        crafted.href,
      ].map(async (url) => await browser()(url))
    );
    const pages = await Promise.all(responses.map(pageOf));

    const approval = [200, reported];
    const failure = [200, "This approval didn&#39;t go through"];
    const invalid = [400, "This approval can&#39;t go on"];
    expect({
      pages: pages.map(({ status, title }) => [status, title]),
      links: pages.flatMap(({ links }) => links),
      repeated: pages.some(({ html }) =>
        /cccccccc|forged|script|alert|555-0100|access_denied/u.test(html)
      ),
      sentOn: responses.map(({ headers }) => headers.get("location")),
      cookies: responses.flatMap(({ headers }) => headers.getSetCookie()),
      guarded: new Set(responses.map(guards).map(({ policy }) => policy)),
    }).toStrictEqual({
      pages: [approval, approval, failure, failure, invalid, invalid],
      links: [],
      repeated: false,
      sentOn: responses.map(() => null),
      cookies: [],
      guarded: new Set([true]),
    });
  });

  it("keeps a pass's secret in a cookie only this host is sent, and every page from being framed, cached, indexed or run in", async () => {
    const go = browser();
    const opened = await go(`${link}?tenant=${tenantId}`);
    const started = await go(startAt);
    const refusal = await go(refused(locationOf(started)));

    const guarded = {
      policy: true,
      cached: "no-store",
      indexed: "noindex",
      referrer: "no-referrer",
      sniffed: "nosniff",
      https: true,
    };
    expect({
      pages: [opened, refusal].map(guards),
      sentOn: [
        started.headers.get("cache-control"),
        started.headers.get("referrer-policy"),
      ],
      cookies: started.headers.getSetCookie(),
      others: [opened, refusal].flatMap(({ headers }) =>
        headers.getSetCookie()
      ),
    }).toStrictEqual({
      pages: [guarded, guarded],
      sentOn: ["no-store", "no-referrer"],
      cookies: [
        expect.stringMatching(
          /^__Host-microsoft-approval=[\w-]{43}; Max-Age=86400; Path=\/; Secure; HttpOnly; SameSite=Lax$/u
        ),
      ],
      others: [],
    });
  });

  it("serves its pages' fonts for good, outside the sign-in limit, and nothing else beside them", async () => {
    const { html } = await pageOf(
      await browser()(`${link}?tenant=${tenantId}`)
    );
    const fonts = [...html.matchAll(/url\("(?<path>.*?)"\)/gu)].map(
      ({ groups }) => new URL(groups?.path ?? "", link).href
    );
    const flooded = browser(
      "en",
      configured({ AUTH_RATE_LIMIT: limiter(false) })
    );
    const statusesOf = async (urls: string[], method?: string) =>
      await Promise.all(
        urls.map(async (url) => {
          const { status } = await flooded(url, method);
          return status;
        })
      );
    const served = await Promise.all(
      fonts.map(async (font) => {
        const response = await flooded(font);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return [
          response.status,
          new TextDecoder().decode(bytes.subarray(0, 4)),
          response.headers.get("content-type"),
          response.headers.get("cache-control"),
          response.headers.get("x-content-type-options"),
        ];
      })
    );
    const folder = new URL(".", fonts[0]).href;

    expect({
      origins: new Set(fonts.map((font) => new URL(font).origin)),
      served,
      posted: await statusesOf(fonts, "POST"),
      others: await statusesOf([
        folder,
        `${folder}geist.css`,
        `${folder}OFL.txt`,
        `${folder}geist-mono-common.woff2`,
        `${link}/fonts/geist-common.woff2`,
      ]),
    }).toStrictEqual({
      origins: new Set([relay]),
      served: Array.from({ length: 4 }, () => [
        200,
        "wOF2",
        "font/woff2",
        "public, max-age=31536000, immutable",
        "nosniff",
      ]),
      posted: [405, 405, 405, 405],
      others: [404, 404, 404, 404, 404],
    });
  });

  it("starts with the link's tenant alone, whatever else the link carries", async () => {
    const { links } = await pageOf(
      await browser()(`${link}?x=%22%3E1&tenant=Contoso.COM&state=forged`)
    );

    expect(links.map(({ href }) => href)).toStrictEqual([
      `${link}/start?tenant=contoso.com`,
    ]);
  });

  it("ends a pass a day after it started, however late its last step was", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const go = browser();
    const signIn = locationOf(await go(startAt));

    vi.setSystemTime(startedAt + day - 60_000);
    const suite = locationOf(await go(approved(signIn)));
    vi.setSystemTime(startedAt + day + 1000);
    const late = await pageOf(await go(approved(suite)));

    expect([appAt(suite), late.status, late.title, late.links]).toStrictEqual([
      suiteId,
      200,
      reported,
      [],
    ]);
  });

  it("goes on only with the last pass a browser started", async () => {
    const go = browser();
    const before = locationOf(await go(`${link}/start?tenant=contoso.com`));
    const after = locationOf(await go(`${link}/start?tenant=fabrikam.com`));

    const stale = await pageOf(await go(approved(before)));
    const next = locationOf(await go(approved(after)));

    expect({
      stale: [stale.status, stale.title, stale.links],
      next: [next.pathname, appAt(next)],
    }).toStrictEqual({
      stale: [200, reported, []],
      next: ["/fabrikam.com/adminconsent", suiteId],
    });
  });

  it("is not served on an organization's host, whose core gets the request", async () => {
    const admin = await routerKeyAdmin();
    const keyId = await admin.create(testRouterKey);
    await mapHost("acme.joingrasp.app", {
      clientId: "acme",
      script: "grasp-core-acme",
      generation: 1,
    });
    const urls = [
      "",
      "/start",
      "/callback",
      "/fonts/1.9.1/geist-common.woff2",
    ].map(
      (path) =>
        `https://acme.joingrasp.app/microsoft/approve${path}?tenant=${tenantId}`
    );
    try {
      const responses = await Promise.all(
        urls.map(async (url) => await browser()(url))
      );

      expect({
        received: cores.received.map(({ url }) => url).toSorted(),
        cookies: responses.flatMap(({ headers }) => headers.getSetCookie()),
        sentOn: responses.map(({ headers }) => headers.get("location")),
      }).toStrictEqual({
        received: urls.toSorted(),
        cookies: [],
        sentOn: urls.map(() => null),
      });
    } finally {
      await admin.delete(keyId);
    }
  });

  it("says a link without one domain or tenant ID is incomplete, and starts nothing", async () => {
    const go = browser();
    const refusedTenants = [
      "",
      "common",
      "organizations",
      "consumers",
      "contoso",
      "contoso.com/oauth2",
      "contoso.com?client_id=x",
      "..",
      "//evil.example",
      '"><script>alert(1)</script>',
      `${tenantId}0`,
    ].map((tenant) => `tenant=${encodeURIComponent(tenant)}`);
    const queries = [
      "",
      ...refusedTenants,
      "tenant=a.example&tenant=b.example",
    ];

    const pages = await Promise.all(
      queries.flatMap((query) =>
        [link, `${link}/start`].map(
          async (path) => await pageOf(await go(`${path}?${query}`))
        )
      )
    );

    expect({
      statuses: new Set(pages.map(({ status }) => status)),
      titles: new Set(pages.map(({ title }) => title)),
      script: pages.some(({ html }) => html.includes("<script")),
    }).toStrictEqual({
      statuses: new Set([400]),
      titles: new Set(["This link is incomplete"]),
      script: false,
    });
  });

  it("starts nothing while an app's ID is missing", async () => {
    const pages = await Promise.all(
      ["", "not-an-id"].flatMap((id) =>
        ["", "/start", "/callback"].map(async (path) => {
          const go = browser(
            "en",
            configured({ MICROSOFT_DOCUMENTS_CLIENT_ID: id })
          );
          const { status, title } = await pageOf(await go(`${link}${path}`));
          return [status, title];
        })
      )
    );

    expect(pages).toStrictEqual(
      pages.map(() => [503, "This page isn&#39;t set up yet"])
    );
  });

  it("speaks the browser's language of the product's five, and English to any other", async () => {
    const spoken = await Promise.all(
      [
        "nl-NL,nl;q=0.9,en;q=0.8",
        "it, en;q=0.5, NL;q=0.7",
        "de-CH",
        "es-419,es;q=0.9",
        "fr-BE,nl;q=0.9",
        "en-US,en;q=0.9,nl;q=0.8",
        "nl;q=0, en;q=0.1",
        "it",
        "",
      ].map(async (language) => {
        const { html, title } = await pageOf(
          await browser(language)(`${link}?tenant=${tenantId}`)
        );
        return [/lang="(?<lang>\w+)"/u.exec(html)?.groups?.lang, title];
      })
    );
    const go = browser("nl");
    const signIn = locationOf(await go(startAt));
    const refusal = await pageOf(await go(refused(signIn)));

    const dutch = ["nl", "Keur Grasp goed voor je bedrijf"];
    const english = ["en", "Approve Grasp for your company"];
    expect({ spoken, refusal: refusal.title }).toStrictEqual({
      spoken: [
        dutch,
        dutch,
        ["de", "Grasp für Ihr Unternehmen genehmigen"],
        ["es", "Aprueba Grasp para tu empresa"],
        ["fr", "Approuvez Grasp pour votre entreprise"],
        english,
        english,
        english,
        english,
      ],
      refusal: "De app ‘Inloggen’ is nog niet goedgekeurd",
    });
  });

  it("only answers a GET, within the sign-in limit", async () => {
    const flooded = browser(
      "en",
      configured({ AUTH_RATE_LIMIT: limiter(false) })
    );

    const responses = [
      await browser()(startAt, "POST"),
      await flooded(startAt),
    ];

    expect(responses.map(({ status }) => status)).toStrictEqual([405, 429]);
  });
});
