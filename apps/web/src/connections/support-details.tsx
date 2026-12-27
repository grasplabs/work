import { releaseNameSchema } from "@grasp-os/shared/connections";
import { AlertDescription } from "@grasp-os/ui/components/alert";
import { useLingui } from "@lingui/react/macro";

// What core names for support beside a failed connection: the release
// core runs, in the address core's callback sends the browser back to.
// Shown only in its fixed form: anyone can put anything in a link.

/** What a failure names for support, only in its fixed form. */
export interface Support {
  release?: string;
}

/** `values` (from an address), only in their forms. */
export const supportOf = (values: { release?: unknown }): Support => {
  const release = releaseNameSchema.safeParse(values.release);
  return release.success ? { release: release.data } : {};
};

/**
 * The line for support under a failure's title, in an Alert: for an admin
 * to pass on. The release is its `data-` attribute too.
 */
export const SupportDetails = ({ release: named }: Support) => {
  const { t } = useLingui();
  const release = named ?? "–";
  return (
    <AlertDescription>
      <span
        data-release={named}
      >{t`Details for support: release ${release}`}</span>
    </AlertDescription>
  );
};
