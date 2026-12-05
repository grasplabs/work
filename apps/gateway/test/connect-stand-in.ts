/**
 * A Worker standing in for a client's connect, bound to the tests as
 * `CONNECT_STAND_IN` in vite.config.ts: the tests' stand-in dispatch
 * namespace hands it out, so the gateway calls it over real RPC and gets
 * real answers back, each with the disposer the runtime adds to every
 * object an RPC returns. Imported by vite.config.ts (Node), so it only
 * holds data.
 */

/** What the stand-in's `page` answers, as data. */
export const standInPage = {
  sources: [{ id: "s-1", due: 3 }],
  next: null,
  at: "2026-12-03T00:00:00.000Z",
};

/** The bytes the stand-in's `file` and `tarball` answer, as connect's `readPlaceFile` and `npmTarball` answer theirs. */
export const standInBytes = [0, 1, 2, 253, 254, 255];

export const connectStandInScript = `
import { WorkerEntrypoint } from "cloudflare:workers";

const page = ${JSON.stringify(standInPage)};
const bytes = ${JSON.stringify(standInBytes)};

export default class Connect extends WorkerEntrypoint {
  async page() {
    return { ...page, at: new Date(page.at) };
  }
  async list() {
    return [page.sources[0], page.sources[0]];
  }
  async count() {
    return 2;
  }
  async nothing() {}
  async file() {
    return { name: "a.pdf", bytes: new Uint8Array(bytes) };
  }
  async tarball() {
    return new Uint8Array(bytes);
  }
  async channelFetch() {
    return new Response("connect's body");
  }
}
`;
