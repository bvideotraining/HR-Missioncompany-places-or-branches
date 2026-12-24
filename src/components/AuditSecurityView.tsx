import { Bell, Lock, ShieldCheck } from 'lucide-react';
import type { AppLocale, AuditLogEntry, NotificationItem, UserRecord } from '../types';
import { formatDateTime, t } from '../i18n';
import { markNotificationReadById } from '../firestoreRepo';

interface AuditSecurityViewProps {
  locale: AppLocale;
  actor: UserRecord;
  auditLogs: AuditLogEntry[];
  notifications: NotificationItem[];
  onRefresh: () => void | Promise<void>;
}

export function AuditSecurityView({
  locale,
  actor,
  auditLogs,
  notifications,
  onRefresh,
}: AuditSecurityViewProps) {
  const copy = t(locale);

  const handleMarkRead = async (id: string) => {
    await markNotificationReadById(id);
    await onRefresh();
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Audit Logs (SUPER_ADMIN only) */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-7">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-[#0F4C81]" />
              {locale === 'ar'
                ? 'سجل التدقيق الأمني (غير قابل للتعديل)'
                : 'Immutable Security Audit Logs'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {locale === 'ar'
                ? 'حذف وتعديل السجلات محظور على مستخدم التطبيق — مقتصر على المشرف العام.'
                : 'Append-only ledger; UPDATE/DELETE revoked from app role. SUPER_ADMIN access only.'}
            </p>
          </div>
        </div>

        {actor.role !== 'SUPER_ADMIN' ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <Lock className="h-8 w-8 text-slate-300" />
            <div className="mt-3 text-sm font-semibold text-slate-800">
              403 · {locale === 'ar' ? 'وصول مقيّد' : 'Access Restricted'}
            </div>
            <p className="mt-1 max-w-sm text-xs text-slate-500">{copy.restrictedNotice}</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {auditLogs.map((log) => (
              <div key={log.id} className="px-5 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-900">
                    {log.action}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    #{log.id} · {formatDateTime(log.createdAt, locale)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-700">
                  {locale === 'ar' ? log.summaryAr : log.summaryEn}
                </p>
                <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                  {log.actorName} · {log.entityType}/{log.entityId} · {log.ipAddress}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bilingual FCM Notification Inbox */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-5">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Bell className="h-4 w-4 text-[#0F4C81]" />
            {locale === 'ar' ? 'صندوق التنبيهات ثنائية اللغة (FCM)' : 'Bilingual FCM Notifications'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {locale === 'ar'
              ? 'يتم الإرسال حسب preferred_locale لكل مستلم.'
              : 'Dispatched according to recipient preferred_locale.'}
          </p>
        </div>

        <div className="divide-y divide-slate-100">
          {notifications.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-slate-500">{copy.noData}</div>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                className={`px-5 py-3.5 transition-colors ${n.readAt ? 'bg-white' : 'bg-[#EDF4FA]/60'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-900">
                    {locale === 'ar' ? n.titleAr : n.titleEn}
                  </div>
                  {!n.readAt && (
                    <button
                      type="button"
                      onClick={() => handleMarkRead(n.id)}
                      className="shrink-0 whitespace-nowrap text-[11px] font-medium text-[#0F4C81] hover:underline"
                    >
                      {locale === 'ar' ? 'قراءة' : 'Mark Read'}
                    </button>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {locale === 'ar' ? n.bodyAr : n.bodyEn}
                </p>
                <div className="mt-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
                  {n.eventType} · {formatDateTime(n.createdAt, locale)}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
