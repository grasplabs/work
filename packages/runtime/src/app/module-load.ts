// What stopped a frame's page from starting as it loaded its modules.

/**
 * Whether `error`, what an `import()` of the page's modules threw, is the
 * browser failing to load one of them, not the App's code failing: a file
 * not served (gone, or refused), or not the bytes its integrity names.
 * Each browser words it its own way (Chromium and Firefox name the
 * dynamically imported module, Safari "Importing a module script
 * failed"), always as a `TypeError`. None is the App's doing: core builds
 * again what had a file gone, and the frame is started afresh on it
 * (core's app-preview.ts `packageFilesGone`).
 */
export const moduleUnloaded = (error: unknown): boolean =>
  error instanceof TypeError &&
  /dynamically imported module|Importing a module script failed/u.test(
    error.message
  );
