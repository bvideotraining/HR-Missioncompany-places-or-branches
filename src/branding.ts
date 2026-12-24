import type { AppBrandingConfig, AppLocale } from './types';

export const DEFAULT_APP_BRANDING: AppBrandingConfig = {
  appNameEn: 'FieldMission',
  appNameAr: 'فيلد ميشن',
  sloganEn: 'Field Operations & Off-Site Attendance',
  sloganAr: 'إدارة المهام الميدانية والحضور عن بُعد',
  logoDataUrl: null,
  primaryColor: '#0F4C81',
  primaryHoverColor: '#0B3A63',
  accentSoftColor: '#EDF4FA',
  canvasColor: '#F6F8FA',
};

export interface BrandColorPreset {
  id: string;
  labelEn: string;
  labelAr: string;
  primaryColor: string;
  primaryHoverColor: string;
  accentSoftColor: string;
  canvasColor: string;
}

export const BRAND_COLOR_PRESETS: BrandColorPreset[] = [
  {
    id: 'cobalt',
    labelEn: 'Cobalt Blue',
    labelAr: 'أزرق كوبالت',
    primaryColor: '#0F4C81',
    primaryHoverColor: '#0B3A63',
    accentSoftColor: '#EDF4FA',
    canvasColor: '#F6F8FA',
  },
  {
    id: 'emerald',
    labelEn: 'Field Emerald',
    labelAr: 'أخضر زمردي',
    primaryColor: '#0F6B4E',
    primaryHoverColor: '#0A523B',
    accentSoftColor: '#EAF6F1',
    canvasColor: '#F5F9F7',
  },
  {
    id: 'indigo',
    labelEn: 'Royal Indigo',
    labelAr: 'نيلي ملكي',
    primaryColor: '#2B3E8C',
    primaryHoverColor: '#1F2E6B',
    accentSoftColor: '#EEF1FA',
    canvasColor: '#F6F7FB',
  },
  {
    id: 'teal',
    labelEn: 'Harbor Teal',
    labelAr: 'فيروزي داكن',
    primaryColor: '#0F5C6E',
    primaryHoverColor: '#0B4654',
    accentSoftColor: '#EAF4F6',
    canvasColor: '#F5F8F9',
  },
  {
    id: 'terracotta',
    labelEn: 'Cairo Terracotta',
    labelAr: 'طوبي دافئ',
    primaryColor: '#9A3412',
    primaryHoverColor: '#7C2D12',
    accentSoftColor: '#FDF1EC',
    canvasColor: '#FAF7F5',
  },
  {
    id: 'plum',
    labelEn: 'Executive Plum',
    labelAr: 'بنفسجي تنفيذي',
    primaryColor: '#6B21A8',
    primaryHoverColor: '#581C87',
    accentSoftColor: '#F5EEFA',
    canvasColor: '#F8F6FA',
  },
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function normalizeHex(value: string | null | undefined, fallback: string): string {
  if (typeof value === 'string' && HEX_COLOR_RE.test(value.trim())) {
    return value.trim().toUpperCase();
  }
  return fallback;
}

export function normalizeBranding(
  raw?: Partial<AppBrandingConfig> | null
): AppBrandingConfig {
  if (!raw) return { ...DEFAULT_APP_BRANDING };
  const logoRaw =
    typeof raw.logoDataUrl === 'string' && raw.logoDataUrl.trim().length > 0
      ? raw.logoDataUrl.trim()
      : null;
  const safeLogo =
    logoRaw &&
    (logoRaw.startsWith('https://') ||
      logoRaw.startsWith('http://') ||
      logoRaw.startsWith('data:image/png;base64,') ||
      logoRaw.startsWith('data:image/jpeg;base64,') ||
      logoRaw.startsWith('data:image/webp;base64,') ||
      logoRaw.startsWith('data:image/svg+xml'))
      ? logoRaw
      : null;

  return {
    appNameEn: raw.appNameEn?.trim() || DEFAULT_APP_BRANDING.appNameEn,
    appNameAr: raw.appNameAr?.trim() || DEFAULT_APP_BRANDING.appNameAr,
    sloganEn:
      typeof raw.sloganEn === 'string'
        ? raw.sloganEn.trim()
        : DEFAULT_APP_BRANDING.sloganEn,
    sloganAr:
      typeof raw.sloganAr === 'string'
        ? raw.sloganAr.trim()
        : DEFAULT_APP_BRANDING.sloganAr,
    logoDataUrl: safeLogo,
    primaryColor: normalizeHex(raw.primaryColor, DEFAULT_APP_BRANDING.primaryColor),
    primaryHoverColor: normalizeHex(
      raw.primaryHoverColor,
      DEFAULT_APP_BRANDING.primaryHoverColor
    ),
    accentSoftColor: normalizeHex(
      raw.accentSoftColor,
      DEFAULT_APP_BRANDING.accentSoftColor
    ),
    canvasColor: normalizeHex(raw.canvasColor, DEFAULT_APP_BRANDING.canvasColor),
    updatedAt: raw.updatedAt,
  };
}

export function darkenHex(hex: string, factor = 0.2): string {
  const clean = normalizeHex(hex, DEFAULT_APP_BRANDING.primaryColor).slice(1);
  const r = Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * (1 - factor)));
  const g = Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * (1 - factor)));
  const b = Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * (1 - factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function lightenHex(hex: string, mixWhite = 0.91): string {
  const clean = normalizeHex(hex, DEFAULT_APP_BRANDING.primaryColor).slice(1);
  const r = Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * (1 - mixWhite) + 255 * mixWhite));
  const g = Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * (1 - mixWhite) + 255 * mixWhite));
  const b = Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * (1 - mixWhite) + 255 * mixWhite));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function getBrandDisplayName(branding: AppBrandingConfig, locale: AppLocale): string {
  return locale === 'ar' ? branding.appNameAr : branding.appNameEn;
}

