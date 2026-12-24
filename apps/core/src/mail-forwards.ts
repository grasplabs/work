import { mailBodyMax, opensPassedOn, opensQuote } from "./home-mail-text.ts";

// A mail someone forwarded, told apart by rule: what they wrote above it
// themselves, the message they passed on, and who wrote that, as the header
// their mail program put over it says, in the languages Grasp speaks. Pure,
// and linear in the text's length.
//
// Whoever wrote the message passed on chose its words, and may put there
// what looks like such a header, to be taken for someone else or to have
// words of theirs taken for the forwarder's own. So only the first header
// counts, as everything they wrote stands under it. And one a mail program
// wrote in a way unknown here is looked for in what stands above it
// (`isOwn`): with any sign of one, nothing in the text is anyone's for
// certain.

export interface Forwarded {
  /** What whoever forwarded it wrote above it, all of it where they passed nothing on; empty also where that isn't certain. */
  own: string;
  /** The message they passed on, with its header; the whole text where nothing is certain. */
  mail: string;
  /** Who that is from: the one address in its header's From; none where that isn't certain. */
  from: string | null;
  /** An older message is quoted or passed on in it. */
  nested: boolean;
}

const fromLabel = /^[*_]{0,2}(?:From|Van|Von|De)\s?:/iu;
/** The other lines of that header. */
const otherLabel =
  /^[*_]{0,2}(?:Sent|Date|Verzonden|Datum|Gesendet|Enviado(?: el)?|Fecha|Envoyé|To|Aan|An|Para|À|Cc|Kopie|Copie|Subject|Onderwerp|Betreff|Asunto|Objet|Reply-To|Antwoord aan|Antwort an|Responder a|Répondre à)\s?:/iu;
/** The line Outlook draws over it. */
const rule = /\n[\t ]*[_-]{5,}[\t ]*$/u;
/** A line that divides with words in it: over a header of a language unknown here. */
const divides = (line: string): boolean =>
  /^[-_=]{2}/u.test(line) && /[-_=]{2}$/u.test(line) && /\p{L}/u.test(line);
const isQuoted = (line: string): boolean => line.trimStart().startsWith(">");

/** The different addresses in `text`, in lower case. */
const addressesIn = (text: string): string[] => [
  ...new Set(
    text
      .toLowerCase()
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => word.includes("@"))
      .map((word) => word.replace(/[.!?]{1,3}$/u, ""))
  ),
];

/**
 * Whether `text` is surely `sender`'s own words, about `subject`: nothing in
 * it is of a message's header or a quoted message. Of addresses it has only
 * those at their own domain, as under anyone's signature.
 */
const isOwn = (text: string, sender: string, subject: string): boolean => {
  const domain = sender.slice(sender.lastIndexOf("@")).toLowerCase();
  const about = subject.toLowerCase();
  return (
    addressesIn(text).every((address) => address.endsWith(domain)) &&
    !text.split("\n").some(
      (line) =>
        isQuoted(line) ||
        divides(line.trim()) ||
        // A header's own line for the subject, whatever it is called.
        (about !== "" &&
          /^[^:]{1,30}:/u.test(line) &&
          line.toLowerCase().includes(about))
    )
  );
};

/** What the From of the header at `at` of `lines` holds: a long one goes on under it, up to the next of its lines. */
const fromIn = (lines: readonly string[], at: number): string | null => {
  const line = lines[at] ?? "";
  if (!fromLabel.test(line)) {
    return null;
  }
  const rest = lines.slice(at + 1, at + 4);
  const next = rest.findIndex((each) => otherLabel.test(each));
  return next === -1
    ? null
    : [line.slice(line.indexOf(":") + 1), ...rest.slice(0, next)].join(" ");
};

/** `text`, a mail `sender` sent about `subject` (without its "Fwd:"), told apart (see above). */
export const forwardedIn = (
  text: string,
  sender: string,
  subject: string
): Forwarded => {
  const whole = text.slice(0, mailBodyMax).replaceAll(/\r\n?/gu, "\n").trim();
  const unknown = { own: "", mail: whole, from: null, nested: false };
  const lines = whole.split("\n");
  // Apple Mail quotes what it passes on; an HTML-only one doubles its lines.
  const rows = lines.flatMap((line, at) => {
    const said = line.replace(/^(?:\s*>)+/u, "").trim();
    return said === "" ? [] : [{ at, said }];
  });
  const said = rows.map((row) => row.said);
  const first = said.findIndex((_, at) => opensQuote(said, at));
  const at = rows[first]?.at;
  if (at === undefined) {
    return isOwn(whole, sender, subject)
      ? { ...unknown, own: whole, mail: "" }
      : unknown;
  }
  const own = lines.slice(0, at).join("\n").trimEnd().replace(rule, "").trim();
  // Under "On Monday Jo wrote:" is no header: one there is Jo's own text.
  const header = opensPassedOn(said[first] ?? "") ? first + 1 : first;
  const from = fromIn(said, header);
  const [address, ...others] = addressesIn(from ?? "");
  if (from === null || !isOwn(own, sender, subject)) {
    return unknown;
  }
  const passed = lines.slice(at);
  return {
    own,
    mail: (isQuoted(passed[0] ?? "")
      ? passed.map((line) => line.replace(/^\s*> ?/u, ""))
      : passed
    ).join("\n"),
    from: address !== undefined && others.length === 0 ? address : null,
    nested: said.some((_, row) => row > header && opensQuote(said, row)),
  };
};
