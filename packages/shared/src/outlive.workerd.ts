/**
 * Keeps `work` running past the request that started it (outlive.ts):
 * workerd cancels a request's work, its subrequests included, once its
 * caller goes away (a page that navigates closes its connection), unless
 * the work is kept by `waitUntil`. In a Durable Object an asker that goes
 * away cancels only its own wait, and this costs nothing. Plain workerd
 * (on-prem) bounds it by nothing; Cloudflare keeps it about 30 s past the
 * request's end.
 */
export { waitUntil as outlive } from "cloudflare:workers";
