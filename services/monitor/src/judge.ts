import { HEARTBEAT_STALE_SEC, HOLIDAYS_COVER_UNTIL_YEAR, TICK_JOBS, kstDate } from '@alarmops/core';
import type { HeartbeatRow, Problem } from './types.js';

/** `lastFinishedAt` older than this is stale (D-10, D-44: more than 3 minutes). */
export const STALE_MS = HEARTBEAT_STALE_SEC * 1000;
/** "ERROR 연속": this many failed runs in a row. The tick runs every minute, so 3 = about 3 minutes of failing. */
export const CONSECUTIVE_ERRORS = 3;
/** The warning starts this many days before the last day the holiday list covers. */
export const HOLIDAY_WARN_DAYS = 30;
export const HOLIDAY_STATE_NAME = 'holiday-data';

/** Jobs that must finish every minute. `retention` runs once a day (D-45): never stale, only its failures count. */
const EVERY_MINUTE = TICK_JOBS.filter((j) => j !== 'retention');

/**
 * D-44 judgment, per heartbeat name, from rows whose ages the database computed.
 * Problem when: notify is DEGRADED, or a job that runs every minute has no row / never finished / finished more than
 * 3 minutes ago, or the last status is ERROR and failures in a row >= 3. One problem per name; the reasons that apply are joined.
 */
export function judgeHeartbeats(rows: readonly HeartbeatRow[]): Problem[] {
  const out: Problem[] = [];
  for (const name of TICK_JOBS) {
    const r = rows.find((x) => x.name === name);
    const reasons: string[] = [];
    if (name === 'notify' && r?.lastStatus === 'DEGRADED') reasons.push('DEGRADED: 만기가 된 SEV-1 호출이 시도되지 않았거나 문자·전화 업체에 부분 장애가 있습니다');
    if (r && r.lastStatus === 'ERROR' && r.consecutiveFailures >= CONSECUTIVE_ERRORS) reasons.push(`오류가 ${r.consecutiveFailures}회 연속으로 났습니다`);
    if ((EVERY_MINUTE as readonly string[]).includes(name) && (!r || r.finishedAgeMs === null || r.finishedAgeMs > STALE_MS)) {
      reasons.push(!r ? '하트비트 기록이 없습니다(틱이 한 번도 돌지 않았거나 행이 지워졌습니다)' : r.finishedAgeMs === null ? '끝난 기록이 없습니다' : `마지막 완료가 ${Math.floor(r.finishedAgeMs / 60_000)}분 전입니다(3분 넘게 멈춤)`);
    }
    if (reasons.length) out.push({ name, reason: reasons.join('; ') });
  }
  return out;
}

const dayNumber = (ymd: string): number => Math.floor(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / 86_400_000);

/** `holiday-data`: the list in koreanHolidays.ts ends on 12-31 of its last year; warn 30 days before (KST date) and after. */
export function judgeHolidayData(now: Date, coverUntilYear: number = HOLIDAYS_COVER_UNTIL_YEAR): Problem | null {
  const last = `${coverUntilYear}-12-31`;
  const daysLeft = dayNumber(last) - dayNumber(kstDate(now));
  if (daysLeft > HOLIDAY_WARN_DAYS) return null;
  return {
    name: HOLIDAY_STATE_NAME,
    reason: daysLeft >= 0
      ? `공휴일 데이터(koreanHolidays.ts)가 ${last}에 끝납니다(${daysLeft}일 남음). 다음 해 데이터를 넣어야 10시 요약의 업무일 판정이 맞습니다`
      : `공휴일 데이터(koreanHolidays.ts)가 ${last}에 끝났습니다. 지금은 평일이 모두 업무일로 처리됩니다`,
  };
}
