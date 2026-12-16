import { describe, expect, it } from "vite-plus/test";

import {
  hasUnresolvedPlaceholders,
  homeDraftOutputSchema,
  homeSkillLimits,
  homeSkillOverlaySchema,
  homeTriageOutputSchema,
  homeTriageSourceSchema,
  unresolvedPlaceholdersOf,
} from "../src/home-skills.ts";

// What Home's skills answer is checked before a person sees it: a draft
// that leaves a gap while claiming to be sure, a decision with one option,
// a line holding an address, or a field past the bound its skill states
// would otherwise reach Home as is.

/** The paths of the issues `schema` finds in `value`, or "ok". */
const issuesOf = (
  schema: {
    safeParse: (value: unknown) => {
      success: boolean;
      error?: { issues: { path: PropertyKey[] }[] };
    };
  },
  value: unknown
): string[] | "ok" => {
  const parsed = schema.safeParse(value);
  return parsed.success
    ? "ok"
    : (parsed.error?.issues ?? []).map(({ path }) => path.join("."));
};

const reply = {
  cardType: "needs_reply",
  confidence: "high",
  title: "Reply to Dana about the renewal",
  summary: "Dana asks whether the renewal can start on the first.",
  primaryDraft: { mode: "reply", body: "Yes, the first works. Talk soon." },
};

describe("placeholders a draft leaves", () => {
  it("finds bracketed gaps on one line, and never a Markdown link's text", () => {
    const text =
      "Start on [the start date] at [time]. See [the deck](https://example.test) and [x]. [one\nline]";
    expect({
      gaps: unresolvedPlaceholdersOf(text),
      link: hasUnresolvedPlaceholders("See [the deck](https://example.test)"),
      none: hasUnresolvedPlaceholders("No gap here."),
    }).toStrictEqual({
      gaps: ["[the start date]", "[time]"],
      link: false,
      none: false,
    });
  });
});

const labelOf = (dismissLabel: unknown) =>
  homeTriageOutputSchema.parse({
    cards: [
      {
        type: "needs_action",
        source: { kind: "thread", id: "t-1" },
        priority: 2,
        title: "Check the renewal",
        summary: "Review the dates.",
        dismissLabel,
      },
    ],
  }).cards[0]?.dismissLabel;

describe("a triage", () => {
  it("takes cards from a thread or an event and refuses any other source", () => {
    expect({
      thread: issuesOf(homeTriageSourceSchema, { kind: "thread", id: "t-1" }),
      event: issuesOf(homeTriageSourceSchema, { kind: "event", id: "e-1" }),
      other: issuesOf(homeTriageSourceSchema, { kind: "chat", id: "c-1" }),
    }).toStrictEqual({ thread: "ok", event: "ok", other: ["kind"] });
  });

  it("holds its fields to the skill's bounds, a commitment to its next look, and its lines free of addresses", () => {
    const card = {
      type: "needs_reply",
      source: { kind: "thread", id: "t-1" },
      priority: 2,
      title: "Reply to Dana",
      summary: "Dana asks about the renewal date.",
      consultSkills: ["home-attio"],
    };
    expect({
      ok: issuesOf(homeTriageOutputSchema, { cards: [card] }),
      longTitle: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, title: "x".repeat(homeSkillLimits.title + 1) }],
      }),
      fullTitle: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, title: "x".repeat(homeSkillLimits.title) }],
      }),
      longSummary: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, summary: "x".repeat(homeSkillLimits.summary + 1) }],
      }),
      email: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, summary: "Mail dana@acme.test back" }],
      }),
      link: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, title: "See https://acme.test/x" }],
      }),
      fourSkills: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, consultSkills: ["a", "b", "c", "d"] }],
      }),
      commitment: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, commitment: true }],
      }),
      commitmentDated: issuesOf(homeTriageOutputSchema, {
        cards: [
          {
            ...card,
            commitment: true,
            nextEvaluationAt: "2026-12-16T09:00:00+01:00",
          },
        ],
      }),
      ownRelated: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, relatedThreads: ["t-1"] }],
      }),
      priority: issuesOf(homeTriageOutputSchema, {
        cards: [{ ...card, priority: 6 }],
      }),
    }).toStrictEqual({
      ok: "ok",
      longTitle: ["cards.0.title"],
      fullTitle: "ok",
      longSummary: ["cards.0.summary"],
      email: ["cards.0.summary"],
      link: ["cards.0.title"],
      fourSkills: ["cards.0.consultSkills"],
      commitment: ["cards.0.nextEvaluationAt"],
      commitmentDated: "ok",
      ownRelated: ["cards.0.relatedThreads"],
      priority: ["cards.0.priority"],
    });
  });

  it("keeps two to four plain words and falls back without dropping a card", () => {
    const valid = [
      "Skip reply",
      "Already handled",
      "Écarter cette note",
      "Ya está todo hecho",
      "Don't show again",
    ];
    expect(valid.map(labelOf)).toStrictEqual(valid);
    const unsafe = [
      null,
      3,
      "",
      "Dismiss",
      "This has been handled already",
      "Skip  reply",
      "Skip\nreply",
      "Skip reply\n",
      "Skip\u200B reply",
      "Skip \u202Ereply",
      "Skip <reply>",
      "See evil.test",
      "Email me@example.test",
      "Skip 123",
      `Skip ${"x".repeat(24)}`,
    ];
    expect(unsafe.map(labelOf)).toStrictEqual(unsafe.map(() => null));
  });

  it("fills what a card leaves out", () => {
    expect(
      homeTriageOutputSchema.parse({
        cards: [
          {
            type: "needs_prep",
            source: { kind: "event", id: "e-1" },
            priority: 5,
            title: "Prep the board call",
            summary: "Board call at three.",
          },
        ],
      })
    ).toStrictEqual({
      cards: [
        {
          type: "needs_prep",
          source: { kind: "event", id: "e-1" },
          relatedThreads: [],
          mergeIntoCardId: null,
          priority: 5,
          title: "Prep the board call",
          summary: "Board call at three.",
          dismissLabel: null,
          consultSkills: [],
          nudge: false,
          commitment: false,
          nextEvaluationAt: null,
          expiresAt: null,
          needsCalendar: false,
          needsBrain: false,
          declineSuitable: false,
        },
      ],
      resolvesCardIds: [],
    });
  });
});

