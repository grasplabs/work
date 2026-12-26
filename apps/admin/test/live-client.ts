import type { fakeCloudflareApi } from "../../deployer/test/cloudflare-api.ts";
import {
  livePlacedClient,
  placedRelease,
  scriptsOf,
} from "../../deployer/test/placed.ts";

/**
 * A live client on `cloudflare`, running a new release as its operation
 * made it. Its name is `Acme <id>` unless given one; its core answers the
 * admin with an empty snapshot until a test sets another (`core.admin`).
 */
export const liveClient = async (
  cloudflare: ReturnType<typeof fakeCloudflareApi>,
  name?: string
) => {
  const releaseId = await placedRelease("feat(core): a release");
  const { clientId, core, account } = await livePlacedClient(
    cloudflare,
    releaseId,
    { signIn: null, ...(name === undefined ? {} : { name }) }
  );
  return {
    clientId,
    name: name ?? `Acme ${clientId}`,
    core,
    account,
    releaseId,
    scripts: await scriptsOf(clientId),
  };
};
