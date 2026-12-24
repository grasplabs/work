/** Where `answer` sends its caller on to; none for one that isn't a redirect. */
const redirectOf = (answer: Response): string | null =>
  answer.status >= 300 && answer.status < 400
    ? answer.headers.get("location")
    : null;

/** How many redirects fetch follows before it gives up. */
const followedMax = 20;

/**
 * `answered`, a fake provider's answer to `request`, as fetch hands it to
 * the caller: a redirect is followed, headers and body (a token, a key, a
 * prompt) along, unless the request says not to. So a test that a redirect
 * isn't followed fails once the code stops saying so.
 */
export const asFetchAnswers = async (
  request: Request,
  answered: Response
): Promise<Response> => {
  let location = redirectOf(answered);
  if (location === null || request.redirect === "manual") {
    return answered;
  }
  if (request.redirect === "error") {
    throw new TypeError("fetch failed: redirect mode is set to error");
  }
  const { method, headers } = request;
  const body = request.body === null ? null : await request.arrayBuffer();
  let { url } = request;
  for (let followed = 0; followed < followedMax; followed += 1) {
    url = new URL(location, url).href;
    // oxlint-disable-next-line no-await-in-loop -- each redirect says where the next goes
    const answer = await globalThis.fetch(url, {
      method,
      headers,
      body,
      redirect: "manual",
    });
    location = redirectOf(answer);
    if (location === null) {
      return answer;
    }
  }
  throw new TypeError("fetch failed: redirect count exceeded");
};