describe("a draft", () => {
  it("is as sure as it claims: no gap when sure, named gaps when fairly sure, a question and nothing drafted when unsure or in conflict", () => {
    const gap = { ...reply.primaryDraft, body: "Yes, from [the start date]." };
    expect({
      sure: issuesOf(homeDraftOutputSchema, reply),
      sureWithGap: issuesOf(homeDraftOutputSchema, {
        ...reply,
        primaryDraft: gap,
      }),
      fairly: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "medium",
        primaryDraft: gap,
        missingDetail: "The start date",
      }),
      fairlyUnnamed: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "medium",
        primaryDraft: gap,
      }),
      fairlyTwoGaps: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "medium",
        primaryDraft: { ...gap, body: "From [the start date] at [time]." },
        missingDetail: "The start date and time",
      }),
      unsure: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "low",
        primaryDraft: null,
        clarifyPrompt: "Do you want to renew at all?",
      }),
      unsureDrafted: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "low",
        clarifyPrompt: "Do you want to renew at all?",
      }),
      conflict: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "conflict",
        primaryDraft: null,
        whyContext: "Two different prices were quoted.",
      }),
      conflictDrafted: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "conflict",
      }),
    }).toStrictEqual({
      sure: "ok",
      sureWithGap: ["confidence"],
      fairly: "ok",
      fairlyUnnamed: ["missingDetail"],
      fairlyTwoGaps: "ok",
      unsure: "ok",
      unsureDrafted: ["clarifyPrompt"],
      conflict: "ok",
      conflictDrafted: ["primaryDraft"],
    });
  });

  it("answers a reply once, lays a decision out in two or three distinct options, and preps a meeting with bullets and an answer", () => {
    const decision = {
      ...reply,
      cardType: "needs_decision",
      primaryDraft: null,
      recommendation: "Approve the smaller budget.",
      options: [
        { label: "Approve", body: "Approved." },
        { label: "Decline", body: "Not this quarter." },
      ],
    };
    const prep = {
      cardType: "needs_prep",
      confidence: "high",
      title: "Board call at three",
      summary: "Quarterly board call.",
      prepBullets: ["Meeting the board about the quarter."],
      rsvpRecommendation: "accept",
    };
    expect({
      replyWithOptions: issuesOf(homeDraftOutputSchema, {
        ...reply,
        options: decision.options,
      }),
      replyWithDecline: issuesOf(homeDraftOutputSchema, {
        ...reply,
        declineDraft: "Thanks, but not this time. Let's talk next year.",
      }),
      replyWithoutReply: issuesOf(homeDraftOutputSchema, {
        ...reply,
        primaryDraft: null,
      }),
      decision: issuesOf(homeDraftOutputSchema, decision),
      decisionOneOption: issuesOf(homeDraftOutputSchema, {
        ...decision,
        options: decision.options.slice(0, 1),
      }),
      decisionSameLabels: issuesOf(homeDraftOutputSchema, {
        ...decision,
        options: [
          decision.options[0],
          { ...decision.options[1], label: "approve" },
        ],
      }),
      decisionLongLabel: issuesOf(homeDraftOutputSchema, {
        ...decision,
        options: [
          decision.options[0],
          {
            ...decision.options[1],
            label: "x".repeat(homeSkillLimits.optionLabel + 1),
          },
        ],
      }),
      decisionDeclines: issuesOf(homeDraftOutputSchema, {
        ...decision,
        declineDraft: "No.",
      }),
      prep: issuesOf(homeDraftOutputSchema, prep),
      prepWithoutAnswer: issuesOf(homeDraftOutputSchema, {
        ...prep,
        rsvpRecommendation: null,
      }),
      prepLongBullet: issuesOf(homeDraftOutputSchema, {
        ...prep,
        prepBullets: ["x".repeat(homeSkillLimits.prepBullet + 1)],
      }),
      prepDrafted: issuesOf(homeDraftOutputSchema, {
        ...prep,
        primaryDraft: reply.primaryDraft,
      }),
      replyWithBullets: issuesOf(homeDraftOutputSchema, {
        ...reply,
        prepBullets: prep.prepBullets,
      }),
      actionWithNothing: issuesOf(homeDraftOutputSchema, {
        ...reply,
        cardType: "needs_action",
        primaryDraft: null,
      }),
      slotsWithoutDraft: issuesOf(homeDraftOutputSchema, {
        ...prep,
        proposedSlots: [
          { start: "2026-12-16T09:00:00Z", end: "2026-12-16T09:30:00Z" },
        ],
      }),
    }).toStrictEqual({
      replyWithOptions: ["options"],
      replyWithDecline: "ok",
      replyWithoutReply: ["primaryDraft"],
      decision: "ok",
      decisionOneOption: ["options"],
      decisionSameLabels: ["options"],
      decisionLongLabel: ["options.1.label"],
      decisionDeclines: ["declineDraft"],
      prep: "ok",
      prepWithoutAnswer: ["prepBullets"],
      prepLongBullet: ["prepBullets.0"],
      prepDrafted: ["primaryDraft"],
      replyWithBullets: ["prepBullets"],
      actionWithNothing: ["followUpActions"],
      slotsWithoutDraft: ["proposedSlots"],
    });
  });

  it("holds why it matters and its follow-ups to their bounds, two follow-ups at most", () => {
    const action = {
      skill: "home-attio",
      tool: "ATTIO_CREATE_NOTE",
      label: "Log note in Attio",
      summary: "Adds what was agreed to the account.",
      input: { note: "Renewal from the first." },
    };
    expect({
      ok: issuesOf(homeDraftOutputSchema, {
        ...reply,
        whyContext: "x".repeat(homeSkillLimits.whyContext),
        followUpActions: [action, action],
      }),
      longWhy: issuesOf(homeDraftOutputSchema, {
        ...reply,
        whyContext: "x".repeat(homeSkillLimits.whyContext + 1),
      }),
      three: issuesOf(homeDraftOutputSchema, {
        ...reply,
        followUpActions: [action, action, action],
      }),
      longLabel: issuesOf(homeDraftOutputSchema, {
        ...reply,
        followUpActions: [
          { ...action, label: "x".repeat(homeSkillLimits.followUpLabel + 1) },
        ],
      }),
      longSummary: issuesOf(homeDraftOutputSchema, {
        ...reply,
        followUpActions: [
          {
            ...action,
            summary: "x".repeat(homeSkillLimits.followUpSummary + 1),
          },
        ],
      }),
      badTool: issuesOf(homeDraftOutputSchema, {
        ...reply,
        followUpActions: [{ ...action, tool: "not a tool" }],
      }),
    }).toStrictEqual({
      ok: "ok",
      longWhy: ["whyContext"],
      three: ["followUpActions"],
      longLabel: ["followUpActions.0.label"],
      longSummary: ["followUpActions.0.summary"],
      badTool: ["followUpActions.0.tool"],
    });
  });
});

