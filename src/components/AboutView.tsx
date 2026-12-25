import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Info,
  Mail,
  RotateCcw,
  Save,
  ShieldCheck,
  Tag,
  User,
  X,
} from 'lucide-react';
import type { AppAboutConfig, AppLocale, UserRecord } from '../types';
import {
  ABOUT_EMAIL_REGEX,
  DEFAULT_APP_ABOUT,
  normalizeAbout,
  readCachedAbout,
  writeCachedAbout,
} from '../about';
import { adminSaveAppAbout, getAppAbout } from '../firestoreRepo';

interface AboutViewProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
}

export function AboutView({ locale, authUid, actor }: AboutViewProps) {
  const isAr = locale === 'ar';
  const isSuperAdmin = actor.role === 'SUPER_ADMIN';

  const [about, setAbout] = useState<AppAboutConfig>(() => readCachedAbout());
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);

  const [appName, setAppName] = useState(about.appName);
  const [appVersion, setAppVersion] = useState(about.appVersion);
  const [ownerName, setOwnerName] = useState(about.ownerName);
  const [email, setEmail] = useState(about.email);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const fetched = await getAppAbout();
        if (!active) return;
        const normalized = normalizeAbout(fetched);
        setAbout(normalized);
        writeCachedAbout(normalized);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const syncDraft = (source: AppAboutConfig) => {
    setAppName(source.appName);
    setAppVersion(source.appVersion);
    setOwnerName(source.ownerName);
    setEmail(source.email);
  };

  const handleStartEdit = () => {
    if (!isSuperAdmin) return;
    syncDraft(about);
    setError(null);
    setSuccess(null);
    setEditing(true);
  };

  const handleCancelEdit = () => {
    syncDraft(about);
    setError(null);
    setEditing(false);
  };

  const handleResetDefaults = () => {
    setAppName(DEFAULT_APP_ABOUT.appName);
    setAppVersion(DEFAULT_APP_ABOUT.appVersion);
    setOwnerName(DEFAULT_APP_ABOUT.ownerName);
    setEmail(DEFAULT_APP_ABOUT.email);
    setError(null);
  };

  const handleCopyEmail = async () => {
    try {
      await navigator.clipboard.writeText(about.email);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard unavailable
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || saving) return;

    const trimmedAppName = appName.trim();
    const trimmedAppVersion = appVersion.trim();
    const trimmedOwnerName = ownerName.trim();
    const trimmedEmail = email.trim();

    if (trimmedAppName.length < 1 || trimmedAppName.length > 80) {
      setError(
        isAr
          ? 'اسم التطبيق يجب أن يكون بين 1 و 80 حرفاً.'
          : 'App name must be between 1 and 80 characters.'
      );
      return;
    }
    if (trimmedAppVersion.length < 1 || trimmedAppVersion.length > 32) {
      setError(
        isAr
          ? 'إصدار التطبيق يجب أن يكون بين 1 و 32 حرفاً.'
          : 'App version must be between 1 and 32 characters.'
      );
      return;
    }
    if (trimmedOwnerName.length < 1 || trimmedOwnerName.length > 120) {
      setError(
        isAr
          ? 'اسم المالك يجب أن يكون بين 1 و 120 حرفاً.'
          : 'Owner name must be between 1 and 120 characters.'
      );
      return;
    }
    if (
      trimmedEmail.length < 5 ||
      trimmedEmail.length > 160 ||
      !ABOUT_EMAIL_REGEX.test(trimmedEmail)
    ) {
      setError(
        isAr
          ? 'يرجى إدخال بريد إلكتروني صحيح.'
          : 'Please enter a valid email address.'
      );
      return;
    }

    setSaving(true);
    setError(null);
    setSuccess(null);

    try {
      const saved = await adminSaveAppAbout(authUid, actor, {
        appName: trimmedAppName,
        appVersion: trimmedAppVersion,
        ownerName: trimmedOwnerName,
        email: trimmedEmail,
      });
      setAbout(saved);
      writeCachedAbout(saved);
      setEditing(false);
      setSuccess(
        isAr
          ? 'تم حفظ معلومات حول التطبيق بنجاح.'
          : 'About details saved successfully.'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
          ? 'تعذر حفظ التغييرات.'
          : 'Unable to save changes.'
      );
    } finally {
      setSaving(false);
    }
  };

  const formattedUpdatedAt = (() => {
    if (!about.updatedAt) return null;
    const date = new Date(about.updatedAt);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString(isAr ? 'ar-EG' : 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  })();

  const mailtoHref = `mailto:${encodeURIComponent(about.email)}?subject=${encodeURIComponent(
    `${about.appName} ${about.appVersion}`
  )}`;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Header Card */}
      <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#EDF4FA] text-[#0F4C81]">
            <Info className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              {about.appName}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              {isAr
                ? 'معلومات التطبيق والملكية وبيانات التواصل الرسمية.'
                : 'Application information, ownership details, and official contact.'}
            </p>
          </div>
        </div>

        {isSuperAdmin && !editing && (
          <button
            type="button"
            onClick={handleStartEdit}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50"
          >
            <Edit3 className="h-3.5 w-3.5 text-[#0F4C81]" />
            {isAr ? 'تعديل البيانات' : 'Edit About Details'}
          </button>
        )}
      </div>

      {success && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {success}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-[#B91C1C]">
          {error}
        </div>
      )}

      {/* Read-only details view */}
      {!editing ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="divide-y divide-slate-200">
            {/* App Name */}
            <div className="flex flex-col gap-1 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500">
                <Info className="h-4 w-4 text-slate-400" />
                {isAr ? 'اسم التطبيق' : 'App Name'}
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {about.appName}
              </div>
            </div>

            {/* App Version */}
            <div className="flex flex-col gap-1 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500">
                <Tag className="h-4 w-4 text-slate-400" />
                {isAr ? 'إصدار التطبيق' : 'App Version'}
              </div>
              <div className="font-mono text-sm font-semibold text-slate-900">
                {about.appVersion}
              </div>
            </div>

            {/* Owner Name */}
            <div className="flex flex-col gap-1 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500">
                <User className="h-4 w-4 text-slate-400" />
                {isAr ? 'اسم المالك' : 'Owner Name'}
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {about.ownerName}
              </div>
            </div>

            {/* Email */}
            <div className="flex flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500">
                <Mail className="h-4 w-4 text-slate-400" />
                {isAr ? 'البريد الإلكتروني' : 'Email'}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={mailtoHref}
                  className="text-sm font-semibold text-[#0F4C81] underline decoration-[#0F4C81]/30 underline-offset-2 transition-colors hover:text-[#0B3A63] hover:decoration-[#0B3A63]"
                  dir="ltr"
                >
                  {about.email}
                </a>
                <a
                  href={mailtoHref}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F4C81] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63]"
                >
                  <Mail className="h-3.5 w-3.5" />
                  {isAr ? 'إرسال بريد' : 'Send Email'}
                </a>
                <button
                  type="button"
                  onClick={handleCopyEmail}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      {isAr ? 'تم النسخ' : 'Copied'}
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      {isAr ? 'نسخ' : 'Copy'}
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/70 px-6 py-3 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-slate-400" />
              {isAr
                ? 'يمكن تعديل هذه البيانات بواسطة المدير العام فقط.'
                : 'Editable by Super Admin only.'}
            </span>
            {formattedUpdatedAt ? (
              <span>
                {isAr ? 'آخر تحديث:' : 'Last updated:'} {formattedUpdatedAt}
              </span>
            ) : loading ? (
              <span>{isAr ? 'جاري التحميل...' : 'Refreshing...'}</span>
            ) : null}
          </div>
        </div>
      ) : (
        /* Super Admin Edit Form */
        <form
          onSubmit={handleSave}
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-6"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-sm font-semibold text-slate-900">
              {isAr ? 'تعديل معلومات التطبيق' : 'Edit About Information'}
            </h2>
            <button
              type="button"
              onClick={handleResetDefaults}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 transition-colors hover:text-[#0F4C81]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {isAr ? 'استعادة الافتراضي' : 'Reset to Defaults'}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                {isAr ? 'اسم التطبيق' : 'App Name'}
              </span>
              <input
                type="text"
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                maxLength={80}
                required
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0F4C81] focus:ring-2 focus:ring-[#0F4C81]/15"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">
                {isAr ? 'إصدار التطبيق' : 'App Version'}
              </span>
              <input
                type="text"
                value={appVersion}
                onChange={(e) => setAppVersion(e.target.value)}
                maxLength={32}
                required
                dir="ltr"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 outline-none focus:border-[#0F4C81] focus:ring-2 focus:ring-[#0F4C81]/15"
              />
            </label>

            <label className="block space-y-1.5 sm:col-span-2">
              <span className="text-xs font-medium text-slate-700">
                {isAr ? 'اسم المالك' : 'Owner Name'}
              </span>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                maxLength={120}
                required
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0F4C81] focus:ring-2 focus:ring-[#0F4C81]/15"
              />
            </label>

            <label className="block space-y-1.5 sm:col-span-2">
              <span className="text-xs font-medium text-slate-700">
                {isAr ? 'البريد الإلكتروني' : 'Email'}
              </span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={160}
                required
                dir="ltr"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0F4C81] focus:ring-2 focus:ring-[#0F4C81]/15"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={handleCancelEdit}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0B3A63] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {saving
                ? isAr
                  ? 'جاري الحفظ...'
                  : 'Saving...'
                : isAr
                ? 'حفظ التغييرات'
                : 'Save Changes'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
