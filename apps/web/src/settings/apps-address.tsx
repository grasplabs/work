import type { AppsAddressSettings } from "@grasp-os/shared/org-settings";
import { isAdmin } from "@grasp-os/shared/roles";
import { Input } from "@grasp-os/ui/components/input";
import { useLingui } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { RowAlert, SettingRow } from "../settings/section.tsx";
import { controlStyles } from "./styles.ts";

// Settings › Company › Address for Apps, for admins of an install on its
// own premises alone (`orgSettings.appsAddress`, null where Grasp hosts
// the deployment): the wildcard name every App opens below, as the install
// set it up (one DNS record and one certificate for it, from the install's
// own resolver and certificate authority), read-only, as the Sign-in row
// shows its own. Nothing here changes it, or checks it: a browser that
// can't reach it says so as an App opens.

/** `origin` as the wildcard name an install's IT sets up: `*.apps.example.com`. */
const wildcardOf = (origin: string): string =>
  new URL(origin.replace("*", "x")).host.replace(/^x/u, "*");

/** Where an install's Apps open, as core answered an admin, as a row. */
export const AppsAddressView = ({
  address,
}: {
  address: AppsAddressSettings;
}) => {
  const { t } = useLingui();
  const { origin } = address;
  return (
    <>
      <SettingRow
        help={t`Every App opens at an address below this one`}
        label={t`Address for Apps`}
      >
        <Input
          style={controlStyles.fill}
          readOnly
          size="sm"
          value={origin === null ? t`Not set up` : wildcardOf(origin)}
        />
      </SettingRow>
      {origin === null ? (
        <RowAlert variant="warning">
          {t`No address is set up for Apps yet, so no App can open. Whoever installed Grasp sets it up, with a DNS record and a certificate for it.`}
        </RowAlert>
      ) : null}
      {origin !== null && address.sharesSite ? (
        <RowAlert variant="warning">
          {t`Apps share a domain with Grasp here, which keeps them less apart from it than a domain of their own would. Whoever installed Grasp can give them one.`}
        </RowAlert>
      ) : null}
    </>
  );
};

/** Reads where the Apps open once, as it mounts; nothing where Grasp hosts it. */
const AppsAddressRead = () => {
  const core = useCore();
  const [address, setAddress] = useState<Loaded<AppsAddressSettings | null>>();
  useEffect(() => {
    const left = new AbortController();
    const read = async (): Promise<void> => {
      const loaded = await loadFromCore(
        core,
        async (session) => await session.orgSettings.appsAddress(),
        left.signal
      );
      if (!left.signal.aborted) {
        setAddress(loaded);
      }
    };
    void read();
    return () => {
      left.abort();
    };
  }, [core]);
  return address?.state === "ready" && address.data !== null ? (
    <AppsAddressView address={address.data} />
  ) : null;
};

/** The Apps' address rows, for admins of an install on its own premises only. */
export const AppsAddressRow = () => {
  const { identity } = useRouteContext({ from: "/_shell" });
  return isAdmin(identity.role) ? <AppsAddressRead /> : null;
};
