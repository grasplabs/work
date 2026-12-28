/**
 * The lint rules a page and its components are held to beside Ultracite's
 * (ultracite-config.ts), each one of oxlint's own, configured with what to
 * do instead: what never works in a page's frame (a plain `<form>`), what
 * styles the whole page past its classes (a `<style>` element), and what
 * would reach past the frame (WebRTC, a nested document's realm). The
 * frame's sandbox, CSP and bootstrap hold all of it at run time (core's
 * http/security-headers.ts and apps/pages/frame/document.ts); these say so
 * where it is written, where it can be fixed. An inline `style` is a page's
 * own on its own elements and components; on a kit component the class checks
 * refuse it (classes.ts), as they know which components are the kit's.
 *
 * Imports nothing but data, as core reads which rules are the design
 * system's (`isDesignRule`).
 */
import {
  pageNestedDocuments,
  pagePeerInterfaces,
} from "@grasp-os/shared/pages";

/** What to do instead of reaching outside the frame. */
const insteadOfOut =
  "A page reaches outside its frame only through its App's functions.";

/** The pages' own rules, by oxlint's name of each, at the level and options they run with. */
export const pageRules = {
  "react/forbid-elements": [
    "error",
    {
      forbid: [
        {
          element: "form",
          message:
            "A plain <form> posts nowhere in a page, and one whose onSubmit doesn't prevent it leaves the page. Use Form from @grasp-os/app-kit/form (with useForm, the form's fields and SubmitButton), which submits itself.",
        },
        {
          element: "style",
          message:
            "A <style> element styles the whole page past its classes, the kit's components too. Style an element with Tailwind's classes on the kit's theme, or a package's stylesheet's classes; for a value only known at run time, give your own element an inline style.",
        },
        ...pageNestedDocuments.map((element) => ({
          element,
          message: `A nested document (<${element}>) gives the page a second realm, with its own WebRTC. ${insteadOfOut}`,
        })),
      ],
    },
  ],
  "no-restricted-globals": [
    "error",
    ...pagePeerInterfaces.map((name) => ({
      name,
      message: `${name} opens a peer connection out of the page's frame, past what its App may reach. ${insteadOfOut}`,
    })),
  ],
  "no-restricted-properties": [
    "error",
    ...["contentWindow", "contentDocument", "getSVGDocument"].map(
      (property) => ({
        property,
        message: `${property} reaches a nested document's realm, with its own WebRTC. ${insteadOfOut}`,
      })
    ),
  ],
} as const;

/**
 * The names the pages' rules report under, as oxlint names a finding
 * (oxc.wasm `lint`): a plugin's rule by its plugin, a core rule alone.
 */
export const pageRuleNames: ReadonlySet<string> = new Set(
  Object.keys(pageRules)
);

/**
 * Whether `rule` is the design system's: a check of the classes a page
 * writes (classes.ts), or one of the pages' own lint rules.
 */
export const isDesignRule = (rule: string): boolean =>
  rule.startsWith("design/") || pageRuleNames.has(rule);
