const SGT = "Asia/Singapore";

/** Calendar date in Singapore, YYYY-MM-DD. A day runs 00:00 to 24:00 SGT. */
export function sgtDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SGT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** The next 00:00 SGT, including when now is exactly midnight. */
export function nextSgtMidnight(now = new Date()): string {
  const [year, month, day] = sgtDay(now).split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day));
  next.setUTCDate(next.getUTCDate() + 1);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}T00:00:00+08:00`;
}
