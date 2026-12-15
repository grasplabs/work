import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { messages as spanish } from "../locales/es/messages.po";
import { messages as french } from "../locales/fr/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { promptsOf } from "./connector-prompts.ts";
import {
  allCuratedDescriptions,
  descriptionOf,
  matchedDescriptionOf,
  shortTagline,
  taglineOf,
} from "./descriptions.ts";

// What an app in the catalog is for: `descriptionOf` keeps the full catalog
// description for detail pages, panels, and tooltips (with Grasp's own
// built-ins localized); `taglineOf` returns crisp short taglines for compact
// list rows; `matchedDescriptionOf` preserves curated localized, English, and
// raw catalog text so search finds every app cleanly.

describe(descriptionOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  const microsoft = {
    source: "native",
    id: "microsoft",
    name: "Microsoft 365",
    description: null,
  };
  const notion = {
    source: "connector",
    id: "notion",
    name: "Notion",
    description: null,
  };
  const github = {
    source: "composio",
    id: "github",
    name: "GitHub",
    description:
      "GitHub is a cloud-based developer platform for hosting code repositories and pull requests.",
  };
  const apaleo = {
    source: "composio",
    id: "apaleo",
    name: "Apaleo",
    description:
      "Apaleo is a cloud-based property management platform handling reservations, billing, and housekeeping.",
  };
  const madeFromUrl = {
    source: "connector",
    id: `mcp_${"0".repeat(32)}`,
    name: "Internal MCP",
    description: null,
  };

  it("words Grasp's own connectors in the page's language and keeps full catalog descriptions for Composio apps", () => {
    expect(promptsOf({ id: "constructor", group: "Other" })).toStrictEqual(
      promptsOf({ id: madeFromUrl.id, group: "Other" })
    );
    const entries = [microsoft, notion, github, apaleo, madeFromUrl];
    const english = entries.map(descriptionOf);
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const inDutch = entries.map(descriptionOf);
    expect({ english, inDutch }).toStrictEqual({
      english: [
        "Outlook email, calendar, and OneDrive files",
        "Search and update pages, wikis, and databases",
        github.description,
        apaleo.description,
        null,
      ],
      inDutch: [
        "Outlook-e-mail, agenda en OneDrive-bestanden",
        "Pagina's, wiki's en databases doorzoeken en bijwerken",
        github.description,
        apaleo.description,
        null,
      ],
    });
  });

  it("matches curated connectors in the page's language, English, and their raw catalog description", () => {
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

    const googledocs = {
      source: "composio",
      id: "googledocs",
      name: "Google Docs",
      description:
        "Google Docs is a cloud-based word processor with real-time collaboration.",
    };
    expect(matchedDescriptionOf(googledocs)).toBe(
      "Dokumente schreiben und bearbeiten Write and edit documents Google Docs is a cloud-based word processor with real-time collaboration."
    );
    expect(matchedDescriptionOf(apaleo)).toBe(apaleo.description);
  });
});

