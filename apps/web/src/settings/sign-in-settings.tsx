import type {
  SignInProvider,
  SignInSettings,
} from "@grasp-os/shared/org-settings";
import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { formatList } from "../format.ts";
import { loadFromCore, notLoadedText } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { RowAlert, SettingRow } from "../settings/section.tsx";
import { useCore } from "../use-core.ts";
import { controlStyles } from "./styles.ts";

// Settings › Workspace › Sign-in, for admins: how the organization's
// people sign in, as Grasp set it up for the deployment
// (`orgSettings.signIn`), as one row of the Organization card. Microsoft
// 365 or Google Workspace stands in a field that only reads, whose
// accounts it takes (the organization's own tenant or Workspace) under
// its name, and, only when it is missing, that the sign-in page
// doesn't offer it yet (its secret isn't set). Nothing here changes it,
// and core never sends a secret, only whether one is set. The row reads
// core itself, so the page's own read stays as it is.

/** Whose accounts the ways to sign in take, in one sentence; nothing when core doesn't say. */
const pinnedTo = (
  providers: readonly SignInProvider[]
): MessageDescriptor | undefined => {
  const microsoft = providers.some(
    ({ provider, tenantId }) =>
      provider === "microsoft" && tenantId !== undefined
  );
  const domain = providers.find(
    ({ provider }) => provider === "google"
  )?.hostedDomain;
  if (domain === undefined) {
    return microsoft ? msg`Only your organization’s work accounts` : undefined;
  }
  return microsoft
    ? msg`Only your organization’s work accounts and work accounts at ${domain}`
    : msg`Only work accounts at ${domain}`;
};

/** A way to sign in by its product's name, as its maker names it. */
const providerName = ({ provider }: SignInProvider): string =>
  provider === "microsoft" ? "Microsoft 365" : "Google Workspace";

/** How people sign in, as core answered an admin, as a row. */
const SignInView = ({
  signIn,
  onRetry,
}: {
  /** Undefined while it is read. */
  signIn: Loaded<SignInSettings> | undefined;
  /** Reads it again, once it didn't load. */
  onRetry?: () => void;
}) => {
  const { t, i18n } = useLingui();
  const label = t`Sign-in`;
  if (signIn !== undefined && signIn.state !== "ready") {
    return (
      <SettingRow error={notLoadedText(signIn, i18n)} label={label}>
        <Button
          variant="outline"
          disabled={onRetry === undefined}
          onClick={onRetry}
          size="sm"
        >
          <Icon icon={RefreshCwIcon} />
          {t`Try again`}
        </Button>
      </SettingRow>
    );
  }
  const providers =
    signIn?.data.configured === true ? signIn.data.providers : [];
  if (signIn !== undefined && providers.length === 0) {
    // Nobody can sign in: someone should look.
    return (
      <RowAlert variant="warning">
        {t`Sign-in isn’t set up for this workspace yet, so nobody can sign in. Grasp sets it up.`}
      </RowAlert>
    );
  }
  const pinned = pinnedTo(providers);
  return (
    <>
      <SettingRow
        help={i18n._(pinned ?? msg`How your people sign in`)}
        label={label}
      >
        <Input
          style={controlStyles.fill}
          readOnly
          size="sm"
          value={formatList(providers.map(providerName))}
        />
      </SettingRow>
      {/* Offered is how it should be, and needs no word; missing does. */}
      {providers
        .filter((provider) => !provider.offered)
        .map((provider) => {
          const name = providerName(provider);
          return (
            <RowAlert key={provider.provider} variant="warning">
              {t`${name} isn’t on the sign-in page yet.`}
            </RowAlert>
          );
        })}
    </>
  );
};

/** Reads how people sign in once, as it mounts; `onRetry` mounts it anew. */
const SignInRead = ({ onRetry }: { onRetry: () => void }) => {
  const core = useCore();
  const [signIn, setSignIn] = useState<Loaded<SignInSettings>>();
  useEffect(() => {
    const left = new AbortController();
    const read = async (): Promise<void> => {
      const loaded = await loadFromCore(
        core,
        async (session) => await session.orgSettings.signIn(),
        left.signal
      );
      if (!left.signal.aborted) {
        setSignIn(loaded);
      }
    };
    void read();
    return () => {
      left.abort();
    };
  }, [core]);
  return <SignInView onRetry={onRetry} signIn={signIn} />;
};

/** The sign-in row, for admins only: core is asked only for them. */
export const SignInRow = () => {
  const { identity } = useRouteContext({ from: "/_shell" });
  // Each try at reading it: Try again reads it anew.
  const [attempt, setAttempt] = useState(0);
  return isAdmin(identity.role) ? (
    <SignInRead
      key={attempt}
      onRetry={() => {
        setAttempt((now) => now + 1);
      }}
    />
  ) : null;
};
