import { Button } from "@grasp-os/ui/components/button";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import {
  createFileRoute,
  getRouteApi,
  useRouter,
} from "@tanstack/react-router";
import { Suspense } from "react";

import { AdminsLoading, AdminsUnread } from "../admin/admins.tsx";
import { Inbox } from "../admin/inbox.tsx";
import { AdminPage } from "../admin/page.tsx";
import { useSettled } from "../admin/settled.tsx";

const root = getRouteApi("__root__");

// Use the same summaries as the sidebar. Opening the inbox must not fetch
// a full organization snapshot or record a staff visit to each organization.
const Items = () => {
  const { summaries } = root.useLoaderData();
  const read = useSettled(summaries);
  return read === null ? <AdminsUnread /> : <Inbox summaries={read} />;
};

const InboxPage = () => {
  const router = useRouter();
  return (
    <AdminPage
      title="Inbox"
      description="Open an item to review it in the organization. Updates can take a minute to appear."
      action={
        <Button
          size="sm"
          variant="outline"
          loadingText="Refreshing…"
          onClick={async () => {
            await router.invalidate({ sync: true });
          }}
        >
          <Icon icon={RefreshCwIcon} /> Refresh
        </Button>
      }
    >
      <Suspense fallback={<AdminsLoading />}>
        <Items />
      </Suspense>
    </AdminPage>
  );
};

export const Route = createFileRoute("/inbox")({ component: InboxPage });
