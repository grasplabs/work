import { connectionCallbackPath } from "@grasp-os/shared/connections";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Snippet } from "@grasp-os/ui/components/snippet";
import { useLingui } from "@lingui/react/macro";

// Where a server's sign-in sends the browser back to, for an admin who
// registers an app at its vendor for Grasp: the deployment's own callback,
// which connect names as the redirect URI of every sign-in at a connector's
// server (connect's mcp/mcp-discovery.ts), never a relay's.

/** The redirect URL to register, copied as it is, at the size of the form's fields. */
export const RedirectAddress = ({
  size = "default",
}: {
  size?: "sm" | "default";
}) => {
  const { t } = useLingui();
  return (
    <Field>
      <FieldLabel>{t`Redirect URL`}</FieldLabel>
      <Snippet
        size={size}
        aria-label={t`Copy the redirect URL`}
        value={new URL(connectionCallbackPath, window.location.origin).href}
      />
      <FieldDescription>
        {t`Add it to the app you registered, as its redirect URL.`}
      </FieldDescription>
    </Field>
  );
};
