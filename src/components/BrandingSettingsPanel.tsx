import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ImagePlus,
  Palette,
  RotateCcw,
  Save,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { AppBrandingConfig, AppLocale, UserRecord } from '../types';
import {
  BRAND_COLOR_PRESETS,
  DEFAULT_APP_BRANDING,
  darkenHex,
  lightenHex,
  normalizeBranding,
  resizeLogoFileToDataUrl,
} from '../branding';
import { adminSaveAppBranding } from '../firestoreRepo';
import { PWAInstallButton } from './PWAInstallButton';

interface BrandingSettingsPanelProps {
  locale: AppLocale;
  authUid: string;
  actor: UserRecord;
  branding: AppBrandingConfig;
  onBrandingChange: (next: AppBrandingConfig) => void;
  onFeedback: (msg: { ok: boolean; text: string } | null) => void;
}

export function BrandingSettingsPanel({
  locale,
  authUid,
  actor,
  branding,
  onBrandingChange,
  onFeedback,
}: BrandingSettingsPanelProps) {
  const isAr = locale === 'ar';
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<AppBrandingConfig>(() => normalizeBranding(branding));
  const [logoUrlInput, setLogoUrlInput] = useState<string>(
    branding.logoDataUrl && branding.logoDataUrl.startsWith('http') ? branding.logoDataUrl : ''
  );
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(normalizeBranding(branding));
    setLogoUrlInput(
      branding.logoDataUrl && branding.logoDataUrl.startsWith('http') ? branding.logoDataUrl : ''
    );
  }, [branding]);

  const publishedOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-app-domain.run.app';
  const bubblewrapCmd = `npx @bubblewrap/cli init --manifest=${publishedOrigin}/manifest.webmanifest && npx @bubblewrap/cli build`;

  const handleCopyCmd = async () => {
    try {
      await navigator.clipboard.writeText(bubblewrapCmd);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Clipboard blocked in restricted iframe
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setUploadingLogo(true);
    try {
      const dataUrl = await resizeLogoFileToDataUrl(file);
      setDraft((prev) => ({ ...prev, logoDataUrl: dataUrl }));
      setLogoUrlInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to process logo file.');
    } finally {
      setUploadingLogo(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleApplyLogoUrl = () => {
    const trimmed = logoUrlInput.trim();
    if (!trimmed) {
      setDraft((prev) => ({ ...prev, logoDataUrl: null }));
      return;
    }
    if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
      setError(isAr ? 'يجب أن يبدأ رابط الشعار بـ https://' : 'Logo URL must start with https://');
      return;
    }
    setError(null);
    setDraft((prev) => ({ ...prev, logoDataUrl: trimmed }));
  };

  const handlePrimaryColorPick = (hex: string) => {
    const upper = hex.toUpperCase();
    setDraft((prev) => ({
      ...prev,
      primaryColor: upper,
      primaryHoverColor: darkenHex(upper, 0.2),
      accentSoftColor: lightenHex(upper, 0.91),
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    onFeedback(null);
    if (!draft.appNameEn.trim() && !draft.appNameAr.trim()) {
      setError(isAr ? 'اسم التطبيق مطلوب.' : 'App name is required.');
      return;
    }
    setSaving(true);
    try {
      const saved = await adminSaveAppBranding(authUid, actor, {
        appNameEn: (draft.appNameEn.trim() || draft.appNameAr.trim()).slice(0, 60),
        appNameAr: (draft.appNameAr.trim() || draft.appNameEn.trim()).slice(0, 60),
        sloganEn: draft.sloganEn.trim().slice(0, 120),
        sloganAr: draft.sloganAr.trim().slice(0, 120),
        logoDataUrl: draft.logoDataUrl,
        primaryColor: draft.primaryColor,
        primaryHoverColor: draft.primaryHoverColor,
        accentSoftColor: draft.accentSoftColor,
        canvasColor: draft.canvasColor,
      });
      onBrandingChange(saved);
      onFeedback({
        ok: true,
        text: isAr
          ? `تم حفظ هوية التطبيق والألوان (${saved.appNameAr}) وتطبيقها فوراً.`
          : `Saved and applied app branding (${saved.appNameEn}).`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save branding.');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setDraft({ ...DEFAULT_APP_BRANDING });
    setLogoUrlInput('');
    setError(null);
  };

  const previewName = isAr ? draft.appNameAr : draft.appNameEn;
  const previewSlogan = isAr ? draft.sloganAr : draft.sloganEn;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Form Card */}
        <form
          onSubmit={handleSave}
          className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {isAr ? 'هوية التطبيق والمظهر والألوان' : 'App Identity, Logo & Color Scheme'}
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                {isAr
                  ? 'يتم تطبيق التغييرات فوراً على شاشة تسجيل الدخول والقائمة الجانبية والأزرار لجميع المستخدمين.'
                  : 'Changes apply immediately across the sign-in screen, sidebar, browser title, and controls for all users.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {isAr ? 'استعادة الافتراضي' : 'Reset Defaults'}
            </button>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-[#B91C1C]">
              {error}
            </div>
          )}

          {/* App Name */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {isAr ? 'اسم التطبيق (EN)' : 'App Name (EN)'}
              </label>
              <input
                required
                maxLength={60}
                value={draft.appNameEn}
                onChange={(e) => setDraft({ ...draft, appNameEn: e.target.value })}
                placeholder="FieldMission"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {isAr ? 'اسم التطبيق (AR)' : 'App Name (AR)'}
              </label>
              <input
                dir="rtl"
                required
                maxLength={60}
                value={draft.appNameAr}
                onChange={(e) => setDraft({ ...draft, appNameAr: e.target.value })}
                placeholder="فيلد ميشن"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#0F4C81] focus:outline-none"
              />
            </div>
          </div>

          {/* Slogan */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {isAr ? 'الشعار اللفظي (EN)' : 'Slogan / Tagline (EN)'}
              </label>
              <input
                maxLength={120}
                value={draft.sloganEn}
                onChange={(e) => setDraft({ ...draft, sloganEn: e.target.value })}
                placeholder="Field Operations & Off-Site Attendance"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {isAr ? 'الشعار اللفظي (AR)' : 'Slogan / Tagline (AR)'}
              </label>
              <input
                dir="rtl"
                maxLength={120}
                value={draft.sloganAr}
                onChange={(e) => setDraft({ ...draft, sloganAr: e.target.value })}
                placeholder="إدارة المهام الميدانية والحضور عن بُعد"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#0F4C81] focus:outline-none"
              />
            </div>
          </div>

          {/* Logo */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">
                {isAr ? 'شعار التطبيق (Logo)' : 'App Logo'}
              </span>
              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  onChange={handleLogoUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingLogo}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  <ImagePlus className="h-3.5 w-3.5 text-[#0F4C81]" />
                  {uploadingLogo
                    ? isAr ? 'جاري المعالجة...' : 'Processing...'
                    : isAr ? 'رفع صورة شعار' : 'Upload Logo'}
                </button>
                {draft.logoDataUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraft({ ...draft, logoDataUrl: null });
                      setLogoUrlInput('');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-[#B91C1C] hover:bg-red-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {isAr ? 'إزالة' : 'Remove'}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="url"
                dir="ltr"
                value={logoUrlInput}
                onChange={(e) => setLogoUrlInput(e.target.value)}
                placeholder={
                  isAr
                    ? 'أو الصق رابط شعار مباشر https://...'
                    : 'Or paste a direct logo URL https://...'
                }
                className="min-w-[220px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-[#0F4C81] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleApplyLogoUrl}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {isAr ? 'تطبيق الرابط' : 'Use URL'}
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? 'يدعم PNG أو JPG أو WebP أو SVG. يتم ضغط الصور المرفوعة تلقائياً لتعمل بسرعة على الهواتف.'
                : 'Supports PNG, JPG, WebP, or SVG. Uploaded images are automatically resized for fast mobile loading.'}
            </p>
          </div>

          {/* Color Scheme Presets & Custom Pickers */}
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
              <Palette className="h-3.5 w-3.5 text-[#0F4C81]" />
              {isAr ? 'نظام الألوان (Color Scheme)' : 'Color Scheme'}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {BRAND_COLOR_PRESETS.map((preset) => {
                const selected =
                  draft.primaryColor.toUpperCase() === preset.primaryColor.toUpperCase();
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        primaryColor: preset.primaryColor,
                        primaryHoverColor: preset.primaryHoverColor,
                        accentSoftColor: preset.accentSoftColor,
                        canvasColor: preset.canvasColor,
                      }))
                    }
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-start text-xs font-medium transition-colors ${
                      selected
                        ? 'border-[#0F4C81] bg-[#EDF4FA] text-slate-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span className="truncate">{isAr ? preset.labelAr : preset.labelEn}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      <span
                        className="h-4 w-4 rounded-full border border-slate-200"
                        style={{ backgroundColor: preset.primaryColor }}
                      />
                      <span
                        className="h-3 w-3 rounded-full border border-slate-200"
                        style={{ backgroundColor: preset.accentSoftColor }}
                      />
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  {isAr ? 'اللون الأساسي' : 'Primary'}
                </label>
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white p-1">
                  <input
                    type="color"
                    value={draft.primaryColor}
                    onChange={(e) => handlePrimaryColorPick(e.target.value)}
                    className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono text-[11px] text-slate-700">{draft.primaryColor}</span>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  {isAr ? 'لون التحويم' : 'Hover'}
                </label>
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white p-1">
                  <input
                    type="color"
                    value={draft.primaryHoverColor}
                    onChange={(e) =>
                      setDraft({ ...draft, primaryHoverColor: e.target.value.toUpperCase() })
                    }
                    className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono text-[11px] text-slate-700">
                    {draft.primaryHoverColor}
                  </span>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  {isAr ? 'لون التمييز الفاتح' : 'Highlight Soft'}
                </label>
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white p-1">
                  <input
                    type="color"
                    value={draft.accentSoftColor}
                    onChange={(e) =>
                      setDraft({ ...draft, accentSoftColor: e.target.value.toUpperCase() })
                    }
                    className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono text-[11px] text-slate-700">
                    {draft.accentSoftColor}
                  </span>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  {isAr ? 'خلفية الصفحات' : 'Canvas BG'}
                </label>
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white p-1">
                  <input
                    type="color"
                    value={draft.canvasColor}
                    onChange={(e) =>
                      setDraft({ ...draft, canvasColor: e.target.value.toUpperCase() })
                    }
                    className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono text-[11px] text-slate-700">{draft.canvasColor}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end border-t border-slate-100 pt-4">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F4C81] px-5 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {saving
                ? isAr ? 'جاري الحفظ...' : 'Saving...'
                : isAr ? 'حفظ وتطبيق الهوية' : 'Save & Apply Branding'}
            </button>
          </div>
        </form>

        {/* Live Preview Card */}
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-4 py-2.5 text-xs font-semibold text-slate-700">
              {isAr ? 'معاينة فورية' : 'Live Preview'}
            </div>
            <div className="space-y-3 p-4" style={{ backgroundColor: draft.canvasColor }}>
              <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-3">
                {draft.logoDataUrl ? (
                  <img
                    src={draft.logoDataUrl}
                    alt={previewName}
                    className="h-10 w-10 shrink-0 rounded-lg object-contain"
                  />
                ) : (
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-sm font-bold text-white"
                    style={{ backgroundColor: draft.primaryColor }}
                  >
                    {(previewName || 'F').slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-slate-900">{previewName}</div>
                  {previewSlogan && (
                    <div className="truncate text-[11px] text-slate-500">{previewSlogan}</div>
                  )}
                </div>
              </div>

              <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                <div
                  className="rounded-md px-3 py-1.5 text-xs font-semibold"
                  style={{
                    backgroundColor: draft.accentSoftColor,
                    color: draft.primaryColor,
                  }}
                >
                  {isAr ? 'عنصر قائمة نشط' : 'Active Navigation Item'}
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <span
                    className="inline-flex flex-1 items-center justify-center rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                    style={{ backgroundColor: draft.primaryColor }}
                  >
                    {isAr ? 'زر رئيسي' : 'Primary Button'}
                  </span>
                  <span
                    className="inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                    style={{ backgroundColor: draft.primaryHoverColor }}
                  >
                    {isAr ? 'تحويم' : 'Hover'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Android Install & APK Packaging Card */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Smartphone className="h-4 w-4 text-[#0F4C81]" />
              {isAr ? 'تطبيق أندرويد وملف APK' : 'Android App & APK Packaging'}
            </div>
            <p className="text-[11px] leading-relaxed text-slate-600">
              {isAr
                ? 'هذا التطبيق جاهز للتثبيت المباشر على هواتف Android (PWA). بعد نشر التطبيق، يمكنك أيضاً تغليف رابط النشر كملف APK موقّع عبر PWABuilder أو Bubblewrap.'
                : 'This app is installable directly on Android devices (PWA). After publishing, you can wrap the live HTTPS URL into a signed .apk using PWABuilder or Bubblewrap.'}
            </p>
            <PWAInstallButton locale={locale} variant="primary" className="w-full" />
            <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-slate-700">
                <span>{isAr ? 'أمر إنشاء APK (Bubblewrap):' : 'APK Build Command (Bubblewrap):'}</span>
                <button
                  type="button"
                  onClick={handleCopyCmd}
                  className="inline-flex items-center gap-1 text-[#0F4C81] hover:underline"
                >
                  {copiedCmd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedCmd ? (isAr ? 'تم النسخ' : 'Copied') : (isAr ? 'نسخ' : 'Copy')}
                </button>
              </div>
              <code
                dir="ltr"
                className="block overflow-x-auto rounded bg-white px-2 py-1.5 font-mono text-[10px] text-slate-700"
              >
                {bubblewrapCmd}
              </code>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
