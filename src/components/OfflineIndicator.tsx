import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import type { AppLocale } from '../types';

export function OfflineIndicator({ locale }: { locale: AppLocale }) {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 start-4 z-50 inline-flex items-center gap-2 rounded-lg bg-[#B45309] px-3 py-1.5 text-xs font-medium text-white shadow-lg">
      <WifiOff className="h-3.5 w-3.5" />
      <span>
        {locale === 'ar'
          ? 'وضع عدم الاتصال — يتم استخدام البيانات المخزنة مؤقتاً.'
          : 'Offline mode — showing cached workspace data.'}
      </span>
    </div>
  );
}
