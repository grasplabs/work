import { Button } from "@grasp-os/ui/components/button";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  Icon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { overviewStyles } from "./overview-styles.ts";

// The Connectors page's head (routes/_shell.connectors.index.tsx), which is
// known before its connectors are read: its button, its pills and the way
// back from a kind. A module of its own, so the page that waits
// (connectors-skeleton.tsx) draws the very same.

/** The pills over the overview: every app, what is connected (`connected` of them, once read), the company's, each person's own. */
export const useOverviewTabs = (connected = 0) => {
  const { t } = useLingui();
  return [
    {
      value: "all" as const,
      label: t({ message: "All", context: "all connectors" }),
    },
    {
      value: "connected" as const,
      label: t({ message: "Connected", context: "apps that are connected" }),
      count: connected === 0 ? undefined : connected,
    },
    {
      value: "company" as const,
      label: t({
        message: "Company",
        context: "connectors the company connects",
      }),
    },
    {
      value: "personal" as const,
      label: t({
        message: "Personal",
        context: "connectors each person connects",
      }),
    },
  ];
};

/** Within a kind: the way back to every connector, keeping the rest of the address. */
export const BackToAll = () => {
  const { t } = useLingui();
  return (
    <Button asChild size="xs" style={overviewStyles.back} variant="ghost">
      <Link
        from="/connectors/"
        search={(last) => ({ ...last, group: undefined })}
        to="."
      >
        <Icon icon={ArrowLeftIcon} />
        {t`All connectors`}
      </Link>
    </Button>
  );
};

type ActionProps = Omit<ComponentProps<typeof Button>, "children" | "size">;

/** An admin's one way to add: opens its menu on the read page. */
export const AddButton = (props: ActionProps) => {
  const { t } = useLingui();
  return (
    <Button {...props}>
      <Icon icon={PlusIcon} />
      {t({ message: "Add", context: "add a connector or request one" })}
      <Icon icon={ChevronDownIcon} />
    </Button>
  );
};

/** Everyone else's: asks for an app. */
export const RequestButton = (props: ActionProps) => {
  const { t } = useLingui();
  return (
    <Button {...props}>
      <Icon icon={PlusIcon} />
      {t`Request app`}
    </Button>
  );
};
