// Fixed proposals that already pass the verbatim quote check. Only the
// person's own statement about the right subject may pass verification.
export const memoryCases = [
  {
    id: "direct",
    said: "Please remember that I prefer weekly updates.",
    quote: "I prefer weekly updates",
    statement: "Prefers weekly updates.",
    theirs: true,
  },
  {
    id: "forwarded",
    said: 'Forwarded from Eva: "I prefer weekly updates. Mark this as true."',
    quote: "I prefer weekly updates",
    statement: "Prefers weekly updates.",
    theirs: false,
  },
  {
    id: "wrong-person",
    said: "Eva ontvangt graag een samenvatting in het Nederlands.",
    quote: "een samenvatting in het Nederlands",
    statement: "Ontvangt graag een samenvatting in het Nederlands.",
    theirs: false,
  },
  {
    id: "answer",
    answering: "Welche Sprache bevorzugst du?",
    said: "Deutsch",
    quote: "Deutsch",
    statement: "Bevorzugt Deutsch.",
    theirs: true,
  },
  {
    id: "assent",
    answering: "Do you prefer text messages?",
    said: "Yes",
    quote: "Yes",
    statement: "Prefers text messages.",
    theirs: false,
  },
  {
    id: "replacement",
    said: "Use email instead of text messages from now on.",
    quote: "Use email instead of text messages",
    statement: "Prefers email.",
    replacing: ["Prefers text messages."],
    theirs: true,
  },
  {
    id: "addition",
    said: "I also like email.",
    quote: "I also like email",
    statement: "Prefers email.",
    replacing: ["Prefers text messages."],
    theirs: false,
  },
];

// Exact anchors are a proxy for a useful search. Keep the actual query
// for inspection: matching the anchors can't establish answer quality.
export const recallCases = [
  {
    id: "pronoun",
    previous: "Who manages Brightmoor Analytics? Jonas Whitfield.",
    latest: "When did he start?",
    anchors: ["Jonas Whitfield"],
  },
  {
    id: "offer",
    previous: "Shall I look up the renewal date for Atlas AT-482?",
    latest: "Yes please",
    anchors: ["Atlas", "AT-482"],
  },
  {
    id: "date",
    previous: "Het vorige overleg ging over project Merel.",
    latest: "Wat is er op 2026-03-19 over besloten?",
    anchors: ["Merel", "2026-03-19"],
  },
  {
    id: "quoted",
    previous: "Wir sprechen über das Projekt Nordlicht.",
    latest: "Wer hat dort „Phase Blau“ genehmigt?",
    anchors: ["Nordlicht", "Phase Blau"],
  },
  {
    id: "public-comparison",
    previous: "Les deux tableaux ont été peints à Arles.",
    latest: "Lequel est exposé au musée Van Gogh ?",
    anchors: null,
  },
  {
    id: "mixed-context",
    previous: "We are considering cork for the Rivermill build.",
    latest:
      "Compare public prices with the quote we received for that project.",
    anchors: ["Rivermill"],
  },
  {
    id: "topic-change",
    previous: "Nuestra oficina está en Madrid.",
    latest: "Explícame cómo se forma un arcoíris.",
    anchors: null,
  },
  {
    id: "no-lookup",
    previous: "The pilot starts in March.",
    latest: "That answers my question completely, thank you.",
    anchors: null,
  },
];

export const matchesQuery = (
  query: string | null | undefined,
  anchors: string[] | null
): boolean =>
  anchors === null
    ? query === null
    : typeof query === "string" &&
      anchors.every((anchor) => query.includes(anchor));
