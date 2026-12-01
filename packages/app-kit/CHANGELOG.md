# The App kit's changelog

What changed in what an App page imports from the kit and the page-side SDK (`kit.api.md` beside this file), newest first. It is for the agent that fixes an App whose draft no longer builds after a platform release: it gets the entries added since the App last built, with the build's type errors.

Each entry:

- `## <what changed>`, the newest on top.
- `Surface: <hash>`: the hash of the `kit.api.md` it describes, as `vp run check:kit-changelog` names it.
- For each change, what an App using the old form changes to: before → after, in code.
- A `Behaviour:` line for each change the types don't show: a new default, a new look, a prop that now does something else.

A change of behaviour alone needs an entry too, with the hash of the entry below it.

## A page no longer shows elsewhere in Grasp

Surface: 7ec6ed2a71e804a7

- A page that exported where Grasp shows it takes the export out: `export const surface = { kind: "sidebar", title: "All notes" };` → nothing. An App's pages open from the App alone.
- Behaviour: Grasp no longer reads a page's `surface` export. No page shows as an entry in Grasp's sidebar or as the App's own settings (Options), and the build no longer checks the export: one left in is an unused export, and builds.

## Starting point

Surface: 7ec6ed2a71e804a7

The kit as it was when this changelog started. Nothing to change.
