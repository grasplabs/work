/**
 * Concept: three directions for the New organization page, drawn over
 * one form state (src/admin/new-organization-form.ts), each creating an
 * organization for real. `?v=a` topics in cards, `?v=b` a summary of
 * what Grasp will set up beside the few fields that matter, `?v=c` in
 * steps ending on a check. Not linked from the sidebar.
 */
import type { FlowPreset } from "@grasp-os/shared/onboarding-flow";
import { flowPresetNames } from "@grasp-os/shared/onboarding-flow";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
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
  FieldContent,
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
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Stepper } from "@grasp-os/ui/components/stepper";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import { PageLoading } from "../admin/failure.tsx";
import {
  onboardingWords,
  providerWords,
  useNewOrganizationForm,
} from "../admin/new-organization-form.ts";
import type { NewOrganizationForm } from "../admin/new-organization-form.ts";
import { AdminPage } from "../admin/page.tsx";
import { maxClientIdLength } from "../provision/client-id.ts";
import { fetchCreateOptions } from "../provision/functions.ts";

const styles = stylex.create({
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    width: "100%",
    maxWidth: "40rem",
  },
  topic: { display: "flex", flexDirection: "column", gap: space["3"] },
  stack: { display: "flex", flexDirection: "column", gap: space["2"] },
  stackWide: { display: "flex", flexDirection: "column", gap: space["6"] },
  control: { width: "100%" },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["2"],
  },
  end: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
  split: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@media (min-width: 1100px)": "minmax(0, 32rem) minmax(0, 22rem)",
    },
    alignItems: "start",
    gap: space["12"],
  },
  aside: {
    position: { default: "static", "@media (min-width: 1100px)": "sticky" },
    top: space["6"],
  },
  steps: {
    margin: 0,
    listStyleType: "decimal",
    paddingInlineStart: space["5"],
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  narrow: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    width: "100%",
    maxWidth: "36rem",
  },
});

type Form = NewOrganizationForm;

// ---------------------------------------------------------------------------
// Parts every direction shares.

const WebAddress = ({
  form,
  domain,
  plain = false,
}: {
  form: Form;
  domain: string;
  plain?: boolean;
}) => (
  <InputGroup style={styles.control}>
    <InputGroupInput
      aria-label={plain ? "Web address" : undefined}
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
);

