// Where an event source takes deliveries (core's workflows/source-events.ts),
// apart and with nothing imported: the router limits requests to it
// (apps/router), and core logs every request's path (apps/core/src/entry.ts),
// without loading the sources' schemas.

/**
 * Where event sources take deliveries: `<path>/<token>`, each token 128
 * random bits of its source's own.
 */
export const eventSourcePath = "/api/hooks";

/** The token a path names, if it is a source's URL. */
export const eventSourceTokenAt = (pathname: string): string | undefined => {
  const prefix = `${eventSourcePath}/`;
  if (!pathname.startsWith(prefix)) {
    return undefined;
  }
  return pathname.slice(prefix.length);
};

/**
 * `pathname` as the request log keeps it: a source's token left out,
 * whatever follows the path. A trace of the request may still hold it
 * (trace-sampling.ts), as Cloudflare writes those: it is no credential,
 * since every delivery is signed.
 */
export const withoutSourceToken = (pathname: string): string =>
  eventSourceTokenAt(pathname) === undefined
    ? pathname
    : `${eventSourcePath}/-`;
