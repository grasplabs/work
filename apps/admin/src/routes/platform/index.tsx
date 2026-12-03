import type { ChannelProgress } from "@grasp-os/shared/deployer/rollout";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useFollowDeploys } from "../../admin/channel-parts.tsx";
import { PageLoading } from "../../admin/failure.tsx";
import { NotLive } from "../../admin/live.tsx";
import { fetchPlatform } from "../../admin/platform-data.ts";
import { PlatformPage } from "../../admin/platform-nav.tsx";
import { PlatformOverview } from "../../admin/platform-overview.tsx";
import type { Live } from "../../admin/platform-overview.tsx";
import { fetchReadiness } from "../../admin/readiness.ts";
import { partValue } from "../../admin/settled.tsx";
import { fetchClientGrid, fetchGridLive } from "../../clients/functions.ts";
import type { LiveStatus } from "../../clients/grid.ts";
import { fetchPlatformSpend } from "../../platform-ai-functions.ts";

/** The live figures of every active company, read once the page shows. */
const readLive = async (): Promise<Record<string, LiveStatus> | "failed"> => {
  try {
    return await fetchGridLive();
  } catch {
    return "failed";
  }
};

/**
 * Every company's own Grasp at once (src/admin/platform-overview.tsx).
 * Shared secrets and what staff did are on Maintenance.
 */
/** No channels: Platform's read of them failed, and nothing is followed. */
const noChannels: readonly ChannelProgress[] = [];

const OverviewPage = () => {
  const { rows, platform, readiness, spend } = Route.useLoaderData();
  const followed = useFollowDeploys(
    partValue(platform)?.channels ?? noChannels
  );
  const [live, setLive] = useState<Live>(null);
  useEffect(() => {
    let current = true;
    void (async () => {
      const read = await readLive();
      // A page left before its answer came doesn't take it.
      if (current) {
        setLive(read);
      }
    })();
    return () => {
      current = false;
    };
  }, []);
  return (
    <PlatformPage
      description="Every organization runs its own Grasp and follows a channel: Edge, then Beta, then Stable."
      title="Platform"
    >
      {followed.live ? null : <NotLive read={followed.read} />}
      <PlatformOverview
        channels={followed.channels}
        live={live}
        platform={platform}
        readiness={readiness}
        rows={rows}
        spend={spend}
      />
    </PlatformPage>
  );
};

/** Every company's own deployment, and the channels. */
export const Route = createFileRoute("/platform/")({
  loader: async () => {
    // Not awaited: every core is read live. A read that fails shows a
    // line, never the error page.
    const spend = (async () => {
      try {
        return await fetchPlatformSpend();
      } catch {
        return null;
      }
    })();
    // Every company read anew on entering, not the frame's minute-old
    // grid: staff act on their deploys here. Each on its own: one that
    // fails says so in its place, and the rest of the page shows.
    const [rows, platform, readiness] = await Promise.allSettled([
      fetchClientGrid(),
      fetchPlatform(),
      fetchReadiness(),
    ]);
    return { rows, platform, readiness, spend };
  },
  component: OverviewPage,
  pendingComponent: PageLoading,
});
