/**
 * Linking an organization to its record in another system Grasp keeps: a
 * person at Grasp gives the record's id, or unlinks it, and it is never
 * matched by name. The admin is read again after, so the page shows what
 * that system says of the record just linked.
 */
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { thenRefresh, useAction } from "../use-action.ts";
import type { Refusable } from "../use-action.ts";

const styles = stylex.create({
  // The form in a measure a field can be read at.
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    maxWidth: size.formWidth,
  },
  buttons: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
});

/** The form: the linked record's `id`, to save, change or take away. */
export const RecordLink = <Code extends string>({
  id,
  label,
  description,
  field,
  refusals,
  onSave,
}: {
  id: string | null;
  label: string;
  /** Where the id is found. */
  description: string;
  /** What the field takes. */
  field: Pick<
    ComponentProps<typeof Input>,
    "maxLength" | "pattern" | "placeholder"
  > & { name: string };
  /** What staff read when linking is refused, by its code. */
  refusals: Readonly<Record<Code, string>>;
  /** Links the record, or unlinks it with null. */
  onSave: (next: string | null) => Promise<Refusable<Code>>;
}) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(refusals);
  const save = (next: string | null) => {
    void run(
      async () =>
        await thenRefresh(
          async () => await onSave(next),
          async () => {
            await router.invalidate({ sync: true });
          }
        )
    );
  };
  return (
    <form
      {...stylex.props(styles.form)}
      onSubmit={(event) => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get(field.name);
        save(typeof value === "string" ? value.trim() : "");
      }}
    >
      <Field>
        <FieldLabel>{label}</FieldLabel>
        <Input
          defaultValue={id ?? ""}
          // Keyed by the link: the field starts again from it after a save.
          key={id ?? ""}
          required
          {...field}
        />
        <FieldDescription>
          {`${description} Verify it matches this organization before linking.`}
        </FieldDescription>
      </Field>
      <div {...stylex.props(styles.buttons)}>
        <Button disabled={busy} size="sm" type="submit" variant="outline">
          {id === null ? "Link" : "Save"}
        </Button>
        {id === null ? null : (
          <Button
            disabled={busy}
            onClick={() => {
              save(null);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Unlink
          </Button>
        )}
      </div>
      {failure === null ? null : (
        <Alert appearance="subtle" variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </form>
  );
};
