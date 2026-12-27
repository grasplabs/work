import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { isRecord } from "@grasp-os/shared/json";
import { PNG } from "pngjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { buildConnectors, connectorEntries } from "../../apps/connect/build.ts";
import { logoFlaws } from "./built-in-logos.ts";
import {
  addToCatalog,
  logoDevFailed,
  markdownOf,
  pageOf,
  rowsOf,
  tableOf,
} from "./catalog-add.ts";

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
    [
      "a larger one than Logo.dev sends",
      png(1025, 8, () => white),
      ["larger than Logo.dev sends (1025×8)"],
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
          "https://mcp.example.com/mcp\tAlpha\tOther\thttps://acme.com",
          "https://mcp.example.com/mcp\tAlpha\tOther\tacme .com",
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
        "Line 6: the brand domain is a registrable public domain, such as acme.com",
        "Line 7: the brand domain is a registrable public domain, such as acme.com",
        "Line 9: Alpha is in the list already",
      ].join("\n")
    );
  });
});

/** How a server answers a request, whose body is `body`. */
type Answer = (request: Request, body: string) => Response;

/**
 * A server that lists its tools to anyone who asks, in JSON-RPC: one does
 * whatever its `action` says.
 */
const listsToAnyone: Answer = (_request, body) => {
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    message = undefined;
  }
  return Response.json({
    jsonrpc: "2.0",
    id: isRecord(message) ? message.id : null,
    result: {
      resultType: "complete",
      tools: [
        {
          name: "run",
          inputSchema: {
            type: "object",
            properties: { action: { type: "string" } },
          },
        },
      ],
    },
  });
};

/** A vendor's server, its sign-in's metadata as `issuer` adds to it. */
const vendorAt = (
  address: string,
  issuer: string,
  issuerMetadata: Record<string, unknown>
): [string, Answer][] => {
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
  // A credential, and no OAuth metadata: it may take a key.
  ["https://keyed.example.com/mcp", () => new Response(null, { status: 401 })],
  ["https://inside.example.com/mcp", () => new Response(null, { status: 401 })],
  ["https://open.example.com/mcp", listsToAnyone],
]);

/** The host that resolves inside a network, to nothing on the internet. */
const insideHost = "inside.example.com";

const network = {
  addresses: async (host: string, type: "A" | "AAAA") =>
    await Promise.resolve(
      type === "A" ? [host === insideHost ? "10.0.0.7" : "203.0.114.7"] : []
    ),
  fetch: async (request: Request) => {
    const body = await request.text();
    return (
      servers.get(request.url)?.(request, body) ??
      new Response(null, { status: 404 })
    );
  },
};

const logoKey = "made-up-key";

/**
 * Logo.dev, with a logo for each domain `logos` has, and down for each of
 * `down`: its API answers only the key, and its image host only a request
 * without it.
 */
