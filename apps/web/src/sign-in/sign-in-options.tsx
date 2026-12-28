import type { SignInOption } from "@grasp-os/shared/rpc";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { GoogleLogo, MicrosoftLogo } from "../connections/brand-logos.ts";
import { leaveToSignIn, signInAddress } from "../core/core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { useGone } from "../hooks/use-gone.ts";
import { signInErrorMessage } from "./sign-in-errors.ts";

const styles = stylex.create({
  options: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    gap: space[2],
    width: "100%",
  },
  // A calm screen's one way in: the button at its own width, in the middle.
  fit: { alignItems: "center" },
});

/** The marks of the sign-ins people know by their logo, by the name core gives them. */
const logos = new Map([
  ["microsoft", MicrosoftLogo],
  ["google", GoogleLogo],
]);

/**
 * A button for each way to sign in here, the first the page's one action,
 * and why the last sign-in was refused, if it was. The IdP sends the
 * person back to `returnTo`; `onLeave` is called the moment the page
 * leaves for it. After a refused sign-in the IdP is asked for its account
 * picker, so the person can choose another account.
 */
export const SignInOptions = ({
  options,
  error,
  pickAccount,
  returnTo,
  fit = false,
  onLeave,
}: {
  options: SignInOption[];
  error: string | undefined;
  /** The last sign-in was refused, whether this shows why or the page does: `error` is set unless told. */
  pickAccount?: boolean;
  returnTo?: string;
  /** The buttons at their own width, in the middle, as a calm screen has its one button. */
  fit?: boolean;
  onLeave?: () => void;
}) => {
  const { t } = useLingui();
  const gone = useGone();
  const afterRefusal = pickAccount ?? error !== undefined;
  return (
    <div {...stylex.props(styles.options, fit && styles.fit)}>
      <ErrorText>
        {error === undefined ? undefined : signInErrorMessage(error)}
      </ErrorText>
      {options.map(({ providerId, label }, index) => (
        <Button
          key={providerId}
          // The press works until the page leaves for the IdP; not once
          // the person has moved on from this page.
          onClick={async () => {
            const left = gone();
            const address = await signInAddress(providerId, {
              returnTo,
              pickAccount: afterRefusal,
            });
            if (!left.aborted) {
              onLeave?.();
              leaveToSignIn(address);
            }
          }}
          size="lg"
          variant={index === 0 ? "default" : "outline"}
        >
          {logos.has(label.toLowerCase()) ? (
            <BrandIcon
              decorative
              logo={logos.get(label.toLowerCase())}
              name={label}
              size="sm"
              tile={false}
            />
          ) : null}
          {t`Sign in with ${label}`}
        </Button>
      ))}
    </div>
  );
};
