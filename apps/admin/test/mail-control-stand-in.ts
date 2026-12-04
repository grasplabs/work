/**
 * A Worker standing in for the gateway's `MailControl` (apps/gateway's
 * src/mail-control.ts), which the admin's `MAIL_CONTROL` binds in
 * vite.test.config.ts: no gateway runs beside the admin's tests. It keeps
 * each organization's daily limit and whether its mail is stopped, as the
 * gateway does, in memory, with nothing sent. Imported by
 * vite.test.config.ts (Node), so it only holds data.
 */
export const mailControlStandInScript = `
import { WorkerEntrypoint } from "cloudflare:workers";

const quotas = new Map();
const quotaOf = (organization) =>
  quotas.get(organization) ?? { cap: 1000, stopped: false, sentToday: 0 };

export class MailControl extends WorkerEntrypoint {
  limitsOf(organization) {
    return quotaOf(organization);
  }
  setCap(organization, cap) {
    const quota = { ...quotaOf(organization), cap };
    quotas.set(organization, quota);
    return quota;
  }
  setStopped(organization, stopped) {
    const quota = { ...quotaOf(organization), stopped };
    quotas.set(organization, quota);
    return quota;
  }
}

export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
`;