describe(taglineOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  const microsoft = {
    source: "native",
    id: "microsoft",
    name: "Microsoft 365",
    description: null,
  };
  const notion = {
    source: "connector",
    id: "notion",
    name: "Notion",
    description: null,
  };
  const github = {
    source: "composio",
    id: "github",
    name: "GitHub",
    description:
      "GitHub is a cloud-based developer platform for hosting code repositories and pull requests.",
  };
  const calendly = {
    source: "composio",
    id: "calendly",
    name: "Calendly",
    description:
      "Calendly is an appointment scheduling tool that automates meeting invitations and availability.",
  };
  const apaleo = {
    source: "composio",
    id: "apaleo",
    name: "Apaleo",
    description:
      "Apaleo is a cloud-based property management platform handling reservations, billing, and housekeeping.",
  };
  const madeFromUrl = {
    source: "connector",
    id: `mcp_${"0".repeat(32)}`,
    name: "Internal MCP",
    description: null,
  };

  it("words curated connectors in the page's language and shortens long-tail catalog descriptions", () => {
    const entries = [microsoft, notion, github, calendly, apaleo, madeFromUrl];
    const english = entries.map(taglineOf);
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const inDutch = entries.map(taglineOf);
    expect({ english, inDutch }).toStrictEqual({
      english: [
        "Outlook email, calendar, and OneDrive files",
        "Search and update pages, wikis, and databases",
        "Manage code, PRs, and issues",
        "Schedule meetings and bookings",
        "Property management platform",
        null,
      ],
      inDutch: [
        "Outlook-e-mail, agenda en OneDrive-bestanden",
        "Pagina's, wiki's en databases doorzoeken en bijwerken",
        "Code, PR's en issues beheren",
        "Vergaderingen en afspraken plannen",
        "Property management platform",
        null,
      ],
    });
  });

  it("translates curated Composio taglines in German, Spanish, and French too", () => {
    const sample = {
      source: "composio",
      id: "sendgrid",
      name: "SendGrid",
      description:
        "SendGrid is a cloud-based email delivery platform providing transactional and marketing email.",
    };
    i18n.loadAndActivate({ locale: "de", messages: german });
    const de = taglineOf(sample);
    i18n.loadAndActivate({ locale: "es", messages: spanish });
    const es = taglineOf(sample);
    i18n.loadAndActivate({ locale: "fr", messages: french });
    const fr = taglineOf(sample);
    expect({ de, es, fr }).toStrictEqual({
      de: "Transaktions-E-Mails senden",
      es: "Envía correos transaccionales",
      fr: "Envoyer des e-mails transactionnels",
    });
  });

  it("keeps every curated entry's English field aligned with its message and free of trailing periods", () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const mismatches = allCuratedDescriptions().flatMap(
      ([source, id, entry]) => {
        const rendered = i18n._(entry.words);
        const problems: string[] = [];
        if (rendered !== entry.english) {
          problems.push(
            `${source}:${id} drift: "${rendered}" !== "${entry.english}"`
          );
        }
        if (entry.english.endsWith(".")) {
          problems.push(`${source}:${id} ends with a period`);
        }
        return problems;
      }
    );
    expect(mismatches).toStrictEqual([]);
  });

  it("returns null for empty, whitespace-only, or missing descriptions", () => {
    expect([
      taglineOf({
        source: "composio",
        id: "unknown_tool",
        name: "Unknown",
        description: "   ",
      }),
      taglineOf({
        source: "connector",
        id: `mcp_${"a".repeat(32)}`,
        name: "Custom Connector",
      }),
      descriptionOf({
        source: "connector",
        id: `mcp_${"a".repeat(32)}`,
        name: "Custom Connector",
      }),
    ]).toStrictEqual([null, null, null]);
  });
});

