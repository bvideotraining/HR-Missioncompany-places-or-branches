import { useMemo, useState } from 'react';
import { AlertTriangle, Download, FileSpreadsheet, ShieldAlert } from 'lucide-react';
import type {
  AppLocale,
  AttendanceEvent,
  AttendanceSyncState,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import { formatDateTime, t } from '../i18n';
import { isInsideEgypt } from '../egyptGeo';
import { exportAttendanceLedgerToXlsx } from '../exportAttendanceXlsx';

interface AttendanceLedgerViewProps {
  locale: AppLocale;
  users: UserRecord[];
  categories: WorkerCategoryPolicy[];
  attendance: AttendanceEvent[];
}

export function AttendanceLedgerView({
  locale,
  users,
  categories,
  attendance,
}: AttendanceLedgerViewProps) {
  const copy = t(locale);
  const [catFilter, setCatFilter] = useState<'ALL' | WorkerCategoryCode>('ALL');
  const [syncFilter, setSyncFilter] = useState<'ALL' | AttendanceSyncState>('ALL');
  const [severeOnly, setSevereOnly] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const catMap = useMemo(() => new Map(categories.map((c) => [c.code, c])), [categories]);

  const rows = useMemo(() => {
    return attendance.filter((a) => {
      if (catFilter !== 'ALL' && a.workerCategory !== catFilter) return false;
      if (syncFilter !== 'ALL' && a.syncState !== syncFilter) return false;
      if (severeOnly && !a.weather.isSevereAlert) return false;
      return true;
    });
  }, [attendance, catFilter, syncFilter, severeOnly]);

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
          : locale === 'ar'
            ? 'تعذر تصدير ملف Excel.'
            : 'Failed to export Excel workbook.'
      );
    } finally {
      setExportingXlsx(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value as 'ALL' | WorkerCategoryCode)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="ALL">{copy.allCategories}</option>
            {categories.map((c) => (
              <option key={c.code} value={c.code}>
                {locale === 'ar' ? c.nameAr : c.nameEn}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            {(['ALL', 'SYNCED', 'OFFLINE_QUEUED', 'FLAGGED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setSyncFilter(st)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  syncFilter === st
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'ALL'
                  ? locale === 'ar' ? 'الكل' : 'All'
                  : st === 'SYNCED'
                  ? copy.synced
                  : st === 'OFFLINE_QUEUED'
                  ? copy.offlineQueued
                  : copy.flagged}
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 px-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={severeOnly}
              onChange={(e) => setSevereOnly(e.target.checked)}
              className="rounded border-slate-300 text-[#B91C1C]"
            />
            <span>{copy.severeWeatherAlerts}</span>
          </label>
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
              ? locale === 'ar'
                ? 'جاري التصدير...'
                : 'Exporting...'
              : locale === 'ar'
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

      {exportError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-[#B91C1C]">
          {exportError}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الموظف / الحدث' : 'Employee / Event'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الموقع (مصر)' : 'Location (Egypt)'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الطقس الموثوق' : 'Weather Snapshot'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'وقت الخادم' : 'Server Time'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'حالة المزامنة' : 'Sync State'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                    {copy.noData}
                  </td>
                </tr>
              ) : (
                rows.map((r) => {
                  const emp = userMap.get(r.userId);
                  const cat = catMap.get(r.workerCategory);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="text-sm font-medium text-slate-900">
                          {locale === 'ar' ? emp?.fullNameAr : emp?.fullNameEn}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {r.eventType === 'CHECK_IN'
                            ? locale === 'ar' ? 'حضور' : 'Check-In'
                            : locale === 'ar' ? 'انصراف' : 'Check-Out'}
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          {locale === 'ar' ? cat?.nameAr : cat?.nameEn}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="text-slate-800">
                          {locale === 'ar' ? r.addressLabelAr : r.addressLabelEn}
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
                            {locale === 'ar' ? r.weather.conditionAr : r.weather.conditionEn}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {copy.wind}: {r.weather.windSpeedKmh} {copy.kmh} · {r.weather.gridKey}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">
                        <div>{formatDateTime(r.recordedAtServer, locale)}</div>
                        <div className="text-[11px] text-slate-400">{r.timezone}</div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-medium">
                        <div
                          className={`inline-flex items-center gap-1 ${
                            r.syncState === 'FLAGGED'
                              ? 'text-[#B91C1C]'
                              : r.syncState === 'OFFLINE_QUEUED'
                              ? 'text-[#B45309]'
                              : 'text-[#15803D]'
                          }`}
                        >
                          {r.isMockLocation && <ShieldAlert className="h-3.5 w-3.5" />}
                          <span>
                            {r.syncState === 'FLAGGED'
                              ? copy.flagged
                              : r.syncState === 'OFFLINE_QUEUED'
                              ? copy.offlineQueued
                              : copy.synced}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
