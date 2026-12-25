import writeXlsxFile from 'write-excel-file/browser';
import type { Cell, Row } from 'write-excel-file/browser';
import type {
  AppLocale,
  AttendanceEvent,
  UserRecord,
  WorkerCategoryPolicy,
} from './types';
import { isInsideEgypt } from './egyptGeo';

const HEADER_STYLE = {
  fontWeight: 'bold' as const,
  backgroundColor: '#EDF4FA',
  color: '#0F172A',
  borderColor: '#CBD5E1',
  bottomBorderStyle: 'thin' as const,
};

const ALERT_TEXT_STYLE = {
  color: '#B91C1C',
  fontWeight: 'bold' as const,
};

function hCell(text: string): Cell {
  return { value: text, type: String, ...HEADER_STYLE };
}

function sCell(val: string | null | undefined, isAlert = false): Cell {
  return {
    value: val ?? '',
    type: String,
    ...(isAlert ? ALERT_TEXT_STYLE : {}),
  };
}

function nCell(val: number | null | undefined, format?: string): Cell {
  if (val === null || val === undefined || Number.isNaN(val)) {
    return { value: '', type: String };
  }
  return {
    value: val,
    type: Number,
    ...(format ? { format } : {}),
  };
}

function bCell(val: boolean | null | undefined, locale: AppLocale, flagTrue = false): Cell {
  if (val === null || val === undefined) {
    return { value: '', type: String };
  }
  const label = locale === 'ar' ? (val ? 'نعم' : 'لا') : val ? 'Yes' : 'No';
  return {
    value: label,
    type: String,
    ...(flagTrue && val ? ALERT_TEXT_STYLE : {}),
  };
}

