import type {
  BillingChange,
  BillingSettings,
} from "@grasp-os/shared/org-settings";
import { Alert } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  HouseIcon,
  Icon,
  MailIcon,
  PencilIcon,
  TagIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useHeldDialog } from "../workflows/held-dialog.ts";
import { IdentityCard } from "./identity-card.tsx";
import type { IdentityCardFact } from "./identity-card.tsx";

// The billing details' card, at the head of Settings › Billing, on the
// library's Identity card: who is billed in the serif, and the address, the
// VAT number and the billing email as small tags, each only when there is
// one; with nothing on file, one quiet line. Its one button opens the
// details as a form in a Dialog, saved through core
// (`orgSettings.updateBilling`) with Save, as the library's Forms pattern
// has it: only the details changed in it, so what another admin changed
// meanwhile stays. No cover: on this card it would only decorate.

const styles = stylex.create({
  fields: { display: "grid", gap: space["4"] },
});

/** What a field holds, as core keeps it: nothing for an empty one. */
const keptAs = (text: string): string | null => {
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
};

/** The longest each detail may be, as core takes them (`billingSettingsSchema`). */
const longest = { email: 254, company: 120, address: 500, vatNumber: 14 };

/** What the person typed, by detail. */
type TypedDetails = Partial<Record<keyof typeof longest, string>>;

/** Saves the billing details `change` names; whether core took it. */
export type SaveBilling = (
  change: BillingChange,
  report?: (reason: string) => void
) => Promise<boolean>;

/** The billing details as a form in a Dialog, saved with Save. */
const EditBilling = ({
  billing,
  save: saveChange,
}: {
  billing: BillingSettings;
  save: SaveBilling;
}) => {
  const { t } = useLingui();
  const [failure, setFailure] = useState<string>();
  const dialog = useHeldDialog();
  // Only what the person typed in this opening, over the details as they
  // are now: what another admin changed meanwhile stays.
  const [typed, setTyped] = useState<TypedDetails>({});
  const fieldOf = (detail: keyof TypedDetails) => ({
    maxLength: longest[detail],
    onValueChange: (value: string): void => {
      setTyped((all) => ({ ...all, [detail]: value }));
    },
    value: typed[detail] ?? billing[detail] ?? "",
  });
  /** A detail as typed, none where it is as it was. */
  const changed = (
    detail: keyof TypedDetails
  ): Partial<Record<keyof TypedDetails, string | null>> => {
    const value = typed[detail];
    return value === undefined || keptAs(value) === billing[detail]
      ? {}
      : { [detail]: keptAs(value) };
  };
  const save = async (): Promise<void> => {
    setFailure(undefined);
    const change = {
      ...changed("email"),
      ...changed("company"),
      ...changed("address"),
      ...changed("vatNumber"),
    };
    // A detail put back as it was is none of their changes, in a later save
    // over what another admin made of it either.
    setTyped(
      Object.fromEntries(
        Object.entries(typed).filter(([detail]) => detail in change)
      )
    );
    const done = await saveChange(change, setFailure);
    if (!done) {
      // Core's reason shows in the dialog, which stays open with what was typed.
      throw new Error("The billing details were not saved.");
    }
  };
  return (
    <Dialog
      onOpenChange={(open, details) => {
        if (open) {
          setTyped({});
          setFailure(undefined);
        }
        dialog.handleOpenChange(open, details);
      }}
      open={dialog.open}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Icon icon={PencilIcon} />
          {t`Edit billing information`}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Billing information`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.fields)}>
            {failure === undefined ? null : (
              <Alert variant="destructive">{failure}</Alert>
            )}
            <Field name="company">
              <FieldLabel>{t`Company`}</FieldLabel>
              <Input {...fieldOf("company")} />
            </Field>
            <Field name="address">
              <FieldLabel>{t`Address`}</FieldLabel>
              <Textarea autoResize {...fieldOf("address")} rows={3} />
            </Field>
            <Field name="vatNumber">
              <FieldLabel>{t`VAT number`}</FieldLabel>
              <Input {...fieldOf("vatNumber")} />
            </Field>
            <Field name="email">
              <FieldLabel>{t`Billing email`}</FieldLabel>
              <Input {...fieldOf("email")} type="email" />
            </Field>
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            errorText={t`Not saved`}
            loadingText={t`Saving`}
            onClick={async () => {
              await dialog.hold(save);
            }}
          >
            {t`Save`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The billing details' card: who is billed, where, and how to reach them; for an admin, Edit. */
export const BillingCard = ({
  billing,
  save,
}: {
  billing: BillingSettings;
  save: SaveBilling;
}) => {
  const { t } = useLingui();
  // The address on one line: its lines joined as an envelope's are read aloud.
  const address = billing.address?.split("\n").join(", ") ?? null;
  const facts: IdentityCardFact[] = [];
  if (address !== null) {
    facts.push({ id: "address", icon: HouseIcon, label: address });
  }
  if (billing.vatNumber !== null) {
    facts.push({ id: "vat", icon: TagIcon, label: billing.vatNumber });
  }
  if (billing.email !== null) {
    facts.push({ id: "email", icon: MailIcon, label: billing.email });
  }
  return (
    <IdentityCard
      action={<EditBilling billing={billing} save={save} />}
      aria-label={t`Billing information`}
      empty={t`No billing details yet`}
      facts={facts}
      name={billing.company ?? undefined}
    />
  );
};
