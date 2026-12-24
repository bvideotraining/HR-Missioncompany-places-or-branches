export const EGYPT_BOUNDS = {
  minLat: 21.7,
  maxLat: 31.8,
  minLng: 24.7,
  maxLng: 37.0,
} as const;

export const DEFAULT_CAIRO_COORDS = {
  lat: 30.0444,
  lng: 31.2357,
} as const;

export function isInsideEgypt(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return (
    lat >= EGYPT_BOUNDS.minLat &&
    lat <= EGYPT_BOUNDS.maxLat &&
    lng >= EGYPT_BOUNDS.minLng &&
    lng <= EGYPT_BOUNDS.maxLng
  );
}

export type EgyptGeoPlaceKind = 'city' | 'area' | 'street' | 'place';

export interface EgyptGeoSearchResult {
  id: string;
  lat: number;
  lng: number;
  nameEn: string;
  nameAr: string;
  addressEn: string;
  addressAr: string;
  kind: EgyptGeoPlaceKind;
  source: 'osm' | 'photon' | 'local';
}

interface EgyptHub {
  lat: number;
  lng: number;
  ar: string;
  en: string;
  kind?: EgyptGeoPlaceKind;
}

const EGYPT_HUBS: EgyptHub[] = [
  { lat: 30.0561, lng: 31.3301, ar: 'مدينة نصر، القاهرة', en: 'Nasr City, Cairo', kind: 'area' },
  { lat: 30.0581, lng: 31.3368, ar: 'شارع عباس العقاد، مدينة نصر، القاهرة', en: 'Abbas El Akkad Street, Nasr City, Cairo', kind: 'street' },
  { lat: 30.0628, lng: 31.3455, ar: 'شارع مكرم عبيد، مدينة نصر، القاهرة', en: 'Makram Ebeid Street, Nasr City, Cairo', kind: 'street' },
  { lat: 30.0254, lng: 31.4913, ar: 'التجمع الخامس، القاهرة الجديدة', en: 'Fifth Settlement, New Cairo', kind: 'area' },
  { lat: 30.0209, lng: 31.4561, ar: 'شارع التسعين، التجمع الخامس، القاهرة الجديدة', en: '90th Street, Fifth Settlement, New Cairo', kind: 'street' },
  { lat: 30.0155, lng: 31.7376, ar: 'العاصمة الإدارية الجديدة، القاهرة', en: 'New Administrative Capital, Cairo', kind: 'city' },
  { lat: 29.9602, lng: 31.2756, ar: 'المعادي، القاهرة', en: 'Maadi, Cairo', kind: 'area' },
  { lat: 29.9628, lng: 31.2571, ar: 'شارع 9، المعادي، القاهرة', en: 'Street 9, Maadi, Cairo', kind: 'street' },
  { lat: 30.0444, lng: 31.2357, ar: 'وسط البلد، القاهرة', en: 'Downtown Cairo', kind: 'area' },
  { lat: 30.0444, lng: 31.2358, ar: 'ميدان التحرير، وسط البلد، القاهرة', en: 'Tahrir Square, Downtown Cairo', kind: 'place' },
  { lat: 30.0609, lng: 31.2197, ar: 'الزمالك، القاهرة', en: 'Zamalek, Cairo', kind: 'area' },
  { lat: 30.0911, lng: 31.3256, ar: 'مصر الجديدة (هليوبوليس)، القاهرة', en: 'Heliopolis, Cairo', kind: 'area' },
  { lat: 30.0875, lng: 31.3314, ar: 'ميدان روكسي، مصر الجديدة، القاهرة', en: 'Roxy Square, Heliopolis, Cairo', kind: 'place' },
  { lat: 30.1219, lng: 31.4056, ar: 'مطار القاهرة الدولي، القاهرة', en: 'Cairo International Airport, Cairo', kind: 'place' },
  { lat: 30.0771, lng: 31.2859, ar: 'العباسية، القاهرة', en: 'Abbassia, Cairo', kind: 'area' },
  { lat: 30.1456, lng: 31.6295, ar: 'مدينة الشروق، القاهرة', en: 'El Shorouk City, Cairo', kind: 'city' },
  { lat: 30.1066, lng: 31.6012, ar: 'مدينتي، القاهرة الجديدة', en: 'Madinaty, New Cairo', kind: 'area' },
  { lat: 30.0131, lng: 31.2089, ar: 'الجيزة', en: 'Giza', kind: 'city' },
  { lat: 30.0394, lng: 31.2116, ar: 'الدقي، الجيزة', en: 'Dokki, Giza', kind: 'area' },
  { lat: 30.0566, lng: 31.2011, ar: 'المهندسين، الجيزة', en: 'Mohandessin, Giza', kind: 'area' },
  { lat: 30.0545, lng: 31.2036, ar: 'شارع جامعة الدول العربية، المهندسين، الجيزة', en: 'Gameat El Dowal El Arabeya St, Mohandessin, Giza', kind: 'street' },
  { lat: 29.9949, lng: 31.1588, ar: 'شارع الهرم، الجيزة', en: 'Al Haram Street, Giza', kind: 'street' },
  { lat: 29.9792, lng: 31.1342, ar: 'أهرامات الجيزة، الجيزة', en: 'Giza Pyramids, Giza', kind: 'place' },
  { lat: 29.9612, lng: 30.9225, ar: 'مدينة 6 أكتوبر، الجيزة', en: '6th of October City, Giza', kind: 'city' },
  { lat: 30.0258, lng: 30.9856, ar: 'الشيخ زايد، الجيزة', en: 'Sheikh Zayed City, Giza', kind: 'city' },
  { lat: 30.0715, lng: 31.0215, ar: 'القرية الذكية، طريق مصر الإسكندرية الصحراوي، الجيزة', en: 'Smart Village, Cairo-Alexandria Desert Rd, Giza', kind: 'place' },
  { lat: 31.2001, lng: 29.9187, ar: 'الإسكندرية', en: 'Alexandria', kind: 'city' },
  { lat: 31.2089, lng: 29.9092, ar: 'محطة الرمل، الإسكندرية', en: 'Raml Station, Alexandria', kind: 'area' },
  { lat: 31.2242, lng: 29.9469, ar: 'سموحة، الإسكندرية', en: 'Smouha, Alexandria', kind: 'area' },
  { lat: 31.2356, lng: 29.9531, ar: 'كورنيش الإسكندرية (طريق الجيش)', en: 'Alexandria Corniche (El Geish Rd)', kind: 'street' },
  { lat: 31.2653, lng: 32.3019, ar: 'بورسعيد', en: 'Port Said', kind: 'city' },
  { lat: 30.5852, lng: 32.2654, ar: 'الإسماعيلية', en: 'Ismailia', kind: 'city' },
  { lat: 29.9668, lng: 32.5498, ar: 'السويس', en: 'Suez', kind: 'city' },
  { lat: 29.6694, lng: 32.3372, ar: 'العين السخنة، السويس', en: 'Ain Sokhna, Suez', kind: 'area' },
  { lat: 30.7865, lng: 31.0004, ar: 'طنطا، الغربية', en: 'Tanta, Gharbia', kind: 'city' },
  { lat: 31.0409, lng: 31.3785, ar: 'المنصورة، الدقهلية', en: 'Mansoura, Dakahlia', kind: 'city' },
  { lat: 30.5877, lng: 31.5020, ar: 'الزقازيق، الشرقية', en: 'Zagazig, Sharqia', kind: 'city' },
  { lat: 30.2952, lng: 31.7418, ar: 'العاشر من رمضان، الشرقية', en: '10th of Ramadan City, Sharqia', kind: 'city' },
  { lat: 30.4659, lng: 31.1848, ar: 'بنها، القليوبية', en: 'Banha, Qalyubia', kind: 'city' },
  { lat: 31.4175, lng: 31.8144, ar: 'دمياط', en: 'Damietta', kind: 'city' },
  { lat: 31.1107, lng: 30.9388, ar: 'كفر الشيخ', en: 'Kafr El-Sheikh', kind: 'city' },
  { lat: 31.0379, lng: 30.4726, ar: 'دمنهور، البحيرة', en: 'Damanhour, Beheira', kind: 'city' },
  { lat: 30.5503, lng: 31.0106, ar: 'شبين الكوم، المنوفية', en: 'Shibin El Kom, Monufia', kind: 'city' },
  { lat: 29.3084, lng: 30.8428, ar: 'الفيوم', en: 'Fayoum', kind: 'city' },
  { lat: 29.0661, lng: 31.0994, ar: 'بني سويف', en: 'Beni Suef', kind: 'city' },
  { lat: 28.1099, lng: 30.7503, ar: 'المنيا', en: 'Minya', kind: 'city' },
  { lat: 27.1809, lng: 31.1837, ar: 'أسيوط', en: 'Asyut', kind: 'city' },
  { lat: 26.5569, lng: 31.6948, ar: 'سوهاج', en: 'Sohag', kind: 'city' },
  { lat: 26.1551, lng: 32.7160, ar: 'قنا', en: 'Qena', kind: 'city' },
  { lat: 25.6872, lng: 32.6396, ar: 'الأقصر', en: 'Luxor', kind: 'city' },
  { lat: 24.0889, lng: 32.8998, ar: 'أسوان', en: 'Aswan', kind: 'city' },
  { lat: 27.2579, lng: 33.8116, ar: 'الغردقة، البحر الأحمر', en: 'Hurghada, Red Sea', kind: 'city' },
  { lat: 27.9158, lng: 34.3299, ar: 'شرم الشيخ، جنوب سيناء', en: 'Sharm El-Sheikh, South Sinai', kind: 'city' },
  { lat: 31.1292, lng: 33.8000, ar: 'العريش، شمال سيناء', en: 'El-Arish, North Sinai', kind: 'city' },
  { lat: 31.3543, lng: 27.2373, ar: 'مرسى مطروح', en: 'Marsa Matrouh', kind: 'city' },
  { lat: 29.2032, lng: 25.5195, ar: 'واحة سيوة', en: 'Siwa Oasis', kind: 'place' },
];

