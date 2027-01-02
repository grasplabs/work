import { describe, expect, it } from "vite-plus/test";

import { humanized } from "../../humanized.ts";

// A name a workflow's ID gives, as its panels and cards say it.

describe("a name read from an ID", () => {
  it("reads words apart however the ID joins them", () => {
    expect(
      ["urgentGermanDecision", "send_reply", "mail.send", "HTMLParser"].map(
        humanized
      )
    ).toStrictEqual([
      "Urgent german decision",
      "Send reply",
      "Mail send",
      "HTML parser",
    ]);
  });

  it("writes a known acronym in capitals, wherever it stands and however the ID wrote it", () => {
    expect(
      [
        "sla",
        "customerId",
        "invoice_pdf",
        "apiUrl",
        "orderIds",
        "crm.sync",
        "vatRate",
        "ccList",
        "llmAnswer",
      ].map(humanized)
    ).toStrictEqual([
      "SLA",
      "Customer ID",
      "Invoice PDF",
      "API URL",
      "Order IDs",
      "CRM sync",
      "VAT rate",
      "CC list",
      "LLM answer",
    ]);
  });

  it("keeps an acronym made plural whole, in capitals as written or as known", () => {
    expect(
      ["userIDs", "apiURLs", "orderSKUs", "allPDFsSent", "HTMLParser"].map(
        humanized
      )
    ).toStrictEqual([
      "User IDs",
      "API URLs",
      "Order SKUs",
      "All PDFs sent",
      "HTML parser",
    ]);
  });

  it("leaves everyday words that look like acronyms as words", () => {
    expect(
      ["sendItToUs", "is_on", "noReplyBy", "goTo", "inOrOut"].map(humanized)
    ).toStrictEqual([
      "Send it to us",
      "Is on",
      "No reply by",
      "Go to",
      "In or out",
    ]);
  });
});
