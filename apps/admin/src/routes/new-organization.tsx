import { maxClientIdLength } from "@grasp-os/shared/deployer/client-id";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { fetchCreateOptions } from "../admin/create-functions.ts";
import { PageLoading } from "../admin/failure.tsx";
import { HostingChoice } from "../admin/hosting-choice.tsx";
import {
  providerWords,
  useNewOrganizationForm,
} from "../admin/new-organization-form.ts";
import type { NewOrganizationForm } from "../admin/new-organization-form.ts";
import { OnboardingChoice, presetWords } from "../admin/onboarding-choice.tsx";
import { AdminPage } from "../admin/page.tsx";
import { GoogleLogo, MicrosoftLogo } from "../admin/sign-in-logos.ts";

const styles = stylex.create({
  // The fields in a measure a field can be read at, the summary beside
  // them on a wide screen and under them on a narrow one.
  page: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@media (min-width: 1100px)": "minmax(0, 32rem) minmax(0, 22rem)",
    },
    alignItems: "start",
    gap: space["12"],
  },
  fields: { display: "flex", flexDirection: "column", gap: space["6"] },
  stack: { display: "flex", flexDirection: "column", gap: space["2"] },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["2"],
  },
  wide: { width: "100%" },
  summary: {
    position: { default: "static", "@media (min-width: 1100px)": "sticky" },
    top: space["6"],
  },
  steps: {
    margin: 0,
    paddingInlineStart: 0,
    listStyleType: "decimal",
    listStylePosition: "inside",
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
});

type Form = NewOrganizationForm;

/**
 * How its people sign in, under its email domain: the provider found, as
 * its own mark, with a way to choose the other; or, when nothing was
 * found, the provider's id to give by hand.
 */
const SignIn = ({ form }: { form: Form }) => {
  const { signIn } = form;
  if (signIn.kind === "none" || signIn.kind === "finding") {
    return null;
  }
  if (signIn.kind === "found") {
    return (
      <div {...stylex.props(styles.row)}>
        <Badge
          icon={signIn.provider === "google" ? GoogleLogo : MicrosoftLogo}
          variant="outline"
        >
          {providerWords[signIn.provider]}
        </Badge>
        <Button
          onClick={() => {
            form.chooseSignIn(
              signIn.provider === "google" ? "microsoft" : "google"
            );
          }}
          size="sm"
          type="button"
          variant="link"
        >
          Change
        </Button>
      </div>
    );
  }
  const other = signIn.provider === "google" ? "microsoft" : "google";
  return (
    <div {...stylex.props(styles.stack)}>
      <FieldDescription>
        {`We couldn’t tell how ${form.firstDomain} signs in.`}
      </FieldDescription>
      <Input
        aria-label={
          signIn.provider === "google"
            ? "Google Workspace primary domain"
            : "Microsoft Entra tenant id"
        }
        onChange={(event) => {
          form.chooseSignIn(signIn.provider, event.currentTarget.value);
        }}
        placeholder={
          signIn.provider === "google"
            ? form.firstDomain
            : "00000000-0000-0000-0000-000000000000"
        }
        value={signIn.value}
      />
      <div {...stylex.props(styles.row)}>
        {signIn.failed ? (
          <Button
            onClick={() => {
              form.retrySignIn();
            }}
            size="sm"
            type="button"
            variant="link"
          >
            Look it up again
          </Button>
        ) : null}
        <Button
          onClick={() => {
            form.chooseSignIn(other);
          }}
          size="sm"
          type="button"
          variant="link"
        >
          {`Use ${providerWords[other]} instead`}
        </Button>
      </div>
    </div>
  );
};

/**
 * What Grasp sets up, beside the fields: only what the fields don't show
 * (its full address, where it runs, its onboarding), what happens once it
 * is created, and the button that creates it.
 */
