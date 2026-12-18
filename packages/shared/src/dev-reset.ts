// Where a local stack starts the onboarding over (core's
// onboarding/dev-reset.ts): a local stack only; a release's core has no
// such route, as its build leaves the module out.

export const devResetPath = "/api/dev/onboarding/start-over";

// Where a local stack gives whoever is signed in an interview (core's
// onboarding/dev-reset.ts), so `/interviews?dev` always opens one there: a
// local stack only, as above.

export const devInterviewPath = "/api/dev/onboarding/interview";

// Where a local stack gives everyone their voice for today back (core's
// onboarding/dev-reset.ts), so the live interview can be tried again
// without waiting for tomorrow: a local stack only, as above.

export const devVoiceBudgetPath = "/api/dev/onboarding/voice-budget";

// Local dev Teammates seed and simulation triggers (core's dev build only).
export const devTeammatesSeedPath = "/api/dev/teammates/seed";
export const devTeammatesSimulatePath = "/api/dev/teammates/simulate";
