import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  Download,
  Pause,
  Play,
  Radio,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  AppLocale,
  AttendanceEvent,
  BranchRecord,
  DepartmentRecord,
  LiveEmployeeState,
  MissionRecord,
  MissionStatus,
  ShiftScheduleRecord,
  UserRecord,
  WorkerCategoryPolicy,
} from '../types';
import { STATUS_LABELS, formatDateTime } from '../i18n';
import type { NavViewId } from '../permissions';
import { formatShiftStatusLabel } from '../shiftCompliance';

interface ExecutiveDashboardViewProps {
  locale: AppLocale;
  users: UserRecord[];
  departments: DepartmentRecord[];
  branches: BranchRecord[];
  categories: WorkerCategoryPolicy[];
  shiftSchedules: ShiftScheduleRecord[];
  missions: MissionRecord[];
  attendance: AttendanceEvent[];
  livePositions: LiveEmployeeState[];
  telemetryRunning: boolean;
  onToggleTelemetry: () => void;
  onNavigate: (view: NavViewId) => void;
}

type RangeKey = 'TODAY' | '7D' | '30D' | 'ALL';
type DeptSortKey = 'compliance' | 'headcount' | 'late' | 'missions';

const CAIRO_DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const CAIRO_LABEL_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  month: 'short',
  day: '2-digit',
});

