import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { descriptionOf, matchedDescriptionOf } from "./descriptions.ts";

// What an app in the catalog is for: Grasp's own connectors in the page's
// language, the suites and the built-ins serving their vendor's MCP server,
// whatever connect sends, and any other as connect sends it.

describe(descriptionOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  const microsoft = { source: "native", id: "microsoft", description: null };
  const notion = { source: "connector", id: "notion", description: null };
  const toolkit = {
    source: "composio",
    id: "google",
    description: "A toolkit.",
  };
  const notionToolkit = {
    source: "composio",
    id: "notion",
    description: "Notion's toolkit.",
  };
  const madeFromUrl = {
    source: "connector",
    id: `mcp_${"0".repeat(32)}`,
    description: null,
  };
  const entries = [microsoft, notion, toolkit, notionToolkit, madeFromUrl];

  it("words Grasp's own connectors in the page's language, and any other as the catalog describes it, whatever its slug", () => {
    const english = entries.map(descriptionOf);
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const inDutch = entries.map(descriptionOf);
    expect({ english, inDutch }).toStrictEqual({
      english: [
        "Outlook mail and calendars, and files in OneDrive and SharePoint.",
        "Search, read and write pages and databases in Notion.",
        "A toolkit.",
        "Notion's toolkit.",
        null,
      ],
      inDutch: [
        "Outlook-mail en -agenda's, en bestanden in OneDrive en SharePoint.",
        "Doorzoek, lees en schrijf pagina's en databases in Notion.",
        "A toolkit.",
        "Notion's toolkit.",
        null,
      ],
    });
  });

  it("matches Grasp's own connectors in the English the English page shows, as well as in the page's language", () => {
    const own = [
      ...["microsoft", "google"].map((id) => ({ source: "native", id })),
      ...[
        "attio",
        "canva",
        "granola",
        "linear",
        "miro",
        "moneybird",
        "notion",
        "pipedrive",
        "sentry",
        "webflow",
      ].map((id) => ({
        source: "connector",
        id,
      })),
    ].map((entry) => ({ ...entry, description: null }));
    const english = own.map(descriptionOf);
    i18n.loadAndActivate({ locale: "de", messages: german });
    expect(own.map(matchedDescriptionOf)).toStrictEqual(
      own.map((entry, at) => `${descriptionOf(entry)} ${english[at]}`)
    );
  });
});
