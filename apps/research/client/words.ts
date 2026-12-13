import type { PersonaVariant } from "@grasp-os/shared/interview-lab";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { ContentKind } from "./routes.ts";

/** What each kind of content is called, one of it and a filter for all of it. Read with `i18n._()`. */
export const kindWords: Record<
  ContentKind,
  { one: MessageDescriptor; all: MessageDescriptor }
> = {
  experiment: { one: msg`Experiment`, all: msg`Experiments` },
  study: { one: msg`Study`, all: msg`Studies` },
  paper: { one: msg`Paper`, all: msg`Papers` },
  benchmark: { one: msg`Benchmark`, all: msg`Benchmarks` },
  survey: { one: msg`Survey`, all: msg`Surveys` },
  dataset: { one: msg`Dataset`, all: msg`Datasets` },
  demo: { one: msg`Demo`, all: msg`Demos` },
};

/** The manner a participant was asked to play a fictional person in. */
export const variantWords: Record<PersonaVariant, MessageDescriptor> = {
  open: msg({ message: "Open", context: "a manner of answering" }),
  reserved: msg`Reserved`,
  distracted: msg`Distracted`,
};
