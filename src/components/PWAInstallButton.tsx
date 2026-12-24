import { useState } from 'react';
import { Download, Smartphone } from 'lucide-react';
import type { AppLocale } from '../types';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  locale: AppLocale;
  variant?: 'sidebar' | 'primary';
  className?: string;
}

export function PWAInstallButton({
  locale,
  variant = 'sidebar',
  className = '',
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={
          variant === 'primary'
            ? `inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#0F4C81] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0B3A63] ${className}`
            : `flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0F4C81] transition-colors hover:bg-[#EDF4FA] ${className}`
        }
      >
        <Download className="h-3.5 w-3.5" />
        {locale === 'ar' ? 'تثبيت التطبيق على الجهاز' : 'Install App'}
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            variant === 'primary'
              ? `inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 ${className}`
              : `flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 ${className}`
          }
        >
          <Smartphone className="h-3.5 w-3.5 text-[#0F4C81]" />
          {locale === 'ar' ? 'تثبيت على آيفون' : 'Install on iOS'}
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
            <div className="w-full max-w-sm space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
              <h3 className="text-sm font-semibold text-slate-900">
                {locale === 'ar' ? 'تثبيت التطبيق على iPhone / iPad' : 'Install on iPhone / iPad'}
              </h3>
              <p className="text-xs leading-relaxed text-slate-600">
                {locale === 'ar' ? (
                  <>
                    1. اضغط على زر <strong>مشاركة (Share)</strong> في شريط Safari.
                    <br />
                    2. مرر للأسفل واختر <strong>إضافة إلى الشاشة الرئيسية</strong>.
                  </>
                ) : (
                  <>
                    1. Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
                    <br />
                    2. Scroll down and tap <strong>Add to Home Screen</strong>.
                  </>
                )}
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full rounded-lg bg-[#0F4C81] py-2 text-xs font-medium text-white hover:bg-[#0B3A63]"
              >
                {locale === 'ar' ? 'إغلاق' : 'Close'}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
