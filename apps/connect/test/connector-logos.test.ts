import type { McpManifest } from "@grasp-os/runtime/connector";
import { catalogLogoUrl } from "@grasp-os/shared/connect";
import type { Catalog } from "@grasp-os/shared/connect";
import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { vendorServers } from "../../../packages/connectors/testing.ts";
import { logoDomainOf } from "../src/logo-domain.ts";
import { forgetCatalogLogos } from "../src/logos.ts";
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

// Only Connect asks Logo.dev, and only for a URL connector's registrable
// domain. No key or no result leaves the first letter. Neither case should
// contact the vendor website.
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
    it("names its logo on the deployment's own origin, when Logo.dev is configured, and the built-ins none", async () => {
      const id = await added();
      const logos = {
        ...Object.fromEntries(vendorServers.map(({ name }) => [name, null])),
        "sample-tracker": null,
        "sample-chat": null,
        "sample-notes": null,
        "sample-lookup": null,
        "sample-outreach": null,
        "sample-wiki": null,
        [id]: catalogLogoUrl("connector", id),
      };
      expect(logosOf(await withKey().catalog())).toStrictEqual(logos);
      const withoutKey = connectWith({ LOGO_DEV_SECRET_KEY: "" });
      expect(logosOf(await withoutKey.catalog())).toStrictEqual({
        ...logos,
        [id]: null,
      });
      await expect(
        withoutKey.catalogLogo({ source: "connector", id })
      ).resolves.toBeNull();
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
          url: `${images}/assets/sealed-token?size=128&format=png`,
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
      expect(askedOfSites()).toStrictEqual([]);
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
      expect(askedOfSites()).toStrictEqual([]);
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
          new Response(
            new Uint8Array([...pngLogo, ...new Uint8Array(300 * 1024)]),
            {
              headers: { "content-type": "image/png" },
            }
          ),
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

    it("refuses redirects from the API", async () => {
      const id = await added();
      lookupAnswers(() => Response.redirect("https://elsewhere.com/lookup"));
      await expect(logoOf(id)).resolves.toBeNull();
      expect(sentElsewhere()).toHaveLength(1);
    });

    it("keeps the domain, credentials and signed addresses out of errors", async () => {
      const id = await added();
      const logged = (["info", "warn", "error"] as const).map((level) =>
        vi.spyOn(console, level)
      );
      lookupAnswers(() => found());
      imagesAnswer(() => {
        throw new Error(`reset sealed-token ${serverDomain} ${logoDevKey}`);
      });
      await expect(logoOf(id)).resolves.toBeNull();
      const lines = JSON.stringify(logged.flatMap(({ mock }) => mock.calls));
      expect(lines).toContain("catalog.logo_unavailable");
      expect(
        [serverDomain, logoDevKey, "sealed-token"].filter((value) =>
          lines.includes(value)
        )
      ).toStrictEqual([]);
      expect(askedOfSites()).toStrictEqual([]);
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
      sent.length = 0;
      expect(logosOf(await withKey().catalog())[id]).toBeNull();
      await expect(logoOf(id)).resolves.toBeNull();
      expect(sentElsewhere()).toStrictEqual([]);
    });

    it("for a connector the deployment doesn't hold, or one of the release's own", async () => {
      await added();
      for (const id of [`mcp_${"0".repeat(32)}`, "linear", "sample-tracker"]) {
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

/** A server's manifest at `url`. */
const server = (url: string, network?: "company"): McpManifest => ({
  url,
  registration: "dcr",
  ...(network === undefined ? {} : { network }),
});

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

  it("is none for a server inside the company's network, on plain http, at an address, a private, metadata or malformed name, or one under no public suffix", () => {
    const none = [
      server("https://mcp.acme.com/mcp", "company"),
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
    ].map(logoDomainOf);
    expect(none.filter((domain) => domain !== undefined)).toStrictEqual([]);
  });
});
