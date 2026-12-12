/**
 * Mammoth's build for the browser (its `mammoth.browser.js`, with the few
 * Node modules it reads bundled in), typed as Mammoth itself: the module
 * the document editor reads a Word file with (document-import.tsx).
 */
declare module "mammoth/mammoth.browser.js" {
  export { default } from "mammoth";
}
