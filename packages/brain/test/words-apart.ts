// The words the random permission test (apps/core/test/brain-random.test.ts)
// builds its texts from, so its brute-force answer knows their forms without
// stemming: a root's three forms match each other, and never another root or
// a stop word. words.node.test.ts holds the stemmers to that.

/** A scenario's roots, one per letter: few, so sources share words. */
export const rootLetters = ["a", "b", "c", "d"] as const;

/**
 * The endings of a root's three forms: Dutch and English endings the
 * stemmers take off alike.
 */
export const formEndings = ["kamp", "kamps", "kampen"] as const;

/**
 * Stop words of the five languages (Dutch, English, German, French,
 * Spanish), which no other word matches and none of which matches
 * another: few, so chunks share them.
 */
export const sharedStopWords = [
  "de",
  "het",
  "the",
  "und",
  "les",
  "los",
] as const;
