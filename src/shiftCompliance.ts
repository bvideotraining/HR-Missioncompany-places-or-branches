import type {
  AttendanceEventType,
  ShiftScheduleRecord,
  UserRecord,
  WeekDayCode,
} from './types';

export type ShiftComplianceStatus =
  | 'ON_TIME'
  | 'LATE'
  | 'EARLY_LEAVE'
  | 'OVERTIME'
  | 'OFF_DAY'
  | 'UNSCHEDULED';

export interface ShiftComplianceResult {
  shift: ShiftScheduleRecord | null;
  shiftId: string | null;
  shiftCode: string | null;
  shiftStatus: ShiftComplianceStatus;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
}

const WEEKDAY_MAP: Record<string, WeekDayCode> = {
  Sun: 'SUN',
  Mon: 'MON',
  Tue: 'TUE',
  Wed: 'WED',
  Thu: 'THU',
  Fri: 'FRI',
  Sat: 'SAT',
};

const OVERTIME_THRESHOLD_MIN = 15;

/**
 * Extracts Cairo local weekday and minutes-from-midnight accurately across DST shifts.
 */
function getCairoLocalParts(isoOrDate: string | Date): {
  weekday: WeekDayCode;
  minutesOfDay: number;
} {
  const date = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(safeDate);

  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Sun';
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');

  return {
    weekday: WEEKDAY_MAP[weekdayStr] ?? 'SUN',
    minutesOfDay: hour * 60 + minute,
  };
}

function parseTimeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => Number(n));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

function previousWeekday(day: WeekDayCode): WeekDayCode {
  const order: WeekDayCode[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const idx = order.indexOf(day);
  return order[(idx + 6) % 7];
}

/**
 * Resolves the effective active shift schedule for an employee:
 * 1) Active employee-specific override
 * 2) Active department-level schedule
 */
export function resolveShiftForEmployee(
  employee: UserRecord | null | undefined,
  shiftSchedules: ShiftScheduleRecord[] = []
): ShiftScheduleRecord | null {
  if (!employee) return null;
  const empShift = shiftSchedules.find(
    (s) => s.isActive && s.targetType === 'EMPLOYEE' && s.employeeId === employee.id
  );
  if (empShift) return empShift;

  if (employee.departmentCode) {
    const deptShift = shiftSchedules.find(
      (s) =>
        s.isActive &&
        s.targetType === 'DEPARTMENT' &&
        (s.departmentCode ?? '').toUpperCase() === employee.departmentCode.toUpperCase()
    );
    if (deptShift) return deptShift;
  }

  return null;
}

/**
 * Evaluates a check-in or check-out timestamp (Africa/Cairo) against the employee's
 * assigned shift schedule using zero extra Firestore reads.
 */
export function evaluateShiftCompliance(
  employee: UserRecord | null | undefined,
  shiftSchedules: ShiftScheduleRecord[],
  eventType: AttendanceEventType,
  timestampIso: string
): ShiftComplianceResult {
  const shift = resolveShiftForEmployee(employee, shiftSchedules);
  if (!shift) {
    return {
      shift: null,
      shiftId: null,
      shiftCode: null,
      shiftStatus: 'UNSCHEDULED',
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: 0,
    };
  }

  const { weekday, minutesOfDay } = getCairoLocalParts(timestampIso);
  const startMin = parseTimeToMinutes(shift.startTime);
  const endMin = parseTimeToMinutes(shift.endTime);

  // For overnight shifts (e.g., 22:00 -> 06:00), early-morning events belong to the previous shift day.
  const effectiveWeekday =
    shift.isOvernight && minutesOfDay <= endMin + 240 ? previousWeekday(weekday) : weekday;

  if (!shift.workingDays.includes(effectiveWeekday)) {
    return {
      shift,
      shiftId: shift.id,
      shiftCode: shift.code,
      shiftStatus: 'OFF_DAY',
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: 0,
    };
  }

  const adjustedNow =
    shift.isOvernight && minutesOfDay < startMin - 240 ? minutesOfDay + 1440 : minutesOfDay;
  const adjustedEnd = shift.isOvernight && endMin <= startMin ? endMin + 1440 : endMin;

  if (eventType === 'CHECK_IN') {
    const deadline = startMin + Math.max(0, shift.gracePeriodMin);
    if (adjustedNow > deadline) {
      return {
        shift,
        shiftId: shift.id,
        shiftCode: shift.code,
        shiftStatus: 'LATE',
        lateMinutes: Math.max(1, adjustedNow - startMin),
        earlyLeaveMinutes: 0,
        overtimeMinutes: 0,
      };
    }
    return {
      shift,
      shiftId: shift.id,
      shiftCode: shift.code,
      shiftStatus: 'ON_TIME',
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: 0,
    };
  }

  // CHECK_OUT evaluation
  if (adjustedNow < adjustedEnd) {
    return {
      shift,
      shiftId: shift.id,
      shiftCode: shift.code,
      shiftStatus: 'EARLY_LEAVE',
      lateMinutes: 0,
      earlyLeaveMinutes: Math.max(1, adjustedEnd - adjustedNow),
      overtimeMinutes: 0,
    };
  }

  const extraMin = adjustedNow - adjustedEnd;
  if (extraMin >= OVERTIME_THRESHOLD_MIN) {
    return {
      shift,
      shiftId: shift.id,
      shiftCode: shift.code,
      shiftStatus: 'OVERTIME',
      lateMinutes: 0,
      earlyLeaveMinutes: 0,
      overtimeMinutes: extraMin,
    };
  }

  return {
    shift,
    shiftId: shift.id,
    shiftCode: shift.code,
    shiftStatus: 'ON_TIME',
    lateMinutes: 0,
    earlyLeaveMinutes: 0,
    overtimeMinutes: 0,
  };
}

export function formatShiftStatusLabel(
  status: ShiftComplianceStatus | undefined | null,
  locale: 'ar' | 'en',
  details?: {
    lateMinutes?: number | null;
    earlyLeaveMinutes?: number | null;
    overtimeMinutes?: number | null;
  }
): string {
  switch (status) {
    case 'ON_TIME':
      return locale === 'ar' ? 'في الموعد' : 'On Time';
    case 'LATE': {
      const m = details?.lateMinutes ?? 0;
      return locale === 'ar'
        ? m > 0 ? `متأخر ${m} د` : 'متأخر'
        : m > 0 ? `Late ${m}m` : 'Late';
    }
    case 'EARLY_LEAVE': {
      const m = details?.earlyLeaveMinutes ?? 0;
      return locale === 'ar'
        ? m > 0 ? `انصراف مبكر ${m} د` : 'انصراف مبكر'
        : m > 0 ? `Early ${m}m` : 'Early Leave';
    }
    case 'OVERTIME': {
      const m = details?.overtimeMinutes ?? 0;
      return locale === 'ar'
        ? m > 0 ? `إضافي ${m} د` : 'عمل إضافي'
        : m > 0 ? `Overtime ${m}m` : 'Overtime';
    }
    case 'OFF_DAY':
      return locale === 'ar' ? 'يوم عطلة' : 'Off Day';
    case 'UNSCHEDULED':
      return locale === 'ar' ? 'بدون وردية' : 'No Shift';
    default:
      return locale === 'ar' ? 'غير محدد' : '—';
  }
}
