// Allow for hosted-runner disk stalls in test observation limits only.
// Keep production deadlines independent of this helper.
export function ciTimeout(ms: number): number {
  return process.env.CI === "true" ? ms * 4 : ms;
}
