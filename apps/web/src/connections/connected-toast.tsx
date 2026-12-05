import type { ListedConnection } from "@grasp-os/shared/connect";
import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";

import { takesPlaceOf } from "./connection-list.tsx";

// What the connect flow ends on: the sign-in happens at the provider,
// which sends the person back to the page with `connection=<id>`, so the
// page says it once it lists that connection, in a Damsko toast in the
// corner rather than a dialog to close: that the app is connected (again,
// where it took the place of one of its connections that stopped working,
// `returnedOf`), and who may use it. What Grasp may do there, the company
// network and a toolkit's tools stay on the app's own page.

/**
 * What a flow came back with, from what the page lists, never from the
 * address alone: the connection named `id`, only where it is listed and
 * works (anyone can put an ID in a link), and whether it connected the app
 * again: it took the place of one that stopped working (`takesPlaceOf`, a
 * Composio toolkit connected again, app-actions.tsx). Another account
 * beside one that stopped is not "again".
 */
export const returnedOf = (
  connections: readonly ListedConnection[],
  id: string | undefined
): { connection: ListedConnection | undefined; again: boolean } => {
  const connection =
    id === undefined
      ? undefined
      : connections.find((each) => each.id === id && each.status === "active");
  return {
    connection,
    again:
      connection !== undefined &&
      connections.some((each) => takesPlaceOf(connection, each)),
  };
};

/**
 * Says once, in a toast, that `connection` of the app named `app` is
 * connected (again) and who may use it, then `onShown` drops it from the
 * address so a reload doesn't say it twice. Draws nothing itself.
 */
export const ConnectedToast = ({
  app,
  connection,
  again,
  onShown,
}: {
  app: string;
  connection: ListedConnection | undefined;
  again: boolean;
  onShown: () => void;
}) => {
  const { t } = useLingui();
  // The connection last said ("" before any), so a render before the address changes doesn't say it again.
  const said = useRef("");
  const title = again ? t`${app} is connected again` : t`${app} is connected`;
  const description =
    connection?.scope === "shared"
      ? t`For the company. You choose who may use it.`
      : t`Only you can use it.`;
  useEffect(() => {
    if (connection === undefined || said.current === connection.id) {
      return;
    }
    said.current = connection.id;
    toast.success(title, { description });
    onShown();
  }, [connection, title, description, onShown]);
  return null;
};