/** How its people sign in, in a line: found, being found, or the choice when it wasn't. */
const SignInValue = ({ form }: { form: Form }) => {
  const { signIn } = form;
  if (signIn.kind === "none") {
    return (
      <Text color="muted" size="sm">
        Found from its email domain.
      </Text>
    );
  }
  if (signIn.kind === "finding") {
    return (
      <Text color="muted" size="sm">
        {`Looking up ${form.firstDomain}…`}
      </Text>
    );
  }
  if (signIn.kind === "found") {
    return (
      <div {...stylex.props(styles.row)}>
        <Badge variant="success">{providerWords[signIn.provider]}</Badge>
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
            onClick={form.retrySignIn}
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

const signInLabel = (form: Form) =>
  form.signIn.kind === "choose"
    ? form.signIn.provider === "google"
      ? "Google Workspace primary domain"
      : "Microsoft Entra tenant id"
    : "Sign-in";

const OnboardingRadios = ({ form }: { form: Form }) => (
  <RadioGroup
    aria-label="Onboarding"
    name="onboarding"
    onValueChange={(next) => {
      const preset = flowPresetNames.find((each) => each === next);
      if (preset !== undefined) {
        form.setOnboarding(preset);
      }
    }}
    value={form.onboarding}
  >
    {flowPresetNames.map((preset: FlowPreset) => (
      <Field key={preset} orientation="horizontal">
        <RadioGroupItem value={preset} />
        <FieldContent>
          <FieldLabel>{onboardingWords[preset].name}</FieldLabel>
          <FieldDescription>{onboardingWords[preset].about}</FieldDescription>
        </FieldContent>
      </Field>
    ))}
  </RadioGroup>
);

const Failure = ({ form }: { form: Form }) =>
  form.failure === null ? null : (
    <Alert appearance="subtle" variant="destructive">
      <AlertDescription>{form.failure}</AlertDescription>
    </Alert>
  );

const Actions = ({ form }: { form: Form }) => (
  <div {...stylex.props(styles.end)}>
    <Button asChild variant="outline">
      <Link to="/">Cancel</Link>
    </Button>
    <Button
      disabled={form.busy || form.addressProblem !== null}
      type="submit"
    >
      Create organization
    </Button>
  </div>
);

const onSubmit =
  (form: Form) => (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    form.create();
  };

const cloud = (form: Form) => form.hosting.hosting === "grasp_cloud";

// ---------------------------------------------------------------------------
// A: each topic a card of rows, its name above it (Damsko's settings page).

const DirectionCards = ({ form, domain }: { form: Form; domain: string }) => (
  <form onSubmit={onSubmit(form)} {...stylex.props(styles.column)}>
    <section {...stylex.props(styles.topic)}>
      <SectionHeader
        description="Who it is and where its people open Grasp."
        title="Company"
        variant="group"
      />
      <Card size="sm">
        <CardContent flush>
          <FieldGroup>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel>Name</FieldLabel>
              </FieldContent>
              <Input
                autoComplete="organization"
                maxLength={100}
                onChange={(event) => {
                  form.setName(event.currentTarget.value);
                }}
                required
                style={styles.control}
                value={form.name}
              />
            </Field>
            <Field
              data-invalid={form.addressProblem !== null}
              orientation="responsive"
            >
              <FieldContent>
                <FieldLabel>Web address</FieldLabel>
                {form.addressProblem === null ? (
                  <FieldDescription>Fixed once created.</FieldDescription>
                ) : (
                  <FieldError>{form.addressProblem}</FieldError>
                )}
              </FieldContent>
              <WebAddress domain={domain} form={form} />
            </Field>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel>Email domain</FieldLabel>
                <FieldDescription>Its people sign in with it.</FieldDescription>
              </FieldContent>
              <div {...stylex.props(styles.stack, styles.control)}>
                {form.domains.map((each, at) => (
                  <Input
                    aria-label={at === 0 ? undefined : "Another email domain"}
                    autoCapitalize="none"
                    // Added and never reordered: the place is the identity.
                    key={at}
                    onChange={(event) => {
                      form.setDomain(at, event.currentTarget.value);
                    }}
                    placeholder={at === 0 ? "acme.com" : "acme.de"}
                    required={at === 0}
                    spellCheck={false}
                    value={each}
                  />
                ))}
                <div>
                  <Button
                    onClick={form.addDomain}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Add another domain
                  </Button>
                </div>
              </div>
            </Field>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel>{signInLabel(form)}</FieldLabel>
                <FieldDescription>
                  {form.signIn.kind === "choose"
                    ? `We couldn’t tell how ${form.firstDomain} signs in.`
                    : "How its people sign in."}
                </FieldDescription>
              </FieldContent>
              <div {...stylex.props(styles.control)}>
                <SignInValue form={form} />
              </div>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
    </section>

    <section {...stylex.props(styles.topic)}>
      <SectionHeader
        description="They get an invite and become its admin when they first sign in."
        title="First admin"
        variant="group"
      />
      <Card size="sm">
        <CardContent flush>
          <FieldGroup>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel>Email</FieldLabel>
              </FieldContent>
              <Input
                autoCapitalize="none"
                onChange={(event) => {
                  form.setAdmin(event.currentTarget.value);
                }}
                required
                spellCheck={false}
                style={styles.control}
                type="email"
                value={form.adminEmail}
              />
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>
    </section>

    <section {...stylex.props(styles.topic)}>
      <SectionHeader
        description="Neither can change once it is created."
        title="Where it runs"
        variant="group"
      />
      <Card size="sm">
        <CardContent flush>
          <FieldGroup>
            <Field orientation="responsive">
              <FieldContent>
                <FieldLabel>On Grasp Cloud</FieldLabel>
                <FieldDescription>
                  {cloud(form)
                    ? "Grasp hosts and updates it."
                    : "On its own servers. On-prem setup arrives with GRA-1291."}
                </FieldDescription>
              </FieldContent>
              <Switch
                checked={cloud(form)}
                onCheckedChange={(checked) => {
                  form.setHosting({
                    ...form.hosting,
                    hosting: checked ? "grasp_cloud" : "on_prem",
                  });
                }}
              />
            </Field>
            {cloud(form) ? (
              <Field orientation="responsive">
                <FieldContent>
                  <FieldLabel>Keep data in the EU</FieldLabel>
                  <FieldDescription>
                    Databases, files and Durable Objects.
                  </FieldDescription>
                </FieldContent>
                <Switch
                  checked={form.hosting.jurisdiction === "eu"}
                  onCheckedChange={(checked) => {
                    form.setHosting({
                      ...form.hosting,
                      jurisdiction: checked ? "eu" : "none",
                    });
                  }}
                />
              </Field>
            ) : null}
          </FieldGroup>
        </CardContent>
      </Card>
    </section>

    {cloud(form) ? (
      <section {...stylex.props(styles.topic)}>
        <SectionHeader
          description="In place before anyone signs in. Change it later on its Flow page."
          title="Onboarding"
          variant="group"
        />
        <Card size="sm">
          <CardContent>
            <OnboardingRadios form={form} />
          </CardContent>
        </Card>
      </section>
    ) : null}

    <Failure form={form} />
    <Actions form={form} />
  </form>
);

// ---------------------------------------------------------------------------
// B: the three things only staff know, and beside them what Grasp will set up.

const Summary = ({ form, domain }: { form: Form; domain: string }) => {
  const signIn =
    form.signIn.kind === "found"
      ? providerWords[form.signIn.provider]
      : form.signIn.kind === "choose"
        ? `${providerWords[form.signIn.provider]}, chosen by hand`
        : "—";
  return (
    <Card>
      <CardHeader>
        <CardTitle level={2}>What Grasp sets up</CardTitle>
        <CardDescription>
          {form.name.trim() === ""
            ? "Fills in as you type."
            : `${form.name.trim()}, as soon as you create it.`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div {...stylex.props(styles.stackWide)}>
          <KeyValueList
            divided
            items={[
              {
                id: "address",
                label: "Opens at",
                value:
                  form.clientId === "" ? "—" : `${form.clientId}.${domain}`,
                mono: form.clientId !== "",
              },
              {
                id: "sign-in",
                label: "Sign-in",
                value: signIn,
                loading: form.signIn.kind === "finding",
              },
              {
                id: "admin",
                label: "First admin",
                value:
                  form.adminEmail === "" || form.adminEmail.startsWith("@")
                    ? "—"
                    : form.adminEmail,
              },
              {
                id: "hosting",
                label: "Runs on",
                value: cloud(form)
                  ? form.hosting.jurisdiction === "eu"
                    ? "Grasp Cloud, data in the EU"
                    : "Grasp Cloud"
                  : "Its own servers",
              },
              {
                id: "onboarding",
                label: "Onboarding",
                value: cloud(form)
                  ? onboardingWords[form.onboarding].name
                  : "None",
              },
            ]}
            orientation="horizontal"
          />
          <div {...stylex.props(styles.stack)}>
            <Text size="sm" weight="medium">
              Then
            </Text>
            <ol {...stylex.props(styles.steps)}>
              <li>
                <Text color="secondary" size="sm">
                  Grasp creates its databases and deploys it, in a few
                  minutes.
                </Text>
              </li>
              <li>
                <Text color="secondary" size="sm">
                  Its first admin is invited and signs in.
                </Text>
              </li>
              <li>
                <Text color="secondary" size="sm">
                  {cloud(form) && form.onboarding !== "none"
                    ? "They go through the onboarding; its people get their interview links from it."
                    : "Its people sign in straight to the platform."}
                </Text>
              </li>
            </ol>
          </div>
        </div>
      </CardContent>
      <CardFooter>
        <div {...stylex.props(styles.stack, styles.control)}>
          <Failure form={form} />
          <Button
            disabled={form.busy || form.addressProblem !== null}
            style={styles.control}
            type="submit"
          >
            Create organization
          </Button>
        </div>
      </CardFooter>
    </Card>
  );
};

const DirectionSummary = ({
  form,
  domain,
}: {
  form: Form;
  domain: string;
}) => (
  <form onSubmit={onSubmit(form)} {...stylex.props(styles.split)}>
    <div {...stylex.props(styles.stackWide)}>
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
          <WebAddress domain={domain} form={form} />
          {form.addressProblem === null ? (
            <FieldDescription>
              Made from the name. Fixed once created.
            </FieldDescription>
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
          {form.signIn.kind === "choose" ? (
            <FieldDescription>
              {`We couldn’t tell how ${form.firstDomain} signs in. Give its ${
                form.signIn.provider === "google"
                  ? "Google Workspace primary domain"
                  : "Microsoft Entra tenant id"
              }:`}
            </FieldDescription>
          ) : (
            <FieldDescription>Tells us how its people sign in.</FieldDescription>
          )}
          {form.signIn.kind === "found" || form.signIn.kind === "choose" ? (
            <SignInValue form={form} />
          ) : null}
        </Field>
        <Field>
          <FieldLabel>First admin’s email</FieldLabel>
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
          <FieldDescription>
            They become its admin when they first sign in.
          </FieldDescription>
        </Field>
      </FieldGroup>
      <Collapsible>
        <CollapsibleTrigger>More options</CollapsibleTrigger>
        <CollapsibleContent>
          <FieldGroup>
            {form.domains.length > 1 ? (
              <Field>
                <FieldLabel>Other email domains</FieldLabel>
                {form.domains.slice(1).map((each, at) => (
                  <Input
                    aria-label="Another email domain"
                    // Added and never reordered: the place is the identity.
                    key={at + 1}
                    onChange={(event) => {
                      form.setDomain(at + 1, event.currentTarget.value);
                    }}
                    placeholder="acme.de"
                    spellCheck={false}
                    value={each}
                  />
                ))}
              </Field>
            ) : null}
            <div>
              <Button
                onClick={form.addDomain}
                size="sm"
                type="button"
                variant="outline"
              >
                Add another email domain
              </Button>
            </div>
            <Field orientation="horizontal">
              <Switch
                checked={cloud(form) && form.hosting.jurisdiction === "eu"}
                disabled={!cloud(form)}
                onCheckedChange={(checked) => {
                  form.setHosting({
                    ...form.hosting,
                    jurisdiction: checked ? "eu" : "none",
                  });
                }}
              />
              <FieldContent>
                <FieldLabel>Keep data in the EU</FieldLabel>
                <FieldDescription>
                  Can’t change once it is created.
                </FieldDescription>
              </FieldContent>
            </Field>
            <Field orientation="horizontal">
              <Switch
                checked={!cloud(form)}
                onCheckedChange={(checked) => {
                  form.setHosting({
                    ...form.hosting,
                    hosting: checked ? "on_prem" : "grasp_cloud",
                  });
                }}
              />
              <FieldContent>
                <FieldLabel>On its own servers</FieldLabel>
                <FieldDescription>
                  On-prem setup arrives with GRA-1291.
                </FieldDescription>
              </FieldContent>
            </Field>
            {cloud(form) ? (
              <Field>
                <FieldLabel>Onboarding</FieldLabel>
                <OnboardingRadios form={form} />
              </Field>
            ) : null}
          </FieldGroup>
        </CollapsibleContent>
      </Collapsible>
      <div>
        <Button asChild variant="outline">
          <Link to="/">Cancel</Link>
        </Button>
      </div>
    </div>
    <aside {...stylex.props(styles.aside)}>
      <Summary domain={domain} form={form} />
    </aside>
  </form>
);

// ---------------------------------------------------------------------------
// C: in steps, ending on a check of everything that can't change later.

const stepNames = [
  { label: "Company", description: "Name and address" },
  { label: "Sign-in", description: "Domain and admin" },
  { label: "Onboarding", description: "Where and how" },
  { label: "Check", description: "Then create" },
];

const DirectionSteps = ({ form, domain }: { form: Form; domain: string }) => {
  const [at, setAt] = useState(0);
  const last = at === stepNames.length - 1;
  return (
    <div {...stylex.props(styles.narrow)}>
      <Stepper
        aria-label="New organization"
        onValueChange={(next) => {
          if (next <= at) {
            setAt(next);
          }
        }}
        steps={stepNames}
        value={at}
      />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (last) {
            form.create();
          } else {
            setAt(at + 1);
          }
        }}
        {...stylex.props(styles.stackWide)}
      >
        {at === 0 ? (
          <FieldGroup>
            <Field>
              <FieldLabel>Name</FieldLabel>
              <Input
                autoComplete="organization"
                autoFocus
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
              <WebAddress domain={domain} form={form} />
              {form.addressProblem === null ? (
                <FieldDescription>
                  Where its people open Grasp. Fixed once created.
                </FieldDescription>
              ) : (
                <FieldError>{form.addressProblem}</FieldError>
              )}
            </Field>
          </FieldGroup>
        ) : null}
        {at === 1 ? (
          <FieldGroup>
            <Field>
              <FieldLabel>Company email domain</FieldLabel>
              <Input
                autoCapitalize="none"
                autoFocus
                onChange={(event) => {
                  form.setDomain(0, event.currentTarget.value);
                }}
                placeholder="acme.com"
                required
                spellCheck={false}
                value={form.domains[0] ?? ""}
              />
              <SignInValue form={form} />
            </Field>
            <Field>
              <FieldLabel>First admin’s email</FieldLabel>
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
              <FieldDescription>
                They become its admin when they first sign in.
              </FieldDescription>
            </Field>
          </FieldGroup>
        ) : null}
        {at === 2 ? (
          <FieldGroup>
            <Field orientation="horizontal">
              <Switch
                checked={form.hosting.jurisdiction === "eu"}
                onCheckedChange={(checked) => {
                  form.setHosting({
                    ...form.hosting,
                    jurisdiction: checked ? "eu" : "none",
                  });
                }}
              />
              <FieldContent>
                <FieldLabel>Keep data in the EU</FieldLabel>
                <FieldDescription>On Grasp Cloud.</FieldDescription>
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel>Onboarding</FieldLabel>
              <OnboardingRadios form={form} />
            </Field>
          </FieldGroup>
        ) : null}
        {last ? (
          <div {...stylex.props(styles.stack)}>
            <KeyValueList
              divided
              items={[
                { id: "name", label: "Name", value: form.name || "—" },
                {
                  id: "address",
                  label: "Web address",
                  value: (
                    <div {...stylex.props(styles.row)}>
                      <span>{`${form.clientId}.${domain}`}</span>
                      <Badge size="sm" variant="outline">
                        Fixed
                      </Badge>
                    </div>
                  ),
                },
                {
                  id: "sign-in",
                  label: "Sign-in",
                  value:
                    form.signIn.kind === "found" ||
                    form.signIn.kind === "choose"
                      ? `${providerWords[form.signIn.provider]} · ${form.firstDomain}`
                      : "—",
                },
                { id: "admin", label: "First admin", value: form.adminEmail },
                {
                  id: "data",
                  label: "Data",
                  value: (
                    <div {...stylex.props(styles.row)}>
                      <span>
                        {form.hosting.jurisdiction === "eu"
                          ? "Kept in the EU"
                          : "Anywhere in Cloudflare’s network"}
                      </span>
                      <Badge size="sm" variant="outline">
                        Fixed
                      </Badge>
                    </div>
                  ),
                },
                {
                  id: "onboarding",
                  label: "Onboarding",
                  value: onboardingWords[form.onboarding].name,
                },
              ]}
              orientation="horizontal"
            />
            <Failure form={form} />
          </div>
        ) : null}
        <div {...stylex.props(styles.end)}>
          {at === 0 ? (
            <Button asChild variant="outline">
              <Link to="/">Cancel</Link>
            </Button>
          ) : (
            <Button
              onClick={() => {
                setAt(at - 1);
              }}
              type="button"
              variant="outline"
            >
              Back
            </Button>
          )}
          <Button
            disabled={
              (at === 0 && form.addressProblem !== null) ||
              (last && form.busy)
            }
            type="submit"
          >
            {last ? "Create organization" : "Next"}
          </Button>
        </div>
      </form>
    </div>
  );
};

// ---------------------------------------------------------------------------

const directions = {
  a: { title: "New organization", Body: DirectionCards },
  b: { title: "New organization", Body: DirectionSummary },
  c: { title: "New organization", Body: DirectionSteps },
} as const;

const Concept = () => {
  const { clientDomain } = Route.useLoaderData();
  const { v } = Route.useSearch();
  const form = useNewOrganizationForm();
  const { title, Body } = directions[v];
  return (
    <AdminPage
      description={
        v === "c" ? undefined : "Grasp sets it up as soon as you create it."
      }
      title={title}
    >
      <Body domain={clientDomain ?? "…"} form={form} />
    </AdminPage>
  );
};

export const Route = createFileRoute("/new-organization-concept")({
  validateSearch: z.object({
    v: z.enum(["a", "b", "c"]).catch("a"),
  }),
  loader: async () => await fetchCreateOptions(),
  head: () => ({ meta: [{ title: "New organization (concept)" }] }),
  component: Concept,
  pendingComponent: PageLoading,
});
