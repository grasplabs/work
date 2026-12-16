/**
 * Where an organization's Grasp runs, as staff choose it on the create
 * page (apps/deployer/src/hosting/organization.ts): Grasp Cloud, its data kept in the
 * EU unless unticked, or its own premises. Fixed once it is provisioned.
 */
import type { OrganizationHosting } from "@grasp-os/shared/deployer/hosting";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";

/** The choice itself, controlled by `value`. */
export const HostingChoice = ({
  value,
  onChange,
}: {
  value: OrganizationHosting;
  onChange: (value: OrganizationHosting) => void;
}) => {
  const keepInEu = value.jurisdiction === "eu";
  return (
    <Field>
      <FieldLabel>Hosting</FieldLabel>
      <FieldDescription>
        Where Grasp runs for it. This can&apos;t change once it&apos;s created.
      </FieldDescription>
      <RadioGroup
        name="hosting"
        onValueChange={(next) => {
          onChange({
            ...value,
            hosting: next === "on_prem" ? "on_prem" : "grasp_cloud",
          });
        }}
        value={value.hosting}
      >
        <Field orientation="horizontal">
          <RadioGroupItem value="grasp_cloud" />
          <FieldLabel>Grasp Cloud</FieldLabel>
        </Field>
        <Field orientation="horizontal">
          <RadioGroupItem value="on_prem" />
          <FieldLabel>On-premises</FieldLabel>
        </Field>
      </RadioGroup>
      {value.hosting === "grasp_cloud" ? (
        <Field orientation="horizontal">
          <Checkbox
            checked={keepInEu}
            name="keepInEu"
            onCheckedChange={(checked) => {
              onChange({
                ...value,
                jurisdiction: checked === true ? "eu" : "none",
              });
            }}
          />
          <FieldContent>
            <FieldLabel>Keep data in the EU</FieldLabel>
            <FieldDescription>
              {keepInEu
                ? "Its databases, files and Durable Objects are created in the EU."
                : "Its data can be stored anywhere in Cloudflare’s network, outside the EU too."}
            </FieldDescription>
          </FieldContent>
        </Field>
      ) : (
        <FieldDescription>
          Grasp runs on the organization&apos;s own servers. Nothing is deployed
          from here: its Setup page says what comes next.
        </FieldDescription>
      )}
    </Field>
  );
};
