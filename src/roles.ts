export type RoleRule = {
  matchType: "email" | "domain";
  matchValue: string;
  attemptsPerDay: number;
  expiresAt: Date | null;
};

/** Email rules win over domain rules. A domain rule matches only the token hd claim. Expired rules are ignored. */
export function resolveAttempts(
  rules: RoleRule[],
  email: string,
  hd: string | undefined,
  fallback: number,
  now = new Date(),
): number {
  const active = rules.filter((rule) => !rule.expiresAt || rule.expiresAt.getTime() > now.getTime());
  const emailRule = active.find((rule) => rule.matchType === "email" && rule.matchValue === email.toLowerCase());
  if (emailRule) return emailRule.attemptsPerDay;
  const domain = hd?.toLowerCase();
  const domainRule = domain
    ? active.find((rule) => rule.matchType === "domain" && rule.matchValue === domain)
    : undefined;
  return domainRule ? domainRule.attemptsPerDay : fallback;
}