const Summary = ({ form, domain }: { form: Form; domain: string }) => {
  const cloud = form.hosting.hosting === "grasp_cloud";
  const admin =
    form.adminEmail === "" || form.adminEmail.startsWith("@")
      ? "Its first admin"
      : form.adminEmail;
  let runsOn = "Its own servers";
  if (cloud) {
    runsOn =
      form.hosting.jurisdiction === "eu" ? "Grasp Cloud, EU" : "Grasp Cloud";
  }
  const onboards = cloud && form.onboarding !== "none";
  return (
    <Card>
      <CardHeader>
        <CardTitle level={2}>What Grasp sets up</CardTitle>
      </CardHeader>
      <CardContent>
        <div {...stylex.props(styles.fields)}>
          <KeyValueList
            divided
            items={[
              {
                id: "address",
                label: "Opens at",
                value:
                  form.clientId === "" ? "—" : `${form.clientId}.${domain}`,
              },
              { id: "hosting", label: "Runs on", value: runsOn },
              {
                id: "onboarding",
                label: "Onboarding",
                value: cloud ? presetWords[form.onboarding].name : "None",
              },
            ]}
            orientation="horizontal"
          />
          <ol {...stylex.props(styles.steps)}>
            <li>
              <Text as="span" color="secondary" size="sm">
                Deployed in a few minutes
              </Text>
            </li>
            <li>
              <Text as="span" color="secondary" size="sm">
                {`${admin} gets an invite`}
              </Text>
            </li>
            <li>
              <Text as="span" color="secondary" size="sm">
                {onboards
                  ? "They start the onboarding"
                  : "Everyone signs in straight away"}
              </Text>
            </li>
          </ol>
        </div>
      </CardContent>
      <CardFooter>
        <div {...stylex.props(styles.stack, styles.wide)}>
          {form.failure === null ? null : (
            <Alert appearance="subtle" variant="destructive">
              <AlertDescription>{form.failure}</AlertDescription>
            </Alert>
          )}
          <Button
            disabled={form.busy || form.addressProblem !== null}
            style={styles.wide}
            type="submit"
          >
            Create organization
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
};

/**
 * Adding an organization: the four things only staff know (its name, its
 * web address made from the name, its company's email domain, which tells
 * how its people sign in, and its first admin), the rest under More
 * options with a default, and beside them what Grasp sets up.
 */
const NewOrganization = () => {
  const { clientDomain } = Route.useLoaderData();
  const domain = clientDomain ?? "…";
  const form = useNewOrganizationForm();
  return (
    <AdminPage title="New organization">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          form.create();
        }}
        {...stylex.props(styles.page)}
      >
        <div {...stylex.props(styles.fields)}>
          <FieldGroup>
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                autoComplete="organization"
                maxLength={100}
                onChange={(event) => {
                  form.setName(event.currentTarget.value);
                }}
                required
                value={form.name}
              />
            </Field>
            <Field data-invalid={form.addressProblem !== null}>
              <FieldLabel>Web address</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  autoCapitalize="none"
                  maxLength={maxClientIdLength}
                  onChange={(event) => {
                    form.setAddress(event.currentTarget.value);
                  }}
                  required
                  spellCheck={false}
                  value={form.clientId}
                />
                <InputGroupAddon align="inline-end">{`.${domain}`}</InputGroupAddon>
              </InputGroup>
              {form.addressProblem === null ? (
                <FieldDescription>Can&apos;t change later.</FieldDescription>
              ) : (
                <FieldError>{form.addressProblem}</FieldError>
              )}
            </Field>
            <Field>
              <FieldLabel>Company email domain</FieldLabel>
              <Input
                autoCapitalize="none"
                onChange={(event) => {
                  form.setDomain(0, event.currentTarget.value);
                }}
                placeholder="acme.com"
                required
                spellCheck={false}
                value={form.domains[0] ?? ""}
              />
              <SignIn form={form} />
            </Field>
            <Field>
              <FieldLabel>First admin&apos;s email</FieldLabel>
              <Input
                autoCapitalize="none"
                onChange={(event) => {
                  form.setAdmin(event.currentTarget.value);
                }}
                required
                spellCheck={false}
                type="email"
                value={form.adminEmail}
              />
            </Field>
          </FieldGroup>
          <Collapsible>
            <CollapsibleTrigger>More options</CollapsibleTrigger>
            <CollapsibleContent>
              <div {...stylex.props(styles.fields)}>
                <Field>
                  <FieldLabel>Other email domains</FieldLabel>
                  {form.domains.slice(1).map((each, at) => (
                    <Input
                      aria-label="Another email domain"
                      autoCapitalize="none"
                      // Added and never reordered: their place is their identity.
                      key={at + 1}
                      onChange={(event) => {
                        form.setDomain(at + 1, event.currentTarget.value);
                      }}
                      placeholder="acme.de"
                      spellCheck={false}
                      value={each}
                    />
                  ))}
                  <div>
                    <Button
                      onClick={() => {
                        form.addDomain();
                      }}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      Add domain
                    </Button>
                  </div>
                </Field>
                <HostingChoice
                  onChange={(hosting) => {
                    form.setHosting(hosting);
                  }}
                  value={form.hosting}
                />
                {/* Grasp sets up only what it hosts: an organization on its own premises gets no flow from here. */}
                {form.hosting.hosting === "grasp_cloud" ? (
                  <OnboardingChoice
                    onChange={(preset) => {
                      form.setOnboarding(preset);
                    }}
                    value={form.onboarding}
                  />
                ) : null}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
        <aside {...stylex.props(styles.summary)}>
          <Summary domain={domain} form={form} />
        </aside>
      </form>
    </AdminPage>
  );
};

/**
 * A new organization, beside the admin's sections rather than under
 * organizations/, where `new` could be a client's id.
 */
export const Route = createFileRoute("/new-organization")({
  loader: async () => await fetchCreateOptions(),
  head: () => ({ meta: [{ title: "New organization" }] }),
  component: NewOrganization,
  pendingComponent: PageLoading,
});
