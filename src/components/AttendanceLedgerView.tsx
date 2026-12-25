import { useMemo, useRef, useState } from 'react';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  CalendarRange,
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AppLocale,
  AttendanceEvent,
  AttendancePhotoProof,
  AttendanceSyncState,
  ShiftComplianceStatus,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import { formatDateTime, t } from '../i18n';
import { isInsideEgypt } from '../egyptGeo';
import { getAttendancePhotoProof, queryAttendanceByDateRange } from '../firestoreRepo';
import { exportAttendanceLedgerToXlsx } from '../exportAttendanceXlsx';
import { formatShiftStatusLabel } from '../shiftCompliance';

interface AttendanceLedgerViewProps {
  locale: AppLocale;
  actor: Pick<UserRecord, 'id' | 'role'>;
  users: UserRecord[];
  categories: WorkerCategoryPolicy[];
  attendance: AttendanceEvent[];
}

type DatePreset = 'ALL' | 'TODAY' | '7D' | '30D' | 'CUSTOM';

const CAIRO_DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function toCairoDayKey(iso: string): string {
  try {
    return CAIRO_DAY_FMT.format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export function AttendanceLedgerView({
  locale,
  actor,
  users,
  categories,
  attendance,
}: AttendanceLedgerViewProps) {
  const copy = t(locale);
  const isAr = locale === 'ar';
  const [searchQuery, setSearchQuery] = useState('');
  const [catFilter, setCatFilter] = useState<'ALL' | WorkerCategoryCode>('ALL');
  const [syncFilter, setSyncFilter] = useState<'ALL' | AttendanceSyncState>('ALL');
  const [shiftFilter, setShiftFilter] = useState<'ALL' | ShiftComplianceStatus>('ALL');
  const [severeOnly, setSevereOnly] = useState(false);

  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Optional server-fetched range buffer (only populated when user explicitly runs Load Range / Load More)
  const [remoteRows, setRemoteRows] = useState<AttendanceEvent[] | null>(null);
  const [remoteCursor, setRemoteCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [remoteHasMore, setRemoteHasMore] = useState(false);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [usedFallback, setUsedFallback] = useState(false);

  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);

  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const photoCacheRef = useRef<Map<string, AttendancePhotoProof>>(new Map());
  const [photoModal, setPhotoModal] = useState<{
    attendanceId: string;
    loading: boolean;
    error: string | null;
    photo: AttendancePhotoProof | null;
  } | null>(null);

  const handleOpenPhoto = async (attendanceId: string) => {
    const cached = photoCacheRef.current.get(attendanceId);
    if (cached) {
      setPhotoModal({ attendanceId, loading: false, error: null, photo: cached });
      return;
    }
    setPhotoModal({ attendanceId, loading: true, error: null, photo: null });
    try {
      const fetched = await getAttendancePhotoProof(attendanceId);
      if (!fetched) {
        setPhotoModal({
          attendanceId,
          loading: false,
          error: isAr ? 'لم يتم العثور على ملف الصورة.' : 'Photo proof file not found.',
          photo: null,
        });
        return;
      }
      photoCacheRef.current.set(attendanceId, fetched);
      setPhotoModal({ attendanceId, loading: false, error: null, photo: fetched });
    } catch (err) {
      setPhotoModal({
        attendanceId,
        loading: false,
        error: err instanceof Error ? err.message : 'Unable to load proof photo.',
        photo: null,
      });
    }
  };

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.code, c])), [categories]);

  const effectiveSource = remoteRows ?? attendance;

  const activeBounds = useMemo((): { fromIso?: string; toIso?: string } => {
    const now = new Date();
    if (datePreset === 'TODAY') {
      const key = CAIRO_DAY_FMT.format(now);
      return { fromIso: `${key}T00:00:00.000Z`, toIso: `${key}T23:59:59.999Z` };
    }
    if (datePreset === '7D') {
      return { fromIso: new Date(now.getTime() - 7 * 86400000).toISOString() };
    }
    if (datePreset === '30D') {
      return { fromIso: new Date(now.getTime() - 30 * 86400000).toISOString() };
    }
    if (datePreset === 'CUSTOM') {
      return {
        fromIso: fromDate ? `${fromDate}T00:00:00.000Z` : undefined,
        toIso: toDate ? `${toDate}T23:59:59.999Z` : undefined,
      };
    }
    return {};
  }, [datePreset, fromDate, toDate]);

  const handleFetchRange = async (append: boolean) => {
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const res = await queryAttendanceByDateRange(actor, {
        fromIso: activeBounds.fromIso,
        toIso: activeBounds.toIso,
        pageSize: 50,
        cursor: append ? remoteCursor : null,
      });
      setRemoteRows((prev) => {
        if (!append || !prev) return res.items;
        const map = new Map<string, AttendanceEvent>();
        for (const r of prev) map.set(r.id, r);
        for (const r of res.items) map.set(r.id, r);
        return Array.from(map.values()).sort((a, b) =>
          b.recordedAtServer.localeCompare(a.recordedAtServer)
        );
      });
      setRemoteCursor(res.lastCursor);
      setRemoteHasMore(res.hasMore);
      setUsedFallback(res.usedFallbackFilter);
      if (!append) setPage(1);
    } catch (err) {
      setRemoteError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر جلب سجلات الحضور من قاعدة البيانات.'
            : 'Unable to fetch attendance records from Firestore.'
      );
    } finally {
      setRemoteLoading(false);
    }
  };

  const handleResetToSynced = () => {
    setRemoteRows(null);
    setRemoteCursor(null);
    setRemoteHasMore(false);
    setUsedFallback(false);
    setRemoteError(null);
    setDatePreset('ALL');
    setFromDate('');
    setToDate('');
    setPage(1);
  };

  const rows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const todayKey = datePreset === 'TODAY' ? CAIRO_DAY_FMT.format(new Date()) : null;

    return effectiveSource.filter((a) => {
      if (catFilter !== 'ALL' && a.workerCategory !== catFilter) return false;
      if (syncFilter !== 'ALL' && a.syncState !== syncFilter) return false;
      if (shiftFilter !== 'ALL' && (a.shiftStatus ?? 'UNSCHEDULED') !== shiftFilter) return false;
      if (severeOnly && !a.weather.isSevereAlert) return false;

      if (todayKey) {
        if (toCairoDayKey(a.recordedAtServer) !== todayKey) return false;
      } else {
        if (activeBounds.fromIso && a.recordedAtServer < activeBounds.fromIso) return false;
        if (activeBounds.toIso && a.recordedAtServer > activeBounds.toIso) return false;
      }

      if (q) {
        const emp = userMap.get(a.userId);
        const hay = [
          emp?.fullNameEn ?? '',
          emp?.fullNameAr ?? '',
          emp?.employeeCode ?? '',
          a.addressLabelEn,
          a.addressLabelAr,
          a.shiftCode ?? '',
          a.userId,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    effectiveSource,
    catFilter,
    syncFilter,
    shiftFilter,
    severeOnly,
    datePreset,
    activeBounds,
    searchQuery,
    userMap,
  ]);

  const summary = useMemo(() => {
    let onTime = 0;
    let late = 0;
    let earlyLeave = 0;
    let flagged = 0;
    let severe = 0;
    for (const r of rows) {
      if (r.shiftStatus === 'ON_TIME' || r.shiftStatus === 'OVERTIME') onTime++;
      else if (r.shiftStatus === 'LATE') late++;
      else if (r.shiftStatus === 'EARLY_LEAVE') earlyLeave++;
      if (r.syncState === 'FLAGGED' || r.isMockLocation) flagged++;
      if (r.weather.isSevereAlert) severe++;
    }
    return { onTime, late, earlyLeave, flagged, severe };
  }, [rows]);

  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }, [rows, safePage, pageSize]);

  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const header = [
      'id',
      'event_type',
      'employee',
      'category',
      'recorded_at_server',
      'timezone',
      'lat',
      'lng',
      'within_geofence',
      'distance_m',
      'temperature_c',
      'wind_kmh',
      'condition',
      'severe_alert',
      'shift_code',
      'shift_status',
      'sync_state',
      'is_mock',
    ];
    const csvRows = rows.map((r) => {
      const emp = userMap.get(r.userId);
      return [
        r.id,
        r.eventType,
        `"${emp?.fullNameEn ?? r.userId}"`,
        r.workerCategory,
        r.recordedAtServer,
        r.timezone,
        r.lat,
        r.lng,
        r.withinGeofence ?? '',
        r.distanceFromTargetM ?? '',
        r.weather.temperatureC,
        r.weather.windSpeedKmh,
        `"${r.weather.conditionEn}"`,
        r.weather.isSevereAlert,
        r.shiftCode ?? '',
        r.shiftStatus ?? '',
        r.syncState,
        r.isMockLocation,
      ].join(',');
    });
    const blob = new Blob([[header.join(','), ...csvRows].join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fieldmission_attendance_ledger.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportXlsx = async () => {
    if (rows.length === 0 || exportingXlsx) return;
    setExportError(null);
    setExportingXlsx(true);
    try {
      await exportAttendanceLedgerToXlsx({
        rows,
        locale,
        userMap,
        catMap,
      });
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر تصدير ملف Excel.'
            : 'Failed to export Excel workbook.'
      );
    } finally {
      setExportingXlsx(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Date-Range & Search Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px]">
              <Search className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={isAr ? 'بحث بالموظف أو الموقع أو الوردية...' : 'Search employee, site, shift...'}
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pe-3 ps-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F4C81] focus:outline-none"
              />
            </div>

            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {([
                { id: 'ALL', label: isAr ? 'الكل' : 'All' },
                { id: 'TODAY', label: isAr ? 'اليوم' : 'Today' },
                { id: '7D', label: isAr ? '7 أيام' : '7d' },
                { id: '30D', label: isAr ? '30 يوماً' : '30d' },
                { id: 'CUSTOM', label: isAr ? 'مخصص' : 'Custom' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setDatePreset(opt.id);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    datePreset === opt.id
                      ? 'bg-white text-[#0F4C81] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {datePreset === 'CUSTOM' && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                <CalendarRange className="h-3.5 w-3.5 text-slate-400" />
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                  aria-label={isAr ? 'من تاريخ' : 'From date'}
                />
                <span>–</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                  aria-label={isAr ? 'إلى تاريخ' : 'To date'}
                />
              </div>
            )}

            <button
              type="button"
              disabled={remoteLoading}
              onClick={() => handleFetchRange(false)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F4C81] hover:bg-[#EDF4FA] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${remoteLoading ? 'animate-spin' : ''}`} />
              {isAr ? 'جلب النطاق من السحابة' : 'Fetch Range'}
            </button>

            {remoteRows !== null && (
              <button
                type="button"
                onClick={handleResetToSynced}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 hover:underline"
              >
                {isAr ? 'العودة للبيانات المحمّلة' : 'Use Synced Cache'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={rows.length === 0 || exportingXlsx}
              onClick={handleExportXlsx}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {exportingXlsx
                ? isAr
                  ? 'جاري التصدير...'
                  : 'Exporting...'
                : isAr
                  ? `تصدير XLSX (${rows.length})`
                  : `Export XLSX (${rows.length})`}
            </button>

            <button
              type="button"
              disabled={rows.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          </div>
        </div>

        {/* Secondary Filters Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-100 pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={catFilter}
              onChange={(e) => {
                setCatFilter(e.target.value as 'ALL' | WorkerCategoryCode);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="ALL">{copy.allCategories}</option>
              {categories.map((c) => (
                <option key={c.code} value={c.code}>
                  {isAr ? c.nameAr : c.nameEn}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['ALL', 'SYNCED', 'OFFLINE_QUEUED', 'FLAGGED'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setSyncFilter(st);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    syncFilter === st
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'ALL'
                    ? isAr
                      ? 'الكل'
                      : 'All'
                    : st === 'SYNCED'
                      ? copy.synced
                      : st === 'OFFLINE_QUEUED'
                        ? copy.offlineQueued
                        : copy.flagged}
                </button>
              ))}
            </div>

            <select
              value={shiftFilter}
              onChange={(e) => {
                setShiftFilter(e.target.value as 'ALL' | ShiftComplianceStatus);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              <option value="ALL">{isAr ? 'كل حالات الوردية' : 'All Shift Statuses'}</option>
              <option value="ON_TIME">{isAr ? 'في الموعد' : 'On Time'}</option>
              <option value="LATE">{isAr ? 'متأخر' : 'Late'}</option>
              <option value="EARLY_LEAVE">{isAr ? 'انصراف مبكر' : 'Early Leave'}</option>
              <option value="OVERTIME">{isAr ? 'عمل إضافي' : 'Overtime'}</option>
              <option value="OFF_DAY">{isAr ? 'يوم عطلة' : 'Off Day'}</option>
              <option value="UNSCHEDULED">{isAr ? 'بدون وردية' : 'No Shift'}</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 px-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={severeOnly}
                onChange={(e) => {
                  setSevereOnly(e.target.checked);
                  setPage(1);
                }}
                className="rounded border-slate-300 text-[#B91C1C]"
              />
              <span>{copy.severeWeatherAlerts}</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 tabular-nums">
            <span>
              {isAr ? 'في الموعد' : 'On time'}: <strong className="text-[#15803D]">{summary.onTime}</strong>
            </span>
            <span>
              {isAr ? 'متأخر' : 'Late'}: <strong className="text-[#B45309]">{summary.late}</strong>
            </span>
            <span>
              {isAr ? 'مبكر' : 'Early'}: <strong>{summary.earlyLeave}</strong>
            </span>
            <span>
              {isAr ? 'موسوم' : 'Flagged'}:{' '}
              <strong className={summary.flagged > 0 ? 'text-[#B91C1C]' : 'text-slate-700'}>
                {summary.flagged}
              </strong>
            </span>
          </div>
        </div>

        {usedFallback && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-[#B45309]">
            {isAr
              ? 'تم تطبيق تصفية النطاق الزمني محلياً (مؤشر الفهرس المركب غير مفعل لهذا الدور بعد).'
              : 'Date range applied locally on the bounded result set (no composite index required).'}
          </div>
        )}
      </div>

      {(exportError || remoteError) && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-[#B91C1C]">
          {remoteError ?? exportError}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start">{isAr ? 'الموظف / الحدث' : 'Employee / Event'}</th>
                <th className="px-4 py-3 text-start">{isAr ? 'الموقع (مصر)' : 'Location (Egypt)'}</th>
                <th className="px-4 py-3 text-start">{isAr ? 'الطقس الموثوق' : 'Weather Snapshot'}</th>
                <th className="px-4 py-3 text-start">{isAr ? 'وقت الخادم' : 'Server Time'}</th>
                <th className="px-4 py-3 text-start">{isAr ? 'حالة المزامنة' : 'Sync State'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                    {copy.noData}
                  </td>
                </tr>
              ) : (
                pagedRows.map((r) => {
                  const emp = userMap.get(r.userId);
                  const cat = catMap.get(r.workerCategory);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="text-sm font-medium text-slate-900">
                          {isAr ? emp?.fullNameAr : emp?.fullNameEn}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {r.eventType === 'CHECK_IN'
                            ? isAr
                              ? 'حضور'
                              : 'Check-In'
                            : isAr
                              ? 'انصراف'
                              : 'Check-Out'}
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          {isAr ? cat?.nameAr : cat?.nameEn}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="text-slate-800">
                          {isAr ? r.addressLabelAr : r.addressLabelEn}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                          {r.lat.toFixed(4)}, {r.lng.toFixed(4)} ·{' '}
                          {isInsideEgypt(r.lat, r.lng) ? copy.withinGeofence : copy.outsideGeofence}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums">
                        <div className="flex items-center gap-1.5 font-medium text-slate-900">
                          {r.weather.isSevereAlert && (
                            <AlertTriangle className="h-3.5 w-3.5 text-[#B91C1C]" />
                          )}
                          <span>
                            {r.weather.temperatureC}°C ·{' '}
                            {isAr ? r.weather.conditionAr : r.weather.conditionEn}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {copy.wind}: {r.weather.windSpeedKmh} {copy.kmh} · {r.weather.gridKey}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">
                        <div>{formatDateTime(r.recordedAtServer, locale)}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {r.timezone}
                          {r.shiftStatus && (
                            <>
                              {' · '}
                              <span
                                className={`font-sans font-medium ${
                                  r.shiftStatus === 'LATE' || r.shiftStatus === 'EARLY_LEAVE'
                                    ? 'text-[#B45309]'
                                    : r.shiftStatus === 'ON_TIME' || r.shiftStatus === 'OVERTIME'
                                      ? 'text-[#15803D]'
                                      : 'text-slate-500'
                                }`}
                              >
                                {r.shiftCode ? `${r.shiftCode} · ` : ''}
                                {formatShiftStatusLabel(r.shiftStatus, locale, r)}
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-medium">
                        <div className="space-y-1">
                          <div
                            className={`inline-flex items-center gap-1 ${
                              r.syncState === 'FLAGGED'
                                ? 'text-[#B91C1C]'
                                : r.syncState === 'OFFLINE_QUEUED'
                                  ? 'text-[#B45309]'
                                  : 'text-[#15803D]'
                            }`}
                          >
                            {r.isMockLocation ? (
                              <ShieldAlert className="h-3.5 w-3.5" />
                            ) : r.verificationSource === 'SERVER_VERIFIED' ? (
                              <ShieldCheck className="h-3.5 w-3.5 text-[#0F4C81]" />
                            ) : null}
                            <span>
                              {r.syncState === 'FLAGGED'
                                ? copy.flagged
                                : r.syncState === 'OFFLINE_QUEUED'
                                  ? copy.offlineQueued
                                  : copy.synced}
                            </span>
                          </div>

                          {r.verificationSource && (
                            <div className="text-[10px] font-normal text-slate-500">
                              {r.verificationSource === 'SERVER_VERIFIED'
                                ? isAr
                                  ? 'موثّق من الخادم'
                                  : 'Server-verified'
                                : isAr
                                  ? 'تسجيل احتياطي'
                                  : 'Client fallback'}
                              {typeof r.clockSkewSec === 'number' && Math.abs(r.clockSkewSec) > 120
                                ? ` · ${r.clockSkewSec}s skew`
                                : ''}
                            </div>
                          )}

                          {Array.isArray(r.anomalyFlags) && r.anomalyFlags.length > 0 && (
                            <div className="font-mono text-[10px] font-normal text-[#B91C1C]">
                              {r.anomalyFlags.join(' · ')}
                            </div>
                          )}

                          {r.photoProofId && (
                            <button
                              type="button"
                              onClick={() => handleOpenPhoto(r.photoProofId!)}
                              className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-[#0F4C81] hover:underline"
                            >
                              <Camera className="h-3 w-3" />
                              {isAr ? 'عرض الصورة' : 'View Photo'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination & Server Load-More Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <div className="flex items-center gap-2.5 tabular-nums">
            <span>
              {rows.length === 0
                ? '0'
                : `${(safePage - 1) * pageSize + 1}–${Math.min(safePage * pageSize, rows.length)}`}{' '}
              / {rows.length}
            </span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs"
              aria-label={isAr ? 'عدد الصفوف في الصفحة' : 'Rows per page'}
            >
              <option value={25}>25 / {isAr ? 'صفحة' : 'page'}</option>
              <option value={50}>50 / {isAr ? 'صفحة' : 'page'}</option>
              <option value={100}>100 / {isAr ? 'صفحة' : 'page'}</option>
            </select>
            {remoteHasMore && (
              <button
                type="button"
                disabled={remoteLoading}
                onClick={() => handleFetchRange(true)}
                className="rounded-md border border-[#0F4C81] bg-white px-2.5 py-1 text-xs font-medium text-[#0F4C81] hover:bg-[#EDF4FA] disabled:opacity-50"
              >
                {remoteLoading
                  ? isAr
                    ? 'جاري التحميل...'
                    : 'Loading...'
                  : isAr
                    ? 'تحميل أقدم (50)'
                    : 'Load Older (50)'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              aria-label={isAr ? 'السابق' : 'Previous'}
            >
              <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
              {isAr ? 'السابق' : 'Prev'}
            </button>
            <span className="px-2 font-mono text-[11px] tabular-nums">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              aria-label={isAr ? 'التالي' : 'Next'}
            >
              {isAr ? 'التالي' : 'Next'}
              <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
            </button>
          </div>
        </div>
      </div>

      {/* Lazy on-demand photo proof viewer modal (1 Firestore read only when opened) */}
      {photoModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setPhotoModal(null)}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Camera className="h-4 w-4 text-[#0F4C81]" />
                {isAr ? 'صورة إثبات الحضور' : 'Attendance Proof Photo'}
              </div>
              <button
                type="button"
                onClick={() => setPhotoModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4">
              {photoModal.loading ? (
                <div className="flex h-64 items-center justify-center text-xs text-slate-500">
                  {isAr ? 'جاري تحميل الصورة...' : 'Loading proof photo...'}
                </div>
              ) : photoModal.error || !photoModal.photo ? (
                <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-[#B91C1C]">
                  {photoModal.error ?? (isAr ? 'تعذر عرض الصورة.' : 'Unable to display photo.')}
                </div>
              ) : (
                <div className="space-y-2">
                  <img
                    src={photoModal.photo.dataUrl}
                    alt={photoModal.photo.fileName}
                    className="max-h-[420px] w-full rounded-lg border border-slate-200 object-contain bg-slate-50"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="truncate font-mono">{photoModal.photo.fileName}</span>
                    <span className="font-mono tabular-nums">
                      {Math.max(1, Math.round(photoModal.photo.byteSize / 1024))} KB ·{' '}
                      {formatDateTime(photoModal.photo.createdAt, locale)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
