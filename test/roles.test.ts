import assert from "node:assert/strict";
import test from "node:test";
import { resolveAttempts } from "../src/roles";

const now = new Date("2026-11-10T02:00:00Z");

test("an email rule wins over a domain rule", () => {
  const attempts = resolveAttempts(
    [
      { matchType: "domain", matchValue: "imda.gov.sg", attemptsPerDay: 7, expiresAt: null },
      { matchType: "email", matchValue: "lead@imda.gov.sg", attemptsPerDay: 50, expiresAt: null },
    ],
    "Lead@imda.gov.sg",
    "imda.gov.sg",
    3,
    now,
  );
  assert.equal(attempts, 50);
});

test("a domain rule matches only the hd claim, and an expired rule is ignored", () => {
  const rules = [
    {
      matchType: "domain" as const,
      matchValue: "imda.gov.sg",
      attemptsPerDay: 7,
      expiresAt: new Date("2020-01-01T00:00:00Z"),
    },
    { matchType: "domain" as const, matchValue: "partner.gov.sg", attemptsPerDay: 9, expiresAt: null },
  ];
  assert.equal(resolveAttempts(rules, "person@gmail.com", "imda.gov.sg", 3, now), 3);
  assert.equal(resolveAttempts(rules, "person@gmail.com", "partner.gov.sg", 3, now), 9);
  assert.equal(resolveAttempts(rules, "person@partner.gov.sg", undefined, 3, now), 3);
});
