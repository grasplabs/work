import {
  CalendarIcon,
  FileIcon,
  ListIcon,
  SparklesIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import {
  AgentCard,
  useFigures,
  useInvoiceReader,
  useTicketTriage,
} from "./ai-step-lab.tsx";
import type { AgentSpec } from "./ai-step-lab.tsx";

// The family (concept/workflow-canvas only): eight AI steps and agents of
// one company on one ground, each with its own orb, so a canvas with several
// agents reads at a glance: who is who by the orb, what each does by its
// line, how it went by its figures.

const styles = stylex.create({
  ground: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "repeat(2, minmax(0, 1fr))",
      [media.xl]: "repeat(3, minmax(0, 23rem))",
    },
    alignItems: "start",
    justifyContent: "start",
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

/** The family's eight, in the page's language. */
export const useFamily = (): AgentSpec[] => {
  const { t } = useLingui();
  const figures = useFigures();
  const reader = useInvoiceReader();
  const triage = useTicketTriage();
  return [
    reader,
    triage,
    {
      id: "purchasing",
      kind: "agent",
      orb: "bloom",
      name: t`Purchasing agent`,
      purpose: t`Orders what runs low and asks before it spends over €1,000.`,
      state: "running",
      meta: [
        { id: "model", icon: SparklesIcon, text: "Mistral Large" },
        { id: "sources", icon: FileIcon, text: t`3 sources` },
        { id: "tools", icon: WrenchIcon, text: t`4 tools` },
      ],
      strip: [
        { id: "orders", figure: figures.count(12), label: t`Orders today` },
        {
          id: "spent",
          figure: figures.euros(18_240, 0),
          label: t`Ordered`,
        },
        { id: "waits", figure: "2", label: t`Wait on you` },
      ],
    },
    {
      id: "mail",
      kind: "agent",
      orb: "working",
      name: t`Mail answerer`,
      purpose: t`Drafts an answer to each customer email for you to send.`,
      state: "active",
      meta: [
        { id: "model", icon: SparklesIcon, text: "Haiku 5.5" },
        { id: "sources", icon: FileIcon, text: t`2 sources` },
        { id: "tools", icon: WrenchIcon, text: t`2 tools` },
      ],
      strip: [
        { id: "drafts", figure: figures.count(46), label: t`Drafts` },
        { id: "kept", figure: figures.percent(0.91), label: t`Sent as is` },
        { id: "time", figure: figures.seconds(38), label: t`Average` },
      ],
    },
    {
      id: "vat",
      kind: "ai",
      orb: "approve",
      name: t`VAT check`,
      purpose: t`Checks each invoice's VAT rate and amount against the rules.`,
      state: "active",
      meta: [
        { id: "model", icon: SparklesIcon, text: "Mistral Small" },
        { id: "sources", icon: FileIcon, text: t`2 sources` },
        { id: "fields", icon: ListIcon, text: t`4 fields` },
      ],
      strip: [
        { id: "sure", figure: figures.sure(0.97), label: t`Sure` },
        { id: "off", figure: "3", label: t`Deviations` },
        { id: "cost", figure: figures.euros(0.004), label: t`Cost` },
      ],
    },
    {
      id: "contracts",
      kind: "ai",
      orb: "silk",
      name: t`Contract reader`,
      purpose: t`Reads a contract and pulls out the term, notice and prices.`,
      state: "active",
      meta: [
        { id: "model", icon: SparklesIcon, text: "Sonnet 5.5" },
        { id: "source", icon: FileIcon, text: t`1 source` },
        { id: "fields", icon: ListIcon, text: t`6 fields` },
      ],
      strip: [
        { id: "sure", figure: figures.sure(0.89), label: t`Sure` },
        { id: "time", figure: figures.seconds(14), label: t`Time` },
        { id: "cost", figure: figures.euros(0.03), label: t`Cost` },
      ],
    },
    {
      id: "quotes",
      kind: "agent",
      orb: "texture",
      name: t`Quote writer`,
      purpose: t`Writes a quote from a call's notes and the price list.`,
      state: "waiting",
      meta: [
        { id: "model", icon: SparklesIcon, text: "GPT-5 mini" },
        { id: "sources", icon: FileIcon, text: t`2 sources` },
        { id: "tools", icon: WrenchIcon, text: t`3 tools` },
      ],
      strip: [
        { id: "quotes", figure: "9", label: t`Quotes` },
        { id: "waits", figure: "2", label: t`Wait on you` },
        { id: "cost", figure: figures.euros(0.08), label: t`Each` },
      ],
    },
    {
      id: "quarter",
      kind: "agent",
      orb: "embers",
      name: t`Quarter report`,
      purpose: t`Puts the quarter's figures together and writes what stands out.`,
      state: "active",
      meta: [
        { id: "model", icon: SparklesIcon, text: "Opus 5.5" },
        { id: "sources", icon: FileIcon, text: t`5 sources` },
        { id: "when", icon: CalendarIcon, text: t`Each quarter` },
      ],
      strip: [
        { id: "pages", figure: "6", label: t`Pages` },
        { id: "time", figure: figures.seconds(52), label: t`Time` },
        { id: "cost", figure: figures.euros(0.41, 2), label: t`Cost` },
      ],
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
