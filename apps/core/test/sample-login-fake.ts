/**
 * Where tests set the password connect's sample login app
 * (apps/connect/test/fixtures/sample-login-connector.ts) takes: POST
 * `{ password }`; and read each login it was sent, oldest first, as JSON
 * bodies: GET.
 */
export const sampleLoginControlUrl = "https://sample-login-control.test/logins";

/**
 * The sample login app's API, as its connector reaches it: its login
 * (`POST /api/auth/login`, `{ userName, password, remember }` as JSON),
 * which answers a session for the password set and refuses any other
 * with a 401, and its orders (`GET /api/orders`), none.
 *
 * Self-contained, with nothing from outside the function: core's tests
 * run it inside the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const sampleLoginFake = () => {
  const host = "api.sample-login.test";
  const logins: unknown[] = [];
  let accepted: string | undefined;
  return {
    control: async (request: Request): Promise<Response> => {
      if (request.method === "GET") {
        return Response.json(logins);
      }
      const body: unknown = await request.json();
      const password: unknown =
        typeof body === "object" && body !== null
          ? Reflect.get(body, "password")
          : undefined;
      if (typeof password !== "string") {
        return new Response("Expected { password }", { status: 400 });
      }
      accepted = password;
      return new Response(null, { status: 204 });
    },
    /** The app's answer to `request`, if it is one of the app's. */
    answer: async (
      request: Request,
      url: URL
    ): Promise<Response | undefined> => {
      if (url.hostname !== host) {
        return undefined;
      }
      if (url.pathname === "/api/auth/login" && request.method === "POST") {
        const body: unknown = await request.json();
        logins.push(body);
        const password: unknown =
          typeof body === "object" && body !== null
            ? Reflect.get(body, "password")
            : undefined;
        return accepted !== undefined && password === accepted
          ? Response.json({ token: "sample-login-session", expires_in: 3600 })
          : Response.json(
              { message: "Wrong user name or password" },
              { status: 401 }
            );
      }
      if (url.pathname === "/api/orders") {
        return Response.json({ items: [] });
      }
      return Response.json({ error: "No such route" }, { status: 404 });
    },
  };
};
