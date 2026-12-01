/**
 * Core's English for a code of `family`, a family of `@grasp-os/shared`
 * (`defineErrorFamily`): what the admin shows for a shared code, so each
 * is worded once, there (AGENTS.md, Language).
 */
export const wordsOf =
  <Code extends string>(family: { create: (code: Code) => Error }) =>
  (code: Code): string =>
    family.create(code).message;
