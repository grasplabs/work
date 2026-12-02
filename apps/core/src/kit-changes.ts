/**
 * What changed in what an App page imports from the kit and the page-side
 * SDK, as the kit's changelog says it (packages/app-kit/CHANGELOG.md,
 * shipped with this release as text): for the agent fixing a draft a
 * platform release refused, the entries added since the App last built
 * (app-preview.ts `checked`). Each entry names the kit surface it
 * describes (`Surface: <hash>`), newest first; CI holds the newest to the
 * kit this release builds with (scripts/check-kit-changelog.ts).
 */
import changelog from "@grasp-os/app-kit/CHANGELOG.md";

/** One entry of the changelog: its text, and the surface it names. */
interface KitChange {
  readonly text: string;
  readonly surface: string | undefined;
}

const surfaceLine = /^Surface: (?<hash>[0-9a-f]{16})$/mu;

/** The entries of `text`, a changelog, newest first: each from its `## ` heading. */
const changesOf = (text: string): KitChange[] =>
  text
    .split(/^(?=## )/mu)
    .filter((part) => part.startsWith("## "))
    .map((part) => ({
      text: part.trim(),
      surface: surfaceLine.exec(part)?.groups?.hash,
    }));

/**
 * The entries of `text` added since the kit was at `surface`, newest
 * first, as the changelog writes them: every entry above the newest that
 * names it, or all of them when none does. None when the kit is still
 * there. A change of behaviour alone names the surface below it, so an
 * App built on that surface before it was added isn't told of it.
 */
export const changesSince = (
  text: string,
  surface: string
): string | undefined => {
  const changes = changesOf(text);
  const at = changes.findIndex((change) => change.surface === surface);
  const since = at === -1 ? changes : changes.slice(0, at);
  return since.length === 0
    ? undefined
    : since.map((change) => change.text).join("\n\n");
};

const newest = changesOf(changelog)[0]?.surface;
if (newest === undefined) {
  throw new Error(
    "The App kit's changelog names no surface: scripts/check-kit-changelog.ts holds it to one."
  );
}

/** The kit surface this release builds with: the newest entry's. */
export const kitSurface: string = newest;

/** {@link changesSince} of this release's changelog. */
export const kitChangesSince = (surface: string): string | undefined =>
  changesSince(changelog, surface);
