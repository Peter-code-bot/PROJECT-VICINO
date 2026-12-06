/** Explicit opt-in; a missing environment variable never starts collection. */
export function behaviorCaptureEnabled(): boolean {
  return process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED === "true";
}
