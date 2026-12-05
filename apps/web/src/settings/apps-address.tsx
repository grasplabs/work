import type { AppsAddressSettings } from "@grasp-os/shared/org-settings";
import { pageCheckPath } from "@grasp-os/shared/pages";
import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { RowAlert, SettingRow } from "../settings/section.tsx";
import { useCore } from "../use-core.ts";
import { controlStyles } from "./styles.ts";

// Settings › Workspace › Address for Apps, for admins of an install on its
// own premises alone (`orgSettings.appsAddress`, null where Grasp hosts
// the deployment): the wildcard name every App opens below, as the install
// set it up (one DNS record and one certificate for it, from the install's
// own resolver and certificate authority), and a check from this browser
// that an App's address is reached and trusted. The check frames the
// address's own page that says so (core's app-hosts.ts), as an App's frame
// is opened: nothing leaves the install. Nothing here changes the address.

const styles = stylex.create({
  // The address, then the check under it, both on the row's control edge,
  // as a choice and its teams are (stephen-audience.tsx).
  control: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    width: "100%",
    flexBasis: "content",
  },
  // The check at the control's end, as a row's actions sit
  // (directory-placement.tsx).
  action: { alignSelf: "flex-end" },
});

/** How long the check waits for an App's address to answer. */
const checkMs = 10_000;

/** What the address's own page says once this browser reached it. */
const reached = "grasp:app-reached";

/** `origin` as the wildcard name an install's IT sets up: `*.apps.example.com`. */
const wildcardOf = (origin: string): string =>
  new URL(origin.replace("*", "x")).host.replace(/^x/u, "*");

/**
 * Whether this browser reaches an App's address under `origin` and trusts
 * it: a frame of its check page, which answers once it loaded.
 */
const reachesApps = async (origin: string): Promise<boolean> => {
  const address = origin.replace("*", "check");
  const frame = document.createElement("iframe");
  frame.hidden = true;
  // Its script alone runs, in an origin of none (so it says so as
  // `"null"`), and nothing of this page's address goes with it.
  frame.sandbox.value = "allow-scripts";
  frame.referrerPolicy = "no-referrer";
  frame.src = `${address}${pageCheckPath}`;
  const answered = Promise.withResolvers<boolean>();
  const heard = (event: MessageEvent): void => {
    if (
      frame.contentWindow !== null &&
      event.source === frame.contentWindow &&
      event.origin === "null" &&
      event.data === reached
    ) {
      answered.resolve(true);
    }
  };
  window.addEventListener("message", heard);
  const timer = setTimeout(() => {
    answered.resolve(false);
  }, checkMs);
  document.body.append(frame);
  try {
    return await answered.promise;
  } finally {
    clearTimeout(timer);
    window.removeEventListener("message", heard);
    frame.remove();
  }
};

/** Where an install's Apps open, as core answered an admin, as rows. */
const AppsAddressView = ({ address }: { address: AppsAddressSettings }) => {
  const { t } = useLingui();
  const [check, setCheck] = useState<"idle" | "checking" | boolean>("idle");
  const { origin } = address;
  const label = t`Address for Apps`;
  const help = t`Every App opens at an address below this one`;
  if (origin === null) {
    return (
      <>
        <SettingRow help={help} label={label}>
          <Input
            style={controlStyles.fill}
            disabled
            size="sm"
            value={t`Not set up`}
          />
        </SettingRow>
        <RowAlert variant="warning">
          {t`No address is set up for Apps yet, so no App can open. Whoever installed Grasp sets it up, with a DNS record and a certificate for it.`}
        </RowAlert>
      </>
    );
  }
  const name = wildcardOf(origin);
  return (
    <>
      <SettingRow help={help} label={label}>
        <div {...stylex.props(styles.control)}>
          <Input style={controlStyles.fill} readOnly size="sm" value={name} />
          <Button
            variant="outline"
            size="sm"
            style={styles.action}
            disabled={check === "checking"}
            onClick={() => {
              setCheck("checking");
              void (async () => {
                setCheck(await reachesApps(origin));
              })();
            }}
          >
            {t`Check from this browser`}
          </Button>
        </div>
      </SettingRow>
      {check === true ? (
        <RowAlert variant="success">
          {t`This browser reaches Apps at this address.`}
        </RowAlert>
      ) : null}
      {check === false ? (
        <RowAlert variant="warning">
          {t`This browser can't reach an App at this address. Check that the DNS record for ${name} points to this server, and that this device trusts its certificate.`}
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