describe(shortTagline, () => {
  it.each([
    {
      name: "Apaleo",
      input:
        "Apaleo is a cloud-based property management platform handling reservations, billing, and housekeeping.",
      want: "Property management platform",
    },
    {
      name: "Acuity Scheduling",
      input:
        "Acuity Scheduling is an online appointment scheduling platform for managing availability and bookings.",
      want: "Appointment scheduling platform",
    },
    {
      name: "Affinda",
      input:
        "Affinda provides an AI-powered document processing platform that automates data extraction.",
      want: "Document processing platform",
    },
    {
      name: "ActiveMerge",
      input:
        "ActiveMerge automates document and image generation, document merging, e-signatures, and templates.",
      want: "Document and image generation",
    },
    {
      name: "AgentMail",
      input:
        "AgentMail provides programmable email inboxes, messages, drafts, domains, and webhooks.",
      want: "Programmable email inboxes",
    },
    {
      name: "SendGrid",
      input:
        "SendGrid is a cloud-based email delivery platform providing transactional and marketing email services.",
      want: "Email delivery platform",
    },
    {
      name: "Google Docs",
      input:
        "Google Docs is a cloud-based word processor with real-time collaboration, version history, and sharing.",
      want: "Word processor",
    },
  ])("shortens $name cleanly", ({ name, input, want }) => {
    expect(shortTagline(input, name)).toBe(want);
  });

  it("keeps 'X, Y, and Z' lists intact instead of cutting mid-list", () => {
    expect([
      shortTagline(
        "Asana helps teams organize, track, and manage their work.",
        "Asana"
      ),
      shortTagline(
        "Microsoft Teams integrates chat, video meetings, and file storage across your organization.",
        "Microsoft Teams"
      ),
      shortTagline(
        "Create, edit, and share documents securely in real time.",
        "DocApp"
      ),
      shortTagline(
        "Send, track, and optimize transactional email at scale.",
        "MailApp"
      ),
    ]).toStrictEqual([
      "Organize, track, and manage their work",
      "Chat, video meetings, and file storage",
      "Create, edit, and share documents securely",
      "Send, track, and optimize transactional",
    ]);
  });

  it("strips any leading third-person verb, 'Use {Name} to', and leftover leading articles", () => {
    expect(
      shortTagline("Mem0 assists with long-term memory for AI agents.", "Mem0")
    ).toBe("Assists with long-term memory");
    expect(shortTagline("iCloud stores photos.", "iCloud")).toBe(
      "Stores photos"
    );
    expect(
      shortTagline("Use Acme to manage invoices and expenses.", "Acme")
    ).toBe("Manage invoices and expenses");
    expect(shortTagline("Acme - the best CRM for small teams.", "Acme")).toBe(
      "CRM for small teams"
    );
  });

  it("strips stacked marketing adjectives and audience or generic-noun wrappers", () => {
    expect([
      shortTagline(
        "Acme is a modern, cloud-based, and AI-powered billing tool for SaaS teams.",
        "Acme"
      ),
      shortTagline(
        "Acme helps teams track inventory and shipments across warehouses.",
        "Acme"
      ),
      shortTagline(
        "Acme allows users to automate onboarding checklists and tasks.",
        "Acme"
      ),
      shortTagline("Acme lets you publish interactive product guides.", "Acme"),
      shortTagline(
        "Acme, a cloud-based sales platform, manages pipelines and quotes.",
        "Acme"
      ),
      shortTagline(
        "Platform to help you manage your business finances and operations.",
        "FinApp"
      ),
    ]).toStrictEqual([
      "Billing tool for SaaS teams",
      "Track inventory and shipments",
      "Automate onboarding checklists and tasks",
      "Publish interactive product guides",
      "Sales platform",
      "Manage your business finances and operations",
    ]);
  });

  it("backs up cleanly instead of cutting mid-phrase on long descriptions", () => {
    expect(
      shortTagline(
        "Social news website focusing on computer science and entrepreneurship.",
        "Hacker News"
      )
    ).toBe("Social news website");
    expect(
      shortTagline(
        "Real-time API for structured search engine results from Google and Bing.",
        "SerpApi"
      )
    ).toBe("Real-time API");
    expect(
      shortTagline(
        "Automate complex workflows across teams and enterprises everywhere.",
        "FlowTool"
      )
    ).toBe("Automate complex workflows");
    expect(
      shortTagline(
        "Customer relationship management software for enterprise sales and marketing teams.",
        "SalesApp"
      )
    ).toBe("Customer relationship management software");
  });

  it("handles missing names, short phrases, special casing, and bare prepositions", () => {
    expect([
      shortTagline(
        "Apaleo is a cloud-based property management platform handling reservations."
      ),
      shortTagline("A toolkit.", "Google"),
      shortTagline("Foo integrates with Slack and Jira.", "Foo"),
      shortTagline(
        "Foo offers iOS app testing, crash logs, and builds.",
        "Foo"
      ),
      shortTagline("macOS window manager for power users.", "Magnet"),
      shortTagline("npm package registry for JavaScript libraries.", "npm"),
      shortTagline("   "),
    ]).toStrictEqual([
      "Property management platform",
      "A toolkit",
      "Integrates with Slack and Jira",
      "iOS app testing",
      "macOS window manager",
      "npm package registry",
      "",
    ]);
  });
});
