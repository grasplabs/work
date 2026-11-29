/** A year, as long as caches keep anything. */
const permanentMaxAge = 365 * 24 * 60 * 60;

/**
 * The answer for a file a frame imports from an address that only ever
 * holds these bytes (the kit's `/_kit/<sha256>.js`, a package version's
 * `/_pkg/<key>/<name>.js`): public and kept for a year by any cache, for
 * code that is the same for whoever asks and holds nothing of an App or
 * anyone's data. A file core doesn't serve (`undefined`) is a 404 no
 * cache keeps, so a lost or refused file is asked for again.
 */
export const permanentFileResponse = (
  code?: ArrayBuffer | ReadableStream
): Response =>
  code === undefined
    ? new Response("Not found", {
        status: 404,
        headers: { "cache-control": "no-store" },
      })
    : new Response(code, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          // A frame's origin is opaque, so its imports are cross-origin.
          "access-control-allow-origin": "*",
          "cache-control": `public, max-age=${permanentMaxAge}, immutable`,
        },
      });
