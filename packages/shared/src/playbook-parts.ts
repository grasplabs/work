// The parts of a Soul's playbook: the rules that always count, the notes of
// what it knows, skills of its own, each of which says when it is for, and
// what its first chat opens with. The playbook stays one text, which its owner
// reads, changes and goes back in as a whole. Three headings in it make the
// parts, and nothing else keeps them. All else is rules, also under a heading
// of its own, and every line somebody wrote belongs to some part.

const headingLine = /^\s{0,3}(?<marks>#{1,6})(?<says>.*)$/u;
/** A code fence, which may open on a list item's own line (`- ` and three backticks). Three characters in, as what stands deeper opens no heading either. */
const fenceLine =
  /^(?<before>[\s\-+*\d.)]{0,3})(?<run>`{3,}|~{3,})(?<rest>.*)$/u;
/** `## Good to know`: its notes stand under it, a line each, as `- Who buys from us: shops`; with nothing behind the colon it is a blank to fill in. In doubt a line starts the notes, so that a doubt keeps text back and never shares it: also without the space after its marks, with anything but letters around it (a full stop, a list's or a quote's mark), and in a code fence, which may be one nobody closed. */
const notesLine = /^[^\p{L}#]*(?<marks>#+)(?!#)\P{L}*good\s+to\s+know\P{L}*$/iu;
/** `## Use when …`: a skill of its own, for that request. */
const useWhen = /^[\s*_]*use\s+when[\s:*_]+[^\s:*_]/iu;
/** `## First chat`: under it what it says there first and two asks, a line each. It stands above the notes, so that a line typed at the very bottom is a note, and what it says is never shared. */
const firstChat = /^[\s*_]*first\s+chat[\s:*_#]*$/iu;
const firstChatLines = 3;

/** An ATX heading (`#1 customer` is no heading), or undefined. */
const headingOf = (
  line: string
): { depth: number; says: string } | undefined => {
  const { marks = "", says = "" } = headingLine.exec(line)?.groups ?? {};
  return marks !== "" && /^(?:\s|$)/u.test(says)
    ? { depth: marks.length, says }
    : undefined;
};

const noHeading = { depth: 0, says: "" };

/** The open code fence after `line`, or `null` when outside one. */
const nextFence = (open: string | null, line: string): string | null => {
  const { before = "", run, rest = "" } = fenceLine.exec(line)?.groups ?? {};
  if (run === undefined) {
    return open;
  }
  if (open !== null) {
    return run.startsWith(open) && `${before}${rest}`.trim() === ""
      ? null
      : open;
  }
  return run.startsWith("`") && rest.includes("`") ? null : run;
};

interface Part {
  kind: "rules" | "notes" | "skill" | "start";
  /** Its heading, as it stands; none for the rules it starts with. */
  heading: string[];
  /** Its lines, without its heading. */
  lines: string[];
}
/** `lines`, and which of them stand in a block of code. */
export const linesIn = (
  lines: readonly string[]
): { line: string; code: boolean }[] => {
  let fence: string | null = null;
  return lines.map((line) => {
    const inside = fence !== null;
    fence = nextFence(fence, line);
    return { line, code: inside || fence !== null };
  });
};
/** The kind of part a heading that `says` this opens, but for the notes. */
const kindBy = (says: string): "start" | "skill" | undefined => {
  if (firstChat.test(says)) {
    return "start";
  }
  return useWhen.test(says) ? "skill" : undefined;
};
/** Whether `line` ends a first chat: any heading below it, or a line past its three. What somebody types there counts for every reply. */
const endsStart = (
  { kind, lines }: Part,
  line: string,
  deep: number
): boolean =>
  kind === "start" &&
  (deep > 0 ||
    (line.trim() !== "" &&
      lines.filter((each) => each.trim() !== "").length === firstChatLines));
const partsIn = (playbook: string): Part[] => {
  let part: Part = { kind: "rules", heading: [], lines: [] };
  // How deep the heading of the notes or the skill is; 0 within the rules.
  let depth = 0;
  let fence: string | null = null;
  const parts = [part];
  for (const line of playbook.split("\n")) {
    const inside: boolean = fence !== null;
    fence = nextFence(fence, line);
    const { depth: deep, says } =
      (inside || fence !== null ? undefined : headingOf(line)) ?? noHeading;
    const notes = notesLine.exec(line)?.groups?.marks?.length;
    const level: number = notes ?? deep;
    // What stands below the notes is theirs, so that none of it is shared.
    const kind = notes === undefined ? kindBy(says) : "notes";
    const opens: Part["kind"] | undefined =
      part.kind === "notes" && (inside || level > depth) ? undefined : kind;
    // Another heading ends the notes or the skill, unless it stands below it; any heading ends the first chat.
    const ends: boolean =
      (deep > 0 && deep <= depth) || endsStart(part, line, deep);
    if (opens !== undefined || ends) {
      part = { kind: opens ?? "rules", heading: [line], lines: [] };
      depth = opens === undefined ? 0 : level;
      if (opens !== undefined) {
        fence = null;
      }
      parts.push(part);
    } else {
      part.lines.push(line);
    }
  }
  return parts;
};
/** What stands above the first notes or skill of `playbook`. */
export const playbookOpening = (playbook: string): string =>
  partsIn(playbook)[0]?.lines.join("\n") ?? "";
/** Something it always knows. */
interface PlaybookNote {
  /** What it is about; empty for a line that doesn't say. */
  about: string;
  /** Null for a blank. */
  text: string | null;
}
/** The note on `line`; none on an empty one. */
const noteOn = (line: string): PlaybookNote | undefined => {
  const said = line.replace(/^\s*[-*]\s/u, "").trim();
  if (said === "") {
    return undefined;
  }
  if (headingOf(line) !== undefined) {
    return { about: "", text: said };
  }
  const { about, text = null } =
    /^(?<about>[^:]+):(?:\s+(?<text>.+))?$/u.exec(said)?.groups ?? {};
  return about === undefined
    ? { about: "", text: said }
    : { about: about.trim(), text };
};

export const playbookParts = (playbook: string) => {
  const parts = partsIn(playbook);
  const textOf = (...kinds: Part["kind"][]) =>
    parts
      .filter(({ kind }) => kinds.includes(kind))
      .flatMap(({ heading, lines }) => [...heading, ...lines])
      .join("\n");
  return {
    /** What counts for every reply: neither its notes, its skills nor its first chat. */
    rules: textOf("rules"),
    /** How it works: its rules and skills. */
    guides: textOf("rules", "skill"),
    /** Whether it has any. */
    notes: parts.some(
      ({ kind, lines }) => kind === "notes" && lines.some(noteOn)
    ),
    skills: parts.some(({ kind }) => kind === "skill"),
  };
};

/** The requests the skills of `playbook` are for, each as it stands behind "Use when". */
export const playbookRequests = (playbook: string): string[] => {
  const requests = partsIn(playbook).flatMap(
    ({ kind, heading: [heading = ""] }) => {
      const request = (headingOf(heading)?.says ?? "")
        .replace(/^[\s*_]*use\s+when[\s:*_]+/iu, "")
        .replace(/[\s#:.*_]+$/u, "");
      return kind === "skill" && request !== "" ? [request] : [];
    }
  );
  return [...new Set(requests)];
};

/** An ask somebody reads at a glance: at most eight words. */
const shortAsk = /^[-*]\s+(?<ask>\S+(?:\s+\S+){0,7})$/u;

/** What the first chat opens with as `playbook` has it: what it says, and two asks. Undefined where any of it is missing, too long or has marks in it. */
export const playbookFirstChat = (
  playbook: string
): { says: string; asks: string[] } | undefined => {
  const [says = "", ...rest] = (
    partsIn(playbook).find(({ kind }) => kind === "start")?.lines ?? []
  )
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const asks = rest.flatMap((line) => shortAsk.exec(line)?.groups?.ask ?? []);
  return says.length > 200 ||
    /^[-#>+]/u.test(says) ||
    /[*_`[]/u.test([says, ...asks].join(" ")) ||
    asks.length !== firstChatLines - 1 ||
    new Set(asks.map((ask) => ask.toLowerCase())).size !== asks.length
    ? undefined
    : { says, asks };
};

/** Transforms lines of a notes part, keeping fenced code blocks intact for the owner and stripping them when shared. */
const mapNotes = (
  lines: readonly string[],
  as: (line: string, note: PlaybookNote) => string | undefined
): string[] =>
  linesIn(lines).flatMap(({ line, code }) => {
    if (code) {
      const said = line.trim();
      return said === "" ? [line] : (as(line, { about: "", text: said }) ?? []);
    }
    const note = noteOn(line);
    return note === undefined ? [line] : (as(line, note) ?? []);
  });

/** `playbook` with each line of its notes as `as` has it, or without it, and without any part of the kind `without`; all else as it stands. */
const withNotes = (
  playbook: string,
  as: (line: string, note: PlaybookNote) => string | undefined,
  without?: Part["kind"]
): string =>
  partsIn(playbook)
    .filter(({ kind }) => kind !== without)
    .flatMap(({ kind, heading, lines }) => [
      ...heading,
      ...(kind === "notes" ? mapNotes(lines, as) : lines),
    ])
    .join("\n");
/** `playbook` as a reply is written by it: without the blanks, and without its first chat. */
export const playbookFilledIn = (playbook: string): string =>
  withNotes(
    playbook,
    (line, { text }) => (text === null ? undefined : line),
    "start"
  );
/**
 * `playbook` as others get their own copy of it: what its owner noted is
 * about them, so each note is a blank again, and one that doesn't say what
 * it is about is left out. Only a line of its own that starts as a note says
 * so: a colon after a sentence, or in what goes on from the line above, doesn't.
 */
export const playbookToShare = (playbook: string): string =>
  withNotes(playbook, (line, { about }) =>
    about === "" ||
    !/^[-*]\s(?![^:]*[.!?…。][^\p{L}\p{N}\s:]{0,4}\s)/u.test(line)
      ? undefined
      : line.slice(0, line.indexOf(":") + 1)
  );

/** A skill's heading: what the skill is for, and the marks that may stand around all of it. */
const skillHeading =
  /^[\s#]*(?<mark>[*_]*)[\s*_]*use\s+when:?[*_]*[\s:]*(?<says>.*)$/isu;

/** What a skill is for, by its heading, without the marks that close it: `## Use when it is late ##`. */
const whenOf = (heading: string): string => {
  const { mark = "", says = heading } =
    skillHeading.exec(heading)?.groups ?? {};
  const when = says.trimEnd().replace(/\s#+$/u, "").trimEnd();
  return (
    // Once: `**Use when** it is **late**` has marks of its own.
    (
      mark !== "" && when.endsWith(mark) && when.split(mark).length === 2
        ? when.slice(0, -mark.length)
        : when
    ).replace(/:$/u, "")
  );
};

/** `playbook` as its owner reads it: its rules, its notes, what its first chat opens with, and each skill by what it is for. */
export const playbookRead = (playbook: string) => {
  const parts = partsIn(playbook);
  const linesOf = (kind: Part["kind"]): string =>
    parts
      .filter((part) => part.kind === kind)
      .flatMap(({ heading, lines }) =>
        kind === "rules" ? [...heading, ...lines] : lines
      )
      .join("\n")
      .trim();
  return {
    rules: linesOf("rules"),
    notes: linesOf("notes"),
    start: linesOf("start"),
    skills: parts
      .filter(({ kind }) => kind === "skill")
      .map(({ heading, lines }) => ({
        when: whenOf(heading.join(" ")),
        how: lines.join("\n").trim(),
      })),
  };
};
