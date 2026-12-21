import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { Integration } from "./integrations.ts";
import { useChange } from "./use-change.ts";

// Suggesting a server the company added by its address to Grasp's catalog,
// from its page's Manage menu, once confirmed (GRA-2641). Opt-in: only then
// do its name and address, exactly as the question shows them, leave the
// deployment, for Grasp's staff to read while the company lets them in.
// Nothing can tell a secret in an address from a path, so the question
// shows the address and asks the admin to look. Stopping sends nothing and
// asks nothing first. Core and connect check the role, the deployment and
// the server again; the page offers it only where the catalog says it may.

const styles = stylex.create({
  // What it would send and the caution under the question, at the question's inset: an alert
  // dialog lays out only its header and footer.
  // An alert is as wide as what holds it: here, that less the inset.
  part: {
    width: "auto",
    marginInline: space["6"],
    marginBlockStart: space["4"],
  },
});

/** What the page needs to offer it: the catalog's word that it may be suggested here. */
type Suggestable = Integration & {
  suggestion: NonNullable<Integration["suggestion"]>;
};

/** Whether `identity` may suggest `integration`: an admin, where the catalog says it may be. */
export const maySuggest = (
  integration: Integration,
  identity: Pick<Identity, "role">
): integration is Suggestable =>
  isAdmin(identity.role) && integration.suggestion !== undefined;

/** The question: drawn anew each time it opens, so what it says of a failure is this time's. */
const SuggestQuestion = ({
  integration,
  onDone,
}: {
  integration: Suggestable;
  onDone: () => void;
}) => {
  const { failure, change } = useChange();
  const { t } = useLingui();
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{t`Suggest this app to Grasp?`}</AlertDialogTitle>
        <AlertDialogDescription>
          {t`Grasp sees its name and address exactly as shown here, and may add it to the catalog for every company. Grasp never sees its keys, sign-ins or what people do with it, and sees suggestions only while Grasp support access is on.`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <KeyValueList
        items={[
          { id: "name", label: t`Name`, value: integration.name },
          {
            id: "address",
            label: t`Address`,
            value: integration.suggestion.address,
            mono: true,
          },
        ]}
        style={styles.part}
      />
      <Alert style={styles.part} variant="warning">
        <AlertTitle>{t`Don't suggest it if the address contains a key or your account's name.`}</AlertTitle>
      </Alert>
      {failure === undefined ? null : (
        <Alert style={styles.part} variant="destructive">
          <AlertTitle>{failure}</AlertTitle>
        </Alert>
      )}
      <AlertDialogFooter>
        <AlertDialogCancel>{t`Cancel`}</AlertDialogCancel>
        {/* Work that runs before it closes: the question stays open, with core's reason, when it fails. */}
        <Button
          errorText={t`Not suggested`}
          onClick={async () => {
            const made = await change(async (session) => {
              await session.connections.setSuggested(integration.id, true);
            });
            if (!made) {
              throw new Error("Not suggested");
            }
            onDone();
          }}
        >
          {t({ message: "Suggest", context: "suggest an app to Grasp" })}
        </Button>
      </AlertDialogFooter>
    </>
  );
};

/** The question Suggest to Grasp's catalog asks, opened by the page's Manage menu. */
export const SuggestConnectorDialog = ({
  integration,
  open,
  onOpenChange,
}: {
  integration: Suggestable;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => (
  <AlertDialog onOpenChange={onOpenChange} open={open}>
    <AlertDialogContent>
      <SuggestQuestion
        integration={integration}
        onDone={() => {
          onOpenChange(false);
        }}
      />
    </AlertDialogContent>
  </AlertDialog>
);
