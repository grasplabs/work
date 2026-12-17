// How `/home-look` rewrites words: rules that run in the page and give the
// same answer each time, in place of the model that would do it for real.
// They are good enough to try the interaction on any sentence of a draft.
// They work on the words as they stand, and drop or add courtesy at most:
// what was promised, for how much, for whom and by when always stays. Where nothing
// can be improved, or the rules can't do what was asked, the words stay as
// they were and the card says why.

/** The four on their buttons, and "longer" and "less formal", which are asked for in words. */
export type Tone =
  | "shorter"
  | "longer"
  | "warmer"
  | "direct"
  | "formal"
  | "casual";

export const tones = [
  { tone: "shorter", label: "Shorter" },
  { tone: "warmer", label: "Warmer" },
  { tone: "direct", label: "More direct" },
  { tone: "formal", label: "Formal" },
] as const satisfies readonly { tone: Tone; label: string }[];

type Rule = readonly [RegExp, string];

const greeting = /^(?:hi|hey|hello|dear)\b[^.!?\n]*,$/iu;
const sentenceEnd = /(?<=[.!?][”"’)]?)\s+/u;

const upperFirst = (words: string): string =>
  `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/** Every rule that fits, with a sentence's capital kept. */
const apply = (words: string, rules: readonly Rule[]): string => {
  let said = words;
  for (const [from, to] of rules) {
    said = said.replace(from, to);
  }
  const tidy = said.replaceAll(/ {2,}/gu, " ").trim();
  return /^\p{Lu}/u.test(words) ? upperFirst(tidy) : tidy;
};

/** The last line a whole mail gets when it is to be longer. */
const closing = "If anything is unclear, just let me know.";

const closingLine: Rule = [
  /^If anything is unclear, (?:just )?let me know\.$/u,
  "",
];

const shorterRules: readonly Rule[] = [
  closingLine,
  [/^Thanks for [^.,!?]*[.!]$/u, "Thanks."],
  [/^Thank you (?:so much )?for [^.,!?]*[.!]$/u, "Thank you."],
  [
    /^(?<part>Thanks|Thank you)(?: so much)? for the clear deadline,.*$/u,
    "$<part>.",
  ],
  [/^Happy to help with the case study\.$/u, "Happy to help."],
  [/^Happy to help\. /u, ""],
  [/, lovely to hear from you,$/u, ","],
  [/^Yes, of course!$/u, "Yes."],
  [/^Yes, of course, /u, "Yes, "],
  [/^(?:If you don't mind|Whenever it suits you), /u, ""],
  [/^Do feel free: /u, ""],
  [/\bturns out to be\b/u, "is"],
  [/\bin order to\b/u, "to"],
  [/\bas soon as possible\b/u, "soon"],
  [/\bwould like to\b/u, "want to"],
  [/\bat this moment\b/u, "now"],
  [/\bdue to the fact that\b/u, "because"],
  [/\bWould you be so kind as to\b/u, "Could you"],
  [
    /\b(?:really|very|just|actually|quite|simply|basically|gladly|happily|kindly) /giu,
    "",
  ],
];

const warmerRules: readonly Rule[] = [
  [
    /^(?:Hi|Hey|Hello|Dear) (?<part>[^,\n]+),$/u,
    "Hi $<part>, lovely to hear from you,",
  ],
  [/^Yes, we'll\b/u, "Yes, of course! We'll happily"],
  [/^Yes, go ahead\b/u, "Yes, of course, please go ahead"],
  [/^Thanks\.$/u, "Thank you so much!"],
  [/^Thanks for\b/u, "Thank you so much for"],
  [/^Sorry about that\b/u, "I'm so sorry about that"],
  [/^Sorry for\b/u, "I'm so sorry for"],
  [/^Happy to help\./u, "I'd love to help!"],
  [/^Could you\b/u, "Whenever it suits you, could you"],
  [/^Shall I\b/u, "Would you like me to"],
  [/^Shall we\b/u, "Would you like us to"],
  [/^Would (?!you like)/u, "If it suits you, would "],
  [/^I'll\b/u, "I'll gladly"],
  [/^We can\b/u, "We'd be glad to see what's possible: we can"],
  [/^We'll\b/u, "We'll happily"],
  [/^You can\b/u, "Do feel free: you can"],
  [/^You'll\b/u, "I promise you'll"],
  [/^Please\b/u, "If you don't mind, please"],
  [/^Let's not\b/u, "Thank you for arranging this, but let's not"],
  [/^Let's\b/u, "That would be lovely, let's"],
  [/\bworks well\b/u, "works perfectly for us"],
  [/\bhere is\b/iu, "with pleasure, here is"],
];

/** What a part of a sentence may take, where a whole one isn't picked. */
const warmerBits: readonly Rule[] = [
  [/\b(?<part>we|I|you)'ll (?!gladly|happily)/u, "$<part>'ll gladly "],
  [/\bworks well\b/u, "works perfectly"],
  [/\bthanks\b/iu, "thank you so much"],
  [/\bplease (?!feel)/u, "if you could, please "],
];

// Thanks, requests and short answers said in full. A sentence one of these
// made is no longer one it fits, so a second press adds nothing twice.
const longerRules: readonly Rule[] = [
  [/^Thanks\.$/u, "Thanks for your message."],
  [/^Thank you\.$/u, "Thank you for your message."],
  [
    /^(?<part>Thanks|Thank you(?: so much)?) for the clear deadline\.$/u,
    "$<part> for the clear deadline, it helps to know when your board needs this.",
  ],
  [
    /^(?<part>Thanks|Thank you(?: so much)?) for spotting this\.$/u,
    "$<part> for spotting this and for letting us know.",
  ],
  [
    /^(?<part>Thanks|Thank you(?: so much)?) for thinking of me\.$/u,
    "$<part> for thinking of me for the case study.",
  ],
  [/^Happy to help\.$/u, "Happy to help with the case study."],
  [/^Yes\.$/u, "Yes, that works for us."],
  [/^See you\b/u, "I look forward to seeing you"],
  [/^Let me know\b/u, "Please let me know"],
  [/^Could you (?!please\b)/u, "Could you please "],
];

const directRules: readonly Rule[] = [
  closingLine,
  [
    /^(?:(?:Thanks|Thank you|Sorry) for [^.,!?]*|Great to see [^.,!?]*|Happy to help)[.!]$/u,
    "",
  ],
  [/^Yes, of course!$/u, "Yes."],
  [/^Yes, we'll keep\b/u, "Yes. We keep"],
  [/\b(?:gladly|happily|kindly) /giu, ""],
  [
    /^Shall we go through it on\b(?<part>[^?]*)\?/u,
    "Let's go through it on$<part>.",
  ],
  [/^Shall I send\b(?<part>[^?]*)\?/u, "I'll send$<part>."],
  [/^Could you (?:please )?(?<part>[^?]*)\?/u, "Please $<part>."],
  [/^Would (?<part>[^?]*?) work for your team[^?]*\?/u, "Does $<part> work?"],
  [
    /^We can keep your 2026 price if you renew for two years instead of one\./u,
    "Renew for two years and your 2026 price stays.",
  ],
  [/^We can go up to (?<part>[^.]*)\./u, "Our limit is $<part>."],
  [/^I'd be glad to\b/u, "I'll"],
  [/\bturns out to be tight on our side\b/u, "doesn't work for us"],
  [
    /\bI'm checking the price on our side today and you'll have\b/u,
    "You'll have",
  ],
  [/\bplease go ahead without\b/u, "go ahead without"],
  [
    /\b(?:maybe|perhaps|I think|I believe|possibly|a bit|kind of|just|really) /giu,
    "",
  ],
  [/\bplease (?=book|start|send)/u, ""],
  [/\bYou can throw\b/u, "Throw"],
  [/\bYou can use\b/u, "Use"],
];

/** Words as people speak, each commitment as it was. */
const casualRules: readonly Rule[] = [
  [/^(?:Hi|Hello|Dear) (?<part>[^,\n]+),.*$/u, "Hey $<part>,"],
  [/^Yes, (?=we|go)/u, "Sure, "],
  [/^Thank you (?:so much )?for\b/u, "Thanks for"],
  [/^Thank you\b/u, "Thanks"],
  [/^Please accept my apologies\b/u, "Sorry about that"],
  [/^Would you be so kind as to\b/u, "Could you"],
  [/^(?:We are pleased|I am pleased) to confirm that\b/u, "Good news:"],
  [/\bcannot\b/gu, "can't"],
  [
    /\b(?<part>do|does|did|is|are|was|were|has|have|would|could|should) not\b/giu,
    "$<part>n't",
  ],
  [/\b(?<part>I|we|you|they) will\b/giu, "$<part>'ll"],
  [/\b(?<part>I|we|you|they) would\b/giu, "$<part>'d"],
  [/\bI am\b/gu, "I'm"],
  [/\b(?<part>we|you|they) are\b/giu, "$<part>'re"],
  [/\bmaintain\b/gu, "keep"],
  [/\bprovide you with\b/gu, "get you"],
  [/\breceive\b/gu, "get"],
  [/\bso that\b/gu, "so"],
  [/\bworks well\b/gu, "works great"],
];

const formalRules: readonly Rule[] = [
  [/^(?:Hi|Hey|Hello)\b/u, "Dear"],
  [/^Yes, we'll keep\b/u, "We are pleased to confirm that we will maintain"],
  [/^Yes, go ahead\b/u, "I hereby approve that you proceed"],
  [/^Thanks for\b/u, "Thank you for"],
  [/^Thanks\.$/u, "Thank you."],
  [/^Sorry about that\b/u, "Please accept my apologies"],
  [/^Sorry for\b/u, "My apologies for"],
  [/^Happy to help\./u, "It would be my pleasure to contribute."],
  [/^Shall I\b/u, "Would you like me to"],
  [/^Shall we\b/u, "Would you like us to"],
  [/^Could you\b/u, "Would you be so kind as to"],
  [/^Let's not do\b/u, "We have decided against"],
  [/^Let's take (?<part>[^,]+),/u, "We would prefer $<part>;"],
  [/^Here is\b/u, "Please find attached"],
  [/\bplease book\b/u, "kindly reserve"],
  [/\bworks well\b/u, "suits us well"],
  [/\bget you\b/u, "provide you with"],
  [/\bget\b/u, "obtain"],
  [/\bthrow the old one away\b/u, "disregard the previous version"],
  [/\bform follows\b/u, "form will follow"],
  [/\b(?<part>can)'t\b/giu, "$<part>not"],
  [/\bwon't\b/giu, "will not"],
  [/\b(?<part>\p{L}+)n't\b/giu, "$<part>n not"],
  [/\bLet's\b/u, "Let us"],
  [/\blet's\b/u, "let us"],
  [/\b(?<part>I|we|you|it|they)'ll\b/giu, "$<part> will"],
  [/\b(?<part>I|we|you|they)'d\b/giu, "$<part> would"],
  [/\b(?<part>we|you|they)'re\b/giu, "$<part> are"],
  [/\bI'm\b/gu, "I am"],
  [/\b(?<part>it|that|here)'s\b/giu, "$<part> is"],
  [/, so (?=your|we|I|the)/u, ", so that "],
];

/** "isn't" leaves "isn not" with one rule for all of them: its "n" belongs to the word. */
const mendNegation: Rule = [
  /\b(?<part>is|are|was|were|do|does|did|has|have|had|could|would|should|must|need)n not\b/giu,
  "$<part> not",
];

/**
 * The sentences of the made-up drafts that no general rule changes well,
 * each in its own words. However short or long, each keeps what it commits
 * to: the amount, the number, the day and the hour. A longer one stays one
 * sentence, so it is still known when it is to be shorter again.
 */
const prepared: Readonly<
  Record<string, Partial<Record<Tone, string>> | undefined>
> = {
  "Yes, we'll keep your 2026 price for the full renewal year, for the same number of seats.":
    {
      longer:
        "Yes, we'll keep your 2026 price for the full renewal year, for the same number of seats, so you pay per seat what you pay now.",
      shorter:
        "Yes, you keep your 2026 price for the full renewal year, same number of seats.",
    },
  "The updated order form follows this afternoon, so your board has it before Friday.":
    {
      longer:
        "I'll send you the updated order form this afternoon, so your board has it before Friday and has time to read it ahead of the meeting.",
      shorter: "Your board has the order form this afternoon, before Friday.",
      warmer:
        "I'll make sure the updated order form is with you this afternoon, so your board has it well before Friday.",
      direct:
        "You get the updated order form this afternoon, before your board meets on Friday.",
      casual:
        "I'll send the updated order form over this afternoon, so your board has it before Friday.",
    },
  "We can keep your 2026 price if you renew for two years instead of one.": {
    longer:
      "We'd like to keep you on your 2026 price, and we can do that if you renew for two years instead of one.",
    shorter: "Renew for two years and you keep your 2026 price.",
    formal:
      "We are able to maintain your 2026 price, provided that you renew for two years instead of one.",
    casual:
      "We can hold on to your 2026 price if you go for two years instead of one.",
  },
  "That fixes your cost through 2028.": {
    longer:
      "That fixes your cost through 2028, so you know well ahead what to budget for.",
    warmer: "That way you won't have to worry about your cost until 2029!",
    direct: "Your cost is then fixed through 2028.",
    formal: "This arrangement secures your cost through 2028.",
  },
  "Shall I send the order form for two years, so your board has it before Friday?":
    {
      longer:
        "If that works for you, shall I send the order form for two years, so your board has it before Friday and can decide on it in the meeting?",
      shorter: "Shall I send the two-year order form before Friday?",
    },
  "I'm checking the price on our side today and you'll have a firm answer from me by tomorrow noon, in time for your board.":
    {
      longer:
        "I'm checking the price on our side today, and you'll have a firm answer from me by tomorrow noon, so you can take it to your board in good time.",
      shorter:
        "I'm checking the price today. You'll have a firm answer by tomorrow noon, in time for your board.",
      warmer:
        "I'm looking into the price for you today, and I promise you'll have a firm answer by tomorrow noon, well in time for your board.",
      casual:
        "I'm checking the price on our side today, and I'll get back to you for sure by tomorrow noon, in time for your board.",
    },
  "10:00 works well, please book the big room.": {
    longer:
      "10:00 works well for us, so please go ahead and book the big room for that time.",
    shorter: "10:00 works, please book the big room.",
  },
  "I'll bring the printed agenda and we'll be there from 9:45 to set up.": {
    longer:
      "I'll bring the printed agenda for everyone, and we'll be there from 9:45 to set up, so we can start on time.",
    shorter: "We'll be there from 9:45 with the printed agenda.",
    direct: "We'll set up from 9:45 and I'll bring the printed agenda.",
  },
  "Let's take 14:00, please book the big room.": {
    longer:
      "Let's take 14:00, that suits us best, so please go ahead and book the big room for that time.",
    shorter: "14:00, please book the big room.",
  },
  "That leaves the morning to finish the agenda, which I'll send you before lunch.":
    {
      longer:
        "That leaves the morning to finish the agenda, which I'll send you before lunch, so you can read it ahead of the workshop.",
      shorter: "You'll have the agenda before lunch.",
      warmer:
        "That gives us a calm morning to finish the agenda, and I'll gladly send it to you before lunch.",
    },
  "Tuesday turns out to be tight on our side.": {
    longer:
      "I'm afraid Tuesday turns out to be tight on our side, so we'd rather find another day.",
    warmer:
      "I wish we could make Tuesday, but it turns out to be tight for us.",
    formal: "Unfortunately, Tuesday is no longer convenient for us.",
  },
  "Would Wednesday or Thursday work for your team, at any time?": {
    longer:
      "Would Wednesday or Thursday work for your team instead, at any time that suits you?",
    shorter: "Would any time on Wednesday or Thursday work?",
    direct: "Does any time on Wednesday or Thursday work for you?",
    formal:
      "Would Wednesday or Thursday, at any time, be convenient for your team?",
  },
  "Sorry for the extra round.": {
    longer:
      "Sorry for the extra round, and thank you for looking at this again.",
    shorter: "Sorry.",
    casual: "Sorry for the back and forth!",
  },
  "I'll send you a corrected invoice with the Tilburg address today, under the same number.":
    {
      longer:
        "I'll send you a corrected invoice with the Tilburg address today, under the same number, so your accountant can book it.",
      shorter:
        "You'll have a corrected invoice with the Tilburg address today, under the same number.",
      direct:
        "The corrected invoice with the Tilburg address comes today, under the same number.",
      casual:
        "I'll get you a corrected invoice with the Tilburg address today, under the same number.",
    },
  "You can throw the old one away.": {
    longer: "You can throw the old one away, as the new one takes its place.",
    shorter: "Ignore the old one.",
  },
  "Sorry about that, we missed your move.": {
    longer:
      "Sorry about that, we missed your move and should have had the new address on the invoice.",
    shorter: "Sorry, we missed your move.",
    direct: "We missed your move.",
  },
  "Could you send me the full Tilburg address, so I can get you a corrected invoice today?":
    {
      longer:
        "Could you send me the full Tilburg address, with the street and the postcode, so I can get you a corrected invoice today?",
      shorter:
        "Could you send me the full Tilburg address for a corrected invoice today?",
    },
  "You can use this: “Our team used to spend Mondays catching up.": {
    longer:
      "You can use this as my quote: “Our team used to spend Mondays catching up.",
    shorter: "Use this: “Our team used to spend Mondays catching up.",
    formal:
      "You are welcome to quote me as follows: “Our team used to spend Mondays catching up.",
  },
  "Now we start the week knowing what matters.”": {
    warmer: "Now we start every week together, knowing what truly matters.”",
    formal: "We now begin each week with a clear view of our priorities.”",
  },
  "Could you send me the final page before it goes to print?": {
    longer:
      "Could you send me the final page before it goes to print, so I can have one last look at it?",
    shorter: "Could I see the final page before it goes to print?",
  },
  "Great to see this come together.": {
    longer:
      "Great to see this come together, and thank you for all the work you put into it.",
    shorter: "Great work.",
    warmer: "I love how this is coming together, thank you for all your work!",
    formal: "I am delighted with the progress of this publication.",
  },
  "Could you send me the page as it is now, so the quote fits the story?": {
    longer:
      "Could you send me the page as it is now, so I can read it first and write a quote that fits the story?",
    shorter: "Could you send me the current page, so the quote fits?",
  },
  "You'll have it from me by Friday.": {
    longer: "You'll have it from me by Friday, well before it goes to print.",
    shorter: "You'll have it by Friday.",
    direct: "You get it by Friday.",
  },
  "I can't do this one justice before Monday, so please go ahead without my quote.":
    {
      longer:
        "I'd want to take proper time for it and can't do this one justice before Monday, so please go ahead without my quote.",
      shorter: "I can't make it before Monday, so go ahead without my quote.",
      warmer:
        "I'd so love to, but I can't do this one justice before Monday, so please go ahead without me.",
    },
  "I'd be glad to join the next one.": {
    longer: "I'd be glad to join the next one, so please do ask me again.",
    shorter: "Next time, gladly.",
    warmer: "I'd love to join the next one, so please think of me again!",
  },
  "Yes, go ahead with the night shift for €4,800.": {
    longer:
      "Yes, please go ahead with the night shift for €4,800, so the floor is ready for the opening.",
    shorter: "Yes, go ahead for €4,800.",
    direct: "Approved: €4,800 for the night shift.",
  },
  "Please put it on a separate line of the next invoice, so we can book it on the opening.":
    {
      longer:
        "Please put it on a separate line of the next invoice, apart from the other work, so we can book it on the opening.",
      shorter: "Please give it a separate line on the next invoice.",
      warmer:
        "If you don't mind, please put it on a separate line of the next invoice, so we can book it on the opening.",
      direct:
        "Put it on a separate line of the next invoice, so we can book it on the opening.",
      casual:
        "Could you put it on a separate line of the next invoice? Then we can book it on the opening.",
    },
  "We can go up to €4,000 for the night shift.": {
    longer:
      "We'd like to make tonight work, and we can go up to €4,000 for the night shift.",
    shorter: "Our limit is €4,000.",
    formal: "We are able to approve a maximum of €4,000 for the night shift.",
  },
  "If the crew can do it for that, please start tonight and send me a short confirmation.":
    {
      longer:
        "If the crew can do it for that, please start tonight and send me a short confirmation, so I know it's arranged.",
      shorter: "If that works, please start tonight and send me a short yes.",
      warmer:
        "If the crew can make that work, I'd be so grateful if you start tonight and send me a short confirmation.",
      formal:
        "Should the crew accept these terms, please commence tonight and provide me with a short confirmation.",
    },
  "Let's not do the night shift.": {
    longer: "I've thought it over, and let's not do the night shift.",
    shorter: "No night shift.",
    direct: "No to the night shift.",
    formal: "We have decided against the night shift.",
  },
  "We'll open a week later and I'll tell the guests today.": {
    longer:
      "We'll open a week later and I'll tell the guests today, so everyone knows in good time.",
    direct: "We open a week later. I tell the guests today.",
  },
  "The proposal is attached.": {
    longer:
      "The proposal is attached, so you have it before the holidays, as you asked.",
    warmer: "I'm so pleased to share the proposal with you, it's attached.",
    direct: "Here is the proposal.",
    formal: "Please find our proposal attached.",
  },
  "Pricing is on page 3, with the phased start you asked for.": {
    longer:
      "You'll find the pricing on page 3, together with the phased start you asked for.",
    shorter: "Pricing and the phased start are on page 3.",
    warmer:
      "You'll find the pricing on page 3, with the phased start you asked for, of course.",
    direct: "See page 3 for pricing and the phased start you asked for.",
    formal:
      "The pricing is set out on page 3, including the phased start you requested.",
  },
  "Shall we go through it on Monday at 10:00?": {
    longer:
      "Shall we go through it together on Monday at 10:00, so I can answer any questions you have?",
    shorter: "Shall we talk on Monday at 10:00?",
  },
  "Here is the 2027 rate sheet I promised on Tuesday.": {
    longer:
      "Here is the 2027 rate sheet I promised on Tuesday, so you have all the rates in one place.",
    shorter: "Here is the promised 2027 rate sheet.",
    direct: "The 2027 rate sheet, as promised on Tuesday.",
  },
  "Could you send me the new planning tomorrow?": {
    longer:
      "Could you send me the new planning tomorrow, so we both work from the same dates?",
  },
};

const courteous =
  /\b(?:gladly|happily|love|of course|so much|so sorry|suits you|like (?:me|us|I|we) to|feel free|perfectly|lovely|pleased|pleasure|grateful|wish|calm|relax|worry|mind|promise)\b/u;

/** A sentence in a tone by the general rules alone. */
const byRules = (sentence: string, tone: Tone): string => {
  if (greeting.test(sentence) && tone === "direct") {
    return sentence.replace(
      /^(?:Hi|Hey|Hello|Dear) (?<name>[^,\n]+),.*$/u,
      "$<name>,"
    );
  }
  switch (tone) {
    case "shorter": {
      return apply(sentence, shorterRules);
    }
    case "longer": {
      return apply(sentence, longerRules);
    }
    case "warmer": {
      return courteous.test(sentence) ? sentence : apply(sentence, warmerRules);
    }
    case "direct": {
      const said = apply(sentence, directRules);
      return said === "" ? "" : upperFirst(said);
    }
    case "formal": {
      return apply(sentence, [...formalRules, mendNegation]);
    }
    case "casual": {
      return apply(sentence, casualRules);
    }
    default: {
      return tone satisfies never;
    }
  }
};

const allTones = [
  "shorter",
  "longer",
  "warmer",
  "direct",
  "formal",
  "casual",
] as const;

/**
 * Which prepared sentence each way of saying it belongs to, so one that was
 * made less formal is still known when it is to be shorter. Only as long as
 * it reads word for word like that: with a word or a number changed by
 * hand, the rules work on what it says now.
 */
const known: ReadonlyMap<string, string> = new Map(
  Object.entries(prepared).flatMap(([sentence, ways]) => [
    ...allTones.map(
      (tone) => [ways?.[tone] ?? byRules(sentence, tone), sentence] as const
    ),
    [sentence, sentence] as const,
  ])
);

const toneSentence = (sentence: string, tone: Tone): string => {
  const first = known.get(sentence) ?? sentence;
  const own = prepared[first]?.[tone];
  const fits =
    own !== undefined &&
    (tone !== "shorter" || own.length < sentence.length) &&
    (tone !== "longer" || own.length > sentence.length);
  if (fits) {
    return own;
  }
  // What was added to a sentence goes first when it is to be shorter.
  return byRules(
    tone === "shorter" && prepared[first]?.longer === sentence
      ? first
      : sentence,
    tone
  );
};

/** The rules for part of a sentence: only what can change inside it. */
const bits: Readonly<Record<Tone, readonly Rule[]>> = {
  shorter: shorterRules,
  longer: longerRules,
  warmer: warmerBits,
  direct: directRules,
  formal: [...formalRules, mendNegation],
  casual: casualRules,
};

/** Part of a sentence, its first letter as it was. The sentence goes on after it, with a full stop of its own. */
const toneBit = (words: string, tone: Tone): string => {
  const said = apply(words, bits[tone]);
  return /[.!?]$/u.test(words) ? said : said.replace(/[.!?]$/u, "");
};

/** Every paragraph by itself, so a greeting stays a greeting and blank lines stay. */
const byParagraph = (
  words: string,
  change: (paragraph: string) => string
): string =>
  words.replaceAll(/[^\n]+/gu, (paragraph) =>
    paragraph.trim() === "" ? paragraph : change(paragraph)
  );

const isWhole = (words: string): boolean =>
  greeting.test(words.trim()) || /[.!?][”"’)]?$/u.test(words.trim());

/** A whole mail, with its greeting, ends on an offer to help, unless it has one. */
const closed = (words: string): string =>
  greeting.test(words.split("\n", 1)[0] ?? "") &&
  words.includes("\n") &&
  !/\blet me know\b|\bany questions\b/iu.test(words)
    ? `${words}\n\n${closing}`
    : words;

const inTone = (words: string, tone: Tone): string => {
  if (!isWhole(words)) {
    return toneBit(words, tone);
  }
  const said = byParagraph(words, (paragraph) =>
    paragraph
      .split(sentenceEnd)
      .map((sentence) => toneSentence(sentence, tone))
      .filter((sentence) => sentence !== "")
      .join(" ")
  );
  // All of it was courtesy: direct has nothing to keep, so it stays.
  if (said.trim() === "") {
    return words;
  }
  return tone === "longer" ? closed(said) : said;
};

/** The words a tone is asked for by, English or Dutch. */
const asks: Readonly<Record<Tone, RegExp>> = {
  shorter:
    /^(?:short|shorter|shorten|brief|briefer|concise|tighter|tighten|trim|simple|simpler|simplify|kort|korter|bondig|bondiger)$/iu,
  longer:
    /^(?:long|longer|lengthen|lengthier|expand|extend|elaborate|detail|details|detailed|fuller|lang|langer|uitgebreid|uitgebreider)$/iu,
  warmer:
    /^(?:warm|warmer|friendly|friendlier|kind|kinder|nice|nicer|personal|polite|politer|soft|softer|vriendelijk|vriendelijker|aardig|aardiger|persoonlijker|beleefder)$/iu,
  direct:
    /^(?:direct|directer|clearer|firm|firmer|confident|stronger|assertive|blunt|duidelijker|stelliger)$/iu,
  formal:
    /^(?:formal|formally|professional|professionally|businesslike|formeel|formeler|zakelijk|zakelijker)$/iu,
  casual:
    /^(?:casual|casually|informal|informally|relaxed|looser|informeel|informeler|losser)$/iu,
};

/** What "less" makes of a tone; less of the others is nothing the rules know. */
const less: Partial<Record<Tone, Tone>> = {
  shorter: "longer",
  longer: "shorter",
  formal: "casual",
  direct: "warmer",
  casual: "formal",
};

/** Words that only carry the request. */
const carries =
  /^(?:please|can|could|you|make|rewrite|write|keep|be|sound|it|this|that|the|reply|email|mail|text|tone|message|a|an|bit|little|slightly|much|more|and|but|in|way|tad|lot|some|add|give|with|on|maak|herschrijf|schrijf|het|dit|de|een|beetje|iets|wat|meer|en|toon|tekst|graag)$/iu;

/**
 * The tones an instruction asks for, in its order. None unless every word
 * of it is understood: "translate it and make it shorter" must not come
 * back as done once it is only shorter.
 */
const tonesAsked = (instruction: string): readonly Tone[] => {
  const found: Tone[] = [];
  let fewer = false;
  for (const word of instruction.match(/[\p{L}\p{M}\p{N}'’-]+/gu) ?? []) {
    const tone = allTones.find((each) => asks[each].test(word));
    if (tone !== undefined) {
      const meant = fewer ? less[tone] : tone;
      if (meant === undefined) {
        return [];
      }
      found.push(meant);
      fewer = false;
    } else if (/^(?:less|minder)$/iu.test(word)) {
      fewer = true;
    } else if (fewer && /^(?:wordy|words|woorden)$/iu.test(word)) {
      found.push("shorter");
      fewer = false;
    } else if (!carries.test(word)) {
      return [];
    }
  }
  return fewer ? [] : found;
};

/** What was typed, as a sentence: its capital and its full stop. */
const asSentence = (said: string): string => {
  const words = upperFirst(said.trim());
  return /[.!?]$/u.test(words) ? words : `${words}.`;
};

const unquoted = (words: string): string =>
  words.trim().replaceAll(/^["“'‘]|["”'’]$/gu, "");

/** Words written again, or why they stayed as they were, in one line. */
export type Rewritten = { words: string } | { why: string };

const already: Rewritten = { why: "It already reads that way." };
const shortest: Rewritten = { why: "Nothing to cut without losing something." };
const longest: Rewritten = { why: "Nothing to add without making it up." };

/** Follows an instruction typed by hand, as far as rules can. */
const follow = (words: string, instruction: string): Rewritten => {
  const asked = instruction.trim().replace(/[.!]$/u, "");
  const swap =
    /^(?:replace|change|swap)\s+(?<from>.+?)\s+(?:with|to|for|by)\s+(?<to>.+)$/iu.exec(
      asked
    )?.groups;
  if (swap !== undefined) {
    const from = unquoted(swap.from ?? "");
    return from !== "" && words.includes(from)
      ? { words: words.replaceAll(from, () => unquoted(swap.to ?? "")) }
      : { why: `“${from}” isn't in this part.` };
  }
  // Before a sentence to add: "add more detail" asks for more, not for those words.
  const wanted = tonesAsked(asked);
  const added = /^add\s+(?:that\s+)?(?<added>.+)$/iu.exec(asked)?.groups?.added;
  if (wanted.length === 0 && added !== undefined) {
    return isWhole(words)
      ? { words: `${words} ${asSentence(unquoted(added))}` }
      : { why: "Pick a whole sentence to add one after it." };
  }
  if (wanted.length === 0) {
    return {
      why: "In this preview, try shorter, longer, warmer, more direct, formal, or “change … to …”.",
    };
  }
  if (wanted.includes("longer") && !isWhole(words)) {
    return { why: "Pick a whole sentence to make it longer." };
  }
  let said = words;
  for (const tone of wanted) {
    said = inTone(said, tone);
  }
  return wanted.includes("longer") && said === words
    ? longest
    : { words: said };
};

/** The words again in a tone, or as an instruction asks; the spaces round them stay as they were. */
export const rewrite = (
  words: string,
  ask: { tone: Tone } | { instruction: string }
): Rewritten => {
  const inner = words.trim();
  const said =
    "tone" in ask
      ? { words: inTone(inner, ask.tone) }
      : follow(inner, ask.instruction);
  if ("why" in said) {
    return said;
  }
  const next = said.words.trim();
  if (next === "" || next === inner) {
    return "tone" in ask && ask.tone === "shorter" ? shortest : already;
  }
  return { words: words.replace(inner, () => next) };
};
