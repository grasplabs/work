# The App kit's changelog

What changed in what an App page imports from the kit (`kit.api.md` beside this file), newest first. It is for the agent that moves an App built on an older kit to a newer one: it gets the entries since that kit, with the build's type errors.

Each entry:

- `## <number>. <what changed>`, numbered from 1, the newest on top.
- `Surface: <hash>`: the hash of the `kit.api.md` it describes, as `vp run check:kit-changelog` names it.
- For each change, what an App using the old form changes to: before → after, in code.
- A `Behaviour:` line for each change the types don't show: a new default, a new look, a prop that now does something else.

A change of behaviour alone needs an entry too, with the hash of the entry below it.

## 1. Starting point

Surface: c8204de0adaf866a

The kit as it was when this changelog started. Nothing to change.