export function quickDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function resolveEgyptPlaceLabel(lat: number, lng: number): { ar: string; en: string } {
  if (!isInsideEgypt(lat, lng)) {
    return { ar: 'خارج حدود مصر', en: 'Outside Egypt' };
  }
  let nearest = EGYPT_HUBS[0];
  let minKm = Infinity;
  for (const hub of EGYPT_HUBS) {
    const km = quickDistanceKm(lat, lng, hub.lat, hub.lng);
    if (km < minKm) {
      minKm = km;
      nearest = hub;
    }
  }
  if (minKm <= 45) {
    return { ar: `${nearest.ar}، مصر`, en: `${nearest.en}, Egypt` };
  }
  return { ar: `مصر (بالقرب من ${nearest.ar})`, en: `Egypt (near ${nearest.en})` };
}

function normalizeSearchToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ');
}

export function searchEgyptLocalPlaces(query: string, limit = 6): EgyptGeoSearchResult[] {
  const q = normalizeSearchToken(query);
  if (!q) return [];
  const terms = q.split(' ').filter(Boolean);

  const scored: Array<{ score: number; item: EgyptGeoSearchResult }> = [];
  for (let i = 0; i < EGYPT_HUBS.length; i++) {
    const hub = EGYPT_HUBS[i];
    const enNorm = normalizeSearchToken(hub.en);
    const arNorm = normalizeSearchToken(hub.ar);
    const combined = `${enNorm} ${arNorm}`;
    if (!terms.every((term) => combined.includes(term))) continue;

    const startsMatch = enNorm.startsWith(q) || arNorm.startsWith(q) ? 2 : 0;
    const exactWord = enNorm.includes(` ${q}`) || arNorm.includes(` ${q}`) ? 1 : 0;
    scored.push({
      score: startsMatch + exactWord,
      item: {
        id: `local-${i}`,
        lat: hub.lat,
        lng: hub.lng,
        nameEn: hub.en.split(',')[0].trim(),
        nameAr: hub.ar.split('،')[0].trim(),
        addressEn: `${hub.en}, Egypt`,
        addressAr: `${hub.ar}، مصر`,
        kind: hub.kind ?? 'area',
        source: 'local',
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
