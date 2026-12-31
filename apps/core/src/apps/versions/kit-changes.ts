/**
 * What changed in what an App page imports from the kit and the page-side
 * SDK, as the kit's changelog says it (packages/app-kit/CHANGELOG.md,
 * shipped with this release as text): for the agent fixing a draft a
 * platform release refused, the entries added since the App last built
 * (apps/drafts/preview.ts `checked`). Entries are only ever added, newest on
 * top (the changelog's format, which scripts/checks/check-kit-changelog.ts
 * holds to the kit), so a build records how many there were (`kitEntries`) and
 * those above that many are the ones added since.
 */
import changelog from "@grasp-os/app-kit/CHANGELOG.md";

/** At most this many entries reach the agent, newest first. */
const maxEntries = 10;

/** At most about this many characters of entries reach the agent. */
const maxCharacters = 8000;

/** The entries of `text`, a changelog, newest first: each from its `## ` heading. */
const entriesOf = (text: string): string[] =>
  text
    .split(/^(?=## )/mu)
    .filter((part) => part.startsWith("## "))
    .map((part) => part.trim());

/**
 * The entries of `text` added since it had `then` of them, newest first,
 * as the changelog writes them: at most {@link maxEntries}, and no more
 * than about {@link maxCharacters} past the newest, with a line saying
 * how many older ones were left out. None when nothing was added.
 */
export const entriesSince = (
  text: string,
  then: number
): string | undefined => {
  const entries = entriesOf(text);
  const added = entries.slice(0, Math.max(0, entries.length - then));
  const told: string[] = [];
  let characters = 0;
  for (const entry of added.slice(0, maxEntries)) {
    if (told.length > 0 && characters + entry.length > maxCharacters) {
      break;
    }
    told.push(entry);
    characters += entry.length;
  }
  const leftOut = added.length - told.length;
  return told.length === 0
    ? undefined
    : [
        ...told,
        ...(leftOut === 0
          ? []
          : [
              `${leftOut} older ${leftOut === 1 ? "entry" : "entries"} left out.`,
            ]),
      ].join("\n\n");
};

/** How many entries this release's changelog has: what a build records. */
export const kitEntries: number = entriesOf(changelog).length;

/** {@link entriesSince} of this release's changelog. */
export const kitChangesSince = (then: number): string | undefined =>
  entriesSince(changelog, then);
