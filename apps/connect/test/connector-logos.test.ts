import type { McpManifest } from "@grasp-os/runtime/connector";
import { catalogLogoUrl } from "@grasp-os/shared/connect";
import type { Catalog } from "@grasp-os/shared/connect";
import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { logoDomainOf } from "../src/logo-dev.ts";
import { forgetCatalogLogos } from "../src/logos.ts";
import { pngLogo } from "./composio-api.ts";
import { connectWith } from "./connect.ts";
import {
  addLinear,
  mcpInternet,
  sent,
  servers,
} from "./mcp-connectors-harness.ts";

// The logos of connectors made from a URL (src/logo-dev.ts), from logo.dev
// by their server's domain, with Grasp's secret key: only through
// logo.dev's API, downloaded only from its image host without the key,
// and only for a connector the deployment holds. Without the key, or
// where logo.dev has none, the connector has no logo and the page draws
// its first letter. logo.dev is an outside system: faked here.

mcpInternet();

/** Grasp's logo.dev secret key, as the tests' connect holds it. */
const logoDevKey = "sk_test-logo-dev-key";

/** Connect with logo.dev's key. */
const withKey = () => connectWith({ LOGO_DEV_SECRET_KEY: logoDevKey });

const api = "https://api.logo.dev";
const images = "https://img.logo.dev";

/** The domain logo.dev is asked for: the host of the server added. */
const serverDomain = "mcp.linear-copy.example";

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

const png = () =>
  new Response(pngLogo, { headers: { "content-type": "image/png" } });

/** A connector made from a URL: its ID. */
const added = async (): Promise<string> => await addLinear();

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
  sent.filter(({ url }) => !url.startsWith("https://mcp.linear-copy.example"));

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
    it("names its logo on the deployment's own origin while connect has logo.dev's key, and the built-ins none", async () => {
      const id = await added();
      expect(logosOf(await withKey().catalog())).toStrictEqual({
        canva: null,
        linear: null,
        notion: null,
        sentry: null,
        "sample-tracker": null,
        "sample-chat": null,
        [id]: catalogLogoUrl("connector", id),
      });
      // Without the key, as before.
      expect(logosOf(await exports.default.catalog())[id]).toBeNull();
      expect(lookups).toStrictEqual([]);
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

    it("has none while logo.dev is still indexing it or doesn't answer, and is asked again next time", async () => {
      const id = await added();
      const answers = [
        () =>
          Response.json({ data: { status: "not_indexed" } }, { status: 202 }),
        () => new Response("busy", { status: 429 }),
        () => new Response("down", { status: 503 }),
      ];
      for (const answer of answers) {
        lookupAnswers(answer);
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
      }
      expect(lookups).toHaveLength(answers.length);
      lookupAnswers(() => found());
      await expect(logoOf(id)).resolves.not.toBeNull();
    });

    it("is downloaded only from logo.dev's image host over https", async () => {
      const id = await added();
      const elsewhere = [
        "https://attacker.example/assets/sealed-token",
        "http://img.logo.dev/assets/sealed-token",
        "https://someone@img.logo.dev/assets/sealed-token",
        "not an address",
      ];
      for (const url of elsewhere) {
        forgetCatalogLogos();
        lookupAnswers(() => found(url));
        // oxlint-disable-next-line no-await-in-loop -- each answer in turn
        await expect(logoOf(id)).resolves.toBeNull();
      }
      expect(downloads).toStrictEqual([]);
      expect(
        sentElsewhere().filter(({ url }) => !url.startsWith(`${api}/`))
      ).toStrictEqual([]);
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

  describe("no logo is looked up", () => {
    it("without logo.dev's key", async () => {
      const id = await added();
      await expect(
        exports.default.catalogLogo({ source: "connector", id })
      ).resolves.toBeNull();
      expect(lookups).toStrictEqual([]);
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
      expect(lookups).toStrictEqual([]);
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
  it("is its URL's host name, as the URL parser reads it", () => {
    expect(logoDomainOf(server("https://mcp.Acme.com/mcp"))).toBe(
      "mcp.acme.com"
    );
    expect(logoDomainOf(server("https://acme.com./mcp"))).toBe("acme.com");
  });

  it("is none for a server inside the company's network, on plain http, at an IP address or a single-label name", () => {
    for (const each of [
      server("https://mcp.acme.com/mcp", "company"),
      server("http://mcp.acme.com/mcp"),
      server("https://10.0.0.8/mcp"),
      server("https://0x7f.1/mcp"),
      server("https://[::1]/mcp"),
      server("https://intranet/mcp"),
    ]) {
      expect(logoDomainOf(each)).toBeUndefined();
    }
  });
});
