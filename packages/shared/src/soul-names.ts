// What a Soul can't be called. Its name stands in front of colleagues and
// customers, so no swear word gets there, in the five languages Grasp speaks.
// A name somebody really has is never refused, whatever else it means: Dick,
// Fanny, Joke, Floor, Con, Randy and Lul are all names.

/** Refused wherever they stand in a word: no name has them in it. */
const anywhere =
  /fuck|bitch|nigger|nigga|asshole|arsehole|dickhead|bullshit|kanker|klootzak|godver|arschloch|wichser|scheiss|schlampe|encule|gilipollas|pendejo/u;

/** Refused as a word of their own: some names have them in it, such as Scunthorpe, De Cunto and Mariconda. */
const words = new Set(
  [
    "shit shitty crap bastard whore slut cunt cunts wanker twat faggot fag retard pussy penis vagina dildo porn porno hitler nazi",
    "kut hoer slet trut teef tyfus tering mongool flikker neuk neuken lullo stront",
    "fotze hure hurensohn ficken scheise nutte missgeburt",
    "merde putain pute salope salaud batard connard connasse bordel",
    "puta puto mierda cabron maricon joder",
  ].flatMap((line) => line.split(" "))
);

/** What stands in for a letter in a word somebody would rather not write out. */
const stands: Readonly<Record<string, string>> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  "!": "i",
};

const plain = (name: string): string =>
  name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replaceAll(/[013457@$!]/gu, (sign) => stands[sign] ?? sign);

/** Whether a name is a swear word, or has one in it. */
export const isRudeName = (name: string): boolean => {
  const said = plain(name);
  // Written out letter by letter: "b i t c h", "f.u.c.k".
  const joined = said.replaceAll(
    /(?<![\p{L}])\p{L}(?:[^\p{L}]+\p{L}(?![\p{L}]))+/gu,
    (letters) => letters.replaceAll(/[^\p{L}]/gu, "")
  );
  return [said, joined].some(
    (each) =>
      // Drawn out: "biiitch".
      anywhere.test(each) ||
      anywhere.test(
        each.replaceAll(/(?<letter>\p{L})\k<letter>+/gu, "$<letter>")
      ) ||
      each.split(/[^\p{L}]+/u).some((word) => words.has(word))
  );
};

/** Keys struck in a row, on the keyboards of the five languages. */
const struck = /^(?:asdf|sdfg|qwer|zxcv|hjkl|qsdf|azert|yxcv)/u;
/** The most words a name has: "Maria del Carmen van Dijk" has five. */
const most = 5;

/** Why Stephen asks for another name; undefined for one a Soul can have. */
export const nameTrouble = (
  name: string
): "nonsense" | "rude" | "sentence" | undefined => {
  if (isRudeName(name)) {
    return "rude";
  }
  const said = name.trim().split(/\s+/u);
  if (said.length > most || (said.length > 2 && /[!?]$/u.test(name.trim()))) {
    return "sentence";
  }
  const letters = name.toLowerCase().replaceAll(/[^\p{L}]/gu, "");
  return letters === "" ||
    struck.test(letters) ||
    /^(?<letter>\p{L})\k<letter>{2,}$/u.test(letters) ||
    /^[b-df-hj-np-tv-xz]{5,}$/u.test(letters)
    ? "nonsense"
    : undefined;
};
