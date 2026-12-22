import type { AppRequest, AppRequestInput } from "@grasp-os/shared/connect";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { duration, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { formatDate } from "../format.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { beyond, nearestApps, stateOf } from "./integrations.ts";
import type { Integration } from "./integrations.ts";
import { ProviderMark } from "./provider-mark.tsx";

// Asking Grasp for an app it can't reach yet, as in the prototype
// (`components/request-app-dialog.tsx`). While the name is typed the apps
// that are already here show first, the company's own and then the
// catalog's, so nobody asks for one that exists; "It is not one of these"
// goes on to the link and the reason. Core keeps one request per name.

// Gentle step swap: fades in and settles over Damsko's ui duration; still
// under reduced motion.
const stepReveal = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${size.resultShift})` },
  to: { opacity: 1, transform: "translateY(0)" },
});

const styles = stylex.create({
  // Keeps the App field and its expanding step slot together so a collapsed
  // slot leaves no trailing form gap below the field.
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
  },
  // Opens under the App field by its height while fading in; still under
  // reduced motion. Negative inline margin pairs with `stageInner`'s padding
  // so card outlines and focus rings stay unclipped across browsers.
  stage: {
    display: "grid",
    gridTemplateRows: "0fr",
    marginInline: `calc(-1 * ${space["2"]})`,
    opacity: 0,
    transitionProperty: {
      default: "grid-template-rows, opacity",
      [media.reducedMotion]: "none",
    },
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  stageOpen: {
    gridTemplateRows: "1fr",
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
    opacity: 1,
  },
  stageInner: {
    minHeight: 0,
    overflow: "hidden",
    paddingInline: space["2"],
  },
  // The gap above the revealed step and bottom bleed room live inside what
  // collapses so none remains when the step is closed.
  stepPanel: {
    paddingBlockStart: space.formGap,
    paddingBlockEnd: space["2"],
    animationName: { default: stepReveal, [media.reducedMotion]: "none" },
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  details: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space.formGap,
  },
});

const asName = (value: string): string => value.trim().toLocaleLowerCase();

/** Whether `text` is an address core accepts for an app: http or https. */
const isWebAddress = (text: string): boolean => {
  try {
    const { protocol } = new URL(text);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
};

const Match = ({
  integration,
  own,
}: {
  integration: Integration;
  own: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Item size="xs">
      <ItemMedia align="center">
        <ProviderMark
          id={integration.id}
          logo={integration.logo}
          name={integration.name}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{integration.name}</ItemTitle>
      </ItemContent>
      <ItemActions>
        <Button asChild size="sm" variant="outline">
          <Link
            params={{ integration: integration.key }}
            to="/connectors/$integration"
          >
            {own ? t`Open` : t`Connect`}
          </Link>
        </Button>
      </ItemActions>
    </Item>
  );
};

/** The apps nearest to what is typed: the company's own, then the catalog's. */
const Matches = ({
  canContinue,
  onNotHere,
  own,
  others,
}: {
  canContinue: boolean;
  onNotHere: () => void;
  own: Integration[];
  others: Integration[];
}) => {
  const { t } = useLingui();
  const title = t`Already here, in case you mean one of these`;
  return (
    <Card asChild size="sm" variant="outline">
      <section>
        <CardHeader>
          <CardTitle level={3}>{title}</CardTitle>
        </CardHeader>
        <CardContent flush>
          <ItemGroup aria-label={title} separated>
            {[...own, ...others].map((integration) => (
              <Match
                integration={integration}
                key={integration.key}
                own={own.includes(integration)}
              />
            ))}
          </ItemGroup>
        </CardContent>
        {canContinue ? (
          <CardFooter justify="end">
            <Button onClick={onNotHere} size="sm" variant="outline">
              {t`It is not one of these`}
            </Button>
          </CardFooter>
        ) : null}
      </section>
    </Card>
  );
};

/** The request went: where to find it now. */
const Sent = () => {
  const { t } = useLingui();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t`Forwarded to our team`}</DialogTitle>
        <DialogDescription>
          {t({
            message:
              "Grasp checks what it takes to connect it. You find it under Requested apps.",
            context:
              "“Requested apps” is the icon button beside the search on the Connectors page.",
          })}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose>{t`Close`}</DialogClose>
      </DialogFooter>
    </>
  );
};

/** The link and the reason, asked once none of the apps here is meant. */
const Details = ({
  badUrl,
  onUrl,
  onWhy,
  url,
  urlRef,
  why,
}: {
  badUrl: boolean;
  onUrl: (url: string) => void;
  onWhy: (why: string) => void;
  url: string;
  urlRef: RefObject<HTMLInputElement | null>;
  why: string;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Field data-invalid={badUrl}>
        <FieldLabel>{t`Its link`}</FieldLabel>
        <Input
          id="request-url"
          maxLength={2048}
          onValueChange={onUrl}
          placeholder="https://"
          ref={urlRef}
          type="url"
          value={url}
        />
        {badUrl ? (
          <FieldError match>
            {t`Use an address that starts with http:// or https://.`}
          </FieldError>
        ) : null}
      </Field>
      <Field>
        <FieldLabel>{t`What should Grasp do there?`}</FieldLabel>
        <Textarea
          id="request-why"
          maxLength={2000}
          onValueChange={onWhy}
          placeholder={t`For example: read new hires and prepare their first day`}
          value={why}
        />
      </Field>
    </>
  );
};

/** What core is sent: the name, and the link and reason when given. */
const requestOf = (
  name: string,
  url: string,
  why: string
): AppRequestInput => ({
  name,
  ...(why.trim() === "" ? {} : { why: why.trim() }),
  ...(url.trim() === "" ? {} : { url: url.trim() }),
});

