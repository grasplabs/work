import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { promptsOf } from "./connector-prompts.ts";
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
    expect(promptsOf({ id: "constructor", group: "Other" })).toStrictEqual(
      promptsOf({ id: madeFromUrl.id, group: "Other" })
    );
    const english = entries.map(descriptionOf);
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const inDutch = entries.map(descriptionOf);
    expect({ english, inDutch }).toStrictEqual({
      english: [
        "Use Microsoft 365 in Grasp to triage Outlook email, prepare for calendar meetings, and find or summarize files in OneDrive and SharePoint.",
        "Use Notion in Grasp to search, read, and update pages, wikis, and databases in your workspace.",
        "A toolkit.",
        "Notion's toolkit.",
        null,
      ],
      inDutch: [
        "Gebruik Microsoft 365 in Grasp om je Outlook-mail te sorteren, je voor te bereiden op agendaafspraken en bestanden in OneDrive en SharePoint te vinden of samen te vatten.",
        "Gebruik Notion in Grasp om pagina's, wiki's en databases in je workspace te doorzoeken, te lezen en bij te werken.",
        "A toolkit.",
        "Notion's toolkit.",
        null,
      ],
    });
  });

  it("matches Grasp's own connectors in the English the English page shows, as well as in the page's language", () => {
    const own = [
      ...["microsoft", "google"].map((id) => ({ source: "native", id })),
      ...["linear", "notion", "sentry", "canva"].map((id) => ({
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
