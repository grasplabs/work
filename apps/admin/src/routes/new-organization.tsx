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
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { Choice } from "../admin/choice.tsx";
import { fetchCreateOptions } from "../admin/create-functions.ts";
import { PageLoading } from "../admin/failure.tsx";
import { HostingChoice } from "../admin/hosting-choice.tsx";
import {
  providerWords,
  useNewOrganizationForm,
} from "../admin/new-organization-form.ts";
import type {
  NewOrganizationForm,
  SignInState,
} from "../admin/new-organization-form.ts";
import { OnboardingChoice, presetWords } from "../admin/onboarding-choice.tsx";
import { AdminPage } from "../admin/page.tsx";
import { GoogleLogo, MicrosoftLogo } from "../admin/sign-in-logos.ts";

const styles = stylex.create({
  // The fields in a measure a field can be read at, the review beside
  // them on a wide screen and under them on a narrow one.
  page: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@media (min-width: 1100px)": "minmax(0, 32rem) minmax(0, 22rem)",
    },
    alignItems: "start",
    gap: {
      default: space["8"],
      "@media (min-width: 1100px)": space["12"],
    },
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
  // On a wide screen the review stays in view beside the fields, and
  // scrolls on its own when the window is shorter than it.
  summary: {
    position: { default: "static", "@media (min-width: 1100px)": "sticky" },
    top: space["6"],
    maxHeight: {
      default: "none",
      "@media (min-width: 1100px)": "calc(100dvh - 3rem)",
    },
    overflowY: { default: "visible", "@media (min-width: 1100px)": "auto" },
  },
  list: {
    margin: 0,
    paddingInlineStart: space["5"],
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
  },
  steps: { listStyleType: "decimal" },
  needed: { listStyleType: "disc" },
  // Words an address or an email can't break inside of wrap anyway, on a
  // phone's width.
  value: { overflowWrap: "anywhere" },
});

type Form = NewOrganizationForm;
type Provider = "google" | "microsoft";

const otherProvider = (provider: Provider): Provider =>
  provider === "google" ? "microsoft" : "google";

/**
 * How its people sign in, under its email domain, while it is looked up
 * or once it is found: the provider, as its own mark, with a way to
 * choose the other. Chosen by hand, it is fields of its own (SignInByHand).
 */
const SignInFound = ({ form }: { form: Form }) => {
  const { signIn } = form;
  if (signIn.kind === "finding") {
    return (
      <output {...stylex.props(styles.row)}>
        <Spinner />
        <Text as="span" color="muted" size="sm">
          {`Looking up how ${form.firstDomain} signs in…`}
        </Text>
      </output>
    );
  }
  if (signIn.kind !== "found") {
    return null;
  }
  return (
    <div {...stylex.props(styles.row)}>
      <Badge
        icon={signIn.provider === "google" ? GoogleLogo : MicrosoftLogo}
        variant="outline"
      >
        {providerWords[signIn.provider]}
      </Badge>
      <Button
        aria-label="Change how its people sign in"
        onClick={() => {
          form.chooseSignIn(otherProvider(signIn.provider));
        }}
        size="sm"
        type="button"
        variant="link"
      >
        Change
      </Button>
    </div>
  );
};

/**
 * How its people sign in, chosen by hand: when nothing was found under its
 * domain, the lookup failed, or staff changed what was found. Which
 * provider, and the id that provider knows it by.
 */
