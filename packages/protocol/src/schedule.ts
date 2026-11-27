/**
 * Schedule computation with IANA timezones (default Asia/Seoul). Supported
 * schedule kinds: interval (minutes) and daily/weekly wall-clock times in a
 * timezone. next_due is stored in UTC alongside the timezone.
 */
export type ScheduleSpec =
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string /* HH:MM */ }
  | { kind: 'weekly'; time: string; weekdays: number[] /* 0=Sun */ };

export type MisfirePolicy = 'skip' | 'coalesce' | 'catch_up';

/** Offset (minutes) of `tz` from UTC at instant `utcMs`. */
export function tzOffsetMinutes(tz: string, utcMs: number): number {
  const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return Math.round((asUtc - utcMs) / 60000);
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Local wall-clock (y,m,d,hh,mm) in tz → UTC ms (handles DST by re-checking offset). */
function zonedToUtc(tz: string, y: number, m: number, d: number, hh: number, mm: number): number {
  const guess = Date.UTC(y, m, d, hh, mm);
  let off = tzOffsetMinutes(tz, guess);
  let utc = guess - off * 60000;
  const off2 = tzOffsetMinutes(tz, utc);
  if (off2 !== off) utc = guess - off2 * 60000;
  return utc;
}

export function nextDue(spec: ScheduleSpec, tz: string, afterMs: number): number {
  if (spec.kind === 'interval') return afterMs + Math.max(1, spec.minutes) * 60000;
  const [hh, mm] = spec.time.split(':').map(Number);
  const off = tzOffsetMinutes(tz, afterMs);
  const local = new Date(afterMs + off * 60000);
  for (let i = 0; i < 9; i++) {
    const y = local.getUTCFullYear(), m = local.getUTCMonth(), d = local.getUTCDate() + i;
    const cand = zonedToUtc(tz, y, m, d, hh, mm);
    if (cand <= afterMs) continue;
    if (spec.kind === 'weekly') {
      const wd = new Date(Date.UTC(y, m, d)).getUTCDay();
      if (!spec.weekdays.includes(wd)) continue;
    }
    return cand;
  }
  throw new Error('no next due found');
}

/** Returns the due instants to run now given misfire policy (bounded). */
export function dueRuns(spec: ScheduleSpec, tz: string, storedNextDue: number, nowMs: number, policy: MisfirePolicy, maxCatchUp = 5): { runs: number[]; next: number } {
  if (storedNextDue > nowMs) return { runs: [], next: storedNextDue };
  const missed: number[] = [];
  let cur = storedNextDue;
  let guard = 0;
  while (cur <= nowMs && guard < 1000) {
    missed.push(cur);
    cur = nextDue(spec, tz, cur);
    guard++;
  }
  let runs: number[];
  if (policy === 'skip') runs = missed.length && nowMs - missed[missed.length - 1] < 120_000 ? [missed[missed.length - 1]] : [];
  else if (policy === 'coalesce') runs = [missed[missed.length - 1]];
  else runs = missed.slice(-maxCatchUp);
  return { runs, next: cur };
}
