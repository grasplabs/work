import { labCommandSchema, isLabService } from "@grasp-os/shared/interview-lab";
import type { LabCommand, LabResult } from "@grasp-os/shared/interview-lab";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";

// The only credential travels from Access to the private binding. Even reads
// use POST so no note, invite or transcript is ever part of a request URL.
export const manageInterview = createServerFn({ method: "POST" })
  .validator(labCommandSchema)
  .handler(async ({ context, data }): Promise<LabResult> => {
    const service: unknown = env.INTERVIEW_LAB;
    if (!isLabService(service)) {
      return {
        type: "error",
        message: "Interview Lab is unavailable. Check the service connection.",
      };
    }
    return await service.manage(context.accessToken, data);
  });

export const requestLab = async (data: LabCommand): Promise<LabResult> => {
  try {
    return await manageInterview({ data });
  } catch {
    return {
      type: "error",
      message:
        "Couldn’t reach Interview Lab. Check your connection and try again.",
    };
  }
};
