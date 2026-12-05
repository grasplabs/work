import { sampleErrors } from "@grasp-os/connector-sample/errors";

export const isRefusal = (status) => !sampleErrors.isThrottled(status);
