import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { vendorServers } from "../../../../packages/connectors/testing.ts";
import { messages as german } from "../locales/de/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { promptsOf } from "./connector-prompts.ts";
import {
  descriptionOf,
  matchedDescriptionOf,
  ownDescriptions,
} from "./descriptions.ts";

// What an app in the catalog is for: Grasp's own connectors, the suites and
// the built-ins serving their vendor's MCP server, in a short tagline in the
// page's language where it has one; a connector made from a URL has none.

// The release's: each package under packages/connectors, by its provider as
// the catalog lists it, and each connector serving a vendor's MCP server.
const packages = import.meta.glob<{
  default: { manifest: { provider: string } };
}>("../../../../packages/connectors/*/src/index.ts", { eager: true });
const own = [
  ...Object.values(packages).map(({ default: { manifest } }) => ({
    source: "native",
    id: manifest.provider,
  })),
  ...vendorServers.map(({ name }) => ({ source: "connector", id: name })),
];
/** A catalog entry's source and ID, as one text. */
const keyOf = ({ source, id }: { source: string; id: string }): string =>
  `${source}:${id}`;
const madeFromUrl = { source: "connector", id: `mcp_${"0".repeat(32)}` };

describe(descriptionOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("words Grasp's own connectors in the page's language, and none for a connector made from a URL, whatever its id", () => {
    expect(promptsOf({ id: "constructor", group: "Other" })).toStrictEqual(
      promptsOf({ id: madeFromUrl.id, group: "Other" })
    );
    const entries = [
      { source: "native", id: "microsoft" },
      { source: "connector", id: "notion" },
      madeFromUrl,
      { source: "connector", id: "constructor" },
    ];
    const english = entries.map(descriptionOf);
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const inDutch = entries.map(descriptionOf);
    expect({ english, inDutch }).toStrictEqual({
      english: [
        "Outlook email and calendar, OneDrive and SharePoint files",
        "Search and update pages, wikis, and databases",
        null,
        null,
      ],
      inDutch: [
        "Outlook-mail en -agenda, OneDrive- en SharePoint-bestanden",
        "Pagina's, wiki's en databases doorzoeken en bijwerken",
        null,
        null,
      ],
    });
  });
});

// A connector of the release may have no tagline: lists word it by its
// category and its page by a general sentence (integration-facts.ts).
const worded = Object.entries(ownDescriptions).flatMap(([source, byId]) =>
  Object.keys(byId ?? {}).map((id) => ({ source, id }))
);

describe("Grasp's own taglines", () => {
  it("are each for a connector of the release", () => {
    const release = new Set(own.map(keyOf));
    expect(worded.map(keyOf).filter((key) => !release.has(key))).toStrictEqual(
      []
    );
  });
});

describe(matchedDescriptionOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("matches Grasp's own connectors in the English the English page shows, as well as in the page's language", () => {
    const english = worded.map(descriptionOf);
    expect(worded.map(matchedDescriptionOf)).toStrictEqual(
      english.map((words) => `${words} ${words}`)
    );
    i18n.loadAndActivate({ locale: "de", messages: german });
    expect(worded.map(matchedDescriptionOf)).toStrictEqual(
      worded.map((entry, at) => `${descriptionOf(entry)} ${english[at]}`)
    );
    expect(matchedDescriptionOf(madeFromUrl)).toBe("");
  });
});
