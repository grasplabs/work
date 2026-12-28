import type { ConnectorExists } from "@grasp-os/shared/connections-api";
import { websiteHostOf } from "@grasp-os/shared/connectors";
import type { ServerSearch } from "@grasp-os/shared/connectors";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { EmptySoul } from "../souls/empty-soul.tsx";
import { AddConnector } from "./add-connector.tsx";
import { AlreadyAdded, existingOf, NotReviewed } from "./connector-form.tsx";
import { integrationKey } from "./integrations.ts";

// A search of the catalog that found nothing, for an admin: they type the
// app's website, and on their press core has connect look for the vendor's
// own MCP server there (connect's src/mcp/server-lookup.ts, with the threats).
// Nothing is sent while they type, nor for what the page's address holds.
// What is found leads with its exact address and where people sign in,
// never with a name or logo of the server's, which a look-alike would have
// too; then the form that adds any server takes over (`add-connector.tsx`).

const styles = stylex.create({
  page: {
    display: "grid",
    justifyItems: "center",
    gap: space["6"],
    marginBlock: `calc(${space["8"]} + ${space["5"]})`,
    minWidth: 0,
  },
  form: { width: "100%", maxWidth: "22rem" },
  // No room of its own while there is nothing to say.
  result: {
    display: { default: "block", ":empty": "none" },
    width: "100%",
    maxWidth: "30rem",
  },
  facts: { display: "grid", gap: space["5"], minWidth: 0 },
  others: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space["2"],
  },
});

type Found = NonNullable<ServerSearch["found"]>;

/** What a search came to; a refusal says why in its own words. */
type Result =
  | { kind: "found"; domain: string; found: Found }
  | { kind: "none"; domain: string }
  | { kind: "exists"; existing: ConnectorExists }
  | { kind: "refused"; reason: string };

/** The server found, with what the admin judges it by, and the way to add it. */
const FoundServer = ({
  domain,
  found: { url, authorizationHost },
  onReview,
}: {
  domain: string;
  found: Found;
  onReview: () => void;
}) => {
  const { t } = useLingui();
  return (
    <Card asChild>
      <section aria-label={new URL(url).host}>
        <CardHeader>
          <CardTitle>{new URL(url).host}</CardTitle>
        </CardHeader>
        <CardContent>
          <div {...stylex.props(styles.facts)}>
            <NotReviewed />
            <Text color="muted" size="sm">
              {t`Check that ${domain} is exactly the website you know. Grasp can't tell who owns it.`}
            </Text>
            <KeyValueList
              items={[
                { id: "url", label: t`Server URL`, value: url, mono: true },
                {
                  id: "authorizationHost",
                  label: t`People sign in at`,
                  value: authorizationHost,
                  mono: true,
                },
              ]}
            />
          </div>
        </CardContent>
        <CardFooter>
          <Button onClick={onReview}>{t`Review and add`}</Button>
        </CardFooter>
      </section>
    </Card>
  );
};

/** The host of `website` where it is spelled with letters outside ASCII. */
const punycodeOf = (website: string): string | undefined => {
  const host = websiteHostOf(website);
  return host?.split(".").some((label) => label.startsWith("xn--")) === true
    ? host
    : undefined;
};

