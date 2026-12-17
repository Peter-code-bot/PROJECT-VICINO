/** Independent rollout from visual telemetry. Missing flags always mean off. */
export function attributionCaptureEnabled(): boolean {
  return process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_ATTRIBUTION_ENABLED === "true";
}
