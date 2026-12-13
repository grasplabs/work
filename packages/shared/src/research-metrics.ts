import { z } from "zod";

// Bound even untrusted submissions. No event log, timestamps, text or device details.
const milliseconds = z.int().min(0).max(86_400_000);
const count = z.int().min(0).max(100_000);

export const researchMetricsSchema = z.strictObject({
  device: z.enum(["phone", "tablet", "desktop"]),
  participantMs: milliseconds,
  interviewerMs: milliseconds,
  silenceMs: milliseconds,
  overlapMs: milliseconds,
  responses: count,
  responseMs: milliseconds,
  interruptions: count,
  connectionFailures: count,
  microphoneFailures: count,
});

export type ResearchMetrics = z.infer<typeof researchMetricsSchema>;
