// An ID or a field's name as words, wherever the page reads one out: a
// step's ID on its card, a field of what a run passed on in the Inbox.

/**
 * Words an ID writes in lower case that read only as their capitals: none
 * that is also an everyday English word ("it", "us", "to"), so a name never
 * shouts one.
 */
const acronyms: ReadonlyMap<string, string> = new Map(
  [
    "AI",
    "API",
    "BCC",
    "CC",
    "CRM",
    "CSV",
    "DNS",
    "ERP",
    "FAQ",
    "HTML",
    "HTTP",
    "HTTPS",
    "IBAN",
    "ID",
    "IDs",
    "JSON",
    "KPI",
    "LLM",
    "MCP",
    "PDF",
    "ROI",
    "SKU",
    "SLA",
    "SMS",
    "SQL",
    "SSO",
    "URI",
    "URL",
    "URLs",
    "UTC",
    "UUID",
    "VAT",
    "XML",
  ].map((acronym) => [acronym.toLowerCase(), acronym])
);

/** "urgentGermanDecision", "send_reply", "mail.send" or "sla" read as words: "Urgent german decision", "Send reply", "Mail send", "SLA". */
export const humanized = (id: string): string => {
  const words = id
    .replaceAll(/[._-]+/gu, " ")
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    // An acronym before a word ("HTMLParser"), but not one made plural
    // ("userIDs", "apiURLs"), whose "s" ends it.
    .replaceAll(
      /(?<upper>[A-Z])(?<next>[A-Z](?!s(?![a-z]))[a-z])/gu,
      "$<upper> $<next>"
    )
    .trim()
    .split(/\s+/u)
    .map(
      (word, index) =>
        acronyms.get(word.toLowerCase()) ??
        // Keep a word in capitals (an acronym, plural too) as it is.
        (index === 0 || /^[A-Z0-9]{2,}s?$/u.test(word)
          ? word
          : word.toLowerCase())
    );
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};
