/**
 * Request headers that say where a request goes, what it does or how its
 * connection is run, rather than what it carries: overrides of its method
 * and rewrites of its path, which some servers and proxies honour, turning
 * a POST into a DELETE or one path into another; hop-by-hop headers (RFC
 * 9110 §7.6.1); those a proxy or cookie jar acts on; and connect's own.
 * The one list for a vendor's requests: connect's egress strips each from
 * what connector code sends, and no sign-in may put a value in one.
 */
const routingHeaders: ReadonlySet<string> = new Set([
  "connection",
  "cookie",
  "forwarded",
  "grasp-egress",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-http-method",
  "x-http-method-override",
  "x-method-override",
  "x-original-url",
  "x-rewrite-url",
]);

/** Whether `name`, in lower case, is one of `routingHeaders`, or an `X-Forwarded-*`. */
export const isRoutingHeader = (name: string): boolean =>
  routingHeaders.has(name) || name.startsWith("x-forwarded");
