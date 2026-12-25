import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Languages,
  MapPinCheck,
  RefreshCw,
  Square,
  User,
  Video,
} from 'lucide-react';
import type { AppLocale, RoleDefinition, UserRecord } from '../types';
import { getRoleLabel } from '../i18n';
import {
  classifyCameraError,
  detectVideoCameras,
  openCameraStreamWithFallback,
  readCameraPrefs,
  writeCameraPrefs,
  type CameraDiagnosticError,
  type DeviceCameraInfo,
  type DeviceCameraPrefs,
} from '../deviceCamera';
import type { NavViewId } from '../permissions';

interface UserSettingsViewProps {
  locale: AppLocale;
  actor: UserRecord;
  roles: RoleDefinition[];
  onToggleLocale: () => void | Promise<void>;
  onNavigate: (view: NavViewId) => void;
}

export function UserSettingsView({
  locale,
  actor,
  roles,
  onToggleLocale,
  onNavigate,
}: UserSettingsViewProps) {
  const isAr = locale === 'ar';
  const [prefs, setPrefs] = useState<DeviceCameraPrefs>(() => readCameraPrefs());
  const [cameras, setCameras] = useState<DeviceCameraInfo[]>([]);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<CameraDiagnosticError | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testActiveLabel, setTestActiveLabel] = useState<string | null>(null);
  const [testError, setTestError] = useState<CameraDiagnosticError | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopPreview = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTesting(false);
    setTestActiveLabel(null);
  }, []);

  useEffect(() => {
    return () => stopPreview();
  }, [stopPreview]);

  const showSaved = (msg: string) => {
    setSavedNotice(msg);
    window.setTimeout(() => {
      setSavedNotice((cur) => (cur === msg ? null : cur));
    }, 2600);
  };

  // Passive initial scan without forcing a permission prompt on mount
  useEffect(() => {
    let active = true;
    detectVideoCameras(locale, false).then((res) => {
      if (!active) return;
      setCameras(res.cameras);
      setPermissionGranted(res.permissionGranted);
      if (res.error && res.error.kind === 'unsupported') {
        setDetectError(res.error);
      }
    });
    return () => {
      active = false;
    };
  }, [locale]);

  const handleAutoDetect = async () => {
    if (detecting) return;
    stopPreview();
    setDetecting(true);
    setDetectError(null);
    setTestError(null);
    try {
      const res = await detectVideoCameras(locale, true);
      setCameras(res.cameras);
      setPermissionGranted(res.permissionGranted);
      setDetectError(res.error);

      if (res.cameras.length > 0) {
        // Keep current selection if still connected; otherwise auto-select rear camera or first detected
        const stillExists =
          prefs.preferredDeviceId &&
          res.cameras.some((c) => c.deviceId === prefs.preferredDeviceId);
        if (!stillExists) {
          const best =
            res.cameras.find((c) => c.facingHint === prefs.preferredFacing) ??
            res.cameras.find((c) => c.facingHint === 'environment') ??
            res.cameras[0];
          const updated = writeCameraPrefs({
            preferredDeviceId: best.deviceId || null,
            preferredLabel: best.label,
          });
          setPrefs(updated);
          showSaved(
            isAr
              ? `تم اكتشاف ${res.cameras.length} كاميرا واختيار "${best.label}" تلقائياً.`
              : `Detected ${res.cameras.length} camera(s) and selected "${best.label}" automatically.`
          );
        } else {
          showSaved(
            isAr
              ? `تم تحديث القائمة: ${res.cameras.length} كاميرا متاحة.`
              : `Updated list: ${res.cameras.length} camera(s) available.`
          );
        }
      }
    } finally {
      setDetecting(false);
    }
  };

  const handleSelectCamera = (deviceId: string | null, label: string | null) => {
    stopPreview();
    const updated = writeCameraPrefs({
      preferredDeviceId: deviceId,
      preferredLabel: label,
    });
    setPrefs(updated);
    showSaved(
      isAr
        ? `تم حفظ الكاميرا الافتراضية لهذا الجهاز.`
        : `Saved default camera for this device.`
    );
  };

  const handleChangeFacing = (facing: 'environment' | 'user') => {
    stopPreview();
    const updated = writeCameraPrefs({ preferredFacing: facing });
    setPrefs(updated);
    showSaved(
      isAr ? 'تم تحديث اتجاه العدسة المفضل.' : 'Preferred lens orientation updated.'
    );
  };

  const handleToggleCameraOnly = (cameraOnly: boolean) => {
    const updated = writeCameraPrefs({ cameraOnly });
    setPrefs(updated);
    showSaved(
      cameraOnly
        ? isAr
          ? 'تم تفعيل الالتقاط بالكاميرا فقط عند تسجيل الحضور.'
          : 'Camera-only proof capture enabled for check-in.'
        : isAr
          ? 'تم السماح برفع الصور من الجهاز بجانب الكاميرا.'
          : 'File upload is now allowed alongside live camera capture.'
    );
  };

  const handleTestPreview = async () => {
    if (testing) {
      stopPreview();
      return;
    }
    setTestError(null);
    setDetectError(null);
    try {
      const result = await openCameraStreamWithFallback({
        deviceId: prefs.preferredDeviceId,
        facingMode: prefs.preferredFacing,
        locale,
      });
      streamRef.current = result.stream;
      setTesting(true);
      setTestActiveLabel(result.activeLabel);
      // Re-scan silently now that permission is active to reveal full device labels
      detectVideoCameras(locale, false).then((res) => {
        if (res.cameras.length > 0) {
          setCameras(res.cameras);
          setPermissionGranted(res.permissionGranted);
        }
      });
      window.setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          void videoRef.current.play().catch(() => undefined);
        }
      }, 30);
    } catch (err) {
      stopPreview();
      setTestError(classifyCameraError(err, locale));
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Device Camera Setup & Auto-Detection (accessible to all employees) */}
      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 lg:col-span-8">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <Camera className="h-4 w-4 text-[#0F4C81]" />
              {isAr ? 'إعدادات كاميرا الجهاز (اكتشاف تلقائي)' : 'Device Camera Settings (Auto-Detect)'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {isAr
                ? 'تُحفظ هذه الإعدادات محلياً على هذا الجهاز فقط (لا تستهلك قراءات من قاعدة البيانات).'
                : 'Stored locally on this device only so each phone or laptop keeps its own camera preference.'}
            </p>
          </div>

          <button
            type="button"
            disabled={detecting}
            onClick={handleAutoDetect}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#0F4C81] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0B3A63] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${detecting ? 'animate-spin' : ''}`} />
            {detecting
              ? isAr
                ? 'جاري الكشف...'
                : 'Detecting...'
              : isAr
                ? 'اكتشاف الكاميرات تلقائياً'
                : 'Auto-Detect Cameras'}
          </button>
        </div>

        {savedNotice && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-[#15803D]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{savedNotice}</span>
          </div>
        )}

        {(detectError || testError) && (
          <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-[#B91C1C]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1">
              <div className="font-semibold">
                {(testError ?? detectError)?.rawName}
              </div>
              <p className="leading-relaxed">{(testError ?? detectError)?.message}</p>
            </div>
          </div>
        )}

        {/* Detected Cameras List */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800">
              {isAr ? 'الكاميرات المتاحة على هذا الجهاز' : 'Detected Cameras on This Device'}
            </span>
            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
              {cameras.length} {isAr ? 'كاميرا' : 'found'}
              {permissionGranted ? (isAr ? ' · الإذن مفعّل' : ' · Permitted') : ''}
            </span>
          </div>

          <div className="space-y-2">
            {/* Auto option */}
            <button
              type="button"
              onClick={() => handleSelectCamera(null, null)}
              className={`flex w-full items-center justify-between rounded-lg border px-3.5 py-2.5 text-start text-xs transition-colors ${
                prefs.preferredDeviceId === null
                  ? 'border-[#0F4C81] bg-[#EDF4FA] text-slate-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <div>
                <div className="font-semibold">
                  {isAr ? 'تلقائي (أفضل كاميرا متاحة)' : 'Automatic (Best Available Camera)'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {isAr
                    ? 'يختار الكاميرا المتاحة تلقائياً مع بديل احتياطي آمن.'
                    : 'Automatically picks the available camera with progressive compatibility fallback.'}
                </div>
              </div>
              {prefs.preferredDeviceId === null && (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0F4C81]" />
              )}
            </button>

            {cameras.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center text-xs text-slate-600">
                {isAr
                  ? 'لم يتم العثور على كاميرات بعد. اضغط "اكتشاف الكاميرات تلقائياً" لطلب الإذن وفحص أجهزة الكاميرا المتصلة.'
                  : 'No cameras listed yet. Click "Auto-Detect Cameras" to request permission and scan connected video devices.'}
              </div>
            ) : (
              cameras.map((cam) => {
                const selected = prefs.preferredDeviceId === cam.deviceId;
                return (
                  <button
                    key={cam.deviceId || `cam-${cam.index}`}
                    type="button"
                    onClick={() => handleSelectCamera(cam.deviceId || null, cam.label)}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-start text-xs transition-colors ${
                      selected
                        ? 'border-[#0F4C81] bg-[#EDF4FA] text-slate-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Video
                        className={`h-4 w-4 shrink-0 ${
                          selected ? 'text-[#0F4C81]' : 'text-slate-400'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{cam.label}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {cam.facingHint === 'environment'
                            ? isAr
                              ? 'كاميرا خلفية'
                              : 'Rear / Environment'
                            : cam.facingHint === 'user'
                              ? isAr
                                ? 'كاميرا أمامية / ويب كام'
                                : 'Front / Webcam'
                              : isAr
                                ? 'جهاز فيديو'
                                : 'Video Input'}
                        </div>
                      </div>
                    </div>
                    {selected && <CheckCircle2 className="h-4 w-4 shrink-0 text-[#0F4C81]" />}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Lens Preference & Camera-Only Policy */}
        <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700">
              {isAr ? 'العدسة المفضلة (الوضع التلقائي)' : 'Preferred Lens (Auto Mode)'}
            </label>
            <div className="inline-flex w-full rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => handleChangeFacing('environment')}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  prefs.preferredFacing === 'environment'
                    ? 'bg-white text-[#0F4C81] shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                {isAr ? 'خلفية' : 'Rear'}
              </button>
              <button
                type="button"
                onClick={() => handleChangeFacing('user')}
                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  prefs.preferredFacing === 'user'
                    ? 'bg-white text-[#0F4C81] shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                {isAr ? 'أمامية' : 'Front'}
              </button>
            </div>
          </div>

          <div className="flex items-end">
            <label className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-800">
              <span>
                {isAr ? 'إلزام الالتقاط بالكاميرا فقط' : 'Camera Only for Check-In'}
              </span>
              <input
                type="checkbox"
                checked={prefs.cameraOnly}
                onChange={(e) => handleToggleCameraOnly(e.target.checked)}
                className="rounded border-slate-300 text-[#0F4C81]"
              />
            </label>
          </div>
        </div>

        {/* Live Camera Test Preview */}
        <div className="space-y-2.5 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-800">
              {isAr ? 'اختبار المعاينة الحية' : 'Live Camera Test'}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleTestPreview}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  testing
                    ? 'border border-red-200 bg-red-50 text-[#B91C1C] hover:bg-red-100'
                    : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                {testing ? (
                  <>
                    <Square className="h-3 w-3" />
                    {isAr ? 'إيقاف الاختبار' : 'Stop Test'}
                  </>
                ) : (
                  <>
                    <Camera className="h-3.5 w-3.5 text-[#0F4C81]" />
                    {isAr ? 'اختبار الكاميرا' : 'Test Camera'}
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => onNavigate('checkin')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#EDF4FA] px-3 py-1.5 text-xs font-medium text-[#0F4C81] hover:bg-[#DCEAF7]"
              >
                <MapPinCheck className="h-3.5 w-3.5" />
                {isAr ? 'الانتقال للحضور' : 'Go to Check-In'}
              </button>
            </div>
          </div>

          {testing && (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="aspect-video max-h-[300px] w-full object-cover"
              />
              {testActiveLabel && (
                <div className="border-t border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-300">
                  {testActiveLabel}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Account & Language Summary Sidebar */}
      <div className="space-y-4 lg:col-span-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <User className="h-4 w-4 text-[#0F4C81]" />
            {isAr ? 'معلومات الحساب' : 'Account Summary'}
          </div>
          <div className="space-y-2 text-xs">
            <div>
              <div className="text-[11px] text-slate-400">{isAr ? 'الاسم' : 'Full Name'}</div>
              <div className="font-medium text-slate-900">
                {isAr ? actor.fullNameAr : actor.fullNameEn}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">{isAr ? 'اسم المستخدم' : 'Username'}</div>
              <div className="font-mono text-slate-700">@{actor.username}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">{isAr ? 'الكود الوظيفي' : 'Employee Code'}</div>
              <div className="font-mono text-slate-700">{actor.employeeCode}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">{isAr ? 'الدور' : 'Role'}</div>
              <div className="text-slate-700">{getRoleLabel(actor.role, locale, roles)}</div>
            </div>
            {(actor.departmentNameEn || actor.departmentNameAr) && (
              <div>
                <div className="text-[11px] text-slate-400">{isAr ? 'القسم' : 'Department'}</div>
                <div className="text-slate-700">
                  {isAr ? actor.departmentNameAr : actor.departmentNameEn}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleLocale}
            className="mt-2 flex w-full items-center justify-between rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            <span className="flex items-center gap-1.5">
              <Languages className="h-3.5 w-3.5 text-[#0F4C81]" />
              {isAr ? 'لغة العرض' : 'Display Language'}
            </span>
            <span className="font-semibold text-[#0F4C81]">
              {isAr ? 'English' : 'العربية'}
            </span>
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 space-y-1.5">
          <div className="font-semibold text-slate-800">
            {isAr ? 'نصائح عند عدم ظهور الكاميرا' : 'Troubleshooting Tips'}
          </div>
          <ul className="list-disc space-y-1 ps-4 text-[11px] leading-relaxed">
            <li>
              {isAr
                ? 'أغلق أي تطبيق آخر يستخدم الكاميرا (Zoom، Teams، تطبيق الكاميرا).'
                : 'Close any other app using the camera (Zoom, Teams, Camera app).'}
            </li>
            <li>
              {isAr
                ? 'اسمح بالوصول للكاميرا من أيقونة القفل في شريط عنوان المتصفح.'
                : 'Allow camera access from the lock icon in your browser address bar.'}
            </li>
            <li>
              {isAr
                ? 'على الهواتف يمكنك استخدام زر "فتح كاميرا الجهاز" مباشرة داخل نافذة التصوير.'
                : 'On phones, you can always tap "Open Device Camera" inside the capture modal.'}
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
