/**
 * What `fetch` returns for `answered`, a fake's answer to `request`: as the
 * runtime's does, a redirect is followed unless the request says not to,
 * with its method and `body` on a 307 or 308. Every header goes along, so a
 * test sees all that was sent; the runtime leaves `authorization` out on
 * the way to another origin, and keeps a key in a header of its own. One
 * hop shows where a request went: the next redirect is returned as it is.
 */
export const afterRedirect = async (
  request: Request,
  answered: Response,
  body?: string
): Promise<Response> => {
  const location = answered.headers.get("location");
  if (
    answered.status < 300 ||
    answered.status >= 400 ||
    location === null ||
    request.redirect === "manual"
  ) {
    return answered;
  }
  const resent = answered.status === 307 || answered.status === 308;
  return await globalThis.fetch(new URL(location, request.url), {
    method: resent ? request.method : "GET",
    headers: request.headers,
    body: resent && body !== "" ? body : undefined,
    redirect: "manual",
  });
};
