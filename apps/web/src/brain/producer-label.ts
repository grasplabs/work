import type { BrainSourceProducer } from "@grasp-os/shared/brain-sources";
import { useLingui } from "@lingui/react/macro";

/** What added a source to the Brain, in a few words. */
export const useProducerLabel = () => {
  const { t } = useLingui();
  return (producer: BrainSourceProducer): string =>
    ({
      upload: t({ message: "Upload", context: "a source of the Brain" }),
      chat: t({ message: "Chat", context: "a source of the Brain" }),
      channel: t({ message: "Chat app", context: "a source of the Brain" }),
      run: t({ message: "Workflow run", context: "a source of the Brain" }),
      capture: t({
        message: "Fetched from a connection",
        context: "a source of the Brain",
      }),
      interview: t({ message: "Interview", context: "a source of the Brain" }),
      claim: t({
        message: "What your team said",
        context: "a source of the Brain",
      }),
      drawing: t({
        message: "How a team works",
        context: "a source of the Brain",
      }),
      opinion: t({
        message: "What people across the company say",
        context: "a source of the Brain",
      }),
      kickoff: t({
        message: "The company's vision",
        context: "a source of the Brain",
      }),
      record: t({
        message: "Organization record",
        context: "a source of the Brain",
      }),
      roster: t({
        message: "The company's teams",
        context: "a source of the Brain",
      }),
      connected: t({
        message: "Read from a shared connection",
        context: "a source of the Brain",
      }),
      sync: t({
        message: "Copied from a connected system",
        context: "a source of the Brain",
      }),
    })[producer];
};