export function getBrandSlogan(branding: AppBrandingConfig, locale: AppLocale): string {
  return locale === 'ar' ? branding.sloganAr : branding.sloganEn;
}

export function applyAppBrandingToDocument(
  branding: AppBrandingConfig,
  locale: AppLocale
): void {
  const normalized = normalizeBranding(branding);
  const root = document.documentElement;
  root.style.setProperty('--brand-primary', normalized.primaryColor);
  root.style.setProperty('--brand-primary-hover', normalized.primaryHoverColor);
  root.style.setProperty('--brand-soft', normalized.accentSoftColor);
  root.style.setProperty('--brand-canvas', normalized.canvasColor);

  const name = getBrandDisplayName(normalized, locale);
  const slogan = getBrandSlogan(normalized, locale);
  document.title = slogan ? `${name} — ${slogan}` : name;

  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) themeMeta.content = normalized.primaryColor;

  const appleTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  if (appleTitle) appleTitle.content = name.slice(0, 18);

  if (normalized.logoDataUrl) {
    const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (iconLink) {
      iconLink.href = normalized.logoDataUrl;
    }
  }
}

const BRANDING_CACHE_KEY = 'fm_branding_cache_v1';

export function readCachedBranding(): AppBrandingConfig {
  try {
    const raw = localStorage.getItem(BRANDING_CACHE_KEY);
    if (!raw) return { ...DEFAULT_APP_BRANDING };
    return normalizeBranding(JSON.parse(raw) as Partial<AppBrandingConfig>);
  } catch {
    return { ...DEFAULT_APP_BRANDING };
  }
}

export function writeCachedBranding(branding: AppBrandingConfig): void {
  try {
    localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(normalizeBranding(branding)));
  } catch {
    // Ignore storage quota issues
  }
}

/**
 * Resizes an uploaded logo image client-side so it fits comfortably inside
 * Firestore (<= 80KB data URL) while remaining crisp at header/icon sizes.
 */
export async function resizeLogoFileToDataUrl(file: File): Promise<string> {
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
  if (!allowed.includes(file.type)) {
    throw new Error('Unsupported logo format. Please upload PNG, JPG, WebP, or SVG.');
  }
  if (file.size > 4 * 1024 * 1024) {
    throw new Error('Logo file is too large (max 4 MB).');
  }

  const readAsDataUrl = (f: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read the logo file.'));
      reader.readAsDataURL(f);
    });

  const dataUrl = await readAsDataUrl(file);
  if (file.type === 'image/svg+xml' && dataUrl.length <= 75000) {
    return dataUrl;
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode image file.'));
    el.src = dataUrl;
  });

  const maxDim = 256;
  const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
  const targetW = Math.max(1, Math.round((img.width || 128) * ratio));
  const targetH = Math.max(1, Math.round((img.height || 128) * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable for logo processing.');
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let out = canvas.toDataURL('image/png');
  if (out.length > 80000) {
    out = canvas.toDataURL('image/webp', 0.85);
  }
  if (out.length > 80000) {
    canvas.width = Math.max(1, Math.round(targetW * 0.6));
    canvas.height = Math.max(1, Math.round(targetH * 0.6));
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    out = canvas.toDataURL('image/webp', 0.78);
  }
  if (out.length > 85000) {
    throw new Error('Logo image is still too large after compression. Try a simpler image or HTTPS URL.');
  }
  return out;
}
