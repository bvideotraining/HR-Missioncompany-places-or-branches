import type { AppLocale, MissionPriority, MissionStatus, RoleCode } from './types';

export const STATUS_LABELS: Record<MissionStatus | 'STANDBY', { ar: string; en: string }> = {
  DRAFT: { ar: 'مسودة', en: 'Draft' },
  PENDING_APPROVAL: { ar: 'بانتظار الاعتماد', en: 'Pending Approval' },
  APPROVED: { ar: 'معتمدة', en: 'Approved' },
  EN_ROUTE: { ar: 'في الطريق', en: 'En Route' },
  ARRIVED: { ar: 'تم الوصول', en: 'Arrived' },
  IN_PROGRESS: { ar: 'قيد التنفيذ', en: 'In Progress' },
  COMPLETED: { ar: 'مكتملة', en: 'Completed' },
  CANCELLED: { ar: 'ملغاة', en: 'Cancelled' },
  REJECTED: { ar: 'مرفوضة', en: 'Rejected' },
  STANDBY: { ar: 'متاح', en: 'Standby' },
};

export const PRIORITY_LABELS: Record<MissionPriority, { ar: string; en: string }> = {
  LOW: { ar: 'منخفضة', en: 'Low' },
  NORMAL: { ar: 'عادية', en: 'Normal' },
  HIGH: { ar: 'عالية', en: 'High' },
  URGENT: { ar: 'عاجلة', en: 'Urgent' },
};

export const ROLE_LABELS: Record<string, { ar: string; en: string }> = {
  SUPER_ADMIN: { ar: 'المشرف العام', en: 'Super Admin' },
  DIRECT_MANAGER: { ar: 'المدير المباشر', en: 'Direct Manager' },
  EMPLOYEE: { ar: 'الموظف', en: 'Employee' },
};

export function getRoleLabel(
  roleCode: string,
  locale: AppLocale,
  roles?: Array<{ code: string; nameAr: string; nameEn: string }>
): string {
  const match = roles?.find((r) => r.code === roleCode);
  if (match) return locale === 'ar' ? match.nameAr : match.nameEn;
  return ROLE_LABELS[roleCode]?.[locale] ?? roleCode;
}

