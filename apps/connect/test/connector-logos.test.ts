import { catalogLogoUrl } from "@grasp-os/shared/connect";
import type { Catalog } from "@grasp-os/shared/connect";
import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { logoDomainOf } from "../src/logo-dev.ts";
import { forgetCatalogLogos } from "../src/logos.ts";
import { vendorServers } from "../vendor-servers.ts";
import { connectWith, outcome } from "./connect.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import {
  addLinear,
  admin,
  dns,
  generatedConnector,
  mcpInternet,
  sent,
  servers,
} from "./mcp-connectors-harness.ts";

// The logos of the built-ins and of connectors made from a URL
// (src/logo-dev.ts), from logo.dev by their server's domain, with Grasp's
// secret key: only through logo.dev's API, downloaded only from its image
// host without the key, and only for a connector of the release or one the
// deployment holds. Without the key, or
// where logo.dev has none, the connector has the icon the domain's website
// serves; without that either, none, and the page draws its first letter.
// logo.dev and the websites are outside systems: faked here.

mcpInternet();

/** Grasp's logo.dev secret key, as the tests' connect holds it. */
const logoDevKey = "sk_test-logo-dev-key";

/** Connect with logo.dev's key. */
const withKey = () => connectWith({ LOGO_DEV_SECRET_KEY: logoDevKey });

const api = "https://api.logo.dev";
const images = "https://img.logo.dev";

/**
 * A company's server like Linear's, at a host on a public domain whose
 * subdomain names a tenant: what an admin adds by its URL here.
 */
const vendorServer = linearMcpFake("https://acme-mna.mcp.vendor-logos.com");

/** The domain logo.dev is asked for: the server's registrable domain. */
const serverDomain = "vendor-logos.com";

/** A request one of logo.dev's fakes got: its address, key and redirect mode. */
interface Asked {
  url: string;
  authorization: string | null;
  redirect: Request["redirect"];
}

let lookups: Asked[] = [];
let downloads: Asked[] = [];

const askedOf = (request: Request): Asked => ({
  url: request.url,
  authorization: request.headers.get("authorization"),
  redirect: request.redirect,
});

/** logo.dev's lookup answering `answer` for every domain. */
const lookupAnswers = (answer: () => Response): void => {
  servers.set(api, (request) => {
    lookups.push(askedOf(request));
    return answer();
  });
};

/** A lookup's answer: the logo's signed download address. */
const found = (url = `${images}/assets/sealed-token`): Response =>
  Response.json({
    data: { object: "image", kind: "logo", status: "ready", url, etag: "e1" },
    metadata: {},
  });

/** logo.dev's image host answering `answer`. */
const imagesAnswer = (answer: () => Response): void => {
  servers.set(images, (request) => {
    downloads.push(askedOf(request));
    return answer();
  });
};

/** The smallest PNG there is: a signature and a one-pixel image. */
const pngLogo = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
  ),
  (char) => char.codePointAt(0) ?? 0
);

const png = () =>
  new Response(pngLogo, { headers: { "content-type": "image/png" } });

/** A favicon of one image: its header, and that image's directory entry. */
const icoLogo = Uint8Array.of(0, 0, 1, 0, 1, 0, ...new Uint8Array(16));

const ico = () =>
  new Response(icoLogo, { headers: { "content-type": "image/x-icon" } });

const site = `https://${serverDomain}`;
const touchIcon = `${site}/apple-touch-icon.png`;
const favicon = `${site}/favicon.ico`;
const homepage = `${site}/`;

/**
 * The website at `origin` answering each path of `answers`, and 404 with a
 * page for any other, as websites do.
 */
const siteAnswers = (
  answers: Record<string, () => Response>,
  origin = site
): void => {
  servers.set(
    origin,
    (request) =>
      answers[new URL(request.url).pathname]?.() ??
      new Response("<!doctype html><title>Not found</title>", {
        status: 404,
        headers: { "content-type": "text/html" },
      })
  );
};

