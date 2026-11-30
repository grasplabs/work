// The Code view, with its renderer and highlighter, is a file of its own:
// loaded once the view opens (app-workspace.tsx), or as soon as its row in
// the sidebar is pointed at or focused (app-section.tsx), so the click
// finds it there.

/** The Code view's file, loaded once; a failed load is tried again on the next ask. */
export const loadAppCode = async () => await import("./app-code.tsx");

/** Starts loading the Code view's file, for a click that may follow. */
export const preloadAppCode = (): void => {
  void (async () => {
    try {
      await loadAppCode();
    } catch {
      // The view loads it again as it opens, and says so if it can't.
    }
  })();
};
