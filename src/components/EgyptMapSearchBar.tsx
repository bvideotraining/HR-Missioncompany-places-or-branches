import { useEffect, useRef, useState } from 'react';
import { Loader2, MapPin, Search, X } from 'lucide-react';
import type { AppLocale } from '../types';
import {
  searchEgyptLocalPlaces,
  type EgyptGeoPlaceKind,
  type EgyptGeoSearchResult,
} from '../egyptGeo';

interface EgyptMapSearchBarProps {
  locale: AppLocale;
  onSelect: (result: EgyptGeoSearchResult) => void;
}

const KIND_LABELS: Record<EgyptGeoPlaceKind, { ar: string; en: string }> = {
  place: { ar: 'معلم / مكان', en: 'Place' },
  city: { ar: 'مدينة', en: 'City' },
  street: { ar: 'شارع', en: 'Street' },
  area: { ar: 'منطقة / حي', en: 'Area' },
};

export function EgyptMapSearchBar({ locale, onSelect }: EgyptMapSearchBarProps) {
  const isAr = locale === 'ar';
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<EgyptGeoSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const runSearch = async (raw: string) => {
    const q = raw.trim();
    if (q.length < 2) {
      setResults([]);
      setOpen(false);
      setSearchedOnce(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    // Show immediate local Egypt matches right away while remote geocoding runs
    const localImmediate = searchEgyptLocalPlaces(q, 4);
    if (localImmediate.length > 0) {
      setResults(localImmediate);
      setOpen(true);
    }

    setSearching(true);
    try {
      const res = await fetch(
        `/v1/geo/search?q=${encodeURIComponent(q)}&lang=${locale}`,
        { signal: controller.signal }
      );
      if (res.ok) {
        const json = (await res.json()) as { results?: EgyptGeoSearchResult[] };
        if (Array.isArray(json.results)) {
          setResults(json.results);
          setOpen(true);
          setSearchedOnce(true);
          return;
        }
      }
      setResults(localImmediate);
      setOpen(true);
      setSearchedOnce(true);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setResults(localImmediate);
      setOpen(true);
      setSearchedOnce(true);
    } finally {
      if (!controller.signal.aborted) {
        setSearching(false);
      }
    }
  };

  // Debounced search as user types
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      abortRef.current?.abort();
      setResults([]);
      setOpen(false);
      setSearching(false);
      setSearchedOnce(false);
      return;
    }

    const timer = window.setTimeout(() => {
      void runSearch(trimmed);
    }, 320);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, locale]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, []);

  const handlePick = (item: EgyptGeoSearchResult) => {
    onSelect(item);
    setQuery(isAr ? item.nameAr : item.nameEn);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={query}
            onFocus={() => {
              if (results.length > 0) setOpen(true);
            }}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void runSearch(query);
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            placeholder={
              isAr
                ? 'ابحث باسم المكان، المدينة، الشارع، أو المنطقة...'
                : 'Search place name, city, street, or area...'
            }
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pe-8 ps-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F4C81] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setResults([]);
                setOpen(false);
                setSearchedOnce(false);
              }}
              aria-label={isAr ? 'مسح البحث' : 'Clear search'}
              className="absolute end-2 top-2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void runSearch(query)}
          disabled={searching || query.trim().length < 2}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-[#0F4C81] hover:bg-[#EDF4FA] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {searching ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          {isAr ? 'بحث' : 'Search'}
        </button>
      </div>

      {open && (
        <div className="absolute z-[1100] mt-1 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {searching && results.length === 0 ? (
            <div className="flex items-center gap-2 px-3 py-3 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0F4C81]" />
              {isAr ? 'جاري البحث على خريطة مصر...' : 'Searching Egypt map...'}
            </div>
          ) : results.length === 0 && searchedOnce ? (
            <div className="px-3 py-3 text-xs text-slate-500">
              {isAr
                ? 'لم يتم العثور على نتائج مطابقة داخل مصر. جرّب اسم مدينة أو شارع آخر.'
                : 'No matching locations found in Egypt. Try another place, city, street, or area.'}
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {results.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => handlePick(item)}
                    className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-start transition-colors hover:bg-[#EDF4FA]"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F4C81]" />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-900">
                          <span className="truncate">
                            {isAr ? item.nameAr : item.nameEn}
                          </span>
                          <span className="text-[11px] font-normal text-slate-400">
                            · {KIND_LABELS[item.kind][locale]}
                          </span>
                        </div>
                        <div className="truncate text-[11px] text-slate-500">
                          {isAr ? item.addressAr : item.addressEn}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400 tabular-nums">
                      {item.lat.toFixed(4)}, {item.lng.toFixed(4)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
