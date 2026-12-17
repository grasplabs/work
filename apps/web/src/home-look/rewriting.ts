// How `/home-look` rewrites words: rules that run in the page and give the
// same answer each time, in place of the model that would do it for real.
// They are good enough to try the interaction on any sentence of a draft.
// Where nothing can be improved the words come back as they were, and the
// card says so.

export type Tone = "shorter" | "warmer" | "direct" | "formal";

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

const countWords = (words: string): number =>
  words.split(/\s+/u).filter((each) => each !== "").length;

/** Every rule that fits, with a sentence's capital kept. */
const apply = (words: string, rules: readonly Rule[]): string => {
  let said = words;
  for (const [from, to] of rules) {
    said = said.replace(from, to);
  }
  const tidy = said.replaceAll(/ {2,}/gu, " ").trim();
  return /^\p{Lu}/u.test(words) ? upperFirst(tidy) : tidy;
};

const shorterRules: readonly Rule[] = [
  [/^Yes, we'll keep your 2026 price\b.*$/u, "Yes, your 2026 price stays."],
  [/^Thanks for (?:the clear deadline|spotting this)\.$/u, "Thanks."],
  [/^Thanks for thinking of me\.$/u, "Thanks for asking."],
  [/^Happy to help\. /u, ""],
  [/\bthe updated order form follows\b/iu, "the order form follows"],
  [/\bI'm checking the price on our side today\b/u, "I'm checking the price"],
  [/\byou'll have a firm answer from me\b/iu, "you'll hear from me"],
  [/\bShall we go through it on\b/u, "Shall we talk"],
  [/\bturns out to be\b/u, "is"],
  [/\bin order to\b/u, "to"],
  [/\bas soon as possible\b/u, "soon"],
  [/\bwould like to\b/u, "want to"],
  [/\bat this moment\b/u, "now"],
  [/\bPlease put it on a separate line of\b/u, "Please list it on"],
  [/\bwith the phased start you asked for\b/u, "with the phased start"],
  [
    / (?:instead of one|on our side|for your team|from me|as it is now)\b/gu,
    "",
  ],
  [/\b(?:really|very|just|actually|quite|simply|clearly) /giu, ""],
  [
    /,? (?:so (?:your|we|I|the|that|please)|in time for|which|as|because|under the same|at any time|to set up)\b[^.!?]*(?=[.!?]|$)/u,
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

const directRules: readonly Rule[] = [
  [
    /^(?:Thanks for|Thank you for|Sorry|Great to see|Happy to help)[^.!?]*[.!?]\s*/u,
    "",
  ],
  [/^Yes, we'll keep\b/u, "Yes. We keep"],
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
  [
    /,? (?:so (?:your|we|I|the|that)|in time for|which|because)\b[^.!?]*(?=[.!?]|$)/u,
    "",
  ],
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

/** Cuts a sentence that no rule made shorter: its last clause, else its last detail. */
const cut = (sentence: string): string => {
  const end = /[.!?][”"’)]?$/u.exec(sentence)?.[0] ?? "";
  const words = sentence.slice(0, sentence.length - end.length);
  const clause = words.slice(0, Math.max(0, words.lastIndexOf(", ")));
  // What is left of "If it fits, go" without its end says nothing.
  if (/^(?:if|when|whenever|once|while)\b/iu.test(words)) {
    return sentence;
  }
  if (countWords(clause) >= 3) {
    return `${clause}${end}`;
  }
  const detail =
    /^(?<kept>.*\S)\s(?:and|for|in|on|before|with|from|by|at|of|under|about|after)\s\S.*$/su.exec(
      words
    )?.groups?.kept;
  return detail !== undefined && countWords(detail) >= 4
    ? `${detail}${end}`
    : sentence;
};

/** Sentences of the drafts that no general rule changes well, each in its own words. */
const prepared: Readonly<
  Record<string, Partial<Record<Tone, string>> | undefined>
> = {
  "The updated order form follows this afternoon, so your board has it before Friday.":
    {
      warmer:
        "I'll make sure the updated order form is with you this afternoon, so your board can relax before Friday.",
    },
  "We can keep your 2026 price if you renew for two years instead of one.": {
    formal:
      "We are able to maintain your 2026 price, provided that you renew for two years instead of one.",
  },
  "That fixes your cost through 2028.": {
    shorter: "Your cost is fixed through 2028.",
    warmer: "That way you won't have to worry about your cost until 2029!",
    direct: "Your cost is then fixed through 2028.",
    formal: "This arrangement secures your cost through 2028.",
  },
  "I'm checking the price on our side today and you'll have a firm answer from me by tomorrow noon, in time for your board.":
    {
      warmer:
        "I'm looking into the price for you today, and I promise you'll have a firm answer by tomorrow noon, well in time for your board.",
    },
  "I'll bring the printed agenda and we'll be there from 9:45 to set up.": {
    direct: "We'll be there at 9:45 with the printed agenda.",
  },
  "That leaves the morning to finish the agenda, which I'll send you before lunch.":
    {
      warmer:
        "That gives us a calm morning to finish the agenda, and I'll gladly send it to you before lunch.",
    },
  "Tuesday turns out to be tight on our side.": {
    warmer:
      "I wish we could make Tuesday, but it turns out to be tight for us.",
    formal: "Unfortunately, Tuesday is no longer convenient for us.",
  },
  "Would Wednesday or Thursday work for your team, at any time?": {
    formal:
      "Would Wednesday or Thursday, at any time, be convenient for your team?",
  },
  "Sorry for the extra round.": { shorter: "Sorry." },
  "I'll send you a corrected invoice with the Tilburg address today, under the same number.":
    {
      direct:
        "You'll have a corrected invoice with the Tilburg address today, same number.",
    },
  "You can throw the old one away.": { shorter: "Ignore the old one." },
  "You can use this: “Our team used to spend Mondays catching up.": {
    shorter: "Use this: “Our team used to spend Mondays catching up.",
    formal:
      "You are welcome to quote me as follows: “Our team used to spend Mondays catching up.",
  },
  "Now we start the week knowing what matters.”": {
    shorter: "Now we know what matters.”",
    warmer: "Now we start every week together, knowing what truly matters.”",
    direct: "Now we know what matters on Monday morning.”",
    formal: "We now begin each week with a clear view of our priorities.”",
  },
  "Great to see this come together.": {
    shorter: "Great work.",
    warmer: "I love how this is coming together, thank you for all your work!",
    formal: "I am delighted with the progress of this publication.",
  },
  "You'll have it from me by Friday.": { direct: "You get it by Friday." },
  "I can't do this one justice before Monday, so please go ahead without my quote.":
    {
      warmer:
        "I'd so love to, but I can't do this one justice before Monday, so please go ahead without me.",
    },
  "I'd be glad to join the next one.": {
    shorter: "Next time, gladly.",
    warmer: "I'd love to join the next one, so please think of me again!",
  },
  "Yes, go ahead with the night shift for €4,800.": {
    shorter: "Yes, go ahead for €4,800.",
    direct: "Approved: €4,800 for the night shift.",
  },
  "We can go up to €4,000 for the night shift.": {
    shorter: "Our limit is €4,000.",
    formal: "We are able to approve a maximum of €4,000 for the night shift.",
  },
  "If the crew can do it for that, please start tonight and send me a short confirmation.":
    {
      shorter: "If that works, please start tonight.",
      warmer:
        "If the crew can make that work, I'd be so grateful if you start tonight and send me a short confirmation.",
      formal:
        "Should the crew accept these terms, please commence tonight and provide me with a short confirmation.",
    },
  "Let's not do the night shift.": {
    shorter: "No night shift.",
    direct: "No to the night shift.",
  },
  "We'll open a week later and I'll tell the guests today.": {
    direct: "We open a week later. I tell the guests today.",
  },
  "Could you send me the new planning tomorrow?": {
    shorter: "Can I get the new planning tomorrow?",
  },
  "The proposal is attached.": {
    warmer: "I'm so pleased to share the proposal with you, it's attached.",
    direct: "Here is the proposal.",
    formal: "Please find our proposal attached.",
  },
  "Pricing is on page 3, with the phased start you asked for.": {
    warmer:
      "You'll find the pricing on page 3, with the phased start you asked for, of course.",
    direct: "See page 3 for pricing and the phased start.",
    formal:
      "The pricing is set out on page 3, including the phased start you requested.",
  },
  "Here is the 2027 rate sheet I promised on Tuesday.": {
    direct: "The 2027 rate sheet, as promised.",
  },
};

const toneSentence = (sentence: string, tone: Tone): string => {
  const own = prepared[sentence]?.[tone];
  if (own !== undefined) {
    return own;
  }
  if (greeting.test(sentence)) {
    if (tone === "warmer") {
      return /lovely/u.test(sentence) ? sentence : apply(sentence, warmerRules);
    }
    if (tone === "direct") {
      return sentence.replace(/^(?:Hi|Hey|Hello|Dear) /u, "");
    }
    return tone === "formal" ? apply(sentence, formalRules) : sentence;
  }
  switch (tone) {
    case "shorter": {
      const said = apply(sentence, shorterRules);
      return said === sentence ? cut(sentence) : said;
    }
    case "warmer": {
      return /\b(?:gladly|happily|love|of course|so much|so sorry|suits you|like (?:me|us|I|we) to|feel free|perfectly|lovely|pleased|pleasure|grateful|wish|calm|relax|worry|mind|promise)\b/u.test(
        sentence
      )
        ? sentence
        : apply(sentence, warmerRules);
    }
    case "direct": {
      const said = apply(sentence, directRules);
      return said === "" ? "" : upperFirst(said);
    }
    case "formal": {
      return apply(sentence, [...formalRules, mendNegation]);
    }
    default: {
      return tone satisfies never;
    }
  }
};

/** Part of a sentence: only what can change inside it, its first letter as it was. */
const toneBit = (words: string, tone: Tone): string => {
  if (tone === "warmer") {
    return apply(words, warmerBits);
  }
  if (tone === "formal") {
    return apply(words, [...formalRules, mendNegation]);
  }
  const said = apply(words, tone === "shorter" ? shorterRules : directRules);
  // The sentence goes on after it, with a full stop of its own.
  return said === words && tone === "shorter"
    ? cut(words)
    : said.replace(/[.!?]$/u, "");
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
  return said.trim() === "" ? words : said;
};

/** Words as people speak: formal, the other way round. */
const casualRules: readonly Rule[] = [
  [/\bDear\b/gu, "Hi"],
  [/\bThank you\b/gu, "Thanks"],
  [/\b(?<part>I|we|you|they) will\b/giu, "$<part>'ll"],
  [/\bcannot\b/gu, "can't"],
  [/\bdo not\b/gu, "don't"],
  [/\bI am\b/gu, "I'm"],
  [/\b(?<part>we|you|they) are\b/giu, "$<part>'re"],
  [/\bso that\b/gu, "so"],
  [/^Hi (?<part>[^,\n]+),$/gmu, "Hey $<part>,"],
  [/\bworks well\b/gu, "works great"],
  [/\bPlease\b/gu, "Can you please"],
];

/** Instructions in a person's own words, English or Dutch, and the tone each one asks for. */
const asks: readonly (readonly [RegExp, Tone])[] = [
  [/short|brief|concise|tight|less|trim|cut|simpl|kort|bondig/iu, "shorter"],
  [
    /warm|friend|kind|nice|personal|enthus|soft|polite|vriend|aardig/iu,
    "warmer",
  ],
  [
    /direct|clear|firm|confident|strong|assert|urgen|blunt|duidelijk/iu,
    "direct",
  ],
  [/formal|formeel|profession|business|official|zakelijk/iu, "formal"],
];

/** What was typed, as a sentence: its capital and its full stop. */
const asSentence = (said: string): string => {
  const words = upperFirst(said.trim());
  return /[.!?]$/u.test(words) ? words : `${words}.`;
};

const unquoted = (words: string): string =>
  words.trim().replaceAll(/^["“'‘]|["”'’]$/gu, "");

/** Follows an instruction typed by hand, as far as rules can; else the words stay. */
const follow = (words: string, instruction: string): string => {
  const asked = instruction.trim().replace(/[.!]$/u, "");
  const { from = "", to = "" } =
    /^(?:replace|change|swap)\s+(?<from>.+?)\s+(?:with|to|for|by)\s+(?<to>.+)$/iu.exec(
      asked
    )?.groups ?? {};
  if (from !== "" && words.includes(unquoted(from))) {
    return words.replaceAll(unquoted(from), () => unquoted(to));
  }
  const added =
    /^(?:add|mention|say|include|tell (?:him|her|them))\s+(?:that\s+)?(?<added>.+)$/iu.exec(
      asked
    )?.groups?.added;
  if (added !== undefined) {
    return `${words} ${asSentence(unquoted(added))}`;
  }
  if (/casual|informal|relax|loose|informeel/iu.test(asked)) {
    return apply(words, casualRules);
  }
  if (/bullet|list|opsom/iu.test(asked)) {
    return byParagraph(words, (paragraph) =>
      greeting.test(paragraph)
        ? paragraph
        : paragraph
            .split(sentenceEnd)
            .map((sentence) => `• ${sentence}`)
            .join("\n")
    );
  }
  let said = words;
  for (const [asking, tone] of asks) {
    if (asking.test(asked)) {
      said = inTone(said, tone);
    }
  }
  return said;
};

/** The words again in a tone, or as an instruction asks; the spaces round them stay as they were. */
export const rewrite = (
  words: string,
  ask: { tone: Tone } | { instruction: string }
): string => {
  const inner = words.trim();
  const said =
    "tone" in ask ? inTone(inner, ask.tone) : follow(inner, ask.instruction);
  return said.trim() === "" ? words : words.replace(inner, () => said.trim());
};

/** Whether an instruction is one the rules can follow. */
export const understands = (instruction: string): boolean =>
  /^(?:replace|change|swap|add|mention|say|include|tell)\s|casual|informal|relax|loose|informeel|bullet|list|opsom/iu.test(
    instruction.trim()
  ) || asks.some(([said]) => said.test(instruction));