/** A homepage whose head holds `head`. */
const page = (head: string) => () =>
  new Response(
    `<!doctype html><html><head><title>Vendor</title>${head}</head><body></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );

/** A comment of `bytes` bytes, as a page pads its head. */
const padding = (bytes: number) =>
  new TextEncoder().encode(`<!--${" ".repeat(bytes - 7)}-->`);

/** A redirect to `location`, as a website sends one. */
const redirected =
  (location: string, status = 308) =>
  () =>
    new Response("Redirecting...", { status, headers: { location } });

const encoded = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A connector made from a URL, at {@link vendorServer}: its ID. */
const added = async (): Promise<string> => {
  vendorServer.reset();
  servers.set(
    vendorServer.origin,
    async (request) => await vendorServer.handle(request)
  );
  dns.set(new URL(vendorServer.origin).hostname, ["34.120.10.3"]);
  return await addLinear(admin(), vendorServer.url, "Vendor");
};

/** The logo of the connector `id`, as connect with logo.dev's key has it. */
const logoOf = async (id: string) =>
  await withKey().catalogLogo({ source: "connector", id });

/** Each connector entry's logo, by its ID. */
const logosOf = ({ entries }: Catalog) =>
  Object.fromEntries(
    entries
      .filter(({ source }) => source === "connector")
      .map(({ id, logo }) => [id, logo])
  );

/** Requests that left connect for anywhere but the server added. */
const sentElsewhere = () =>
  sent.filter(({ url }) => !url.startsWith(vendorServer.origin));

/** Where connect asked for a logo but at logo.dev, in order. */
const askedOfSites = (): string[] =>
  sentElsewhere()
    .map(({ url }) => url)
    .filter((url) => !url.startsWith(api) && !url.startsWith(images));

/** The logo of the connector `id`, as connect without logo.dev's key has it. */
const siteLogoOf = async (id: string) =>
  await exports.default.catalogLogo({ source: "connector", id });

/** One minute, connect's cool-down after a lookup that didn't come. */
const minute = 60_000;

/** Moves connect's clock on by `ms`, as time passing does. */
const later = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};

describe("a connector's logo from logo.dev", () => {
  beforeEach(() => {
    // Each test asks afresh, as a new isolate would.
    forgetCatalogLogos();
    lookups = [];
    downloads = [];
    lookupAnswers(() => found());
    imagesAnswer(png);
  });

  describe("a connector made from a URL", () => {
    it("names its logo on the deployment's own origin, with logo.dev's key or without, as each built-in does whose server is on a public domain", async () => {
      const id = await added();
      const logos = {
        ...Object.fromEntries(
          vendorServers.map(({ name }) => [
            name,
            catalogLogoUrl("connector", name),
          ])
        ),
        // At `.test` hosts, under no public suffix.
        "sample-tracker": null,
        "sample-chat": null,
        "sample-notes": null,
        "sample-lookup": null,
        "sample-outreach": null,
        "sample-wiki": null,
        [id]: catalogLogoUrl("connector", id),
      };
      expect(logosOf(await withKey().catalog())).toStrictEqual(logos);
      expect(logosOf(await exports.default.catalog())).toStrictEqual(logos);
      // Naming it asks nobody for it.
      expect(sentElsewhere()).toStrictEqual([]);
    });

    it("has logo.dev's logo for its server's domain: looked up with the key, downloaded without it, never redirected", async () => {
      const id = await added();
      await expect(logoOf(id)).resolves.toStrictEqual({
        contentType: "image/png",
        bytes: pngLogo,
      });
      const lookup = new URL(`${api}/v2/brands/logo`);
      lookup.searchParams.set("domain", serverDomain);
      expect(lookups).toStrictEqual([
        {
          url: lookup.href,
          authorization: `Bearer ${logoDevKey}`,
          redirect: "manual",
        },
      ]);
      expect(downloads).toStrictEqual([
        {
          url: `${images}/assets/sealed-token?size=256&format=png`,
          authorization: null,
          redirect: "manual",
        },
      ]);
      // Kept: asked again, logo.dev isn't.
      await logoOf(id);
      expect([lookups.length, downloads.length]).toStrictEqual([1, 1]);
      // Its website isn't asked for what logo.dev has.
      expect(askedOfSites()).toStrictEqual([]);
    });

    it("has none where logo.dev has none, and isn't asked again for it", async () => {
      const id = await added();
      lookupAnswers(() =>
        Response.json({ data: { status: "not_found" } }, { status: 404 })
      );
      await expect(logoOf(id)).resolves.toBeNull();
      await expect(logoOf(id)).resolves.toBeNull();
      expect(lookups).toHaveLength(1);
      expect(downloads).toStrictEqual([]);
    });

    it("has none where logo.dev takes no such domain, and isn't asked again for it", async () => {
      const id = await added();
      lookupAnswers(() =>
        Response.json({ error: { code: "invalid_request" } }, { status: 400 })
      );
      await expect(logoOf(id)).resolves.toBeNull();
      await expect(logoOf(id)).resolves.toBeNull();
      expect(lookups).toHaveLength(1);
    });

    it("has none while logo.dev is indexing it, refuses the key or doesn't answer, and is asked again only after a cool-down", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const id = await added();
      const answers = [
        () =>
          Response.json({ data: { status: "not_indexed" } }, { status: 202 }),
        () => Response.json({ msg: "Unauthorized" }, { status: 401 }),
        () =>
          Response.json(
            { error: { code: "insufficient_credits" } },
            { status: 402 }
          ),
        () => new Response("refused", { status: 403 }),
        () => new Response("busy", { status: 429 }),
        () => new Response("down", { status: 503 }),
      ];
      for (const answer of answers) {
        lookupAnswers(answer);
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
        later(minute - 1);
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
        later(1);
      }
      // Each asked once, then not again until its minute had passed.
      expect(lookups).toHaveLength(answers.length);
      lookupAnswers(() => found());
      await expect(logoOf(id)).resolves.not.toBeNull();
    });

    it("cools down as long as logo.dev asks, within half a minute and five", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const id = await added();
      const waits = [
        [{ "retry-after": "30" }, 30_000],
        [{ "ratelimit-reset": "120" }, 120_000],
        [{ "retry-after": "3600" }, 5 * minute],
        [{ "retry-after": "1" }, 30_000],
        [{ "retry-after": "soon" }, minute],
      ] as const;
      const asked: number[] = [];
      for (const [headers, wait] of waits) {
        lookupAnswers(() => new Response("busy", { status: 429, headers }));
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await logoOf(id);
        later(wait - 1);
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await logoOf(id);
        asked.push(lookups.length);
        later(1);
      }
      expect(asked).toStrictEqual([1, 2, 3, 4, 5]);
    });

    it("is looked up by one request at a time: another meanwhile has none, and makes no lookup of its own", async () => {
      const id = await added();
      const gate = { held: true };
      lookupAnswers(() => found());
      const answer = servers.get(api);
      servers.set(api, async (request) => {
        while (gate.held) {
          // oxlint-disable-next-line no-await-in-loop -- until let go
          await scheduler.wait(5);
        }
        return (await answer?.(request)) ?? new Response(null, { status: 500 });
      });
      const first = logoOf(id);
      while (
        lookups.length === 0 &&
        sent.every(({ url }) => !url.startsWith(api))
      ) {
        // oxlint-disable-next-line no-await-in-loop -- until it is asked
        await scheduler.wait(5);
      }
      await expect(logoOf(id)).resolves.toBeNull();
      gate.held = false;
      await expect(first).resolves.not.toBeNull();
      expect(lookups).toHaveLength(1);
    });

    it("is downloaded only from logo.dev's image host over https", async () => {
      const id = await added();
      const elsewhere = [
        "https://attacker.example/assets/sealed-token",
        "http://img.logo.dev/assets/sealed-token",
        "https://someone@img.logo.dev/assets/sealed-token",
        "https://img.logo.dev/other/sealed-token",
        "https://img.logo.dev/assets/",
        "not an address",
      ];
      for (const url of elsewhere) {
        forgetCatalogLogos();
        lookupAnswers(() => found(url));
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
      }
      expect(downloads).toStrictEqual([]);
      // Nothing else is asked but the website, for each answer refused.
      expect(new Set(askedOfSites())).toStrictEqual(
        new Set([touchIcon, favicon, homepage])
      );
    });

    it("is served as each raster image type its own bytes say it is, whatever type its host sends", async () => {
      const id = await added();
      const byType = {
        "image/png": pngLogo,
        "image/jpeg": Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0x10),
        "image/gif": encoded("GIF89a\u0001\u0000\u0001\u0000"),
        "image/webp": encoded("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "),
        "image/x-icon": icoLogo,
      };
      const served = [];
      for (const [type, bytes] of Object.entries(byType)) {
        forgetCatalogLogos();
        imagesAnswer(
          () => new Response(bytes, { headers: { "content-type": "image/*" } })
        );
        // oxlint-disable-next-line no-await-in-loop -- each type in turn, fetched afresh
        const logo = await logoOf(id);
        served.push([type, logo?.contentType ?? null]);
      }
      expect(served).toStrictEqual(
        Object.keys(byType).map((type) => [type, type])
      );
    });

    it("is kept a day, then looked up again", async () => {
      const id = await added();
      vi.useFakeTimers({ toFake: ["Date"] });
      await logoOf(id);
      later(24 * 60 * minute - 1);
      await logoOf(id);
      const withinDay = lookups.length;
      later(1);
      await logoOf(id);
      expect([withinDay, lookups.length]).toStrictEqual([1, 2]);
    });

    it("is served only as a raster image its own bytes say it is", async () => {
      const id = await added();
      const answers = [
        () =>
          new Response(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            { headers: { "content-type": "image/png" } }
          ),
        () =>
          new Response("<html><script>alert(1)</script></html>", {
            headers: { "content-type": "image/png" },
          }),
        () =>
          new Response(new Uint8Array(300 * 1024), {
            headers: { "content-type": "image/png" },
          }),
        // An ICO of no images, and one cut off in its directory.
        () =>
          new Response(Uint8Array.of(0, 0, 1, 0, 0, 0, ...new Uint8Array(16))),
        () => new Response(Uint8Array.of(0, 0, 1, 0, 1, 0)),
        () => Response.redirect(`https://attacker.example/logo.png`, 302),
      ];
      for (const answer of answers) {
        forgetCatalogLogos();
        imagesAnswer(answer);
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
      }
      expect(
        sentElsewhere().filter(({ url }) => url.startsWith("https://attacker."))
      ).toStrictEqual([]);
    });

    it("has none from a lookup that isn't logo.dev's answer", async () => {
      const id = await added();
      for (const answer of [
        () => new Response("not json"),
        () => Response.json({ data: {} }),
        () => new Response("x".repeat(128 * 1024)),
      ]) {
        forgetCatalogLogos();
        lookupAnswers(answer);
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
      }
      expect(downloads).toStrictEqual([]);
    });
  });

  describe("a built-in of the release", () => {
    it("has the logo of its server's domain, or of its brand's where its catalog entry names that one, before anyone connected it", async () => {
      const ids = ["miro", "todoist"];
      const logos = [];
      for (const id of ids) {
        // oxlint-disable-next-line no-await-in-loop -- each ID in turn
        logos.push(await logoOf(id));
      }
      expect(logos).toStrictEqual(
        ids.map(() => ({ contentType: "image/png", bytes: pngLogo }))
      );
      // Miro's server is at mcp.miro.com, Todoist's at ai.todoist.net.
      expect(
        lookups.map(({ url }) => new URL(url).searchParams.get("domain"))
      ).toStrictEqual(["miro.com", "todoist.com"]);
    });

    it("has the icon its brand's website serves without logo.dev's key, and its server's domain is never asked", async () => {
      siteAnswers({ "/apple-touch-icon.png": png }, "https://todoist.com");
      sent.length = 0;
      await expect(siteLogoOf("todoist")).resolves.toStrictEqual({
        contentType: "image/png",
        bytes: pngLogo,
      });
      expect(askedOfSites()).toStrictEqual([
        "https://todoist.com/apple-touch-icon.png",
      ]);
    });
  });

  describe("the icon its domain's website serves", () => {
    it("is its logo without logo.dev's key: the touch icon, asked once with nothing of the deployment's", async () => {
      const id = await added();
      siteAnswers({ "/apple-touch-icon.png": png, "/favicon.ico": ico });
      const logo = { contentType: "image/png", bytes: pngLogo };
      await expect(siteLogoOf(id)).resolves.toStrictEqual(logo);
      await expect(siteLogoOf(id)).resolves.toStrictEqual(logo);
      expect(sentElsewhere()).toStrictEqual([
        { url: touchIcon, headers: { accept: "image/*" }, body: "" },
      ]);
    });

    it("is the favicon where it has no touch icon", async () => {
      const id = await added();
      siteAnswers({ "/favicon.ico": ico });
      await expect(siteLogoOf(id)).resolves.toStrictEqual({
        contentType: "image/x-icon",
        bytes: icoLogo,
      });
      expect(askedOfSites()).toStrictEqual([touchIcon, favicon]);
    });

    it("is its logo where logo.dev has none, or none now, without asking logo.dev any more often", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const id = await added();
      siteAnswers({ "/favicon.ico": ico });
      for (const status of [404, 202, 503]) {
        forgetCatalogLogos();
        lookups = [];
        lookupAnswers(() => Response.json({}, { status }));
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        const logos = [await logoOf(id), await logoOf(id)];
        expect(logos.map((logo) => logo?.contentType)).toStrictEqual([
          "image/x-icon",
          "image/x-icon",
        ]);
        expect(lookups).toHaveLength(1);
      }
      // Once logo.dev has it, its logo takes the icon's place.
      later(minute);
      lookupAnswers(() => found());
      await expect(logoOf(id)).resolves.toMatchObject({
        contentType: "image/png",
      });
    });

    it("is followed through two redirects on its own domain, no more", async () => {
      const id = await added();
      const www = `https://www.${serverDomain}`;
      siteAnswers({
        "/apple-touch-icon.png": redirected(`${www}/one`, 301),
        "/favicon.ico": redirected(`${www}/two`, 302),
      });
      siteAnswers(
        {
          "/one": redirected("/two", 307),
          "/two": redirected("/three"),
          "/three": png,
        },
        www
      );
      await expect(siteLogoOf(id)).resolves.toMatchObject({
        contentType: "image/png",
      });
      expect(askedOfSites()).toStrictEqual([
        touchIcon,
        `${www}/one`,
        `${www}/two`,
        favicon,
        `${www}/two`,
        `${www}/three`,
      ]);
    });

    it("is never followed off its domain, off https, to another port, or to a private, metadata or address-carrying host", async () => {
      const id = await added();
      const elsewhere = [
        "https://evil.com/icon.png",
        `https://${serverDomain}.evil.com/icon.png`,
        `https://evil${serverDomain}/icon.png`,
        `http://www.${serverDomain}/icon.png`,
        `https://www.${serverDomain}:8443/icon.png`,
        `https://someone@www.${serverDomain}/icon.png`,
        `https://169-254-169-254.${serverDomain}/icon.png`,
        `https://10.0.0.1.${serverDomain}/icon.png`,
        "https://10.0.0.1/icon.png",
        "https://127.0.0.1/icon.png",
        "https://[::1]/icon.png",
        "https://169.254.169.254/latest/meta-data/",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://localhost/icon.png",
        "//evil.com/icon.png",
        "data:image/png;base64,iVBORw0KGgo=",
        "https://",
      ];
      for (const location of elsewhere) {
        forgetCatalogLogos();
        sent.length = 0;
        siteAnswers({
          "/apple-touch-icon.png": redirected(location),
          "/favicon.ico": redirected(location, 302),
          "/": redirected(location, 301),
        });
        // oxlint-disable-next-line no-await-in-loop -- each address in turn
        await expect(siteLogoOf(id)).resolves.toBeNull();
        expect({ location, asked: askedOfSites() }).toStrictEqual({
          location,
          asked: [touchIcon, favicon, homepage],
        });
      }
    });

    it("checks the second redirect as it does the first", async () => {
      const id = await added();
      const www = `https://www.${serverDomain}`;
      siteAnswers({ "/apple-touch-icon.png": redirected(`${www}/icon.png`) });
      siteAnswers(
        { "/icon.png": redirected("https://evil.com/icon.png") },
        www
      );
      await expect(siteLogoOf(id)).resolves.toBeNull();
      expect(askedOfSites()).toStrictEqual([
        touchIcon,
        `${www}/icon.png`,
        favicon,
        homepage,
      ]);
    });

    it("is the one its homepage declares where neither path has one, relative to where the page is", async () => {
      const id = await added();
      const www = `https://www.${serverDomain}`;
      siteAnswers({ "/": redirected(`${www}/en/`) });
      siteAnswers(
        {
          "/en/": page(
            `<link rel="icon" href="/favicon/favicon.ico" sizes="any"/>
             <link rel="icon" href="/favicon/favicon-96x96.png" sizes="96x96" type="image/png"/>
             <link rel="icon" href="/favicon/favicon.svg" type="image/svg+xml"/>
             <link rel="apple-touch-icon" href="/favicon/apple-touch-icon.png" sizes="180x180"/>`
          ),
          "/favicon/apple-touch-icon.png": png,
        },
        www
      );
      const logo = { contentType: "image/png", bytes: pngLogo };
      await expect(siteLogoOf(id)).resolves.toStrictEqual(logo);
      await expect(siteLogoOf(id)).resolves.toStrictEqual(logo);
      expect(sentElsewhere()).toStrictEqual([
        { url: touchIcon, headers: { accept: "image/*" }, body: "" },
        { url: favicon, headers: { accept: "image/*" }, body: "" },
        { url: homepage, headers: { accept: "text/html" }, body: "" },
        { url: `${www}/en/`, headers: { accept: "text/html" }, body: "" },
        {
          url: `${www}/favicon/apple-touch-icon.png`,
          headers: { accept: "image/*" },
          body: "",
        },
      ]);
    });

    it("is the best its homepage declares: a touch icon, the largest, then an icon that is no ICO, never an SVG", async () => {
      const id = await added();
      const heads = [
        [
          `<link rel="icon" href="/512.png" sizes="512x512">
           <link rel="apple-touch-icon" href="/120.png" sizes="120x120">
           <link rel="apple-touch-icon" href="/180.png" sizes="152x152 180x180">`,
          "/180.png",
        ],
        [
          `<link rel="icon" href="/any.ico" sizes="256x256">
           <link rel="icon" href="/vector.svg">
           <link rel="icon" href="/vector" type="image/svg+xml">
           <LINK REL="Shortcut Icon" HREF="/32.png" SIZES="32X32">`,
          "/32.png",
        ],
        [`<link rel="icon" href="/only.ico">`, "/only.ico"],
        // Its address as HTML writes it, under the page's own base.
        [
          `<base href="/static/"><link rel=icon href="icon.png?a=1&amp;b=2">`,
          "/static/icon.png?a=1&b=2",
        ],
        // Not in its markup: a script's text, a comment, its body.
        [
          `<script>"<link rel='icon' href='/script.png'>"</script>
           <!-- <link rel="icon" href="/comment.png"> -->
           <link rel="mask-icon" href="/mask.png">
           <link rel="icon" href="/real.png"></head>
           <body><link rel="apple-touch-icon" href="/body.png">`,
          "/real.png",
        ],
      ] as const;
      const asked = [];
      for (const [head] of heads) {
        forgetCatalogLogos();
        sent.length = 0;
        siteAnswers({ "/": page(head) });
        // oxlint-disable-next-line no-await-in-loop -- each page in turn
        await siteLogoOf(id);
        asked.push(askedOfSites().slice(3));
      }
      expect(asked).toStrictEqual(heads.map(([, path]) => [`${site}${path}`]));
    });

    it("is never asked for where its homepage declares it off its domain, off https, or at an address of its own", async () => {
      const id = await added();
      const hostile = [
        "http://169.254.169.254/latest/meta-data",
        "https://169.254.169.254/latest/meta-data",
        "https://metadata.google.internal/computeMetadata/v1/",
        "https://evil.example/track.png",
        "https://evil.com/track.png",
        "//evil.com/track.png",
        "https&colon;//evil.com/track.png",
        `http://${serverDomain}/icon.png`,
        `https://${serverDomain}:8443/icon.png`,
        `https://someone@${serverDomain}/icon.png`,
        `https://10.0.0.1.${serverDomain}/icon.png`,
        "https://10.0.0.8/icon.png",
        "https://[::1]/icon.png",
        "https://localhost/icon.png",
        "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
        "data:image/png;base64,iVBORw0KGgo=",
        "ftp://evil.com/icon.png",
      ];
      const heads = [
        ...hostile.map(
          (href) =>
            `<link rel="apple-touch-icon" href="${href}"><link rel="icon" href="${href}">`
        ),
        // Through the page's base, too.
        `<base href="https://evil.com/"><link rel="icon" href="/icon.png">`,
      ];
      for (const head of heads) {
        forgetCatalogLogos();
        sent.length = 0;
        siteAnswers({ "/": page(head) });
        // oxlint-disable-next-line no-await-in-loop -- each page in turn
        await expect(siteLogoOf(id)).resolves.toBeNull();
        expect({ head, asked: askedOfSites() }).toStrictEqual({
          head,
          asked: [touchIcon, favicon, homepage],
        });
      }
    });

    it("is held to the same rules where its homepage declares it: its redirects, and its own bytes", async () => {
      const id = await added();
      const answers = [
        redirected("https://evil.com/icon.png"),
        redirected("https://10.0.0.8/icon.png"),
        () =>
          new Response(
            '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            { headers: { "content-type": "image/png" } }
          ),
        page(""),
      ];
      for (const answer of answers) {
        forgetCatalogLogos();
        sent.length = 0;
        siteAnswers({
          "/": page('<link rel="icon" href="/icon.png">'),
          "/icon.png": answer,
        });
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(siteLogoOf(id)).resolves.toBeNull();
        expect(askedOfSites()).toStrictEqual([
          touchIcon,
          favicon,
          homepage,
          `${site}/icon.png`,
        ]);
      }
    });

    it("is read of its homepage's head within 64 KB, and no further", async () => {
      const id = await added();
      const kilobyte = 1024;

      const link = new TextEncoder().encode(
        '<link rel="icon" href="/icon.png">'
      );
      const headEnd = new TextEncoder().encode("</head><body>");
      const read = async (first: Uint8Array[]) => {
        forgetCatalogLogos();
        let chunks = 0;
        let cancelled = false;
        // A page that never ends.
        const endless = new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              controller.enqueue(first[chunks] ?? padding(kilobyte));
              chunks += 1;
            },
            cancel: () => {
              cancelled = true;
            },
          },
          { highWaterMark: 0 }
        );
        siteAnswers({
          "/": () =>
            new Response(endless, { headers: { "content-type": "text/html" } }),
          "/icon.png": png,
        });
        const logo = await siteLogoOf(id);
        return { found: logo !== null, cancelled, chunks };
      };
      const early = await read([link, headEnd]);
      const within = await read([padding(60 * kilobyte), link]);
      const beyond = await read([padding(64 * kilobyte), link]);
      // Cut off in the middle of its tag.
      const across = await read([padding(64 * kilobyte - 10), link]);
      // One chunk far over what is read of it.
      const whole = await read([
        new Uint8Array([...padding(kilobyte * kilobyte), ...link]),
      ]);
      expect(
        [early, within, beyond, across, whole].map(
          ({ found: has, cancelled }) => ({ has, cancelled })
        )
      ).toStrictEqual([
        { has: true, cancelled: true },
        { has: true, cancelled: true },
        { has: false, cancelled: true },
        { has: false, cancelled: true },
        { has: false, cancelled: true },
      ]);
      // Its head's end, not the cap, ended the first; the cap the others.
      expect(early.chunks).toBeLessThan(10);
      expect(within.chunks).toBeLessThan(10);
      expect([beyond.chunks, across.chunks, whole.chunks]).toStrictEqual([
        1, 2, 1,
      ]);
    });

    it("is none where its homepage isn't one, and asked for again after a cool-down where the page breaks off", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const id = await added();
      const link = '<link rel="icon" href="/icon.png">';
      for (const type of ["application/json", "image/svg+xml", ""]) {
        forgetCatalogLogos();
        siteAnswers({
          "/": () => new Response(link, { headers: { "content-type": type } }),
          "/icon.png": png,
        });
        // oxlint-disable-next-line no-await-in-loop -- each type in turn
        await expect(siteLogoOf(id)).resolves.toBeNull();
      }
      forgetCatalogLogos();
      siteAnswers({
        "/": () =>
          new Response(
            new ReadableStream({
              pull: (controller) => {
                controller.error(new Error("reset"));
              },
            }),
            { headers: { "content-type": "text/html" } }
          ),
        "/icon.png": png,
      });
      await expect(siteLogoOf(id)).resolves.toBeNull();
      siteAnswers({ "/": page(link), "/icon.png": png });
      await expect(siteLogoOf(id)).resolves.toBeNull();
      later(minute);
      await expect(siteLogoOf(id)).resolves.not.toBeNull();
    });

    it("is none unless its own bytes are a PNG, JPEG, WebP or ICO within the cap, whatever type it claims", async () => {
      const id = await added();
      const refused = [
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        "<!doctype html><script>alert(1)</script>",
        "GIF89a\u0001\u0000\u0001\u0000",
        new Uint8Array([...pngLogo, ...new Uint8Array(300 * 1024)]),
        "",
      ];
      for (const body of refused) {
        forgetCatalogLogos();
        const claimed = () =>
          new Response(body, { headers: { "content-type": "image/png" } });
        siteAnswers({
          "/apple-touch-icon.png": claimed,
          "/favicon.ico": claimed,
        });
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(siteLogoOf(id)).resolves.toBeNull();
      }
    });

    it("is asked for again only after a cool-down where it didn't come, and after a day where there is none", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const id = await added();
      siteAnswers({
        "/apple-touch-icon.png": () => new Response("down", { status: 503 }),
      });
      await siteLogoOf(id);
      later(minute - 1);
      await siteLogoOf(id);
      expect(askedOfSites()).toHaveLength(3);
      later(1);
      siteAnswers({});
      await siteLogoOf(id);
      later(24 * 60 * minute - 1);
      await siteLogoOf(id);
      expect(askedOfSites()).toHaveLength(6);
      later(1);
      await siteLogoOf(id);
      expect(askedOfSites()).toHaveLength(9);
    });

    it("is asked for by one request at a time", async () => {
      const id = await added();
      const gate = { held: true };
      servers.set(site, async () => {
        while (gate.held) {
          // oxlint-disable-next-line no-await-in-loop -- until let go
          await scheduler.wait(5);
        }
        return png();
      });
      const first = siteLogoOf(id);
      while (askedOfSites().length === 0) {
        // oxlint-disable-next-line no-await-in-loop -- until it is asked
        await scheduler.wait(5);
      }
      await expect(siteLogoOf(id)).resolves.toBeNull();
      gate.held = false;
      await expect(first).resolves.not.toBeNull();
      expect(askedOfSites()).toStrictEqual([touchIcon]);
    });

    it("leaves neither its domain nor its address in a log", async () => {
      const id = await added();
      const logged = (["info", "warn", "error"] as const).map((level) =>
        vi.spyOn(console, level)
      );
      siteAnswers({
        "/apple-touch-icon.png": redirected("https://evil.com/icon.png"),
        "/favicon.ico": () => {
          throw new Error("refused");
        },
      });
      await siteLogoOf(id);
      const lines = JSON.stringify(logged.flatMap(({ mock }) => mock.calls));
      expect(lines).toContain("catalog.logo_unavailable");
      expect(lines).not.toContain(serverDomain);
      expect(lines).not.toContain("evil.com");
    });
  });

  describe("no logo is looked up", () => {
    it("for a request connect can't read", async () => {
      const id = await added();
      const requests = [
        { source: "elsewhere", id },
        { source: "connector", id: 7 },
        { source: "connector", id, url: "https://attacker.example" },
      ];
      const ends = await Promise.all(
        requests.map(
          async (request) => await outcome(withKey().catalogLogo(request))
        )
      );
      expect({ ends, asked: sentElsewhere() }).toStrictEqual({
        ends: requests.map(() => "connect.invalid"),
        asked: [],
      });
    });

    it("for a server inside the company's network, even at a public name", async () => {
      const { id } = await exports.default.addConnector(
        generatedConnector(admin(), {
          name: "Inside",
          url: `https://mcp.${serverDomain}/mcp`,
          companyNetwork: true,
          auth: { kind: "header", header: "x-api-key" },
        })
      );
      siteAnswers({ "/apple-touch-icon.png": png });
      sent.length = 0;
      expect(logosOf(await withKey().catalog())[id]).toBeNull();
      await expect(logoOf(id)).resolves.toBeNull();
      await expect(siteLogoOf(id)).resolves.toBeNull();
      expect(sentElsewhere()).toStrictEqual([]);
    });

    it("for a connector the deployment doesn't hold, a built-in at no public domain, or an app with no MCP server", async () => {
      await added();
      for (const id of [
        `mcp_${"0".repeat(32)}`,
        "nobody",
        "sample-tracker",
        "google-workspace",
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- each ID in turn
        await expect(logoOf(id)).resolves.toBeNull();
      }
      await expect(
        withKey().catalogLogo({ source: "native", id: "microsoft" })
      ).resolves.toBeNull();
      expect(sentElsewhere()).toStrictEqual([]);
    });
  });
});