function toCairoDayKey(iso: string): string {
  try {
    return CAIRO_DAY_FMT.format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function getCairoDayKeys(days: number): string[] {
  const keys: string[] = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    keys.push(CAIRO_DAY_FMT.format(d));
  }
  return keys;
}

function getRangeCutoffIso(range: RangeKey): string | null {
  if (range === 'ALL') return null;
  const now = new Date();
  if (range === 'TODAY') {
    const todayKey = CAIRO_DAY_FMT.format(now);
    return `${todayKey}T00:00:00.000Z`;
  }
  const days = range === '7D' ? 7 : 30;
  return new Date(now.getTime() - days * 86400000).toISOString();
}

const MISSION_PIPELINE_ORDER: Array<{ status: MissionStatus; color: string }> = [
  { status: 'PENDING_APPROVAL', color: '#D97706' },
  { status: 'APPROVED', color: '#2563EB' },
  { status: 'EN_ROUTE', color: '#0284C7' },
  { status: 'ARRIVED', color: '#0D9488' },
  { status: 'IN_PROGRESS', color: '#0F4C81' },
  { status: 'COMPLETED', color: '#15803D' },
  { status: 'CANCELLED', color: '#94A3B8' },
  { status: 'REJECTED', color: '#B91C1C' },
];

export function ExecutiveDashboardView({
  locale,
  users,
  departments,
  branches,
  categories,
  shiftSchedules,
  missions,
  attendance,
  livePositions,
  telemetryRunning,
  onToggleTelemetry,
  onNavigate,
}: ExecutiveDashboardViewProps) {
  const isAr = locale === 'ar';
  const [range, setRange] = useState<RangeKey>('7D');
  const [deptSort, setDeptSort] = useState<DeptSortKey>('headcount');

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.code, c])), [categories]);

  const cutoffIso = useMemo(() => getRangeCutoffIso(range), [range]);

  const filteredAttendance = useMemo(() => {
    if (!cutoffIso) return attendance;
    if (range === 'TODAY') {
      const todayKey = CAIRO_DAY_FMT.format(new Date());
      return attendance.filter((a) => toCairoDayKey(a.recordedAtServer) === todayKey);
    }
    return attendance.filter((a) => a.recordedAtServer >= cutoffIso);
  }, [attendance, cutoffIso, range]);

  const filteredMissions = useMemo(() => {
    if (!cutoffIso) return missions;
    if (range === 'TODAY') {
      const todayKey = CAIRO_DAY_FMT.format(new Date());
      return missions.filter((m) => toCairoDayKey(m.scheduledStartAt || '') === todayKey);
    }
    return missions.filter((m) => (m.scheduledStartAt || '') >= cutoffIso);
  }, [missions, cutoffIso, range]);

  const kpis = useMemo(() => {
    const activeUsers = users.filter((u) => u.status === 'ACTIVE');
    const pendingUsers = users.filter((u) => u.status === 'PENDING_APPROVAL').length;
    const onlineCount = livePositions.length;
    const onlinePct =
      activeUsers.length > 0 ? Math.min(100, Math.round((onlineCount / activeUsers.length) * 100)) : 0;

    let onTime = 0;
    let overtime = 0;
    let late = 0;
    let earlyLeave = 0;
    let serverVerified = 0;
    let flagged = 0;
    let mockDetected = 0;
    let severeWeather = 0;

    for (const a of filteredAttendance) {
      if (a.shiftStatus === 'ON_TIME') onTime++;
      else if (a.shiftStatus === 'OVERTIME') overtime++;
      else if (a.shiftStatus === 'LATE') late++;
      else if (a.shiftStatus === 'EARLY_LEAVE') earlyLeave++;

      if (a.verificationSource === 'SERVER_VERIFIED') serverVerified++;
      if (a.syncState === 'FLAGGED') flagged++;
      if (a.isMockLocation) mockDetected++;
      if (a.weather.isSevereAlert) severeWeather++;
    }

    const evaluatedShifts = onTime + overtime + late + earlyLeave;
    const compliancePct =
      evaluatedShifts > 0 ? Math.round(((onTime + overtime) / evaluatedShifts) * 100) : null;

    const totalAtt = filteredAttendance.length;
    const trustPct = totalAtt > 0 ? Math.round((serverVerified / totalAtt) * 100) : null;

    const activeMissions = filteredMissions.filter((m) =>
      ['APPROVED', 'EN_ROUTE', 'ARRIVED', 'IN_PROGRESS'].includes(m.status)
    ).length;
    const pendingMissions = filteredMissions.filter((m) => m.status === 'PENDING_APPROVAL').length;
    const completedMissions = filteredMissions.filter((m) => m.status === 'COMPLETED').length;
    const nonCancelledMissions = filteredMissions.filter(
      (m) => m.status !== 'CANCELLED' && m.status !== 'REJECTED'
    ).length;
    const completionPct =
      nonCancelledMissions > 0
        ? Math.round((completedMissions / nonCancelledMissions) * 100)
        : null;

    const activeBranches = branches.filter((b) => b.isActive).length;
    const activeShifts = shiftSchedules.filter((s) => s.isActive).length;

    return {
      totalActiveUsers: activeUsers.length,
      pendingUsers,
      onlineCount,
      onlinePct,
      onTime,
      overtime,
      late,
      earlyLeave,
      evaluatedShifts,
      compliancePct,
      serverVerified,
      flagged,
      mockDetected,
      severeWeather,
      totalAtt,
      trustPct,
      activeMissions,
      pendingMissions,
      completedMissions,
      completionPct,
      activeBranches,
      activeShifts,
    };
  }, [users, livePositions, filteredAttendance, filteredMissions, branches, shiftSchedules]);

  // 7-day Cairo local stacked attendance chart
  const dailySeries = useMemo(() => {
    const days = range === '30D' ? 14 : 7;
    const keys = getCairoDayKeys(days);
    const buckets = new Map<
      string,
      { dayKey: string; label: string; onTime: number; late: number; earlyLeave: number; other: number }
    >();

    for (const k of keys) {
      const labelDate = new Date(`${k}T12:00:00Z`);
      const label = isNaN(labelDate.getTime())
        ? k.slice(5)
        : CAIRO_LABEL_FMT.format(labelDate);
      buckets.set(k, { dayKey: k, label, onTime: 0, late: 0, earlyLeave: 0, other: 0 });
    }

    for (const a of attendance) {
      const k = toCairoDayKey(a.recordedAtServer);
      const b = buckets.get(k);
      if (!b) continue;
      if (a.shiftStatus === 'ON_TIME' || a.shiftStatus === 'OVERTIME') b.onTime++;
      else if (a.shiftStatus === 'LATE') b.late++;
      else if (a.shiftStatus === 'EARLY_LEAVE') b.earlyLeave++;
      else b.other++;
    }

    const rows = Array.from(buckets.values());
    const maxTotal = Math.max(
      1,
      ...rows.map((r) => r.onTime + r.late + r.earlyLeave + r.other)
    );
    return { rows, maxTotal };
  }, [attendance, range]);

  // Mission pipeline breakdown
  const missionPipeline = useMemo(() => {
    const counts = new Map<MissionStatus, number>();
    for (const m of filteredMissions) {
      counts.set(m.status, (counts.get(m.status) ?? 0) + 1);
    }
    const total = Math.max(1, filteredMissions.length);
    return MISSION_PIPELINE_ORDER.map((item) => {
      const count = counts.get(item.status) ?? 0;
      return {
        ...item,
        count,
        pct: Math.round((count / total) * 100),
      };
    });
  }, [filteredMissions]);

  // Department compliance table
  const deptRows = useMemo(() => {
    const map = new Map<
      string,
      {
        code: string;
        nameAr: string;
        nameEn: string;
        headcount: number;
        online: number;
        activeMissions: number;
        completedMissions: number;
        late: number;
        compliant: number;
        evaluated: number;
      }
    >();

    for (const d of departments) {
      map.set(d.code, {
        code: d.code,
        nameAr: d.nameAr,
        nameEn: d.nameEn,
        headcount: 0,
        online: 0,
        activeMissions: 0,
        completedMissions: 0,
        late: 0,
        compliant: 0,
        evaluated: 0,
      });
    }

    const ensureDept = (u: UserRecord | undefined) => {
      const code = u?.departmentCode || 'UNASSIGNED';
      let entry = map.get(code);
      if (!entry) {
        entry = {
          code,
          nameAr: u?.departmentNameAr || 'غير مصنف',
          nameEn: u?.departmentNameEn || 'Unassigned',
          headcount: 0,
          online: 0,
          activeMissions: 0,
          completedMissions: 0,
          late: 0,
          compliant: 0,
          evaluated: 0,
        };
        map.set(code, entry);
      }
      return entry;
    };

    for (const u of users) {
      if (u.status !== 'ACTIVE') continue;
      ensureDept(u).headcount++;
    }

    for (const p of livePositions) {
      ensureDept(userMap.get(p.employeeId)).online++;
    }

    for (const m of filteredMissions) {
      const row = ensureDept(userMap.get(m.employeeId));
      if (m.status === 'COMPLETED') row.completedMissions++;
      else if (['APPROVED', 'EN_ROUTE', 'ARRIVED', 'IN_PROGRESS'].includes(m.status)) {
        row.activeMissions++;
      }
    }

    for (const a of filteredAttendance) {
      const row = ensureDept(userMap.get(a.userId));
      if (a.shiftStatus === 'ON_TIME' || a.shiftStatus === 'OVERTIME') {
        row.compliant++;
        row.evaluated++;
      } else if (a.shiftStatus === 'LATE') {
        row.late++;
        row.evaluated++;
      } else if (a.shiftStatus === 'EARLY_LEAVE') {
        row.evaluated++;
      }
    }

    const list = Array.from(map.values())
      .filter((r) => r.headcount > 0 || r.activeMissions > 0 || r.evaluated > 0)
      .map((r) => ({
        ...r,
        compliancePct: r.evaluated > 0 ? Math.round((r.compliant / r.evaluated) * 100) : null,
      }));

    list.sort((a, b) => {
      if (deptSort === 'compliance') return (b.compliancePct ?? -1) - (a.compliancePct ?? -1);
      if (deptSort === 'late') return b.late - a.late;
      if (deptSort === 'missions') {
        return b.activeMissions + b.completedMissions - (a.activeMissions + a.completedMissions);
      }
      return b.headcount - a.headcount;
    });

    return list;
  }, [departments, users, livePositions, filteredMissions, filteredAttendance, userMap, deptSort]);

  // Watchlist of recent flagged / mock / severe weather events
  const watchlist = useMemo(() => {
    return filteredAttendance
      .filter((a) => a.syncState === 'FLAGGED' || a.isMockLocation || a.weather.isSevereAlert)
      .slice(0, 6);
  }, [filteredAttendance]);

  const handleExportExecutiveCsv = () => {
    const header = [
      'department_code',
      'department_name',
      'active_headcount',
      'live_online',
      'active_missions',
      'completed_missions',
      'late_events',
      'compliance_pct',
    ];
    const rows = deptRows.map((d) =>
      [
        d.code,
        `"${(isAr ? d.nameAr : d.nameEn).replace(/"/g, '""')}"`,
        d.headcount,
        d.online,
        d.activeMissions,
        d.completedMissions,
        d.late,
        d.compliancePct ?? '',
      ].join(',')
    );
    const blob = new Blob([[header.join(','), ...rows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fieldmission_executive_summary_${range.toLowerCase()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const rangeOptions: Array<{ id: RangeKey; label: string }> = [
    { id: 'TODAY', label: isAr ? 'اليوم' : 'Today' },
    { id: '7D', label: isAr ? '7 أيام' : '7 Days' },
    { id: '30D', label: isAr ? '30 يوماً' : '30 Days' },
    { id: 'ALL', label: isAr ? 'الكل' : 'All Loaded' },
  ];

  return (
    <div className="space-y-5">
      {/* Control Strip: Date Range, Live Stream Toggle, Export */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {rangeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`whitespace-nowrap rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  range === opt.id
                    ? 'bg-white text-[#0F4C81] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onToggleTelemetry}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              telemetryRunning
                ? 'border-emerald-200 bg-emerald-50 text-[#15803D] hover:bg-emerald-100'
                : 'border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            <span>
              {telemetryRunning
                ? isAr
                  ? 'البث المباشر نشط'
                  : 'Live Sync Active'
                : isAr
                  ? 'البث المباشر متوقف'
                  : 'Live Sync Paused'}
            </span>
            {telemetryRunning ? (
              <Pause className="ms-0.5 h-3 w-3" />
            ) : (
              <Play className="ms-0.5 h-3 w-3" />
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={handleExportExecutiveCsv}
          disabled={deptRows.length === 0}
          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          {isAr ? 'تصدير ملخص الأقسام (CSV)' : 'Export Dept Summary (CSV)'}
        </button>
      </div>

      {/* Primary Executive KPI Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {isAr ? 'نسبة التواجد الميداني' : 'Live Field Presence'}
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
              {kpis.onlineCount}
              <span className="text-base font-normal text-slate-400">
                /{kpis.totalActiveUsers}
              </span>
            </span>
            <span className="font-mono text-xs font-semibold text-[#0F4C81] tabular-nums">
              {kpis.onlinePct}%
            </span>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-[#0F4C81] transition-all"
              style={{ width: `${kpis.onlinePct}%` }}
            />
          </div>
          <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {kpis.activeBranches} {isAr ? 'موقع نشط' : 'active sites'}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
            >
              {isAr ? 'الخريطة' : 'Live Map'}
              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {isAr ? 'الالتزام بالورديات' : 'Shift Compliance Rate'}
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold tracking-tight tabular-nums ${
                kpis.compliancePct === null
                  ? 'text-slate-400'
                  : kpis.compliancePct >= 85
                    ? 'text-[#15803D]'
                    : kpis.compliancePct >= 65
                      ? 'text-[#B45309]'
                      : 'text-[#B91C1C]'
              }`}
            >
              {kpis.compliancePct !== null ? `${kpis.compliancePct}%` : '—'}
            </span>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              {kpis.activeShifts} {isAr ? 'وردية' : 'shifts'}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
            <span>
              {isAr ? 'في الموعد' : 'On time'}: <strong className="text-[#15803D]">{kpis.onTime + kpis.overtime}</strong>
            </span>
            <span>
              {isAr ? 'تأخير' : 'Late'}: <strong className="text-[#B45309]">{kpis.late}</strong>
            </span>
            <span>
              {isAr ? 'انصراف مبكر' : 'Early'}: <strong className="text-slate-800">{kpis.earlyLeave}</strong>
            </span>
          </div>
          <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {kpis.evaluatedShifts} {isAr ? 'حدث مقيّم' : 'evaluated events'}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('attendance')}
              className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
            >
              {isAr ? 'السجل' : 'Ledger'}
              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {isAr ? 'معدل إنجاز المهام' : 'Mission Completion Rate'}
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
              {kpis.completionPct !== null ? `${kpis.completionPct}%` : '—'}
            </span>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              {kpis.completedMissions} {isAr ? 'مكتملة' : 'done'}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
            <span>
              {isAr ? 'نشطة' : 'Active'}: <strong className="text-[#0F4C81]">{kpis.activeMissions}</strong>
            </span>
            <span>
              {isAr ? 'معلقة للاعتماد' : 'Pending'}:{' '}
              <strong className={kpis.pendingMissions > 0 ? 'text-[#B45309]' : 'text-slate-700'}>
                {kpis.pendingMissions}
              </strong>
            </span>
          </div>
          <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {kpis.pendingUsers > 0
                ? isAr
                  ? `${kpis.pendingUsers} حساب بانتظار التفعيل`
                  : `${kpis.pendingUsers} pending account(s)`
                : isAr
                  ? 'لا توجد حسابات معلقة'
                  : 'All accounts reviewed'}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('missions')}
              className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
            >
              {isAr ? 'المهام' : 'Missions'}
              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {isAr ? 'موثوقية التحقق والطقس' : 'Verification & Risk Signals'}
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tracking-tight text-slate-900 tabular-nums">
              {kpis.trustPct !== null ? `${kpis.trustPct}%` : '—'}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#15803D]">
              <ShieldCheck className="h-3.5 w-3.5" />
              {isAr ? 'موثق' : 'Verified'}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
            <span>
              {isAr ? 'موسوم' : 'Flagged'}:{' '}
              <strong className={kpis.flagged > 0 ? 'text-[#B91C1C]' : 'text-slate-700'}>
                {kpis.flagged}
              </strong>
            </span>
            <span>
              GPS: <strong className={kpis.mockDetected > 0 ? 'text-[#B91C1C]' : 'text-slate-700'}>{kpis.mockDetected}</strong>
            </span>
            <span>
              {isAr ? 'طقس' : 'Weather'}:{' '}
              <strong className={kpis.severeWeather > 0 ? 'text-[#B91C1C]' : 'text-slate-700'}>
                {kpis.severeWeather}
              </strong>
            </span>
          </div>
          <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {kpis.serverVerified}/{kpis.totalAtt} {isAr ? 'موثق بالخادم' : 'server-verified'}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="inline-flex items-center gap-1 font-medium text-[#0F4C81] hover:underline"
            >
              {isAr ? 'التدقيق' : 'Audit'}
              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
            </button>
          </div>
        </div>
      </div>

      {/* Charts Row: Attendance Trend + Mission Pipeline */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Stacked Daily Shift Compliance Chart (SVG, zero external library) */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {isAr ? 'اتجاه الالتزام بالحضور والورديات' : 'Attendance & Shift Compliance Trend'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {isAr
                  ? `آخر ${dailySeries.rows.length} أيام بتوقيت القاهرة (Africa/Cairo)`
                  : `Last ${dailySeries.rows.length} days · Africa/Cairo local time`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-[#15803D]" />
                {isAr ? 'في الموعد / إضافي' : 'On Time / OT'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-[#D97706]" />
                {isAr ? 'تأخير' : 'Late'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-[#B91C1C]" />
                {isAr ? 'انصراف مبكر' : 'Early Leave'}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-slate-300" />
                {isAr ? 'أخرى' : 'Other'}
              </span>
            </div>
          </div>

          <div className="mt-5 h-[220px] w-full">
            <svg
              viewBox={`0 0 ${Math.max(420, dailySeries.rows.length * 56)} 200`}
              className="h-full w-full"
              role="img"
              aria-label={isAr ? 'رسم بياني للالتزام بالحضور' : 'Attendance compliance bar chart'}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
                const y = 165 - pct * 140;
                const val = Math.round(dailySeries.maxTotal * pct);
                return (
                  <g key={pct}>
                    <line
                      x1="34"
                      x2={Math.max(410, dailySeries.rows.length * 56 - 8)}
                      y1={y}
                      y2={y}
                      stroke="#E2E8F0"
                      strokeDasharray={pct === 0 ? undefined : '3 3'}
                    />
                    <text
                      x="26"
                      y={y + 4}
                      textAnchor="end"
                      fontSize="10"
                      fill="#64748B"
                      fontFamily="monospace"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {dailySeries.rows.map((r, idx) => {
                const totalWidth = Math.max(420, dailySeries.rows.length * 56) - 46;
                const step = totalWidth / dailySeries.rows.length;
                const barW = Math.min(34, step * 0.58);
                const x = 38 + idx * step + (step - barW) / 2;
                const scale = (v: number) => (v / dailySeries.maxTotal) * 140;

                const hOn = scale(r.onTime);
                const hLate = scale(r.late);
                const hEarly = scale(r.earlyLeave);
                const hOther = scale(r.other);

                let currY = 165;
                const yOn = (currY -= hOn);
                const yLate = (currY -= hLate);
                const yEarly = (currY -= hEarly);
                const yOther = (currY -= hOther);
                const total = r.onTime + r.late + r.earlyLeave + r.other;

                return (
                  <g key={r.dayKey}>
                    <title>
                      {`${r.label}: ${total} total (${r.onTime} on time/OT, ${r.late} late, ${r.earlyLeave} early, ${r.other} other)`}
                    </title>
                    {hOn > 0 && (
                      <rect x={x} y={yOn} width={barW} height={hOn} fill="#15803D" rx="2" />
                    )}
                    {hLate > 0 && (
                      <rect x={x} y={yLate} width={barW} height={hLate} fill="#D97706" rx="1" />
                    )}
                    {hEarly > 0 && (
                      <rect x={x} y={yEarly} width={barW} height={hEarly} fill="#B91C1C" rx="1" />
                    )}
                    {hOther > 0 && (
                      <rect x={x} y={yOther} width={barW} height={hOther} fill="#CBD5E1" rx="2" />
                    )}
                    <text
                      x={x + barW / 2}
                      y="184"
                      textAnchor="middle"
                      fontSize="10"
                      fill="#64748B"
                    >
                      {r.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </div>

        {/* Mission Status Pipeline */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {isAr ? 'توزيع حالات المهام' : 'Mission Status Pipeline'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {filteredMissions.length} {isAr ? 'مهمة في النطاق المختار' : 'missions in selected range'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('missionsRegistered')}
              className="text-xs font-medium text-[#0F4C81] hover:underline"
            >
              {isAr ? 'عرض الكل' : 'View Sheet'}
            </button>
          </div>

          <div className="mt-4 space-y-2.5">
            {missionPipeline.map((row) => (
              <div key={row.status} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700">
                    {STATUS_LABELS[row.status][locale]}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {row.count} ({row.pct}%)
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${row.pct}%`, backgroundColor: row.color }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom Row: Department Compliance Table + Flagged/Weather Watchlist */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {isAr ? 'أداء والتزام الأقسام' : 'Department Performance & Compliance'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {isAr
                  ? 'محسوب محلياً من البيانات المحمّلة دون قراءات إضافية'
                  : 'Computed locally from synced workspace records (0 extra reads)'}
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <ArrowUpDown className="h-3.5 w-3.5" />
              <select
                value={deptSort}
                onChange={(e) => setDeptSort(e.target.value as DeptSortKey)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
              >
                <option value="headcount">{isAr ? 'العدد' : 'Headcount'}</option>
                <option value="compliance">{isAr ? 'نسبة الالتزام' : 'Compliance %'}</option>
                <option value="late">{isAr ? 'التأخير' : 'Late Events'}</option>
                <option value="missions">{isAr ? 'المهام' : 'Missions'}</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 text-start">{isAr ? 'القسم' : 'Department'}</th>
                  <th className="px-3 py-2.5 text-end">{isAr ? 'الموظفون' : 'Staff'}</th>
                  <th className="px-3 py-2.5 text-end">{isAr ? 'متصل' : 'Live'}</th>
                  <th className="px-3 py-2.5 text-end">{isAr ? 'مهام' : 'Missions'}</th>
                  <th className="px-3 py-2.5 text-end">{isAr ? 'تأخير' : 'Late'}</th>
                  <th className="px-4 py-2.5 text-end">{isAr ? 'الالتزام' : 'Compliance'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {deptRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      {isAr ? 'لا توجد بيانات أقسام متاحة.' : 'No department metrics available.'}
                    </td>
                  </tr>
                ) : (
                  deptRows.map((d) => (
                    <tr key={d.code} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">
                          {isAr ? d.nameAr : d.nameEn}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">{d.code}</div>
                      </td>
                      <td className="px-3 py-2.5 text-end font-mono text-slate-700">{d.headcount}</td>
                      <td className="px-3 py-2.5 text-end font-mono text-[#0F4C81]">{d.online}</td>
                      <td className="px-3 py-2.5 text-end font-mono text-slate-700">
                        {d.activeMissions} / {d.completedMissions}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-end font-mono ${
                          d.late > 0 ? 'font-semibold text-[#B45309]' : 'text-slate-400'
                        }`}
                      >
                        {d.late}
                      </td>
                      <td className="px-4 py-2.5 text-end font-mono font-semibold">
                        <span
                          className={
                            d.compliancePct === null
                              ? 'text-slate-400'
                              : d.compliancePct >= 85
                                ? 'text-[#15803D]'
                                : d.compliancePct >= 65
                                  ? 'text-[#B45309]'
                                  : 'text-[#B91C1C]'
                          }
                        >
                          {d.compliancePct !== null ? `${d.compliancePct}%` : '—'}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Watchlist: Flagged & Severe Weather Events */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {isAr ? 'قائمة المراجعة والتنبيهات' : 'Risk & Alert Watchlist'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {isAr
                  ? 'الأحداث الموسومة، المواقع الوهمية، والطقس القاسي'
                  : 'Flagged check-ins, mock GPS & severe weather'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('attendance')}
              className="text-xs font-medium text-[#0F4C81] hover:underline"
            >
              {isAr ? 'فتح السجل' : 'Open Ledger'}
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {watchlist.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-5 py-12 text-center">
                <CheckCircle2 className="h-7 w-7 text-[#15803D]/70" />
                <div className="mt-2 text-xs font-medium text-slate-700">
                  {isAr
                    ? 'لا توجد مخالفات أو تنبيهات طقس قاسية في النطاق المختار.'
                    : 'No flagged events or severe weather alerts in this range.'}
                </div>
              </div>
            ) : (
              watchlist.map((ev) => {
                const emp = userMap.get(ev.userId);
                const cat = catMap.get(ev.workerCategory);
                return (
                  <div key={ev.id} className="px-5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-900">
                          {emp
                            ? isAr
                              ? emp.fullNameAr
                              : emp.fullNameEn
                            : ev.userId}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-slate-500">
                          {cat ? (isAr ? cat.nameAr : cat.nameEn) : ev.workerCategory} ·{' '}
                          {isAr ? ev.addressLabelAr : ev.addressLabelEn}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                        {formatDateTime(ev.recordedAtServer, locale)}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                      {(ev.isMockLocation || ev.syncState === 'FLAGGED') && (
                        <span className="inline-flex items-center gap-1 font-medium text-[#B91C1C]">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          {ev.isMockLocation
                            ? isAr
                              ? 'موقع وهمي'
                              : 'Mock GPS'
                            : isAr
                              ? 'موسوم للمراجعة'
                              : 'Flagged'}
                        </span>
                      )}
                      {ev.weather.isSevereAlert && (
                        <span className="inline-flex items-center gap-1 font-medium text-[#B45309]">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          {ev.weather.temperatureC}°C · {ev.weather.windSpeedKmh} km/h
                        </span>
                      )}
                      {ev.shiftStatus && (
                        <span className="font-mono text-[10px] text-slate-500">
                          {formatShiftStatusLabel(ev.shiftStatus, locale, ev)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
