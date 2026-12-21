import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { buildConnectors, connectorEntries } from "../apps/connect/build.ts";
import { logoFlaws } from "./built-in-logos.ts";
import { addToCatalog, pageOf, rowsOf, tableOf } from "./catalog-add.ts";

// Made-up vendors' MCP servers, their metadata and DNS, and a made-up
// Logo.dev: what can go wrong, and what each test holds the command to:
// - It adds a server that doesn't connect in one click, or one the catalog
//   has, or writes an entry or contract lines the release's build refuses.
// - It saves a logo people can't see on the ground the product draws it
//   on, or says nothing of one it didn't save.
// - It checks anything of a list with a line that isn't an app.

const scratch = path.join(import.meta.dirname, "dist/test");

type Colour = readonly [number, number, number, number];

/** A PNG `width` by `height`, each pixel as `paint` says. */
const png = (
  width: number,
  height: number,
  paint: (x: number, y: number) => Colour
): Uint8Array => {
  const image = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      image.data.set(paint(x, y), (y * width + x) * 4);
    }
  }
  return new Uint8Array(PNG.sync.write(image));
};

const clear: Colour = [0, 0, 0, 0];
const white: Colour = [255, 255, 255, 255];

/** A mark of `colour`, the middle half of the image, on `ground`. */
const marked =
  (colour: Colour, ground: Colour, size = 128) =>
  (x: number, y: number): Colour =>
    x >= size / 4 && x < (size * 3) / 4 && y >= size / 4 && y < (size * 3) / 4
      ? colour
      : ground;

const navyOnWhite = png(128, 128, marked([20, 40, 120, 255], white));

describe(logoFlaws, () => {
  it.each([
    ["a dark mark on white", navyOnWhite, []],
    [
      "a dark mark on nothing",
      png(128, 128, marked([0, 0, 0, 255], clear)),
      [],
    ],
    [
      "a small one",
      png(32, 32, marked([0, 0, 0, 255], white, 32)),
      ["too small (32×32)"],
    ],
    [
      "a wide one",
      png(128, 64, marked([0, 0, 0, 255], white)),
      ["far from square (128×64)"],
    ],
    ["nothing at all", png(128, 128, () => clear), ["nearly empty"]],
    [
      "a speck on white",
      png(128, 128, (x, y) => (x < 4 && y < 4 ? [0, 0, 0, 255] : white)),
      ["nearly empty"],
    ],
    [
      "a white mark on nothing",
      png(128, 128, marked(white, clear)),
      ["light on a clear ground: it vanishes on the light ground"],
    ],
    [
      "a pale grey mark on nothing",
      png(128, 128, marked([245, 245, 245, 255], clear)),
      ["light on a clear ground: it vanishes on the light ground"],
    ],
    [
      "a square of one colour",
      png(128, 128, () => [200, 30, 30, 255]),
      ["one colour, with no mark on it"],
    ],
    [
      "bytes that aren't a PNG",
      new Uint8Array(64),
      ["not a PNG that can be read"],
    ],
  ])("judges %s", (_what, image, flaws) => {
    expect(logoFlaws(image)).toStrictEqual(flaws);
  });
});

describe(rowsOf, () => {
  it("reads an app a line, its ID from its name, and skips comments", () => {
    expect(
      rowsOf(
        "# The next apps\n\nhttps://mcp.example.com/mcp\tÄlpha Notes\tProjects and tasks\n" +
          "https://mcp.example.net/mcp?read_only=true\tBeta Board\tDesign and media\texample.org\n"
      )
    ).toStrictEqual([
      {
        address: "https://mcp.example.com/mcp",
        name: "Älpha Notes",
        id: "alpha-notes",
        category: "Projects and tasks",
        domain: undefined,
      },
      {
        address: "https://mcp.example.net/mcp?read_only=true",
        name: "Beta Board",
        id: "beta-board",
        category: "Design and media",
        domain: "example.org",
      },
    ]);
  });

  it("names every line that isn't an app, before anything is checked", () => {
    expect(() =>
      rowsOf(
        [
          "https://mcp.example.com/mcp\tAlpha",
          "https://mcp.example.com/mcp\tAlpha\tNotes",
          "http://mcp.example.com/mcp\tAlpha\tOther",
          "https://mcp.example.com/mcp\t1Up\tOther",
          "https://mcp.example.com/mcp\tAlpha\tOther\tmcp.example.com",
          "https://mcp.example.com/mcp\tAlpha\tOther",
          "https://mcp.example.com/mcp/\tAlpha Two\tOther",
        ].join("\n")
      )
    ).toThrow(
      [
        "Line 1: give an address, a name and a category, and a brand domain if it isn't the server's, split by tabs",
        "Line 2: the category is one of Email and calendar, Files and documents, Chat, CRM, Finance and accounting, HR, Signing, Marketing, Support, Projects and tasks, Forms and surveys, Data and analytics, AI, Commerce, Design and media, Developer tools, Other",
        "Line 3: A server's address is an https URL without credentials or fragment, with in its query only settings an entry may fix: plain names and values, each name once, none that signing in uses.",
        'Line 4: its ID would be "1up", which isn\'t one: an ID starts with a letter, and has at most 63 letters, digits and -',
        "Line 5: the brand domain is a registrable public domain, such as acme.com",
        "Line 7: Alpha is in the list already",
      ].join("\n")
    );
  });
});