/** The request asked for before under the same name, once they are read. */
const askedBefore = (
  asked: Loaded<AppRequest[]> | undefined,
  sought: string
): AppRequest | undefined =>
  asked?.state === "ready"
    ? asked.data.find((each) => asName(each.name) === asName(sought))
    : undefined;

/** Which part of the form stands under the App field. */
const stepOf = (
  sought: string,
  hasMatches: boolean,
  none: boolean
): "empty" | "matches" | "details" => {
  if (sought === "") {
    return "empty";
  }
  return hasMatches && !none ? "matches" : "details";
};

/** The longest name a request takes, as core does. */
const longestName = 128;

const RequestFlow = ({
  integrations,
  named,
}: {
  integrations: readonly Integration[];
  named: string;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const router = useRouter();
  const [name, setName] = useState(named.trim().slice(0, longestName));
  const [url, setUrl] = useState("");
  const [why, setWhy] = useState("");
  // Pressed once the apps shown are none of what is meant.
  const [none, setNone] = useState(false);
  const [asked, setAsked] = useState<Loaded<AppRequest[]>>();
  const [sent, setSent] = useState(false);
  const urlInput = useRef<HTMLInputElement>(null);
  // Move focus to the link field once the person dismisses the matches,
  // never while they are still typing the app's name.
  useEffect(() => {
    if (none) {
      urlInput.current?.focus();
    }
  }, [none]);
  // What was asked for already, read on its own: a failed read only
  // leaves it to core, which returns the earlier request.
  useEffect(() => {
    const left = new AbortController();
    const read = async (): Promise<void> => {
      const loaded = await loadFromCore(
        core,
        async (session) => await session.connections.appRequests(),
        left.signal
      );
      if (!left.signal.aborted) {
        setAsked(loaded);
      }
    };
    void read();
    return () => {
      left.abort();
    };
  }, [core]);

  const sought = name.trim();
  const connected = integrations.filter(
    (each) => stateOf(each) !== "not_connected"
  );
  const offered = beyond(integrations);
  const own = nearestApps(connected, sought);
  const others = nearestApps(offered, sought);
  const hasMatches = own.length + others.length > 0;
  // Over every app offered, not only those shown: one already here is
  // never asked for.
  const exact = [...connected, ...offered].some(
    (each) => asName(each.name) === asName(sought)
  );
  const before = askedBefore(asked, sought);
  const asker = before?.requestedBy.name ?? t`A former member`;
  const askedOn = before === undefined ? "" : formatDate(before.requestedAt);
  const step = stepOf(sought, hasMatches, none);
  const details = step === "details";
  const badUrl = url.trim() !== "" && !isWebAddress(url.trim());
  const send = async (): Promise<void> => {
    const result = await run(
      async (session) =>
        await session.connections.requestApp(requestOf(sought, url, why))
    );
    if (result !== undefined) {
      setSent(true);
      // The page reads its requests again, so the new one shows under
      // Requested apps, where "Forwarded to our team" says to find it.
      await router.invalidate({ sync: true });
    }
  };
  if (sent) {
    return <Sent />;
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t`Request an app`}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <Form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            if (details && !badUrl && before === undefined && !busy) {
              void send();
            }
          }}
        >
          <div {...stylex.props(styles.body)}>
            <Field>
              <FieldLabel>{t`App`}</FieldLabel>
              <Input
                id="request-name"
                maxLength={longestName}
                onValueChange={(typed) => {
                  setName(typed);
                  if (asName(typed) !== asName(name)) {
                    setNone(false);
                  }
                }}
                placeholder={t`For example Personio or Twinfield`}
                value={name}
              />
              {before === undefined ? null : (
                <FieldDescription>
                  {t`${asker} already asked for it on ${askedOn}.`}
                </FieldDescription>
              )}
            </Field>
            <div
              {...stylex.props(
                styles.stage,
                step !== "empty" && styles.stageOpen
              )}
            >
              <div {...stylex.props(styles.stageInner)}>
                {step === "matches" ? (
                  <div key="matches" {...stylex.props(styles.stepPanel)}>
                    <Matches
                      canContinue={!exact}
                      onNotHere={() => {
                        setNone(true);
                      }}
                      others={others}
                      own={own}
                    />
                  </div>
                ) : null}
                {step === "details" ? (
                  <div
                    key="details"
                    {...stylex.props(styles.stepPanel, styles.details)}
                  >
                    <Details
                      badUrl={badUrl}
                      onUrl={setUrl}
                      onWhy={setWhy}
                      url={url}
                      urlRef={urlInput}
                      why={why}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </div>
          {failure === undefined ? null : (
            <Alert variant="destructive">
              <AlertTitle>{failure}</AlertTitle>
            </Alert>
          )}
        </Form>
      </DialogBody>
      <DialogFooter>
        <DialogClose>{t`Cancel`}</DialogClose>
        <Button
          disabled={!details || badUrl || before !== undefined || busy}
          form={formId}
          size="sm"
          type="submit"
        >
          {t`Send request`}
        </Button>
      </DialogFooter>
    </>
  );
};

/** The Request app dialog; `integrations` is the page's whole list. */
export const RequestAppDialog = ({
  integrations,
  named = "",
  onOpenChange,
  open,
}: {
  integrations: readonly Integration[];
  /** The app's name to start from: what a search that found nothing looked for. */
  named?: string | undefined;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) => (
  <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent>
      {/* Mounted only while open, so it starts anew each time. */}
      {open ? <RequestFlow integrations={integrations} named={named} /> : null}
    </DialogContent>
  </Dialog>
);
