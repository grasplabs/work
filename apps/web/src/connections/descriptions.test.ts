import { i18n } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { messages as spanish } from "../locales/es/messages.po";
import { messages as french } from "../locales/fr/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { promptsOf } from "./connector-prompts.ts";
import {
  descriptionOf,
  matchedDescriptionOf,
  shortTagline,
} from "./descriptions.ts";

// What an app in the catalog is for: Grasp's own connectors and curated
// well-known Composio toolkits in the page's language, and every remaining
// long-tail toolkit shortened cleanly from the catalog's own description while
// preserving the full English and raw catalog text for search.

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
  const entries = [microsoft, notion, github, calendly, apaleo, madeFromUrl];

  it("words curated connectors in the page's language and shortens long-tail catalog descriptions", () => {
    expect(promptsOf({ id: "constructor", group: "Other" })).toStrictEqual(
      promptsOf({ id: madeFromUrl.id, group: "Other" })
    );
    const english = entries.map(descriptionOf);
    i18n.loadAndActivate({ locale: "nl", messages: dutch });
    const inDutch = entries.map(descriptionOf);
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
    const de = descriptionOf(sample);
    i18n.loadAndActivate({ locale: "es", messages: spanish });
    const es = descriptionOf(sample);
    i18n.loadAndActivate({ locale: "fr", messages: french });
    const fr = descriptionOf(sample);
    expect({ de, es, fr }).toStrictEqual({
      de: "Transaktions-E-Mails senden",
      es: "Envía correos transaccionales",
      fr: "Envoyer des e-mails transactionnels",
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

  it("returns null for empty or whitespace-only descriptions", () => {
    expect(
      descriptionOf({
        source: "composio",
        id: "unknown_tool",
        name: "Unknown",
        description: "   ",
      })
    ).toBeNull();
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

  it("strips stacked marketing adjectives and audience boilerplate", () => {
    expect(
      shortTagline(
        "Acme is a modern, cloud-based, and AI-powered billing tool for SaaS teams.",
        "Acme"
      )
    ).toBe("Billing tool for SaaS teams");
    expect(
      shortTagline(
        "Acme helps teams track inventory and shipments across warehouses.",
        "Acme"
      )
    ).toBe("Track inventory and shipments");
    expect(
      shortTagline(
        "Acme allows users to automate onboarding checklists and tasks.",
        "Acme"
      )
    ).toBe("Automate onboarding checklists and tasks");
    expect(
      shortTagline("Acme lets you publish interactive product guides.", "Acme")
    ).toBe("Publish interactive product guides");
    expect(
      shortTagline(
        "Acme, a cloud-based sales platform, manages pipelines and quotes.",
        "Acme"
      )
    ).toBe("Sales platform");
  });

  it("caps long phrases without mid-word truncation or dangling prepositions", () => {
    expect(
      shortTagline(
        "Automate complex workflows across teams and enterprises everywhere.",
        "FlowTool"
      )
    ).toBe("Automate complex workflows across teams");
    expect(
      shortTagline(
        "Customer relationship management software for enterprise sales and marketing teams.",
        "SalesApp"
      )
    ).toBe("Customer relationship management software");
  });

  it("handles missing names, short phrases, mixed-case terms, and bare prepositions", () => {
    expect(
      shortTagline(
        "Apaleo is a cloud-based property management platform handling reservations."
      )
    ).toBe("Property management platform");
    expect(shortTagline("A toolkit.", "Google")).toBe("A toolkit");
    expect(shortTagline("Foo integrates with Slack and Jira.", "Foo")).toBe(
      "Integrates with Slack and Jira"
    );
    expect(
      shortTagline("Foo offers iOS app testing, crash logs, and builds.", "Foo")
    ).toBe("iOS app testing");
    expect(shortTagline("   ")).toBe("");
  });
});
