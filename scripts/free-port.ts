import { once } from "node:events";
import { createServer } from "node:net";

/**
 * A port nothing listens on now, picked by the OS and closed again for a
 * server to take, so no other server answers in its place.
 */
export const freePort = async (): Promise<number> => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (address === null || typeof address === "string") {
    throw new Error("no free port");
  }
  return address.port;
};