export async function exportAttendanceLedgerToXlsx(params: {
  rows: AttendanceEvent[];
  locale: AppLocale;
  userMap: Map<string, UserRecord>;
  catMap: Map<string, WorkerCategoryPolicy>;
}): Promise<void> {
  const { rows, locale, userMap, catMap } = params;
  const isAr = locale === 'ar';

  const attendanceHeaders = isAr
    ? [
        'معرف السجل',
        'نوع الحدث',
        'كود الموظف',
        'اسم الموظف',
        'الفئة الميدانية',
        'معرف المهمة',
        'الموقع (مصر)',
        'خط العرض',
        'خط الطول',
        'داخل مصر',
        'داخل النطاق',
        'المسافة عن الهدف (م)',
        'دقة GPS (م)',
        'مدة الوردية (دقيقة)',
        'كود الوردية',
        'الالتزام بالوردية',
        'تأخير (دقيقة)',
        'انصراف مبكر (دقيقة)',
        'وقت إضافي (دقيقة)',
        'وقت الخادم (UTC)',
        'وقت الجهاز',
        'المنطقة الزمنية',
        'حالة المزامنة',
        'موقع وهمي',
        'مصدر التحقق',
        'فرق الساعة (ث)',
        'ملاحظات التحقق',
        'صورة الإثبات',
        'حالة الصورة',
        'مفتاح عدم التكرار',
        'ملاحظات',
      ]
    : [
        'Record ID',
        'Event Type',
        'Employee Code',
        'Employee Name',
        'Worker Category',
        'Mission ID',
        'Location (Egypt)',
        'Latitude',
        'Longitude',
        'Inside Egypt',
        'Within Geofence',
        'Distance (m)',
        'GPS Accuracy (m)',
        'Shift Duration (min)',
        'Shift Code',
        'Shift Status',
        'Late (min)',
        'Early Leave (min)',
        'Overtime (min)',
        'Server Time (ISO)',
        'Client Time (ISO)',
        'Timezone',
        'Sync State',
        'Mock GPS Flagged',
        'Verification Source',
        'Clock Skew (s)',
        'Anomaly Flags',
        'Photo Proof',
        'Photo Status',
        'Idempotency Key',
        'Notes',
      ];

  const attendanceData: Row[] = [
    attendanceHeaders.map(hCell),
    ...rows.map((r): Row => {
      const emp = userMap.get(r.userId);
      const cat = catMap.get(r.workerCategory);
      const eventLabel =
        r.eventType === 'CHECK_IN'
          ? isAr
            ? 'تسجيل حضور'
            : 'Check-In'
          : isAr
            ? 'تسجيل انصراف'
            : 'Check-Out';
      const syncLabel =
        r.syncState === 'FLAGGED'
          ? isAr
            ? 'موسوم للمراجعة'
            : 'Flagged'
          : r.syncState === 'OFFLINE_QUEUED'
            ? isAr
              ? 'معلق دون اتصال'
              : 'Offline Queued'
            : isAr
              ? 'تمت المزامنة'
              : 'Synced';

      return [
        sCell(r.id),
        sCell(eventLabel),
        sCell(emp?.employeeCode ?? r.userId),
        sCell(isAr ? (emp?.fullNameAr ?? r.userId) : (emp?.fullNameEn ?? r.userId)),
        sCell(isAr ? (cat?.nameAr ?? r.workerCategory) : (cat?.nameEn ?? r.workerCategory)),
        sCell(r.missionId ?? '—'),
        sCell(isAr ? r.addressLabelAr : r.addressLabelEn),
        nCell(r.lat, '0.00000'),
        nCell(r.lng, '0.00000'),
        bCell(isInsideEgypt(r.lat, r.lng), locale),
        bCell(r.withinGeofence ?? null, locale),
        nCell(r.distanceFromTargetM ?? null, '0.0'),
        nCell(r.accuracyM, '0.0'),
        nCell(r.shiftDurationMinutes ?? null, '0'),
        sCell(r.shiftCode ?? '—'),
        sCell(r.shiftStatus ?? '—', r.shiftStatus === 'LATE' || r.shiftStatus === 'EARLY_LEAVE'),
        nCell(r.lateMinutes ?? null, '0'),
        nCell(r.earlyLeaveMinutes ?? null, '0'),
        nCell(r.overtimeMinutes ?? null, '0'),
        sCell(r.recordedAtServer),
        sCell(r.capturedAtClient),
        sCell(r.timezone),
        sCell(syncLabel, r.syncState === 'FLAGGED'),
        bCell(r.isMockLocation, locale, true),
        sCell(
          r.verificationSource === 'SERVER_VERIFIED'
            ? isAr
              ? 'موثّق من الخادم'
              : 'SERVER_VERIFIED'
            : isAr
              ? 'احتياطي من الجهاز'
              : r.verificationSource ?? 'CLIENT_FALLBACK'
        ),
        nCell(r.clockSkewSec ?? null, '0'),
        sCell(Array.isArray(r.anomalyFlags) && r.anomalyFlags.length > 0 ? r.anomalyFlags.join(', ') : '—', Array.isArray(r.anomalyFlags) && r.anomalyFlags.length > 0),
        sCell(r.photoProofName ?? '—'),
        sCell(r.photoProofId ? (isAr ? 'مرفقة' : 'ATTACHED') : r.photoProofName ? (isAr ? 'اسم فقط' : 'NAME_ONLY') : (isAr ? 'غير مرفقة' : 'NONE')),
        sCell(r.idempotencyKey),
        sCell(r.notes || '—'),
      ];
    }),
  ];

  const weatherHeaders = isAr
    ? [
        'معرف سجل الحضور',
        'كود الموظف',
        'اسم الموظف',
        'وقت التسجيل',
        'معرف لقطة الطقس',
        'خلية الشبكة (~2.2 كم)',
        'توافر الطقس',
        'المزود',
        'من الكاش',
        'كود الحالة',
        'وصف الطقس',
        'درجة الحرارة (°م)',
        'الحرارة المحسوسة (°م)',
        'الرطوبة (%)',
        'سرعة الرياح (كم/س)',
        'الأمطار (مم)',
        'تنبيه طقس قاسٍ',
        'خط عرض اللقطة',
        'خط طول اللقطة',
        'وقت جلب الطقس',
      ]
    : [
        'Attendance Record ID',
        'Employee Code',
        'Employee Name',
        'Recorded At (ISO)',
        'Weather Snapshot ID',
        'Grid Cell (~2.2 km)',
        'Availability',
        'Provider',
        'Cache Hit',
        'Condition Code',
        'Condition',
        'Temperature (°C)',
        'Feels Like (°C)',
        'Humidity (%)',
        'Wind Speed (km/h)',
        'Precipitation (mm)',
        'Severe Weather Alert',
        'Snapshot Lat',
        'Snapshot Lng',
        'Weather Fetched At',
      ];

  const weatherData: Row[] = [
    weatherHeaders.map(hCell),
    ...rows.map((r): Row => {
      const emp = userMap.get(r.userId);
      const w = r.weather;
      return [
        sCell(r.id),
        sCell(emp?.employeeCode ?? r.userId),
        sCell(isAr ? (emp?.fullNameAr ?? r.userId) : (emp?.fullNameEn ?? r.userId)),
        sCell(r.recordedAtServer),
        sCell(w.id),
        sCell(w.gridKey),
        sCell(w.availability),
        sCell(w.provider),
        bCell(w.cacheHit, locale),
        sCell(w.conditionCode),
        sCell(isAr ? w.conditionAr : w.conditionEn, w.isSevereAlert),
        nCell(w.temperatureC, '0.0'),
        nCell(w.feelsLikeC, '0.0'),
        nCell(w.humidityPct, '0'),
        nCell(w.windSpeedKmh, '0.0'),
        nCell(w.precipitationMm, '0.0'),
        bCell(w.isSevereAlert, locale, true),
        nCell(w.lat, '0.00000'),
        nCell(w.lng, '0.00000'),
        sCell(w.fetchedAt),
      ];
    }),
  ];

  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `fieldmission_attendance_weather_${dateStamp}.xlsx`;

  await writeXlsxFile(
    [
      {
        sheet: isAr ? 'سجل الحضور' : 'Attendance Records',
        data: attendanceData,
        rightToLeft: isAr,
        orientation: 'landscape',
        columns: [
          { width: 16 },
          { width: 15 },
          { width: 14 },
          { width: 24 },
          { width: 24 },
          { width: 14 },
          { width: 32 },
          { width: 12 },
          { width: 12 },
          { width: 12 },
          { width: 15 },
          { width: 14 },
          { width: 14 },
          { width: 16 },
          { width: 24 },
          { width: 24 },
          { width: 16 },
          { width: 16 },
          { width: 14 },
          { width: 22 },
          { width: 36 },
          { width: 34 },
        ],
      },
      {
        sheet: isAr ? 'التحقق من الطقس' : 'Weather Verification Logs',
        data: weatherData,
        rightToLeft: isAr,
        orientation: 'landscape',
        columns: [
          { width: 18 },
          { width: 14 },
          { width: 24 },
          { width: 24 },
          { width: 18 },
          { width: 16 },
          { width: 18 },
          { width: 18 },
          { width: 12 },
          { width: 18 },
          { width: 24 },
          { width: 16 },
          { width: 16 },
          { width: 14 },
          { width: 16 },
          { width: 16 },
          { width: 18 },
          { width: 13 },
          { width: 13 },
          { width: 24 },
        ],
      },
    ],
    {
      fontFamily: 'Calibri',
      fontSize: 11,
    }
  ).toFile(fileName);
}
