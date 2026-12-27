// A question that only greets, in the languages Grasp speaks (English,
// German, Dutch, Spanish, French): the one kind of first question a chat's
// model answers at its least effort when its person chose none
// (chat/assistant/conversation.ts `#greetingEffort`), so a "hi" is answered at
// once. Only these words alone, with at most "there" after them and the
// punctuation a greeting ends with: anything more ("hi, check my mail") is
// a request, and keeps the model's own effort. Not a word that answers
// something said before ("yes", "ok", "thanks"): only a chat's first
// question is asked.

/** Greetings, lowercase, each alone a whole question. */
const greetings = new Set([
  "hi",
  "hello",
  "hey",
  "hoi",
  "hallo",
  "bonjour",
  "salut",
  "hola",
]);

/** What a greeting may end with: "there", and the marks after it. */
const greetingPattern = /^(?<word>\p{L}+)(?:\s+there)?[\s!.]*$/u;

/** Whether `text`, a question, only greets (`greetings`). */
export const isBareGreeting = (text: string): boolean => {
  const word = greetingPattern.exec(text.trim().toLowerCase())?.groups?.word;
  return word !== undefined && greetings.has(word);
};

/** Whether the first question has no extra context around its greeting. */
export const isBareGreetingTurn = (
  text: string,
  context: {
    continues: boolean;
    files: readonly unknown[];
    subject: unknown;
    mentions: readonly unknown[];
    built: unknown;
    planMode: boolean;
    make: unknown;
  }
): boolean =>
  !context.continues &&
  context.files.length === 0 &&
  context.subject === undefined &&
  context.mentions.length === 0 &&
  context.built === undefined &&
  !context.planMode &&
  context.make === null &&
  isBareGreeting(text);