/** What to say of `result`, which is of the website typed. */
const SearchResult = ({
  result,
  onReview,
}: {
  result: Result;
  onReview: (found: Found) => void;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  switch (result.kind) {
    case "found": {
      return (
        <FoundServer
          domain={result.domain}
          found={result.found}
          onReview={() => {
            onReview(result.found);
          }}
        />
      );
    }
    case "none": {
      const { domain } = result;
      return (
        <Alert variant="info">
          <AlertTitle>{t`No server found at ${domain}`}</AlertTitle>
          <AlertDescription>
            {t`The app may still have one at another address. Look for "MCP" in its documentation and add that address, or request the app.`}
          </AlertDescription>
        </Alert>
      );
    }
    case "exists": {
      const { connector, name } = result.existing;
      return (
        <AlreadyAdded
          name={name}
          onOpen={() => {
            void navigate({
              to: "/connectors/$integration",
              params: { integration: integrationKey("connector", connector) },
            });
          }}
        >
          {name === undefined
            ? t`Grasp already has a connector for this website.`
            : t`Grasp already has a connector for this website: ${name}.`}
        </AlreadyAdded>
      );
    }
    case "refused": {
      return (
        <Alert variant="destructive">
          <AlertTitle>{result.reason}</AlertTitle>
        </Alert>
      );
    }
    default: {
      return result satisfies never;
    }
  }
};

/**
 * Says that the search `q` found no app, and looks for the app's server by
 * the website the admin types: `q` itself where it is one already.
 */
export const FindServer = ({
  q,
  onRequest,
}: {
  q: string;
  onRequest: () => void;
}) => {
  const { t } = useLingui();
  const { busy, run } = useCoreAction();
  const [website, setWebsite] = useState(
    websiteHostOf(q)?.includes(".") === true ? q.trim() : ""
  );
  const [result, setResult] = useState<Result>();
  const [adding, setAdding] = useState(false);
  /** What the form starts from: the server found, or nothing. */
  const [reviewed, setReviewed] = useState<ServerSearch["found"]>(null);
  const add = (found: ServerSearch["found"]): void => {
    setReviewed(found);
    setAdding(true);
  };

  const look = async (): Promise<void> => {
    const punycode = punycodeOf(website);
    if (punycode !== undefined) {
      setResult({
        kind: "refused",
        reason: t`This website's name has letters outside a to z, so it may not be the one it looks like. Browsers read it as ${punycode}. If that is the website you mean, add the app by its server's address.`,
      });
      return;
    }
    setResult(undefined);
    let existing: ConnectorExists | undefined;
    const answer = await run(
      async (session) => {
        try {
          return await session.connections.findServer(website);
        } catch (error) {
          existing = existingOf(error);
          throw error;
        }
      },
      (reason) => {
        setResult(
          existing === undefined
            ? { kind: "refused", reason }
            : { kind: "exists", existing }
        );
      },
      // A question, safe to ask again when its connection drops.
      { repeatable: true }
    );
    if (answer !== undefined) {
      const { domain, found } = answer;
      setResult(
        found === null
          ? { kind: "none", domain }
          : { kind: "found", domain, found }
      );
    }
  };

  return (
    <div {...stylex.props(styles.page)}>
      <Empty>
        <EmptyHeader>
          <EmptySoul mood="search" />
          <EmptyTitle>{t`No apps match your search`}</EmptyTitle>
          <EmptyDescription>
            {t`Enter the website you use the app on, and Grasp looks for its server there.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
      <Form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && website.trim() !== "") {
            void look();
          }
        }}
        style={styles.form}
      >
        <Field>
          <FieldLabel>{t`The app's website`}</FieldLabel>
          <InputGroup>
            <InputGroupInput
              autoCapitalize="none"
              autoComplete="off"
              inputMode="url"
              onValueChange={(typed) => {
                setWebsite(typed);
                setResult(undefined);
              }}
              placeholder="acme.com"
              readOnly={busy}
              spellCheck={false}
              value={website}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                disabled={website.trim() === ""}
                size="xs"
                status={busy ? "loading" : "idle"}
                type="submit"
                variant="default"
              >
                {t`Look for it`}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </Field>
      </Form>
      <div aria-live="polite" {...stylex.props(styles.result)}>
        {result === undefined ? null : (
          <SearchResult onReview={add} result={result} />
        )}
      </div>
      <div {...stylex.props(styles.others)}>
        <Button
          onClick={() => {
            add(null);
          }}
          size="sm"
          variant="ghost"
        >
          {t`Add by address`}
        </Button>
        <Button onClick={onRequest} size="sm" variant="ghost">
          {t`Request app`}
        </Button>
      </div>
      <AddConnector found={reviewed} onOpenChange={setAdding} open={adding} />
    </div>
  );
};
