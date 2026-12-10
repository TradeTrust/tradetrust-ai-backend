export type RoleRule = {
  matchType: "email" | "domain";
  matchValue: string;
  role: string;
  attemptsPerDay: number;
  expiresAt: Date | null;
};

function matchingRule(rules: RoleRule[], email: string, hd: string | undefined, now: Date): RoleRule | undefined {
  const active = rules.filter((rule) => !rule.expiresAt || rule.expiresAt.getTime() > now.getTime());
  const emailRule = active.find((rule) => rule.matchType === "email" && rule.matchValue === email.toLowerCase());
  if (emailRule) return emailRule;
  const domain = hd?.toLowerCase();
  if (!domain) return undefined;
  return active.find((rule) => rule.matchType === "domain" && rule.matchValue === domain);
}

/** A developer rule is inserted by hand and is not removed by the application. */
export function isDeveloper(rules: RoleRule[], email: string, hd: string | undefined, now = new Date()): boolean {
  return matchingRule(rules, email, hd, now)?.role === "developer";
}

/** Email rules win over domain rules. A domain rule matches only the token hd claim. Expired rules are ignored. */
export function resolveAttempts(
  rules: RoleRule[],
  email: string,
  hd: string | undefined,
  fallback: number,
  now = new Date(),
): number {
  const rule = matchingRule(rules, email, hd, now);
  if (!rule || rule.role === "developer") return fallback;
  return rule.attemptsPerDay;
}
