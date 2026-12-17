import { validTeammateHandle } from "@grasp-os/shared/inbound-mail";
import type { Brief } from "@grasp-os/shared/teammate-actions";
import { palettes } from "@grasp-os/shared/teammate-actions";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldLabel,
  FieldError,
  FieldDescription,
} from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { usePaletteNames } from "../agents/agent-look.tsx";
import type { SetupConnector } from "../agents/new-agent-connectors.ts";
import { pickSetupConnectors } from "../agents/new-agent-connectors.ts";
import { newAgentStyles } from "../agents/new-agent-styles.ts";
import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { useStageBeats } from "../agents/stage-beats.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { surface } from "../frame/contrast-tray.ts";
import { pageTransitionAs } from "../navigation.ts";
import { useCore } from "../use-core.ts";
import { Crossing } from "./crossing.tsx";
import { useDesk } from "./page.tsx";
import { Mission, Sponsor } from "./sentence.tsx";
import { styles } from "./styles.ts";

const Tools = () => {
  const { t } = useLingui();
  const core = useCore();
  const [tools, setTools] = useState<SetupConnector[]>([]);
  useEffect(() => {
    let current = true;
    const read = async () => {
      try {
        const connectors = await core.withSession(async (session) => {
          const [catalog, connections] = await Promise.all([
            session.connections.catalog(),
            session.connections.list(),
          ]);
          return pickSetupConnectors(
            catalog.entries,
            connections.filter((c) => c.scope === "shared")
          );
        });
        if (current) {
          setTools(connectors);
        }
      } catch {
        if (current) {
          setTools([]);
        }
      }
    };
    void read();
    return () => {
      current = false;
    };
  }, [core]);
  return (
    <div {...stylex.props(styles.row)}>
      <Text size="sm" color="muted">{t`Shared connections`}</Text>
      {tools.map(({ id, name, key, logo }) => (
        <span key={key} title={name} {...stylex.props(styles.row)}>
          <ProviderMark
            name={name}
            id={id}
            logo={logo}
            size="xs"
            decorative={false}
          />
        </span>
      ))}
      {(tools.length === 0 || tools.some((tool) => !tool.connected)) && (
        <Button variant="link" size="sm" asChild>
          <Link to="/connectors">{t`Connect`}</Link>
        </Button>
      )}
    </div>
  );
};

