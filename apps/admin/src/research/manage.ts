import { labCommandSchema, isLabService } from "@grasp-os/shared/interview-lab";
import type { LabCommand, LabResult } from "@grasp-os/shared/interview-lab";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";

// The only credential travels from Access to the private binding. Even reads
// use POST so no note, invite, address or transcript is ever part of a
// request URL. The binding keeps its Interview Lab name for continuity.
export const manageInterview = createServerFn({ method: "POST" })
  .validator(labCommandSchema)
  .handler(async ({ context, data }): Promise<LabResult> => {
    const service: unknown = env.INTERVIEW_LAB;
    if (!isLabService(service)) {
      return {
        type: "error",
        message: "Research is unavailable. Check the service connection.",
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
      message: "Couldn’t reach Research. Check your connection and try again.",
    };
  }
};