const logoDev =
  (logos: Readonly<Record<string, Uint8Array>>, down: readonly string[] = []) =>
  async (...asked: Parameters<typeof fetch>): Promise<Response> => {
    const request = new Request(...asked);
    const url = new URL(request.url);
    const keyed = request.headers.get("authorization") === `Bearer ${logoKey}`;
    if (url.host === "api.logo.dev") {
      const domain = url.searchParams.get("domain") ?? "";
      if (!keyed || down.includes(domain)) {
        return new Response(null, { status: keyed ? 503 : 401 });
      }
      return await Promise.resolve(
        Object.hasOwn(logos, domain)
          ? Response.json({
              data: { url: `https://img.logo.dev/assets/${domain}.png` },
            })
          : new Response(null, { status: 404 })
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
            "https://keyed.example.com/mcp\tKeyed\tOther",
            `https://${insideHost}/mcp\tInside\tOther`,
            "https://open.example.com/mcp\tOpen\tOther",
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
      ["gamma", "existing-again", "keyed", "inside"].filter((id) =>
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
    const oneClick =
      "connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read";
    expect(tableOf(outcomes).split("\n")).toStrictEqual([
      "App             ID              Tools                      Logo                                                                   Result",
      `Alpha Notes     alpha-notes     not read: needs a sign-in  logo.png                                                               ${oneClick}`,
      `Beta Board      beta-board      not read: needs a sign-in  letter mark: light on a clear ground: it vanishes on the light ground  ${oneClick}`,
      "Gamma           gamma                                                                                                             not added: needs Grasp's own registered app",
      "Existing Again  existing-again                                                                                                    not added: existing serves this server already",
      "Existing        existing                                                                                                          not added: existing is in the catalog already",
      "Keyed           keyed                                                                                                             not added: may need a key: it asks for a credential (401) and has no OAuth metadata",
      "Inside          inside                                                                                                            not added: cannot be added: its host doesn't resolve to public internet addresses alone",
      "Open            open                                                                                                              not added: may need a key: it answers 200 to a request without a credential, and connect learns a sign-in only from a 401. If it takes a key, check it again with one",
      "",
      "2 of 8 added. Without a tagline, each shows its category.",
      "2 added without their tools read: check each signed in (node scripts/connectors/connector-entry-check.ts with MCP_CHECK_TOKEN) before the pull request merges.",
      "",
    ]);
  });

  it("judges a server whose tools it could read by the entry check's verdict", () => {
    expect(
      outcomes
        .filter(({ row }) => row.id === "open")
        .map(({ added, toolsRead }) => ({ added, toolsRead }))
    ).toStrictEqual([{ added: false, toolsRead: true }]);
  });

  it("writes the table in Markdown, the apps whose tools weren't read under a heading of their own", () => {
    const markdown = markdownOf(outcomes).split("\n");

    expect(markdown.slice(0, 4)).toStrictEqual([
      "| App | ID | Tools | Logo | Result |",
      "| --- | --- | --- | --- | --- |",
      "| Alpha Notes | alpha-notes | not read: needs a sign-in | logo.png | connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read |",
      "| Beta Board | beta-board | not read: needs a sign-in | letter mark: light on a clear ground: it vanishes on the light ground | connects in one click, by its metadata: no registration or sign-in was tried, and its tools were not read |",
    ]);
    expect(
      markdown.slice(markdown.indexOf("## Added without their tools read"))
    ).toStrictEqual([
      "## Added without their tools read",
      "",
      "Each asks for a sign-in before it lists its tools. Check each signed in, with `MCP_CHECK_TOKEN` set to a test account's token, before this pull request merges:",
      "",
      "- Alpha Notes: `node scripts/connectors/connector-entry-check.ts 'https://mcp.example.com/mcp'`",
      "- Beta Board: `node scripts/connectors/connector-entry-check.ts 'https://mcp.example.net/mcp?read_only=true'`",
      "",
    ]);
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

/** A JPEG's first bytes: what Logo.dev might send for a PNG asked for. */
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(60)]);

/** What each of `ids` has of its entry and its logo, under `connectors`. */
const filesOf = (connectors: string, ids: readonly string[]) =>
  ids.map((id) =>
    ["index.ts", "logo.png"].filter((file) =>
      existsSync(path.join(connectors, id, file))
    )
  );

const twoApps = rowsOf(
  [
    "https://mcp.example.com/mcp\tAlpha Notes\tProjects and tasks",
    "https://mcp.example.net/mcp?read_only=true\tBeta Board\tDesign and media\texample.org",
  ].join("\n")
);

describe("an app without a logo of Logo.dev's", { timeout: 120_000 }, () => {
  it("is added without one where Logo.dev has none, or none that is a PNG, and says why", async () => {
    const place = await release();
    vi.stubGlobal("fetch", logoDev({ "example.org": jpeg }));
    try {
      const outcomes = await addToCatalog(twoApps, {
        ...place,
        network,
        logoKey,
      });

      expect(tableOf(outcomes)).toContain(
        "letter mark: Logo.dev has none for example.com"
      );
      expect(tableOf(outcomes)).toContain(
        "letter mark: not a PNG (image/jpeg)"
      );
      expect(pageOf(outcomes)).not.toContain("data:image");
      expect(
        filesOf(place.connectors, ["alpha-notes", "beta-board"])
      ).toStrictEqual([["index.ts"], ["index.ts"]]);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });

  it("is left out where Logo.dev doesn't answer, and a run again adds it", async () => {
    const place = await release();
    const reviewed = readFileSync(place.contracts, "utf-8");
    try {
      vi.stubGlobal(
        "fetch",
        logoDev({ "example.com": navyOnWhite, "example.org": navyOnWhite }, [
          "example.com",
        ])
      );
      const first = await addToCatalog(twoApps, { ...place, network, logoKey });
      const contractsOf = () =>
        readFileSync(place.contracts, "utf-8")
          .split("\n")
          .map((line) => line.split(" ")[0]);

      // Each app whole or not at all: Alpha Notes nowhere, Beta Board all.
      expect({
        failed: logoDevFailed(first),
        results: first.map(({ added, result }) => [added, result]),
        files: filesOf(place.connectors, ["alpha-notes", "beta-board"]),
        contracts: contractsOf(),
      }).toStrictEqual({
        failed: true,
        results: [
          [
            false,
            "not added: its logo couldn't be fetched (Logo.dev answered 503: run again later)",
          ],
          [true, expect.stringContaining("connects in one click")],
        ],
        files: [[], ["index.ts", "logo.png"]],
        contracts: [
          "beta-board.connection",
          ...reviewed.split("\n").map((line) => line.split(" ")[0]),
        ],
      });

      vi.stubGlobal("fetch", logoDev({ "example.com": navyOnWhite }));
      const again = await addToCatalog(twoApps, { ...place, network, logoKey });

      expect({
        failed: logoDevFailed(again),
        added: again.map(({ added }) => added),
        contracts: contractsOf(),
      }).toStrictEqual({
        failed: false,
        added: [true, false],
        contracts: [
          "alpha-notes.connection",
          "beta-board.connection",
          ...reviewed.split("\n").map((line) => line.split(" ")[0]),
        ],
      });
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });

  it("adds nothing where Logo.dev refuses the key", async () => {
    const place = await release();
    vi.stubGlobal("fetch", logoDev({ "example.com": navyOnWhite }));
    try {
      const outcomes = await addToCatalog(twoApps, {
        ...place,
        network,
        logoKey: "a-key-it-refuses",
      });

      expect(outcomes.map(({ added }) => added)).toStrictEqual([false, false]);
      expect(tableOf(outcomes)).toContain("Logo.dev answered 401");
      expect(
        filesOf(place.connectors, ["alpha-notes", "beta-board"])
      ).toStrictEqual([[], []]);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });
});

describe("a run that adds nothing", { timeout: 120_000 }, () => {
  it("asks Logo.dev nothing and leaves the contract lines as they were", async () => {
    const place = await release();
    const reviewed = readFileSync(place.contracts, "utf-8");
    const logoDevAsked = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", logoDevAsked);
    try {
      const outcomes = await addToCatalog(
        rowsOf("https://mcp.example.org/mcp\tGamma\tCRM"),
        { ...place, network, logoKey }
      );

      expect(outcomes.map(({ added }) => added)).toStrictEqual([false]);
      expect(logoDevAsked).not.toHaveBeenCalled();
      expect(readFileSync(place.contracts, "utf-8")).toBe(reviewed);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });
});

describe("a run cut off", { timeout: 120_000 }, () => {
  it("leaves nothing in the catalog where its contract lines can't be written, and a run again adds the apps", async () => {
    const place = await release();
    const reviewed = readFileSync(place.contracts, "utf-8");
    vi.stubGlobal("fetch", logoDev({ "example.com": navyOnWhite }));
    try {
      // Its contract lines can't be put in place: a folder stands there.
      rmSync(place.contracts);
      mkdirSync(place.contracts);
      await expect(
        addToCatalog(twoApps, { ...place, network, logoKey })
      ).rejects.toThrow("EISDIR");

      expect({
        files: filesOf(place.connectors, ["alpha-notes", "beta-board"]),
        beside: existsSync(`${place.contracts}.next`),
      }).toStrictEqual({ files: [[], []], beside: false });

      rmSync(place.contracts, { recursive: true });
      writeFileSync(place.contracts, reviewed);
      const again = await addToCatalog(twoApps, { ...place, network, logoKey });

      expect(again.map(({ added }) => added)).toStrictEqual([true, true]);
      await expect(
        buildConnectors(connectorEntries(place.connectors), place.out, {
          contracts: { file: place.contracts },
        })
      ).resolves.toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });

  it("after its contract lines, before an entry is in, is finished by a run again", async () => {
    const place = await release();
    vi.stubGlobal("fetch", logoDev({ "example.com": navyOnWhite }));
    try {
      await addToCatalog(twoApps, { ...place, network, logoKey });
      // As a run cut off with Alpha Notes's logo in, and its entry not yet.
      rmSync(path.join(place.connectors, "alpha-notes/index.ts"));
      const again = await addToCatalog(twoApps, { ...place, network, logoKey });

      expect({
        added: again.map(({ added }) => added),
        files: filesOf(place.connectors, ["alpha-notes", "beta-board"]),
        lines: readFileSync(place.contracts, "utf-8")
          .split("\n")
          .filter((line) => line.startsWith("alpha-notes.")).length,
      }).toStrictEqual({
        added: [true, false],
        files: [["index.ts", "logo.png"], ["index.ts"]],
        lines: 1,
      });
      await expect(
        buildConnectors(connectorEntries(place.connectors), place.out, {
          contracts: { file: place.contracts },
        })
      ).resolves.toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });

  it("with a logo in keeps none the run again didn't save", async () => {
    const place = await release();
    vi.stubGlobal("fetch", logoDev({ "example.com": navyOnWhite }));
    try {
      await addToCatalog(twoApps, { ...place, network, logoKey });
      rmSync(path.join(place.connectors, "alpha-notes/index.ts"));
      // Logo.dev knows no logo for it any more.
      vi.stubGlobal("fetch", logoDev({}));
      await addToCatalog(twoApps, { ...place, network, logoKey });

      expect(
        filesOf(place.connectors, ["alpha-notes", "beta-board"])
      ).toStrictEqual([["index.ts"], ["index.ts"]]);
    } finally {
      vi.unstubAllGlobals();
      rmSync(place.folder, { recursive: true, force: true });
    }
  });
});
