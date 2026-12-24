/** Where `answer` sends its caller on to; none for one that isn't a redirect. */
const redirectOf = (answer: Response): string | null =>
  answer.status >= 300 && answer.status < 400
    ? answer.headers.get("location")
    : null;

/** How many redirects fetch follows before it gives up. */
const followedMax = 20;

/**
 * A fake server's `answer` to `request`, with a redirect followed as fetch
 * does, unless the request says not to: so a test that a redirect
 * isn't followed fails once the code stops saying so. It takes everything
 * along (a token, a key, a prompt), even what fetch would drop on the way:
 * the body after a 302, `Authorization` to another host.
 */
export const asFetchAnswers = async (
  request: Request,
  answer: () => Response | Promise<Response>
): Promise<Response> => {
  // The server may read the body, which a redirect takes along.
  const kept = request.clone();
  const answered = await answer();
  let location = redirectOf(answered);
  if (location === null || request.redirect === "manual") {
    return answered;
  }
  const { method, headers } = request;
  const body = kept.body === null ? null : await kept.arrayBuffer();
  let { url } = request;
  for (let followed = 0; followed < followedMax; followed += 1) {
    url = new URL(location, url).href;
    // oxlint-disable-next-line no-await-in-loop -- each redirect says where the next goes
    const next = await globalThis.fetch(url, {
      method,
      headers,
      body,
      redirect: "manual",
    });
    location = redirectOf(next);
    if (location === null) {
      return next;
    }
  }
  throw new TypeError("fetch failed: redirect count exceeded");
};
