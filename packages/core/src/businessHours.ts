/**
 * D-72: SEV-4 and SEV-5 are paged only in business hours. The window is the one of D-46 (digest.ts): weekdays
 * 09:00-18:00 KST, Korean public holidays excluded (koreanHolidays.ts). 09:00:00 is inside, 18:00:00 is outside.
 * Pure functions of the clock.
 *
 * Past `HOLIDAYS_COVER_UNTIL_YEAR` the holiday list has no entries, so every weekday counts as a business day. That is
 * the fallback (it never throws); `onWarn` is called so the caller can log it.
 */
import { isBusinessDay } from './digest.js';
import { HOLIDAYS_COVER_UNTIL_YEAR, KOREAN_HOLIDAYS } from './koreanHolidays.js';
import { kstDay } from './retention.js';
import type { Severity } from './types.js';

export const BUSINESS_START_HOUR_KST = 9;
export const BUSINESS_END_HOUR_KST = 18;
/** Severities that are paged only in business hours (D-72). */
export const BUSINESS_HOURS_ONLY_SEVERITIES: readonly Severity[] = ['SEV_4', 'SEV_5'];

const KST_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

export interface BusinessHoursOpts {
  holidays?: ReadonlySet<string>;
  /** Called when `now` is past the last year of the holiday list (weekdays only is used instead). Default: one console.warn per process. */
  onWarn?: (message: string) => void;
}

let warnedOnce = false;
const defaultWarn = (message: string): void => { if (!warnedOnce) { warnedOnce = true; console.warn(message); } };

function checkCoverage(now: Date, o: BusinessHoursOpts): void {
  if (o.holidays) return; // the caller brought its own list
  const year = Number(kstDay(now).slice(0, 4));
  if (year > HOLIDAYS_COVER_UNTIL_YEAR) (o.onWarn ?? defaultWarn)(`holiday list covers until ${HOLIDAYS_COVER_UNTIL_YEAR}; business hours use weekdays only for ${year}`);
}

/** The instant of 09:00 KST on a KST calendar day ('YYYY-MM-DD'). */
const startOf = (day: string): Date => new Date(new Date(`${day}T00:00:00Z`).getTime() + BUSINESS_START_HOUR_KST * 3_600_000 - KST_MS);

export function isBusinessHours(now: Date, o: BusinessHoursOpts = {}): boolean {
  checkCoverage(now, o);
  const holidays = o.holidays ?? KOREAN_HOLIDAYS;
  const hour = new Date(now.getTime() + KST_MS).getUTCHours();
  return isBusinessDay(kstDay(now), holidays) && hour >= BUSINESS_START_HOUR_KST && hour < BUSINESS_END_HOUR_KST;
}

/** `now` itself when it is inside business hours, else the next 09:00 KST of a business day. */
export function nextBusinessHoursStart(now: Date, o: BusinessHoursOpts = {}): Date {
  if (isBusinessHours(now, o)) return now;
  const holidays = o.holidays ?? KOREAN_HOLIDAYS;
  let day = kstDay(now);
  // Today's 09:00 is still ahead only when today is a business day and it is before 09:00.
  const beforeStart = isBusinessDay(day, holidays) && now.getTime() < startOf(day).getTime();
  if (beforeStart) return startOf(day);
  for (let i = 0; i < 400; i++) {
    day = new Date(new Date(`${day}T00:00:00Z`).getTime() + DAY_MS).toISOString().slice(0, 10);
    if (isBusinessDay(day, holidays)) return startOf(day);
  }
  return startOf(day); // unreachable with a sane list; never throws
}

/** D-72: until when a page of this severity must wait, or null when it may go now (SEV-1..3, or business hours). */
export function offHoursHold(severity: Severity, now: Date, o: BusinessHoursOpts = {}): Date | null {
  if (!BUSINESS_HOURS_ONLY_SEVERITIES.includes(severity)) return null;
  if (isBusinessHours(now, o)) return null;
  return nextBusinessHoursStart(now, o);
}
