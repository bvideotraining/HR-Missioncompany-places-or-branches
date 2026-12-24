import writeXlsxFile from 'write-excel-file/browser';
import type { Cell, Row } from 'write-excel-file/browser';
import type {
  AppLocale,
  MissionRecord,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from './types';
import { PRIORITY_LABELS, STATUS_LABELS } from './i18n';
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

function bCell(val: boolean | null | undefined, locale: AppLocale): Cell {
  if (val === null || val === undefined) {
    return { value: '', type: String };
  }
  return {
    value: locale === 'ar' ? (val ? 'نعم' : 'لا') : val ? 'Yes' : 'No',
    type: String,
  };
}

export async function exportMissionsRegisteredToXlsx(params: {
  rows: MissionRecord[];
  locale: AppLocale;
  userMap: Map<string, UserRecord>;
  catMap: Map<WorkerCategoryCode, WorkerCategoryPolicy>;
}): Promise<void> {
  const { rows, locale, userMap, catMap } = params;
  const isAr = locale === 'ar';

  const missionHeaders = isAr
    ? [
        '#',
        'كود المرجع',
        'عنوان المهمة',
        'الوصف',
        'الحالة',
        'الأولوية',
        'كود الموظف',
        'الموظف المكلف',
        'الفئة الميدانية',
        'المدير المباشر',
        'عنوان الوجهة',
        'خط العرض',
        'خط الطول',
        'داخل مصر',
        'نطاق السياج (م)',
        'بداية الجدولة (ISO)',
        'نهاية الجدولة (ISO)',
        'وقت البدء الفعلي (ISO)',
        'وقت الإكمال (ISO)',
        'عدد الانتقالات',
      ]
    : [
        '#',
        'Reference Code',
        'Mission Title',
        'Description',
        'Status',
        'Priority',
        'Employee Code',
        'Assigned Employee',
        'Worker Category',
        'Direct Manager',
        'Destination Address',
        'Latitude',
        'Longitude',
        'Inside Egypt',
        'Geofence Radius (m)',
        'Scheduled Start (ISO)',
        'Scheduled End (ISO)',
        'Started At (ISO)',
        'Completed At (ISO)',
        'Lifecycle Transitions',
      ];

  const missionData: Row[] = [
    missionHeaders.map(hCell),
    ...rows.map((m, idx): Row => {
      const emp = userMap.get(m.employeeId);
      const mgr = userMap.get(m.managerId);
      const cat = emp ? catMap.get(emp.workerCategory) : undefined;
      const isAlertStatus = m.status === 'REJECTED' || m.status === 'CANCELLED';
      const isUrgent = m.priority === 'URGENT';

      return [
        nCell(idx + 1, '0'),
        sCell(m.referenceCode),
        sCell(isAr ? m.titleAr : m.titleEn),
        sCell(isAr ? m.descriptionAr : m.descriptionEn),
        sCell(STATUS_LABELS[m.status]?.[locale] ?? m.status, isAlertStatus),
        sCell(PRIORITY_LABELS[m.priority]?.[locale] ?? m.priority, isUrgent),
        sCell(emp?.employeeCode ?? m.employeeId),
        sCell(isAr ? (emp?.fullNameAr ?? m.employeeId) : (emp?.fullNameEn ?? m.employeeId)),
        sCell(
          cat
            ? isAr
              ? cat.nameAr
              : cat.nameEn
            : emp?.workerCategory ?? '—'
        ),
        sCell(isAr ? (mgr?.fullNameAr ?? m.managerId) : (mgr?.fullNameEn ?? m.managerId)),
        sCell(isAr ? m.destinationAddressAr : m.destinationAddressEn),
        nCell(m.destinationLat, '0.00000'),
        nCell(m.destinationLng, '0.00000'),
        bCell(isInsideEgypt(m.destinationLat, m.destinationLng), locale),
        nCell(m.geofenceRadiusM, '0'),
        sCell(m.scheduledStartAt),
        sCell(m.scheduledEndAt),
        sCell(m.startedAt ?? '—'),
        sCell(m.completedAt ?? '—'),
        nCell(m.history.length, '0'),
      ];
    }),
  ];

  const historyHeaders = isAr
    ? [
        'كود المرجع',
        'عنوان المهمة',
        'من الحالة',
        'إلى الحالة',
        'تم التغيير بواسطة',
        'السبب / الملاحظة',
        'التوقيت (ISO)',
      ]
    : [
        'Reference Code',
        'Mission Title',
        'From Status',
        'To Status',
        'Changed By',
        'Reason / Note',
        'Timestamp (ISO)',
      ];

  const historyRows: Row[] = [];
  for (const m of rows) {
    for (const h of m.history) {
      const changer = userMap.get(h.changedBy);
      historyRows.push([
        sCell(m.referenceCode),
        sCell(isAr ? m.titleAr : m.titleEn),
        sCell(h.fromStatus ? (STATUS_LABELS[h.fromStatus]?.[locale] ?? h.fromStatus) : '—'),
        sCell(STATUS_LABELS[h.toStatus]?.[locale] ?? h.toStatus),
        sCell(
          changer
            ? isAr
              ? changer.fullNameAr
              : changer.fullNameEn
            : h.changedBy
        ),
        sCell(h.reason || '—'),
        sCell(h.createdAt),
      ]);
    }
  }

  const historyData: Row[] = [historyHeaders.map(hCell), ...historyRows];

  const dateStamp = new Date().toISOString().slice(0, 10);
  const fileName = `fieldmission_missions_registered_${dateStamp}.xlsx`;

  await writeXlsxFile(
    [
      {
        sheet: isAr ? 'المهام المسجلة' : 'Missions Registered',
        data: missionData,
        rightToLeft: isAr,
        orientation: 'landscape',
        columns: [
          { width: 6 },
          { width: 16 },
          { width: 32 },
          { width: 38 },
          { width: 18 },
          { width: 12 },
          { width: 14 },
          { width: 24 },
          { width: 22 },
          { width: 24 },
          { width: 34 },
          { width: 13 },
          { width: 13 },
          { width: 12 },
          { width: 16 },
          { width: 24 },
          { width: 24 },
          { width: 24 },
          { width: 24 },
          { width: 16 },
        ],
      },
      {
        sheet: isAr ? 'سجل الانتقالات' : 'Transition History',
        data: historyData,
        rightToLeft: isAr,
        orientation: 'landscape',
        columns: [
          { width: 16 },
          { width: 32 },
          { width: 18 },
          { width: 18 },
          { width: 24 },
          { width: 42 },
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
