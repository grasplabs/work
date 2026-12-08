/**
 * Where tests read each request connect's sample app on a host of the
 * company's own (apps/connect/test/fixtures/sample-host-connector.ts) was
 * sent, oldest first: GET, as JSON, each `{ host, path, key }`.
 */
export const sampleHostControlUrl = "https://sample-host-control.test/received";

/** The name the company's own servers of the app are under, in the tests. */
export const sampleHostDomain = "sample-host.test";

/**
 * The sample host app at any server under `sampleHostDomain`, as its
 * connector reaches it: its account lookup (`GET /v1/whoami`), which
 * names one account for a key that starts with `key-` and refuses any
 * other with a 401, and a board's items (`GET /v1/boards/{board}/items`),
 * none. Each request is kept, with the host it reached and the key it
 * carried.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const sampleHostFake = () => {
  const domain = "sample-host.test";
  const received: { host: string; path: string; key: string | null }[] = [];
  return {
    control: (): Response => Response.json(received),
    /** The app's answer to `request`, if it is one of the app's. */
    answer: (request: Request, url: URL): Response | undefined => {
      if (!url.hostname.endsWith(`.${domain}`)) {
        return undefined;
      }
      const key = request.headers.get("x-api-key");
      received.push({ host: url.hostname, path: url.pathname, key });
      if (key === null || !key.startsWith("key-")) {
        return Response.json({ error: "Unknown key" }, { status: 401 });
      }
      if (url.pathname === "/v1/whoami") {
        return Response.json({
          account: { id: "account-1", name: "Acme ERP" },
        });
      }
      if (/^\/v1\/boards\/[^/]+\/items$/u.test(url.pathname)) {
        return Response.json({ items: [] });
      }
      return Response.json({ error: "No such route" }, { status: 404 });
    },
  };
};