const Promises = ({ focus }: { focus: Brief["focus"] }) => {
  const { t } = useLingui();
  const labels: Record<number, string> = {
    2: t`Active`,
    3: t`Starts with HubSpot`,
  };
  const highlighted = focus === "book" ? [2, 3, 4, 5, 6] : [2, 5, 6];
  const promises = [
    t`Finds new prospects and checks their details.`,
    t`Prepares first messages for your own outreach tool.`,
    t`Wakes when a prospect replies, and drafts the answer.`,
    t`Logs every call in your CRM, with exact quotes.`,
    t`Finds the document you promised on a call.`,
    t`Nudges a silent lead after 4 days, unless they reply first.`,
    t`Keeps one live list of every open lead.`,
  ];
  return (
    <div {...stylex.props(surface.block, surface.raised, styles.pad)}>
      {promises.map((promise, index) => (
        <div key={promise} {...stylex.props(styles.row)}>
          <Text
            size="sm"
            color={
              index === 2 || (focus !== "reply" && highlighted.includes(index))
                ? "default"
                : "muted"
            }
          >
            {promise}
          </Text>
          <Text
            size="sm"
            weight="medium"
            color={index === 2 ? "default" : "muted"}
          >
            {labels[index] ?? t`Coming next`}
          </Text>
        </div>
      ))}
    </div>
  );
};
const HandleField = ({
  handle,
  suffix,
  taken,
  setHandle,
}: {
  handle: string;
  suffix: string;
  taken: string | undefined;
  setHandle: (value: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <Field>
      <FieldLabel>{t`Handle`}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          value={handle}
          onValueChange={setHandle}
          maxLength={64}
        />
        <InputGroupAddon align="inline-end" style={styles.suffix}>
          <span {...stylex.props(styles.address)}>{suffix}</span>
        </InputGroupAddon>
      </InputGroup>
      {handle === taken && (
        <FieldError
          match
        >{t`This address has already been used. Choose another handle.`}</FieldError>
      )}
      <FieldDescription>
        {suffix
          ? t`You can't change this address later. Only your team can give it instructions.`
          : t`Email is unavailable.`}
      </FieldDescription>
    </Field>
  );
};

const invalidAddress = (handle: string, suffix: string, display: string) =>
  !validTeammateHandle(handle) || !suffix || !display.trim();
const cannotHire = (busy: boolean, hired: boolean, missing: boolean) =>
  busy || hired || missing;
export const HirePage = () => {
  const { t } = useLingui();
  const { page, team, identity } = useDesk();
  const { step, phase, goTo, sceneRef } = useStageBeats<
    "role" | "address" | "line"
  >("role", true);
  const [brief, setBrief] = useState(page.brief);
  const [display, setDisplay] = useState("Nova");
  const [handle, setHandle] = useState(page.suggestedHandle);
  const [taken, setTaken] = useState<string>();
  const [palette, setPalette] = useState(page.palette);
  const [sponsor, setSponsor] = useState(identity.userId);
  const [gaze, setGaze] = useState<{ x: number; y: number }>();
  const [holding, setHolding] = useState(false);
  const [appointment, setAppointment] = useState(
    page.hired ? "existing" : "ready"
  );
  const hired = appointment === "signed";
  const names = usePaletteNames();
  const navigate = useNavigate();
  const { suffix } = page;
  const name = display.trim() || "Nova";
  const address = handle + suffix;
  const person = page.members.find((member) => member.id === sponsor);
  const hire = async () => {
    const result = await team.act({
      type: "hire",
      display,
      handle,
      palette,
      sponsor,
      brief,
    });
    if (result === "address_used") {
      setTaken(handle);
      goTo("address");
      return;
    }
    if (result) {
      setAppointment("signed");
      await navigate({
        to: "/teammates",
        search: { who: "nova" },
        replace: true,
        ...pageTransitionAs("teammate-hire"),
      });
    } else {
      throw new Error("teammate.conflict");
    }
  };
  if (appointment === "existing") {
    return <Navigate to="/teammates" replace />;
  }
  const pose = holding || team.busy ? "listen" : "idle";
  const invalid = handle === taken || invalidAddress(handle, suffix, display);
  const titles = {
    role: t`What will Nova do?`,
    address: t`Give Nova an address`,
    line: t`Where does ${name} stop?`,
  };
  return (
    <>
      <div {...stylex.props(styles.row)}>
        <Button variant="ghost" size="sm" asChild>
          <Link to="/teammates">{t`Your team`}</Link>
        </Button>
        <Text size="sm" color="muted">
          {{ role: 1, address: 2, line: 3 }[step]} / 3
        </Text>
      </div>
      <div ref={sceneRef} {...stylex.props(styles.row, styles.center)}>
        <span data-slot="teammate-badge">
          <AgentOrb
            palette={palette}
            live
            size="lg"
            style={styles.orb}
            state={hired ? "complete" : pose}
            {...(step === "address" && gaze ? { lookAt: gaze } : {})}
          />
        </span>
        <div>
          <Heading level={1} size="default">
            {titles[step]}
          </Heading>
          {step === "line" && (
            <Text size="sm" color="muted">
              {name} · {address}
            </Text>
          )}
        </div>
      </div>
      <div
        key={step}
        {...stylex.props(
          surface.tray,
          phase === "leaving" ? newAgentStyles.copyLeaving : newAgentStyles.rise
        )}
      >
        {step === "role" && (
          <>
            <div {...stylex.props(surface.block, surface.raised, styles.pad)}>
              <Mission brief={brief} change={setBrief} />
              <Tools />
            </div>
            <Promises focus={brief.focus} />
          </>
        )}
        {step === "address" && (
          <div
            {...stylex.props(surface.block, surface.raised, styles.pad)}
            onInput={(event) => {
              const { target } = event;
              if (target instanceof HTMLInputElement) {
                const rect = target.getBoundingClientRect();
                setGaze({
                  x: rect.left + Math.min(rect.width, target.value.length * 10),
                  y: rect.top + rect.height / 2,
                });
              }
            }}
          >
            <HandleField
              handle={handle}
              suffix={suffix}
              taken={taken}
              setHandle={setHandle}
            />
            <Field>
              <FieldLabel>{t`Send as`}</FieldLabel>
              <Input
                value={display}
                maxLength={100}
                onValueChange={setDisplay}
              />
              <FieldDescription>
                {name}{" "}
                <span {...stylex.props(styles.fullAddress)}>
                  &lt;{address}&gt;
                </span>
              </FieldDescription>
            </Field>
            <div {...stylex.props(styles.row)}>
              {palettes.map((color) => (
                <Button
                  key={color}
                  size="icon-sm"
                  aria-label={names[color]}
                  aria-pressed={palette === color}
                  variant={palette === color ? "outline" : "ghost"}
                  onClick={() => {
                    setPalette(color);
                  }}
                >
                  <AgentOrb palette={color} size="sm" style={styles.mini} />
                </Button>
              ))}
            </div>
          </div>
        )}
        {step === "line" && (
          <>
            <Crossing
              name={name}
              palette={palette}
              sponsor={person?.name ?? identity.name}
            />
            <div {...stylex.props(surface.block, surface.raised, styles.pad)}>
              <Sponsor
                members={page.members}
                value={sponsor}
                pick={setSponsor}
              />
            </div>
          </>
        )}
        <div {...stylex.props(styles.row)}>
          {step !== "role" && (
            <Button
              variant="ghost"
              disabled={team.busy}
              onClick={() => {
                goTo(step === "line" ? "address" : "role");
              }}
            >{t`Back`}</Button>
          )}
          {step === "line" ? (
            <HoldButton
              style={styles.end}
              onBlur={() => {
                setHolding(false);
              }}
              onPointerDown={() => {
                setHolding(true);
              }}
              onPointerUp={() => {
                setHolding(false);
              }}
              onPointerLeave={() => {
                setHolding(false);
              }}
              onPointerCancel={() => {
                setHolding(false);
              }}
              disabled={cannotHire(team.busy, hired, !person)}
              onConfirm={hire}
            >{t`Hire ${name}`}</HoldButton>
          ) : (
            <Button
              style={styles.end}
              disabled={step === "address" && invalid}
              onClick={() => {
                goTo(step === "role" ? "address" : "line");
              }}
            >{t`Continue`}</Button>
          )}
        </div>
      </div>
    </>
  );
};
