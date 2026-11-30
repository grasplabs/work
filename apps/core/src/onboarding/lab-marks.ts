import type {
  InterviewKind,
  InterviewLocale,
} from "@grasp-os/shared/onboarding";

// The marks of the texts that hold an interview (interviewer-text.ts), one
// per kind of interview and language. These were set from core's text
// without a lab round: the interview now starts with someone's whole job
// and follows what is still open, with AI last, a change Grasp's owner
// asked for directly. The Stephen Lab has not measured this text yet, and
// its people and moments still play the script before it: measuring it
// again is the follow-up. Core speaks only a text whose mark is here, and
// a test holds it to that, so no word changes without its marks, and with
// them the version below, changing in the same pull request.
export const labMarks: Record<
  InterviewKind,
  Record<InterviewLocale, string>
> = {
  own: {
    en: "6e14547cfb19ae58d81e748a41fd5c6a03dd6cb913cf35053926cc7ea03788bf",
    nl: "6c4a5fe272b987536227b9f50e6208a3eb33e93b7dfd2f187d74334e5acd9122",
    de: "b9df33aaef29c91c0cfa30b37dc51976c0abd2e8361ff987674e8d9aa0aafbd1",
    fr: "c5a77075643045ec9521bea2fe8db72490fee1503eb07d2d741656c3caa2d394",
    es: "f4bbb7f79f5058374fb84b9d5c166e517ca415c6678db29f6dc5aea7a8e07296",
  },
  lead: {
    en: "9f65000ed2f4bce3a64a41db5a35f31d11b0afc8f8d9ebc81f6c55ab65e4243a",
    nl: "9aaddf6773f32f726ead4489e9cc3eae58b79f493fdac316d08b700a68e71cdc",
    de: "d23331fb8b7af756db91d8f68983945c97a7e77d3bc2bdd298295beac3a11165",
    fr: "4279c30fea0426329d0d408bf09ae3f54de835d9e4c687cc97884748053eca3e",
    es: "972c3f3e6554f75734383f6b5b627679aa324f2173439238692fbbb566061c17",
  },
};

// The marks above as one: the first twelve hex digits of the SHA-256 of
// every mark, in the order they stand here, one to a line. A test holds it
// to the marks, so no text changes under a version's name: whoever changes
// a mark changes this.
export const marksDigest = "64597cae447b";

// Which Stephen this is, as one name for all of the marks above: an
// interview that keeps it says which texts held it, in whatever language
// it ran, and the Stephen Lab sets the interviews of one version beside
// its runs. It is the marks' digest, so a text that changes has a new
// name, and the interviews held before keep the name of the Stephen who
// held them.
export const stephenVersion = marksDigest;

/** Every mark above, in the order they stand: what `marksDigest` is taken over. */
export const everyLabMark = (): string[] =>
  Object.values(labMarks).flatMap((locales) => Object.values(locales));