const SignInByHand = ({ form }: { form: Form }) => {
  const { signIn } = form;
  if (signIn.kind !== "choose") {
    return null;
  }
  const google = signIn.provider === "google";
  let why = "Choose how its people sign in, and give its id there.";
  if (signIn.failed) {
    why =
      "We couldn’t look it up just now. Look it up again, or choose it and give its id.";
  } else if (form.firstDomain !== "") {
    why = `We couldn’t tell how ${form.firstDomain} signs in. Choose it and give its id.`;
  }
  return (
    <>
      <Field>
        <FieldLabel>Signs in with</FieldLabel>
        <Choice
          items={[
            { value: "google", label: providerWords.google },
            { value: "microsoft", label: providerWords.microsoft },
          ]}
          label="Signs in with"
          onValueChange={(next) => {
            form.chooseSignIn(next === "microsoft" ? "microsoft" : "google");
          }}
          value={signIn.provider}
        />
        <FieldDescription>{why}</FieldDescription>
        {signIn.failed ? (
          <div>
            <Button
              onClick={() => {
                form.retrySignIn();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Look it up again
            </Button>
          </div>
        ) : null}
      </Field>
      <Field>
        <FieldLabel>
          {google
            ? "Google Workspace primary domain"
            : "Microsoft Entra tenant id"}
        </FieldLabel>
        <Input
          autoCapitalize="none"
          onChange={(event) => {
            form.chooseSignIn(signIn.provider, event.currentTarget.value);
          }}
          placeholder={
            google ? form.firstDomain : "00000000-0000-0000-0000-000000000000"
          }
          spellCheck={false}
          value={signIn.value}
        />
        <FieldDescription>
          {google
            ? "The domain its Google Workspace was set up with."
            : "Shown on the Overview page of the Microsoft Entra admin center."}
        </FieldDescription>
      </Field>
    </>
  );
};

/** How its people sign in, as the review says it. */
const signInWords = (signIn: SignInState, firstDomain: string): string => {
  if (signIn.kind === "finding") {
    return "Looking it up…";
  }
  if (signIn.kind === "found") {
    return `${providerWords[signIn.provider]}, found from ${firstDomain}`;
  }
  if (signIn.kind === "choose") {
    return signIn.value.trim() === ""
      ? `${providerWords[signIn.provider]}, id still to give`
      : `${providerWords[signIn.provider]}, ${signIn.value.trim()}`;
  }
  return "—";
};

/**
 * Everything it is created with, to check before creating it: the fields'
 * values, its full address, where it runs and its onboarding; what can't
 * change later, with the way to change it now; what is still to do; what
 * happens once it is created; and the button that creates it.
 */
const Review = ({
  form,
  domain,
  onChangeHosting,
}: {
  form: Form;
  domain: string;
  onChangeHosting: () => void;
}) => {
  const cloud = form.hosting.hosting === "grasp_cloud";
  const named = !(form.adminEmail === "" || form.adminEmail.startsWith("@"));
  let runsOn = "Its own servers";
  if (cloud) {
    runsOn =
      form.hosting.jurisdiction === "eu" ? "Grasp Cloud, EU" : "Grasp Cloud";
  }
  const onboards = cloud && form.onboarding !== "none";
  const value = (words: string) => (
    <span {...stylex.props(styles.value)}>{words}</span>
  );
  const steps = cloud
    ? [
        "Deployed in a few minutes. Its Setup page shows each step.",
        `${named ? form.adminEmail : "Its first admin"} gets an invite.`,
        onboards
          ? "They start the onboarding."
          : "Everyone signs in straight away.",
      ]
    : [
        "Nothing is deployed from here.",
        "Its Setup page says what comes next.",
      ];
  return (
    <Card>
      <CardHeader>
        <CardTitle level={2}>Check before creating</CardTitle>
      </CardHeader>
      <CardContent>
        <div {...stylex.props(styles.fields)}>
          <KeyValueList
            divided
            items={[
              {
                id: "name",
                label: "Organization",
                value: value(form.name.trim() === "" ? "—" : form.name.trim()),
              },
              {
                id: "address",
                label: "Opens at",
                value: value(
                  form.clientId === "" ? "—" : `${form.clientId}.${domain}`
                ),
              },
              {
                id: "domains",
                label: "Email domains",
                value: value(
                  form.typedDomains.length === 0
                    ? "—"
                    : form.typedDomains.join(", ")
                ),
              },
              {
                id: "sign-in",
                label: "Sign-in",
                value: value(signInWords(form.signIn, form.firstDomain)),
              },
              {
                id: "admin",
                label: "Invited admin",
                value: value(named ? form.adminEmail : "—"),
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
          <div {...stylex.props(styles.stack)}>
            <Text as="p" color="secondary" size="sm">
              Its web address and where it runs can&apos;t change once it&apos;s
              created.
            </Text>
            <div>
              <Button
                onClick={onChangeHosting}
                size="sm"
                type="button"
                variant="outline"
              >
                Change hosting or onboarding
              </Button>
            </div>
          </div>
          <div {...stylex.props(styles.stack)}>
            <Text as="p" size="sm" weight="medium">
              Once it&apos;s created
            </Text>
            <ol {...stylex.props(styles.list, styles.steps)}>
              {steps.map((step) => (
                <li key={step}>
                  <Text as="span" color="secondary" size="sm">
                    {step}
                  </Text>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </CardContent>
      <CardFooter>
        <div {...stylex.props(styles.stack, styles.wide)}>
          {form.stillNeeded.length === 0 ? null : (
            <div {...stylex.props(styles.stack)}>
              <Text as="p" size="sm" weight="medium">
                Still to do
              </Text>
              <ul {...stylex.props(styles.list, styles.needed)}>
                {form.stillNeeded.map((each) => (
                  <li key={each}>
                    <Text as="span" color="secondary" size="sm">
                      {each}
                    </Text>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {form.failure === null ? null : (
            <Alert appearance="subtle" variant="destructive">
              <AlertDescription>{form.failure}</AlertDescription>
            </Alert>
          )}
          <Button
            disabled={form.busy || form.addressProblem !== null}
            status={form.busy ? "loading" : "idle"}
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
 * options with a default, and beside them everything it is created with,
 * to check first.
 */
const NewOrganization = () => {
  const { clientDomain } = Route.useLoaderData();
  const domain = clientDomain ?? "…";
  const form = useNewOrganizationForm();
  const [more, setMore] = useState(false);
  // Each press of the review's Change: More options opened, and its
  // hosting brought into view and focused, once drawn.
  const [jump, setJump] = useState(0);
  const hosting = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A frame on, once the panel is open and its choices can take focus.
    const frame =
      jump === 0
        ? null
        : requestAnimationFrame(() => {
            const chosen = hosting.current?.querySelector<HTMLElement>(
              "[role=radio][aria-checked=true]"
            );
            hosting.current?.scrollIntoView({ block: "start" });
            chosen?.focus();
          });
    return () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [jump]);
  const adminDomain =
    form.typedDomains.length === 1
      ? `Must end in @${form.typedDomains[0]}. They get the invite.`
      : "Must be at one of its email domains. They get the invite.";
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
                <FieldDescription>
                  Made from its name. Can&apos;t change later.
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
              {form.signIn.kind === "none" ? (
                <FieldDescription>
                  Where its people&apos;s email addresses end. It tells how they
                  sign in.
                </FieldDescription>
              ) : null}
              <SignInFound form={form} />
            </Field>
            <SignInByHand form={form} />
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
              <FieldDescription>
                {form.typedDomains.length === 0
                  ? "They get the invite."
                  : adminDomain}
              </FieldDescription>
            </Field>
          </FieldGroup>
          <Collapsible onOpenChange={setMore} open={more}>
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
                  <FieldDescription>
                    Its people can sign in with these too. Leave one empty to
                    drop it.
                  </FieldDescription>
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
                <div ref={hosting}>
                  <HostingChoice
                    onChange={(next) => {
                      form.setHosting(next);
                    }}
                    value={form.hosting}
                  />
                </div>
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
        <aside
          aria-label="Check before creating"
          {...stylex.props(styles.summary)}
        >
          <Review
            domain={domain}
            form={form}
            onChangeHosting={() => {
              setMore(true);
              setJump((each) => each + 1);
            }}
          />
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
