import { useState } from 'react';
import { Check, KeyRound, ShieldOff, X } from 'lucide-react';
import type {
  AppLocale,
  UserRecord,
  WorkerCategoryCode,
  WorkerCategoryPolicy,
} from '../types';
import { getRoleLabel, t } from '../i18n';
import { decidePendingUser, revokeUserDevice, updateCategoryPolicy } from '../firestoreRepo';

interface TeamPoliciesViewProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
  users: UserRecord[];
  categories: WorkerCategoryPolicy[];
  onRefresh: () => void | Promise<void>;
}

export function TeamPoliciesView({
  locale,
  authUid,
  actor,
  users,
  categories,
  onRefresh,
}: TeamPoliciesViewProps) {
  const copy = t(locale);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [editingCode, setEditingCode] = useState<WorkerCategoryCode | null>(null);
  const [draftMoving, setDraftMoving] = useState<number>(15);
  const [draftGeofence, setDraftGeofence] = useState<number>(150);
  const [draftPhoto, setDraftPhoto] = useState<boolean>(false);

  const pendingUsers = users.filter((u) => u.status === 'PENDING_APPROVAL');
  const activeUsers = users.filter((u) => u.status !== 'PENDING_APPROVAL');
  const isAdmin = actor.role === 'SUPER_ADMIN';
  const canApprove = actor.role === 'SUPER_ADMIN' || actor.role === 'DIRECT_MANAGER';

  const handleApproveUser = async (user: UserRecord) => {
    setFeedback(null);
    try {
      await decidePendingUser(authUid, actor, user, 'approve');
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تم اعتماد حساب ${user.fullNameAr}.`
            : `Approved account for ${user.fullNameEn}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Approval failed.' });
    }
  };

  const handleRejectUser = async (user: UserRecord) => {
    setFeedback(null);
    try {
      await decidePendingUser(authUid, actor, user, 'reject');
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تم رفض طلب تسجيل ${user.fullNameAr}.`
            : `Rejected registration for ${user.fullNameEn}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Rejection failed.' });
    }
  };

  const handleRevokeDevice = async (user: UserRecord) => {
    if (!user.deviceId) return;
    setFeedback(null);
    try {
      await revokeUserDevice(authUid, actor, user);
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? `تم إلغاء الجهاز ومفتاح البصمة لـ ${user.fullNameAr}.`
            : `Revoked device and biometric key for ${user.fullNameEn}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Revocation denied.' });
    }
  };

  const startEdit = (cat: WorkerCategoryPolicy) => {
    setEditingCode(cat.code);
    setDraftMoving(cat.movingPingIntervalSec);
    setDraftGeofence(cat.defaultGeofenceM);
    setDraftPhoto(cat.requirePhotoProof);
  };

  const saveCategory = async (code: WorkerCategoryCode) => {
    setFeedback(null);
    const cat = categories.find((c) => c.code === code);
    if (!cat) return;
    try {
      await updateCategoryPolicy(authUid, actor, cat, {
        movingPingIntervalSec: draftMoving,
        defaultGeofenceM: draftGeofence,
        requirePhotoProof: draftPhoto,
      });
      setEditingCode(null);
      setFeedback({
        ok: true,
        text:
          locale === 'ar'
            ? 'تم تحديث سياسة الفئة بنجاح.'
            : 'Worker category policy updated.',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : 'Permission denied.' });
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs font-medium ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-[#B91C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Pending Onboarding Approvals */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            {locale === 'ar'
              ? 'طلبات التسجيل بانتظار الاعتماد'
              : 'Pending Employee Registrations'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {locale === 'ar'
              ? 'تم التحقق من رقم الجوال عبر OTP وبانتظار تفعيل المدير المباشر.'
              : 'Verified via SMS OTP; awaiting manager/admin activation before JWT issuance.'}
          </p>
        </div>

        {pendingUsers.length === 0 ? (
          <div className="px-5 py-6 text-xs text-slate-500">
            {locale === 'ar' ? 'لا توجد طلبات معلقة حاليًا.' : 'No pending registrations right now.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {pendingUsers.map((u) => (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                    <span>{locale === 'ar' ? u.fullNameAr : u.fullNameEn}</span>
                    <span className="font-mono text-xs font-normal text-slate-500">
                      @{u.username}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    {u.employeeCode} · {u.mobileNumber} · {u.workerCategory} · {u.deviceModel}
                  </div>
                </div>
                {canApprove ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleRejectUser(u)}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-[#B91C1C] hover:bg-red-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      {copy.reject}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveUser(u)}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0B3A63]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {copy.approve}
                    </button>
                  </div>
                ) : (
                  <span className="text-xs text-slate-400">{copy.restrictedNotice}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Worker Category Policies */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            {locale === 'ar' ? 'سياسات فئات العاملين الميدانيين' : 'Off-Site Worker Category Policies'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {isAdmin
              ? locale === 'ar'
                ? 'يمكن للمشرف العام تعديل فترات التتبع والنطاق الجغرافي.'
                : 'SUPER_ADMIN can tune tracking intervals, geofence radii, and photo proof rules.'
              : copy.restrictedNotice}
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الفئة' : 'Category'}</th>
                <th className="px-4 py-3 text-end">{locale === 'ar' ? 'نبض الحركة' : 'Moving Ping'}</th>
                <th className="px-4 py-3 text-end">{locale === 'ar' ? 'نبض التوقف' : 'Idle Ping'}</th>
                <th className="px-4 py-3 text-end">{locale === 'ar' ? 'النطاق' : 'Geofence'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'صورة الإثبات' : 'Photo Proof'}</th>
                {isAdmin && <th className="px-4 py-3 text-end" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {categories.map((cat) => {
                const isEditing = editingCode === cat.code;
                return (
                  <tr key={cat.code} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <div className="font-medium text-slate-900">
                        {locale === 'ar' ? cat.nameAr : cat.nameEn}
                      </div>
                      <div className="text-xs text-slate-500">
                        {locale === 'ar' ? cat.descriptionAr : cat.descriptionEn}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">
                      {isEditing ? (
                        <input
                          type="number"
                          min={5}
                          max={300}
                          value={draftMoving}
                          onChange={(e) => setDraftMoving(Number(e.target.value))}
                          className="w-16 rounded border border-slate-300 px-2 py-1 text-end text-xs"
                        />
                      ) : (
                        `${cat.movingPingIntervalSec}s`
                      )}
                    </td>
                    <td className="px-4 py-3 text-end font-mono text-xs text-slate-600 tabular-nums">
                      {cat.stationaryPingIntervalSec}s
                    </td>
                    <td className="px-4 py-3 text-end font-mono text-xs tabular-nums">
                      {isEditing ? (
                        <input
                          type="number"
                          min={25}
                          max={5000}
                          value={draftGeofence}
                          onChange={(e) => setDraftGeofence(Number(e.target.value))}
                          className="w-20 rounded border border-slate-300 px-2 py-1 text-end text-xs"
                        />
                      ) : (
                        `${cat.defaultGeofenceM}m`
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {isEditing ? (
                        <label className="inline-flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={draftPhoto}
                            onChange={(e) => setDraftPhoto(e.target.checked)}
                          />
                          <span>{draftPhoto ? (locale === 'ar' ? 'إلزامية' : 'Required') : (locale === 'ar' ? 'اختيارية' : 'Optional')}</span>
                        </label>
                      ) : cat.requirePhotoProof ? (
                        locale === 'ar' ? 'إلزامية' : 'Required'
                      ) : (
                        locale === 'ar' ? 'اختيارية' : 'Optional'
                      )}
                    </td>
                    {isAdmin && (
                      <td className="whitespace-nowrap px-4 py-3 text-end text-xs">
                        {isEditing ? (
                          <div className="inline-flex gap-2">
                            <button
                              type="button"
                              onClick={() => saveCategory(cat.code)}
                              className="font-medium text-[#0F4C81] hover:underline"
                            >
                              {copy.saveChanges}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingCode(null)}
                              className="text-slate-500 hover:underline"
                            >
                              {copy.cancel}
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startEdit(cat)}
                            className="font-medium text-[#0F4C81] hover:underline"
                          >
                            {locale === 'ar' ? 'تعديل' : 'Edit'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Device & StrongBox Biometric Key Inventory */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            {locale === 'ar'
              ? 'الأجهزة ومفاتيح البصمة (StrongBox EC P-256)'
              : 'Registered Devices & Biometric Public Keys'}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {locale === 'ar'
              ? 'يُخزَّن المفتاح العام SPKI فقط — دون خروج أي قوالب حيوية من الجهاز.'
              : 'Public SPKI keys only — zero biometric template egress.'}
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الموظف' : 'Employee'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الدور' : 'Role'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'الجهاز' : 'Device'}</th>
                <th className="px-4 py-3 text-start">{locale === 'ar' ? 'مفتاح StrongBox' : 'Biometric Key'}</th>
                <th className="px-4 py-3 text-end" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeUsers.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-5 py-3">
                    <div className="font-medium text-slate-900">
                      {locale === 'ar' ? u.fullNameAr : u.fullNameEn}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      {u.employeeCode} · {u.workerCategory}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    {getRoleLabel(u.role, locale)}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">
                    {u.deviceModel ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {u.deviceRevokedAt ? (
                      <span className="text-[#B91C1C]">{copy.revoked}</span>
                    ) : u.biometricEnrolled ? (
                      <span className="inline-flex items-center gap-1.5 text-[#15803D]">
                        <KeyRound className="h-3.5 w-3.5" />
                        {u.strongBoxBacked ? 'StrongBox ES256' : 'TEE ES256'}
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        {locale === 'ar' ? 'غير مفعّل' : 'Not enrolled'}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-end">
                    {!u.deviceRevokedAt && u.deviceId && (
                      <button
                        type="button"
                        onClick={() => handleRevokeDevice(u)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#B91C1C] hover:underline"
                      >
                        <ShieldOff className="h-3.5 w-3.5" />
                        {copy.revokeDevice}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