/** A vendor's server, its sign-in's metadata as `issuer` adds to it. */
const vendorAt = (
  address: string,
  issuer: string,
  issuerMetadata: Record<string, unknown>
): [string, () => Response][] => {
  const url = new URL(address);
  return [
    [address, () => new Response(null, { status: 401 })],
    [
      `${url.origin}/.well-known/oauth-protected-resource${url.pathname}${url.search}`,
      () =>
        Response.json({ resource: address, authorization_servers: [issuer] }),
    ],
    [
      `${issuer}/.well-known/oauth-authorization-server`,
      () =>
        Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_post"],
          ...issuerMetadata,
        }),
    ],
  ];
};

const registers = (issuer: string) => ({
  registration_endpoint: `${issuer}/register`,
  token_endpoint_auth_methods_supported: ["none"],
});

/** The servers on the internet, by address: anything else answers 404. */
const servers = new Map([
  ...vendorAt(
    "https://mcp.example.com/mcp",
    "https://login.example.com",
    registers("https://login.example.com")
  ),
  ...vendorAt(
    "https://mcp.example.net/mcp?read_only=true",
    "https://login.example.net",
    registers("https://login.example.net")
  ),
  // No way for a client to register: it needs Grasp's own app.
  ...vendorAt("https://mcp.example.org/mcp", "https://login.example.org", {}),
]);

const network = {
  addresses: async (_host: string, type: "A" | "AAAA") =>
    await Promise.resolve(type === "A" ? ["203.0.114.7"] : []),
  fetch: async (request: Request) =>
    await Promise.resolve(
      servers.get(request.url)?.() ?? new Response(null, { status: 404 })
    ),
};

const logoKey = "made-up-key";

/**
 * Logo.dev, with a logo for each domain `logos` has: its API answers only
 * the key, and its image host only a request without it.
 */
const logoDev =
  (logos: Readonly<Record<string, Uint8Array>>) =>
  async (...asked: Parameters<typeof fetch>): Promise<Response> => {
    const request = new Request(...asked);
    const url = new URL(request.url);
    const keyed = request.headers.get("authorization") === `Bearer ${logoKey}`;
    if (url.host === "api.logo.dev") {
      const domain = url.searchParams.get("domain") ?? "";
      return await Promise.resolve(
        keyed && Object.hasOwn(logos, domain)
          ? Response.json({
              data: { url: `https://img.logo.dev/assets/${domain}.png` },
            })
          : new Response(null, { status: keyed ? 404 : 401 })
      );
    }
    const domain = url.pathname.slice("/assets/".length, -".png".length);
    const image =
      url.host === "img.logo.dev" &&
      url.searchParams.get("format") === "png" &&
      !request.headers.has("authorization") &&
      Object.hasOwn(logos, domain)
        ? logos[domain]
        : undefined;
    return image === undefined
      ? new Response(null, { status: 404 })
      : new Response(image, { headers: { "content-type": "image/png" } });
  };

const existing = `import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "existing",
  name: "Existing",
  catalog: { category: "Other" },
  mcp: { url: "https://mcp.example.edu/mcp", registration: "dcr" },
});
`;

/**
 * A release of the connector `existing` alone in a folder of its own, its
 * contracts reviewed: where its connectors are, the contract lines, and
 * where its build is written.
 */
const release = async () => {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(path.join(scratch, "catalog-add-"));
  const connectors = path.join(folder, "connectors");
  mkdirSync(path.join(connectors, "existing"), { recursive: true });
  writeFileSync(path.join(connectors, "existing/index.ts"), existing);
  const contracts = path.join(folder, "contracts.txt");
  const out = path.join(folder, "connectors.js");
  await buildConnectors(connectorEntries(connectors), out, {
    contracts: { file: contracts, update: true },
  });
  return { folder, connectors, contracts, out };
};

const whiteOnClear = png(128, 128, marked(white, clear));

