import type { AppLocale } from './types';

export interface DeviceCameraInfo {
  deviceId: string;
  label: string;
  index: number;
  facingHint: 'environment' | 'user' | 'unknown';
}

export interface DeviceCameraPrefs {
  preferredDeviceId: string | null;
  preferredLabel: string | null;
  preferredFacing: 'environment' | 'user';
  cameraOnly: boolean;
}

const PREFS_KEY = 'fm_device_camera_prefs_v1';
const LEGACY_CAMERA_ONLY_KEY = 'fm_camera_only';

export function readCameraPrefs(): DeviceCameraPrefs {
  let legacyCameraOnly = true;
  try {
    legacyCameraOnly = localStorage.getItem(LEGACY_CAMERA_ONLY_KEY) !== 'false';
  } catch {
    // ignore
  }
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return {
        preferredDeviceId: null,
        preferredLabel: null,
        preferredFacing: 'environment',
        cameraOnly: legacyCameraOnly,
      };
    }
    const parsed = JSON.parse(raw) as Partial<DeviceCameraPrefs>;
    return {
      preferredDeviceId:
        typeof parsed.preferredDeviceId === 'string' && parsed.preferredDeviceId.length > 0
          ? parsed.preferredDeviceId
          : null,
      preferredLabel:
        typeof parsed.preferredLabel === 'string' && parsed.preferredLabel.length > 0
          ? parsed.preferredLabel
          : null,
      preferredFacing: parsed.preferredFacing === 'user' ? 'user' : 'environment',
      cameraOnly:
        typeof parsed.cameraOnly === 'boolean' ? parsed.cameraOnly : legacyCameraOnly,
    };
  } catch {
    return {
      preferredDeviceId: null,
      preferredLabel: null,
      preferredFacing: 'environment',
      cameraOnly: legacyCameraOnly,
    };
  }
}

export function writeCameraPrefs(patch: Partial<DeviceCameraPrefs>): DeviceCameraPrefs {
  const next: DeviceCameraPrefs = {
    ...readCameraPrefs(),
    ...patch,
  };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    localStorage.setItem(LEGACY_CAMERA_ONLY_KEY, String(next.cameraOnly));
  } catch {
    // ignore storage quota / privacy mode failures
  }
  return next;
}

export type CameraErrorKind =
  | 'unsupported'
  | 'permission'
  | 'not_found'
  | 'in_use'
  | 'overconstrained'
  | 'unknown';

export interface CameraDiagnosticError {
  kind: CameraErrorKind;
  rawName: string;
  message: string;
}

export function classifyCameraError(
  err: unknown,
  locale: AppLocale
): CameraDiagnosticError {
  const isAr = locale === 'ar';
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    /permission|denied|notallowed/i.test(rawMessage)
  ) {
    return {
      kind: 'permission',
      rawName: name || 'NotAllowedError',
      message: isAr
        ? 'تم حظر إذن الكاميرا. اسمح بالوصول إلى الكاميرا من أيقونة القفل في شريط العنوان ثم أعد المحاولة، أو استخدم كاميرا الجهاز مباشرة.'
        : 'Camera permission was blocked. Allow camera access from the address bar lock icon (or reload), then retry, or use your device camera directly.',
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || /in use|busy|could not start/i.test(rawMessage)) {
    return {
      kind: 'in_use',
      rawName: name || 'NotReadableError',
      message: isAr
        ? 'الكاميرا مستخدمة حالياً بواسطة تطبيق أو علامة تبويب أخرى (مثل Zoom أو Teams أو Meet). أغلقها ثم أعد المحاولة.'
        : 'The camera is currently busy in another app or browser tab (e.g., Zoom, Teams, Meet). Close it and try again.',
    };
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      kind: 'overconstrained',
      rawName: name,
      message: isAr
        ? 'الكاميرا المختارة لم تقبل دقة الفيديو المطلوبة. سيتم التبديل تلقائياً إلى الإعداد الافتراضي.'
        : 'The selected camera does not match the requested constraints. Try selecting another camera or Auto.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /not found|no device/i.test(rawMessage)) {
    return {
      kind: 'not_found',
      rawName: name || 'NotFoundError',
      message: isAr
        ? 'لم يكتشف المتصفح أي كاميرا متصلة بهذا الجهاز. تأكد من توصيل الكاميرا أو تفعيلها من إعدادات النظام، ثم اضغط إعادة الكشف.'
        : 'No camera hardware was detected on this device. Check that your camera is connected and enabled in system settings, then tap Auto-Detect again.',
    };
  }

  return {
    kind: 'unknown',
    rawName: name || 'Error',
    message: isAr
      ? `تعذر فتح الكاميرا (${rawMessage || 'خطأ غير معروف'}). تأكد من التوصيل والأذونات ثم أعد المحاولة.`
      : `Unable to open camera (${rawMessage || 'unknown error'}). Check hardware connection and permissions, then retry.`,
  };
}

