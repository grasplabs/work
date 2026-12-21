/** The shop a test's admin connects. */
export const fakeShopHost = "acme-store.myshopify.com";

/**
 * Shopify, as its connector (packages/connectors/shopify) reaches it: its
 * sign-in, which takes any app, and a shop with one order.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const shopifyFake = () => {
  const token = "a-shop-token";
  return {
    /** Shopify's answer to `request`, if it is one for a shop. */
    answer: (request: Request, url: URL): Response | undefined => {
      if (!url.hostname.endsWith(".myshopify.com")) {
        return undefined;
      }
      if (
        request.method === "POST" &&
        url.pathname === "/admin/oauth/access_token"
      ) {
        return Response.json({ access_token: token, expires_in: 86_399 });
      }
      if (request.headers.get("x-shopify-access-token") !== token) {
        return Response.json({ errors: "Unauthorized" }, { status: 401 });
      }
      return request.method === "GET" && url.pathname.endsWith("/orders.json")
        ? Response.json({ orders: [{ id: 1, name: "#1001" }] })
        : Response.json({ errors: "Not Found" }, { status: 404 });
    },
  };
};
