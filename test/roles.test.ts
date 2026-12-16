import assert from "node:assert/strict";
import test from "node:test";
import { isDeveloper, resolveAttempts, RoleRule } from "../src/roles";

const now = new Date("2026-11-10T02:00:00Z");

test("an email rule wins over a domain rule", () => {
  const attempts = resolveAttempts(
    [
      { matchType: "domain", matchValue: "imda.gov.sg", role: "tester", attemptsPerDay: 7, expiresAt: null },
      { matchType: "email", matchValue: "lead@imda.gov.sg", role: "tester", attemptsPerDay: 50, expiresAt: null },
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
      role: "tester",
      attemptsPerDay: 7,
      expiresAt: new Date("2020-01-01T00:00:00Z"),
    },
    { matchType: "domain" as const, matchValue: "partner.gov.sg", role: "tester", attemptsPerDay: 9, expiresAt: null },
  ];
  assert.equal(resolveAttempts(rules, "person@gmail.com", "imda.gov.sg", 3, now), 3);
  assert.equal(resolveAttempts(rules, "person@gmail.com", "partner.gov.sg", 3, now), 9);
  assert.equal(resolveAttempts(rules, "person@partner.gov.sg", undefined, 3, now), 3);
});

test("a developer rule is unlimited and an expired developer rule is not", () => {
  const developer: RoleRule = {
    matchType: "email",
    matchValue: "dev@example.com",
    role: "developer",
    attemptsPerDay: 0,
    expiresAt: null,
  };
  const expired: RoleRule = {
    ...developer,
    matchValue: "old@example.com",
    expiresAt: new Date("2020-01-01T00:00:00Z"),
  };
  assert.equal(isDeveloper([developer], "dev@example.com", undefined, now), true);
  assert.equal(resolveAttempts([developer], "dev@example.com", undefined, 3, now), 3);
  assert.equal(isDeveloper([expired], "old@example.com", undefined, now), false);
});