describe("a person's overlay", () => {
  it("takes their tone, length, sign-off, signature, hours and note, and nothing else", () => {
    const overlay = {
      tone: "warm",
      length: "brief",
      signOff: "Best, Sam",
      appendClientSignature: false,
      workingHours: { start: "09:00", end: "17:30", days: [1, 2, 3, 4, 5] },
      customNote: "Keep it short with customers.",
    };
    expect({
      ok: issuesOf(homeSkillOverlaySchema, overlay),
      empty: issuesOf(homeSkillOverlaySchema, {}),
      backwards: issuesOf(homeSkillOverlaySchema, {
        workingHours: { start: "18:00", end: "09:00", days: [1] },
      }),
      other: issuesOf(homeSkillOverlaySchema, { ...overlay, model: "x" }),
    }).toStrictEqual({
      ok: "ok",
      empty: "ok",
      backwards: ["workingHours"],
      other: [""],
    });
  });
});

describe("a fairly sure draft", () => {
  it("allows shared and distinct gaps across options and requires a gap when drafting a message", () => {
    const decision = {
      cardType: "needs_decision",
      confidence: "medium",
      title: "Pick the start date",
      summary: "The client asks when we start.",
      recommendation: "Start in January.",
      missingDetail: "The start date",
      options: [
        { label: "January", body: "We start on [the date] in January." },
        { label: "February", body: "We start on [the date] in February." },
      ],
    };
    expect({
      noGap: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "medium",
        missingDetail: "The date",
      }),
      sharedGap: issuesOf(homeDraftOutputSchema, decision),
      twoGaps: issuesOf(homeDraftOutputSchema, {
        ...decision,
        options: [
          decision.options[0],
          { ...decision.options[1], body: "On [another day]." },
        ],
      }),
      replyAndDecline: issuesOf(homeDraftOutputSchema, {
        ...reply,
        confidence: "medium",
        missingDetail: "The date",
        primaryDraft: { mode: "reply", body: "Yes, from [the date]." },
        declineDraft: "Not from [the date], sorry. Let's talk later.",
      }),
      prep: issuesOf(homeDraftOutputSchema, {
        cardType: "needs_prep",
        confidence: "medium",
        title: "Board call at three",
        summary: "Quarterly board call.",
        missingDetail: "Who else joins",
        prepBullets: ["Meeting the board about the quarter."],
        rsvpRecommendation: "accept",
      }),
      actionOnly: issuesOf(homeDraftOutputSchema, {
        cardType: "needs_action",
        confidence: "medium",
        title: "Log the renewal",
        summary: "The renewal was agreed.",
        missingDetail: "The deal's stage",
        followUpActions: [
          {
            skill: "home-attio",
            tool: "ATTIO_CREATE_NOTE",
            label: "Log note in Attio",
            summary: "Adds what was agreed.",
            input: {},
          },
        ],
      }),
      unnamed: issuesOf(homeDraftOutputSchema, {
        cardType: "needs_prep",
        confidence: "medium",
        title: "Board call at three",
        summary: "Quarterly board call.",
        prepBullets: ["Meeting the board about the quarter."],
        rsvpRecommendation: "accept",
      }),
    }).toStrictEqual({
      sharedGap: "ok",
      noGap: ["missingDetail"],
      twoGaps: "ok",
      replyAndDecline: "ok",
      prep: "ok",
      actionOnly: "ok",
      unnamed: ["missingDetail"],
    });
  });
});

