import { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import type { AppLocale } from '../types';
import { subscribeOfflineQueueCount } from '../offlineQueue';

interface OfflineIndicatorProps {
  locale: AppLocale;
  syncing?: boolean;
  onSyncNow?: () => void;
}

export function OfflineIndicator({
  locale,
  syncing = false,
  onSyncNow,
}: OfflineIndicatorProps) {
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [queuedCount, setQueuedCount] = useState(0);

  useEffect(() => {
    const onOffline = () => setOffline(true);
    const onOnline = () => setOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    const unsubscribe = subscribeOfflineQueueCount(setQueuedCount);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      unsubscribe();
    };
  }, []);

  if (!offline && queuedCount === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 start-1/2 z-50 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 shadow-lg rtl:translate-x-1/2"
    >
      {offline ? (
        <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-700" />
      ) : (
        <RefreshCw className={`h-3.5 w-3.5 shrink-0 text-[#0F4C81] ${syncing ? 'animate-spin' : ''}`} />
      )}
      <span className="whitespace-nowrap">
        {offline
          ? locale === 'ar'
            ? queuedCount > 0
              ? `دون اتصال · ${queuedCount} سجل بانتظار المزامنة`
              : 'أنت تعمل دون اتصال — سيتم حفظ الحضور محليًا.'
            : queuedCount > 0
              ? `Offline · ${queuedCount} record(s) queued`
              : 'Offline — check-ins will be queued locally.'
          : locale === 'ar'
            ? `${queuedCount} سجل حضور بانتظار المزامنة`
            : `${queuedCount} queued attendance record(s) ready`}
      </span>
      {!offline && queuedCount > 0 && onSyncNow && (
        <button
          type="button"
          disabled={syncing}
          onClick={onSyncNow}
          className="whitespace-nowrap rounded-full bg-[#0F4C81] px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-[#0B3A63] disabled:opacity-50"
        >
          {syncing
            ? locale === 'ar' ? 'جاري...' : 'Syncing...'
            : locale === 'ar' ? 'مزامنة الآن' : 'Sync Now'}
        </button>
      )}
    </div>
  );
}
