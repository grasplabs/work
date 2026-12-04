import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { ClaudeLogo, OpenAILogo } from "../../connections/brand-logos.ts";
import { AgentCard, mistral } from "./agent-card.tsx";
import type { AgentSpec } from "./agent-card.tsx";

// The family (concept/workflow-canvas only): six AI steps and agents of one
// company, the same card each, told apart only by the colour of their orb.

const styles = stylex.create({
  ground: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "repeat(2, minmax(0, 1fr))",
      [media.xl]: "repeat(3, minmax(0, 1fr))",
    },
    alignItems: "start",
    gap: space["6"],
    padding: { default: space["6"], [media.md]: space["10"] },
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
  },
  groundInk: { backgroundColor: colors.background },
});

const claude = { name: "Anthropic", logo: ClaudeLogo };
const openai = { name: "OpenAI", logo: OpenAILogo };

/** The Factuurlezer: the board's AI step. */
export const useInvoiceReader = (): AgentSpec => {
  const { t } = useLingui();
  return {
    id: "invoice-reader",
    kind: "ai",
    orb: "door",
    hue: "mint",
    name: t`Invoice reader`,
    subtitle: t`AI step`,
    purpose: t`Reads the invoice and pulls out the supplier, amounts and VAT.`,
    state: "active",
    model: { name: "Mistral Small", app: mistral },
    sources: 1,
    outputs: 3,
  };
};

/** The family, in the page's language: one card, one shader, six colours. */
export const useFamily = (): AgentSpec[] => {
  const { t } = useLingui();
  const reader = useInvoiceReader();
  return [
    reader,
    {
      id: "ticket-triage",
      kind: "agent",
      orb: "door",
      hue: "blue",
      name: t`Ticket triage`,
      subtitle: t`Agent`,
      purpose: t`Sorts each email and says what the customer needs.`,
      state: "waiting",
      model: { name: "Sonnet 5.5", app: claude },
      sources: 2,
      outputs: 3,
    },
    {
      id: "purchasing",
      kind: "agent",
      orb: "door",
      hue: "amber",
      name: t`Purchasing agent`,
      subtitle: t`Agent`,
      purpose: t`Orders what runs low and asks before it spends over €1,000.`,
      state: "running",
      model: { name: "Mistral Large", app: mistral },
      sources: 3,
      outputs: 4,
    },
    {
      id: "mail",
      kind: "agent",
      orb: "door",
      hue: "violet",
      name: t`Mail answerer`,
      subtitle: t`Agent`,
      purpose: t`Drafts an answer to each customer email for you to send.`,
      state: "active",
      model: { name: "Haiku 5.5", app: claude },
      sources: 2,
      outputs: 2,
    },
    {
      id: "vat",
      kind: "ai",
      orb: "door",
      hue: "coral",
      name: t`VAT check`,
      subtitle: t`AI step`,
      purpose: t`Checks each invoice's VAT rate and amount against the rules.`,
      state: "active",
      model: { name: "Mistral Small", app: mistral },
      sources: 2,
      outputs: 4,
    },
    {
      id: "contracts",
      kind: "ai",
      orb: "door",
      hue: "graphite",
      name: t`Contract reader`,
      subtitle: t`AI step`,
      purpose: t`Reads a contract and pulls out the term, notice and prices.`,
      state: "active",
      model: { name: "GPT-5 mini", app: openai },
      sources: 1,
      outputs: 6,
    },
  ];
};

/** The family on its ground: Referentie's light cards, or Inkt's ink. */
export const FamilyBoard = ({
  dark,
  onOpen,
}: {
  dark: boolean;
  onOpen: (spec: AgentSpec) => void;
}) => (
  <div
    data-family={dark ? "ink" : "light"}
    {...stylex.props(styles.ground, dark && styles.groundInk)}
  >
    {useFamily().map((spec) => (
      <AgentCard
        dark={dark}
        key={spec.id}
        onOpen={() => {
          onOpen(spec);
        }}
        running={spec.state === "running"}
        spec={spec}
      />
    ))}
  </div>
);