export const UI_COPY = {
  en: {
    brand: 'FieldMission',
    navDashboard: 'Executive Dashboard',
    navLiveMap: 'Live Map',
    navCheckIn: 'Check-In & Weather',
    navMissions: 'Missions',
    navMissionsRegistered: 'Missions Registered',
    navAttendance: 'Attendance Ledger',
    navTeam: 'Team & Policies',
    navAdmin: 'Administration',
    navAudit: 'Audit & Security',
    navBlueprint: 'Blueprint & API',
    navSettings: 'My Settings',
    navAbout: 'About',
    navNotifications: 'Notifications',
    switchRole: 'Active Role',
    language: 'Language',
    arabic: 'العربية',
    english: 'English',
    newMission: 'New Mission',
    quickCheckIn: 'Check In',
    wsLive: 'Live stream connected',
    wsPaused: 'Stream paused',
    wsReconnecting: 'Reconnecting',
    pauseStream: 'Pause Stream',
    resumeStream: 'Resume Stream',
    allCategories: 'All Categories',
    activeFieldStaff: 'Active Field Staff',
    activeMissions: 'Active Missions',
    pendingApprovals: 'Pending Approvals',
    severeWeatherAlerts: 'Weather Alerts',
    flaggedEvents: 'Flagged Events',
    weatherCacheCells: 'Weather Cache Cells',
    withinGeofence: 'Inside Egypt',
    outsideGeofence: 'Outside Egypt',
    mockDetected: 'Mock GPS Flagged',
    offlineQueued: 'Offline Queued',
    synced: 'Synced',
    flagged: 'Flagged',
    severeAlert: 'Severe Weather Alert',
    meters: 'm',
    kmh: 'km/h',
    mps: 'm/s',
    humidity: 'Humidity',
    wind: 'Wind',
    precipitation: 'Rain',
    feelsLike: 'Feels Like',
    gridCell: 'Grid Cell',
    serverTime: 'Server Time (UTC)',
    clientTime: 'Client Time',
    idempotencyKey: 'Idempotency Key',
    coordinates: 'Coordinates',
    accuracy: 'Accuracy',
    battery: 'Battery',
    speed: 'Speed',
    noData: 'No matching records found.',
    saveChanges: 'Save Changes',
    cancel: 'Cancel',
    approve: 'Approve',
    reject: 'Reject',
    revokeDevice: 'Revoke Device',
    revoked: 'Revoked',
    markAllRead: 'Mark All Read',
    refresh: 'Refresh',
    copy: 'Copy',
    copied: 'Copied',
    download: 'Download',
    restrictedNotice: 'Restricted by RBAC policy for your active role.',
  },
  ar: {
    brand: 'المهام الميدانية',
    navDashboard: 'لوحة القيادة التنفيذية',
    navLiveMap: 'الخريطة الحية',
    navCheckIn: 'الحضور والطقس',
    navMissions: 'المهام الميدانية',
    navMissionsRegistered: 'المهام المسجلة',
    navAttendance: 'سجل الحضور',
    navTeam: 'الفرق والسياسات',
    navAdmin: 'الإدارة',
    navAudit: 'التدقيق والأمان',
    navBlueprint: 'المخطط والواجهة',
    navSettings: 'إعداداتي',
    navAbout: 'حول التطبيق',
    navNotifications: 'التنبيهات',
    switchRole: 'الدور النشط',
    language: 'اللغة',
    arabic: 'العربية',
    english: 'English',
    newMission: 'مهمة جديدة',
    quickCheckIn: 'تسجيل حضور',
    wsLive: 'البث المباشر متصل',
    wsPaused: 'البث متوقف مؤقتًا',
    wsReconnecting: 'جاري إعادة الاتصال',
    pauseStream: 'إيقاف البث',
    resumeStream: 'استئناف البث',
    allCategories: 'جميع الفئات',
    activeFieldStaff: 'الموظفون بالميدان',
    activeMissions: 'المهام النشطة',
    pendingApprovals: 'اعتمادات معلقة',
    severeWeatherAlerts: 'تنبيهات الطقس',
    flaggedEvents: 'أحداث مرصودة',
    weatherCacheCells: 'خلايا كاش الطقس',
    withinGeofence: 'داخل مصر',
    outsideGeofence: 'خارج مصر',
    mockDetected: 'رصد موقع وهمي',
    offlineQueued: 'معلّق دون اتصال',
    synced: 'تمت المزامنة',
    flagged: 'موسوم للمراجعة',
    severeAlert: 'تنبيه طقس قاسٍ',
    meters: 'م',
    kmh: 'كم/س',
    mps: 'م/ث',
    humidity: 'الرطوبة',
    wind: 'الرياح',
    precipitation: 'الأمطار',
    feelsLike: 'المحسوسة',
    gridCell: 'خلية الشبكة',
    serverTime: 'وقت الخادم (UTC)',
    clientTime: 'وقت الجهاز',
    idempotencyKey: 'مفتاح عدم التكرار',
    coordinates: 'الإحداثيات',
    accuracy: 'الدقة',
    battery: 'البطارية',
    speed: 'السرعة',
    noData: 'لا توجد سجلات مطابقة.',
    saveChanges: 'حفظ التعديلات',
    cancel: 'إلغاء',
    approve: 'اعتماد',
    reject: 'رفض',
    revokeDevice: 'إلغاء الجهاز',
    revoked: 'ملغى',
    markAllRead: 'تعليم الكل كمقروء',
    refresh: 'تحديث',
    copy: 'نسخ',
    copied: 'تم النسخ',
    download: 'تنزيل',
    restrictedNotice: 'مقيد حسب صلاحيات الدور النشط.',
  },
} as const;

export function t(locale: AppLocale) {
  return UI_COPY[locale];
}

export function formatTime(iso: string, locale: AppLocale): string {
  try {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'Africa/Cairo',
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 19);
  }
}

export function formatDateTime(iso: string, locale: AppLocale): string {
  try {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Africa/Cairo',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
