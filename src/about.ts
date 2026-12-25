import type { AppAboutConfig } from './types';

export const DEFAULT_APP_ABOUT: AppAboutConfig = {
  ownerName: 'Mohamed Mahmoud Sabry',
  email: 'hr.mecgegypt@gmail.com',
  appName: 'Field Mission',
  appVersion: 'V2',
};

const ABOUT_CACHE_KEY = 'fm_about_cache_v1';

export const ABOUT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeAbout(raw?: Partial<AppAboutConfig> | null): AppAboutConfig {
  if (!raw) return { ...DEFAULT_APP_ABOUT };
  const ownerName =
    typeof raw.ownerName === 'string' && raw.ownerName.trim().length > 0
      ? raw.ownerName.trim().slice(0, 120)
      : DEFAULT_APP_ABOUT.ownerName;
  const emailRaw =
    typeof raw.email === 'string' ? raw.email.trim().slice(0, 160) : '';
  const email = ABOUT_EMAIL_REGEX.test(emailRaw)
    ? emailRaw
    : DEFAULT_APP_ABOUT.email;
  const appName =
    typeof raw.appName === 'string' && raw.appName.trim().length > 0
      ? raw.appName.trim().slice(0, 80)
      : DEFAULT_APP_ABOUT.appName;
  const appVersion =
    typeof raw.appVersion === 'string' && raw.appVersion.trim().length > 0
      ? raw.appVersion.trim().slice(0, 32)
      : DEFAULT_APP_ABOUT.appVersion;

  return {
    ownerName,
    email,
    appName,
    appVersion,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

export function readCachedAbout(): AppAboutConfig {
  try {
    const raw = localStorage.getItem(ABOUT_CACHE_KEY);
    if (!raw) return { ...DEFAULT_APP_ABOUT };
    return normalizeAbout(JSON.parse(raw) as Partial<AppAboutConfig>);
  } catch {
    return { ...DEFAULT_APP_ABOUT };
  }
}

export function writeCachedAbout(about: AppAboutConfig): void {
  try {
    localStorage.setItem(ABOUT_CACHE_KEY, JSON.stringify(normalizeAbout(about)));
  } catch {
    // Ignore storage quota issues
  }
}
