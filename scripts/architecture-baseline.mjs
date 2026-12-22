/** Findings missing from an allowance, or whose current score exceeds their allowance. */
export function increases(findings, allowance) {
  return Object.entries(findings).filter(([id, score]) => !Object.hasOwn(allowance, id) || score > allowance[id]);
}

/** Keep only known findings and never increase their scores. */
export function tightenedBaseline(findings, allowance) {
  return Object.fromEntries(Object.keys(allowance).sort()
    .filter((id) => Object.hasOwn(findings, id))
    .map((id) => [id, Math.min(findings[id], allowance[id])]));
}