/** What a connector's manifest says of its server at `url`, and of its brand's `website`. */
const server = (
  url: string,
  {
    network,
    website,
  }: { network?: "company" | undefined; website?: string } = {}
) => ({ mcp: { url, network }, catalog: { website } });

/** The logo's domain of a server whose catalog entry names its brand's `website`. */
const domainAt = (website: string, network?: "company") =>
  logoDomainOf(
    server("https://mcp.acme-servers.com/mcp", { website, network })
  );

describe("the domain a server's logo is looked up by", () => {
  it("is its host's registrable domain by the public suffix list's ICANN section, never a subdomain", () => {
    expect(
      [
        "https://acme-mna.mcp.Vendor.com/mcp",
        "https://mcp.acme.co.uk./mcp",
        "https://acme.github.io/mcp",
        "https://acme.com/mcp",
      ].map((url) => logoDomainOf(server(url)))
    ).toStrictEqual(["vendor.com", "acme.co.uk", "github.io", "acme.com"]);
  });

  it("is its brand's website's where its catalog entry names one, by the same rules", () => {
    expect([
      domainAt("acme.com"),
      domainAt("www.acme.com"),
      domainAt("acme.local"),
      domainAt("metadata.goog"),
      domainAt("10.0.0.1.nip.io"),
      domainAt("acme.com", "company"),
    ]).toStrictEqual([
      "acme.com",
      "acme.com",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("is none for a server inside the company's network, on plain http, at an address, a private, metadata or malformed name, or one under no public suffix", () => {
    const none = [
      server("https://mcp.acme.com/mcp", { network: "company" }),
      server("http://mcp.acme.com/mcp"),
      server("https://10.0.0.8/mcp"),
      server("https://0x7f.1/mcp"),
      server("https://[::1]/mcp"),
      server("https://[2606:4700::1]/mcp"),
      server("https://intranet/mcp"),
      server("https://mcp.acme.local/mcp"),
      server("https://mcp.corp.internal/mcp"),
      server("https://app.localhost/mcp"),
      server("https://files.lan/mcp"),
      server("https://metadata.google.internal/mcp"),
      server("https://metadata.goog/mcp"),
      server("https://mcp.metadata.goog/mcp"),
      server("https://10.0.0.1.nip.io/mcp"),
      server("https://169-254-169-254.acme.com/mcp"),
      server("https://a..acme.com/mcp"),
      server("https://acme.com../mcp"),
      server("https://mcp.acme.unknowntld/mcp"),
      server("https://mcp.acme.example/mcp"),
      server("https://co.uk/mcp"),
    ].map((each) => logoDomainOf(each));
    expect(none.filter((domain) => domain !== undefined)).toStrictEqual([]);
  });
});