/** What the draft schema says of `reply` with `title`. */
const titled = (title: string) =>
  issuesOf(homeDraftOutputSchema, { ...reply, title });

describe("a line shown on Home", () => {
  it("keeps a company named for its domain, and refuses an address, a link, an IP address or a phone number", () => {
    expect(
      Object.fromEntries(
        [
          "Reply to Booking.com",
          "Monday.com renewal",
          "Ocean.io intro",
          "Character.ai pricing",
          "Data: Q3 numbers",
          "Meet at 3:30",
          "Write dana@acme.test",
          "See https://acme.test",
          "Open mailto:dana",
          "Run javascript:alert(1)",
          "Host 10.0.0.1 is down",
          "Call +31 6 1234 5678",
          "See www.acme.test",
        ].map((title) => [title, titled(title)])
      )
    ).toStrictEqual({
      "Reply to Booking.com": "ok",
      "Monday.com renewal": "ok",
      "Ocean.io intro": "ok",
      "Character.ai pricing": "ok",
      "Data: Q3 numbers": "ok",
      "Meet at 3:30": "ok",
      "Write dana@acme.test": ["title"],
      "See https://acme.test": ["title"],
      "Open mailto:dana": ["title"],
      "Run javascript:alert(1)": ["title"],
      "Host 10.0.0.1 is down": ["title"],
      "Call +31 6 1234 5678": ["title"],
      "See www.acme.test": ["title"],
    });
  });
});