describe(addToCatalog, { timeout: 120_000 }, () => {
  let place: Awaited<ReturnType<typeof release>>;
  let reviewed: string;
  let outcomes: Awaited<ReturnType<typeof addToCatalog>>;

  beforeAll(async () => {
    place = await release();
    reviewed = readFileSync(place.contracts, "utf-8");
    vi.stubGlobal(
      "fetch",
      logoDev({ "example.com": navyOnWhite, "example.org": whiteOnClear })
    );
    try {
      outcomes = await addToCatalog(
        rowsOf(
          [
            "https://mcp.example.com/mcp\tAlpha Notes\tProjects and tasks",
            "https://mcp.example.net/mcp?read_only=true\tBeta Board\tDesign and media\texample.org",
            "https://mcp.example.org/mcp\tGamma\tCRM",
            "https://mcp.example.edu/mcp/\tExisting Again\tOther",
            "https://mcp.example.com/other\tExisting\tOther",
          ].join("\n")
        ),
        { ...place, network, logoKey }
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  afterAll(() => {
    rmSync(place.folder, { recursive: true, force: true });
  });

  const entryOf = (id: string) =>
    readFileSync(path.join(place.connectors, id, "index.ts"), "utf-8");

  const logoOf = (id: string) => {
    const file = path.join(place.connectors, id, "logo.png");
    return existsSync(file) ? new Uint8Array(readFileSync(file)) : undefined;
  };

  it("writes the entry of each app that connects in one click, as the formatter would", () => {
    expect(entryOf("alpha-notes"))
      .toBe(`import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "alpha-notes",
  name: "Alpha Notes",
  catalog: { category: "Projects and tasks" },
  mcp: { url: "https://mcp.example.com/mcp", registration: "dcr" },
});
`);
    expect(entryOf("beta-board"))
      .toBe(`import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  id: "beta-board",
  name: "Beta Board",
  catalog: { category: "Design and media" },
  domain: "example.org",
  mcp: {
    url: "https://mcp.example.net/mcp",
    query: { read_only: "true" },
    registration: "dcr",
  },
});
`);
    expect(
      ["gamma", "existing-again"].filter((id) =>
        existsSync(path.join(place.connectors, id))
      )
    ).toStrictEqual([]);
  });

  it("saves a logo only where it is usable", () => {
    expect(logoOf("alpha-notes")).toStrictEqual(navyOnWhite);
    expect(logoOf("beta-board")).toBeUndefined();
  });

  it("writes contract lines the release's build takes, keeping the reviewed ones", async () => {
    const written = readFileSync(place.contracts, "utf-8");

    expect(written).toContain(reviewed.trim());
    expect(written.split("\n").map((line) => line.split(" ")[0])).toStrictEqual(
      [
        "alpha-notes.connection",
        "beta-board.connection",
        "existing.connection",
        "",
      ]
    );
    await expect(
      buildConnectors(connectorEntries(place.connectors), place.out, {
        contracts: { file: place.contracts },
      })
    ).resolves.toHaveLength(3);
  });

  it("prints what came of each app", () => {
    expect(tableOf(outcomes)).toBe(
      `${[
        "App             ID              Logo                                                                   Result",
        "Alpha Notes     alpha-notes     logo.png                                                               connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
        "Beta Board      beta-board      letter mark: light on a clear ground: it vanishes on the light ground  connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read",
        "Gamma           gamma                                                                                  not added: needs Grasp's own registered app",
        "Existing Again  existing-again                                                                         not added: existing serves this server already",
        "Existing        existing                                                                               not added: existing is in the catalog already",
      ].join(
        "\n"
      )}\n\n2 of 5 added. Without a tagline, each shows its category.\n`
    );
  });

  it("draws each added app's logo for the review, and why one is left to its letter mark", () => {
    const page = pageOf(outcomes);

    expect(page).toContain(
      `<span class="tile small"><img alt="" src="data:image/png;base64,${Buffer.from(navyOnWhite).toString("base64")}"></span>`
    );
    expect(page).toContain(
      '<span class="tile small letter">B</span><span class="tile large letter">B</span><img class="whole"'
    );
    expect(page).toContain(
      "Letter mark: light on a clear ground: it vanishes on the light ground"
    );
    expect(page).not.toContain("Gamma");
  });
});

describe("an app Logo.dev has no logo for", { timeout: 120_000 }, () => {
  it("is added without one, and says why", async () => {
    const place = await release();
    vi.stubGlobal("fetch", logoDev({}));
    try {
      const outcomes = await addToCatalog(
        rowsOf("https://mcp.example.com/mcp\tAlpha Notes\tProjects and tasks"),
        { ...place, network, logoKey }
      );

      expect(tableOf(outcomes)).toContain(
        "alpha-notes  letter mark: Logo.dev has none for example.com  connects in one click"
      );
      expect(
        ["index.ts", "logo.png"].map((file) =>
          existsSync(path.join(place.connectors, "alpha-notes", file))
        )
      ).toStrictEqual([true, false]);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });
});
