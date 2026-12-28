import { describe, expect, it } from "vite-plus/test";

import { isAppNamed, isAppNamedIn, plainName } from "../src/app-names.ts";

const suite = {
  name: "Microsoft 365",
  products: ["Outlook", "OneDrive", "SharePoint", "Microsoft Teams"],
};
const workspace = {
  name: "Google Workspace",
  products: ["Gmail", "Google Calendar", "Google Drive", "Google Sheets"],
};
const hubspot = { name: "HubSpot" };

describe(plainName, () => {
  it("keeps letters and digits only, in lower case and one form", () => {
    expect([
      plainName("Google Sheets"),
      plainName("google_sheets"),
      plainName("  Microsoft-365 "),
      // "ﬁ" is one character for "fi"; "é" composed and decomposed.
      plainName("ﬁrecrawl"),
      plainName("Caf\u00E9") === plainName("Cafe\u0301"),
    ]).toStrictEqual([
      "googlesheets",
      "googlesheets",
      "microsoft365",
      "firecrawl",
      true,
    ]);
  });
});

describe(isAppNamed, () => {
  it("is the app by its name or one of its products, written any way", () => {
    expect({
      name: isAppNamed(suite, "microsoft 365"),
      product: isAppNamed(suite, "Outlook"),
      spaced: isAppNamed(hubspot, "Hub Spot"),
      productCase: isAppNamed(workspace, "gmail"),
      productSpelled: isAppNamed(workspace, "google_sheets"),
    }).toStrictEqual({
      name: true,
      product: true,
      spaced: true,
      productCase: true,
      productSpelled: true,
    });
  });

  it("is not the app for a part of a name, another app's product or nothing", () => {
    expect({
      part: isAppNamed(workspace, "Google"),
      longer: isAppNamed(hubspot, "HubSpot CRM"),
      other: isAppNamed(suite, "Gmail"),
      empty: isAppNamed(hubspot, ""),
      punctuation: isAppNamed({ name: "-" }, " - "),
      noProducts: isAppNamed(hubspot, "Outlook"),
    }).toStrictEqual({
      part: false,
      longer: false,
      other: false,
      empty: false,
      punctuation: false,
      noProducts: false,
    });
  });
});

describe(isAppNamedIn, () => {
  it("finds the app in prose by its name or a product, standing whole, case aside", () => {
    expect({
      product: isAppNamedIn(
        workspace,
        "Invoices come in by GMAIL and go to finance."
      ),
      name: isAppNamedIn(suite, "We moved to Microsoft 365 last year."),
      punctuated: isAppNamedIn(suite, "(Outlook)"),
      multiWord: isAppNamedIn(workspace, "kept in google drive, by month"),
      fullProduct: isAppNamedIn(suite, "We call in Microsoft Teams."),
      // Wrapped over a line, or spaced twice.
      wrapped: isAppNamedIn(suite, "We call in Microsoft\n  Teams."),
      // "é" decomposed in the text, composed in the name, and the other way.
      decomposedText: isAppNamedIn(
        { name: "Caf\u00E9 Pro" },
        "In Cafe\u0301 Pro."
      ),
      decomposedName: isAppNamedIn(
        { name: "Cafe\u0301 Pro" },
        "In Caf\u00E9 Pro."
      ),
    }).toStrictEqual({
      product: true,
      name: true,
      punctuated: true,
      multiWord: true,
      fullProduct: true,
      wrapped: true,
      decomposedText: true,
      decomposedName: true,
    });
  });

  it("does not find the app in a part of its name or inside a longer word", () => {
    expect({
      bareGoogle: isAppNamedIn(workspace, "We google it."),
      googleAlone: isAppNamedIn(workspace, "Ads run on Google."),
      insideWord: isAppNamedIn({ name: "ticket" }, "Answer the tickets."),
      insideNumber: isAppNamedIn({ name: "365" }, "Open 3650 rows."),
      other: isAppNamedIn(suite, "Send it by Gmail."),
      // A word of a product's name is not the product.
      bareTeams: isAppNamedIn(suite, "We coordinate across teams."),
      // Half a decomposed letter is not the name: "Cafe" in "Café".
      halfLetter: isAppNamedIn({ name: "Cafe" }, "In Cafe\u0301 Pro."),
      // A name of no letters or digits names nothing.
      punctuationOnly: isAppNamedIn({ name: "-" }, "Rows - and more."),
    }).toStrictEqual({
      bareGoogle: false,
      googleAlone: false,
      insideWord: false,
      insideNumber: false,
      other: false,
      bareTeams: false,
      halfLetter: false,
      punctuationOnly: false,
    });
  });

  it("reads a name's pattern characters as themselves", () => {
    expect({
      plus: isAppNamedIn({ name: "Notion+" }, "Tracked in Notion+ daily."),
      dot: isAppNamedIn({ name: "a.b" }, "Tracked in axb."),
    }).toStrictEqual({ plus: true, dot: false });
  });
});
