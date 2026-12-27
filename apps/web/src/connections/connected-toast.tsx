import type { ListedConnection } from "@grasp-os/shared/connections";
import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";

import { takesPlaceOf } from "./connection-list.tsx";

// What the connect flow ends on: the sign-in happens at the provider,
// which sends the person back to the page with `connection=<id>`, so the
// page says it once it lists that connection, in a Damsko toast in the
// corner rather than a dialog to close: that the app is connected (again,
// where it took the place of one of its connections that stopped working,
// `returnedOf`), and who may use it. A new connection to a suite or an app
// starts with its tools that only read allowed (connect's
// calls/tool-choices.ts): the toast says so once it read that some are
// (`useReadsAllowed`). What Grasp may do there, the company network and its
// tools stay on the app's own page. Where the app was signed in to with Grasp's
// own app at its vendor, which reaches nothing until an owner there installs
// it, and the vendor still counted no installation when the person came back
// from its install page, core's callback adds `approval=pending`, and the toast
// says that an owner there still has to approve it.

/**
 * What a flow came back with, from what the page lists, never from the
 * address alone: the connection named `id`, only where it is listed and
 * works (anyone can put an ID in a link), and whether it connected the app
 * again: it took the place of one that stopped working (`takesPlaceOf`).
 * Another account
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
 * Whether connecting just made `connection` with reads it may have started
 * allowed: a new one to a suite or an app. Signing in again (`again`)
 * keeps what was allowed, and a connector's start with nothing.
 */
export const startedWithReads = (
  connection: ListedConnection | undefined,
  again: boolean
): connection is ListedConnection =>
  connection !== undefined && !again && connection.source === "native";

/**
 * Says once, in a toast, that `connection` of the app named `app` is
 * connected (again) and who may use it, and for a new one to a suite or an
 * app, that its reads are allowed where connecting allowed some, or, where
 * Grasp's app there still awaits an owner's approval (`pending`), that, then
 * `onShown` drops it from the address so a reload doesn't say it twice.
 * Draws nothing itself.
 */
export const ConnectedToast = ({
  app,
  connection,
  again,
  pending = false,
  reads,
  onShown,
}: {
  app: string;
  connection: ListedConnection | undefined;
  again: boolean;
  /** Grasp's app at the vendor is installed nowhere they can reach yet. */
  pending?: boolean;
  /**
   * How many of its tools that only read are allowed (tool-choice-reads.ts),
   * for one `startedWithReads`: undefined while read, `null` where they
   * couldn't be.
   */
  reads: number | null | undefined;
  onShown: () => void;
}) => {
  const { t } = useLingui();
  // The connection last said ("" before any), so a render before the address changes doesn't say it again.
  const said = useRef("");
  const started = startedWithReads(connection, again);
  const title = again ? t`${app} is connected again` : t`${app} is connected`;
  let description =
    connection?.scope === "shared"
      ? t`For the company. You choose who may use it.`
      : t`Only you can use it.`;
  if (startedWithReads(connection, again) && (reads ?? 0) > 0) {
    description =
      connection.scope === "shared"
        ? t`Its tools that only read are allowed; choose who may use it.`
        : t`Grasp may read with it in your chats; changes stay off until you allow them.`;
  }
  if (pending) {
    description = t({
      message: `An owner of your organization at ${app} still has to approve Grasp's app.`,
      comment:
        "Said after connecting an app whose access an owner of the company's account there approves; app is the app's name.",
    });
  }
  // Whether it can be said: what was allowed is read first.
  const ready = !started || reads !== undefined;
  useEffect(() => {
    if (connection === undefined || !ready || said.current === connection.id) {
      return;
    }
    said.current = connection.id;
    toast.success(title, { description });
    onShown();
  }, [connection, ready, title, description, onShown]);
  return null;
};