function inferFacingHint(label: string): 'environment' | 'user' | 'unknown' {
  const lower = label.toLowerCase();
  if (/back|rear|environment|world|خلفية/i.test(lower)) return 'environment';
  if (/front|user|face|selfie|webcam|integrated|hd camera|أمامية/i.test(lower)) return 'user';
  return 'unknown';
}

export interface DetectCamerasResult {
  cameras: DeviceCameraInfo[];
  permissionGranted: boolean;
  error: CameraDiagnosticError | null;
}

/**
 * Lists all video input cameras connected to the device.
 * When requestPermission is true, briefly opens and immediately closes a generic
 * video stream so the browser unlocks human-readable device labels.
 */
export async function detectVideoCameras(
  locale: AppLocale,
  requestPermission = false
): Promise<DetectCamerasResult> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return {
      cameras: [],
      permissionGranted: false,
      error: {
        kind: 'unsupported',
        rawName: 'UnsupportedBrowser',
        message:
          locale === 'ar'
            ? 'هذا المتصفح لا يدعم اكتشاف الكاميرات مباشرة. تأكد من فتح التطبيق عبر HTTPS أو استخدام متصفح حديث.'
            : 'This browser does not support camera auto-detection. Open the app over HTTPS using a modern browser.',
      },
    };
  }

  let permissionGranted = false;
  let error: CameraDiagnosticError | null = null;

  if (requestPermission && navigator.mediaDevices.getUserMedia) {
    try {
      const tempStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      permissionGranted = true;
      tempStream.getTracks().forEach((t) => t.stop());
    } catch (err) {
      error = classifyCameraError(err, locale);
    }
  }

  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const videos = all.filter((d) => d.kind === 'videoinput');
    const cameras: DeviceCameraInfo[] = videos.map((d, idx) => {
      const fallbackLabel =
        locale === 'ar' ? `كاميرا #${idx + 1}` : `Camera #${idx + 1}`;
      const label = d.label.trim() || fallbackLabel;
      if (d.label.trim()) permissionGranted = true;
      return {
        deviceId: d.deviceId,
        label,
        index: idx + 1,
        facingHint: inferFacingHint(d.label),
      };
    });

    // If cameras exist after unlocking labels, clear non-permission transient errors
    if (cameras.length > 0 && error && error.kind === 'not_found') {
      error = null;
    }

    return { cameras, permissionGranted, error };
  } catch (err) {
    return {
      cameras: [],
      permissionGranted,
      error: error ?? classifyCameraError(err, locale),
    };
  }
}

export interface OpenCameraResult {
  stream: MediaStream;
  activeDeviceId: string | null;
  activeLabel: string | null;
}

/**
 * Progressive getUserMedia opener that avoids unnecessary NotFound/Overconstrained
 * errors across laptops, USB webcams, and Android/iOS browsers:
 * 1) Preferred exact deviceId (if saved by employee in User Settings)
 * 2) Ideal facingMode without brittle fixed resolution requirements
 * 3) Bare `{ video: true }` fallback for maximum hardware compatibility
 */
export async function openCameraStreamWithFallback(options: {
  deviceId?: string | null;
  facingMode?: 'environment' | 'user';
  locale: AppLocale;
}): Promise<OpenCameraResult> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw {
      name: 'UnsupportedBrowser',
      message:
        options.locale === 'ar'
          ? 'المتصفح الحالي لا يدعم تشغيل الكاميرا مباشرة.'
          : 'This browser does not support live camera access.',
    };
  }

  const attempts: MediaStreamConstraints[] = [];

  if (options.deviceId) {
    attempts.push({
      video: { deviceId: { exact: options.deviceId } },
      audio: false,
    });
  }
  if (options.facingMode) {
    attempts.push({
      video: { facingMode: { ideal: options.facingMode } },
      audio: false,
    });
  }
  attempts.push({
    video: true,
    audio: false,
  });

  let lastErr: unknown = null;
  for (const constraints of attempts) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings?.();
      return {
        stream,
        activeDeviceId: settings?.deviceId ?? null,
        activeLabel: track?.label ?? null,
      };
    } catch (err) {
      lastErr = err;
      const name =
        typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name)
          : '';
      // If user explicitly denied permission, don't spam additional prompts
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw err;
      }
    }
  }

  throw lastErr ?? new Error('Unable to open camera.');
}
