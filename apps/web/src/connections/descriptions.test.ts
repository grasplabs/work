import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { promptsOf } from "./connector-prompts.ts";
import { descriptionOf, matchedDescriptionOf } from "./descriptions.ts";

// What an app in the catalog is for: Grasp's own connectors, the suites and
// the built-ins serving their vendor's MCP server, in a short tagline in the
// page's language; a connector made from a URL has none.

const own = [
  ...["microsoft", "google"].map((id) => ({ source: "native", id })),
  ...[
    "attio",
    "blitz",
    "granola",
    "lemlist",
    "linear",
    "notion",
    "sentry",
    "canva",
  ].map((id) => ({
    source: "connector",
    id,
  })),
];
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

describe(matchedDescriptionOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("matches Grasp's own connectors in the English the English page shows, as well as in the page's language", () => {
    const english = own.map(descriptionOf);
    expect(own.map(matchedDescriptionOf)).toStrictEqual(
      english.map((words) => `${words} ${words}`)
    );
    i18n.loadAndActivate({ locale: "de", messages: german });
    expect(own.map(matchedDescriptionOf)).toStrictEqual(
      own.map((entry, at) => `${descriptionOf(entry)} ${english[at]}`)
    );
    expect(matchedDescriptionOf(madeFromUrl)).toBe("");
  });
});
