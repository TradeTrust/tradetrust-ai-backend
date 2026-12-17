export type Config = {
  databaseUrl: string;
  port: number;
  googleClientId: string;
  allowTestTokens: boolean;
  testTokenKey: string;
  aiEnabled: boolean;
  aiCreditExhausted: boolean;
  openRouterApiKey: string;
  openRouterModel: string;
  /** "minimal" keeps reasoning at the lowest effort. "off" disables it, for models that ignore minimal. */
  openRouterReasoning: "minimal" | "off";
  dailyAttempts: number;
  spendCeilingUsd: number;
  estimatedMaxCostUsd: number;
  staleHoldSeconds: number;
  corsOrigins: string[];
  trustedProxySecret: string;
};

function list(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** A blank, negative, or non-numeric value falls back, so a typo cannot turn a limit into NaN and switch it off. */
function nonNegative(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === "production";
  return {
    databaseUrl:
      env.DATABASE_URL || "postgres://template_generator:template_generator@localhost:54329/template_generator",
    port: Number(env.PORT || 8080),
    googleClientId: (env.GOOGLE_CLIENT_ID || "").trim(),
    allowTestTokens: !production && env.ALLOW_TEST_TOKENS === "true" && Boolean(env.TEST_TOKEN_KEY),
    testTokenKey: production ? "" : env.TEST_TOKEN_KEY || "",
    openRouterApiKey: env.OPENROUTER_API_KEY || "",
    openRouterModel: env.OPENROUTER_MODEL || "",
    openRouterReasoning: env.OPENROUTER_REASONING === "off" ? "off" : "minimal",
    aiEnabled: env.AI_ENABLED === "true" && Boolean(env.OPENROUTER_API_KEY) && Boolean(env.OPENROUTER_MODEL),
    aiCreditExhausted: env.AI_CREDIT_EXHAUSTED === "true",
    dailyAttempts: nonNegative(env.DAILY_ATTEMPTS, 3),
    spendCeilingUsd: nonNegative(env.DAILY_SPEND_CEILING_USD, 10),
    estimatedMaxCostUsd: nonNegative(env.ESTIMATED_MAX_COST_USD, 0.2),
    // Sent to Postgres as an int.
    staleHoldSeconds: Math.floor(nonNegative(env.STALE_HOLD_SECONDS, 200)),
    corsOrigins: list(env.CORS_ORIGINS || "http://localhost:3000"),
    trustedProxySecret: env.TRUSTED_PROXY_SECRET || "",
  };
}
