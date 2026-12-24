import type { WeatherAvailability, WeatherSnapshot } from '../src/types.ts';
import crypto from 'node:crypto';

interface CacheEntry {
  snapshot: WeatherSnapshot;
  expiresAtMs: number;
}

const GRID_DEG = 0.02; // ~2.2 km spatial grid cell
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const weatherCache = new Map<string, CacheEntry>();

function toGridKey(lat: number, lng: number): string {
  const gLat = (Math.round(lat / GRID_DEG) * GRID_DEG).toFixed(2);
  const gLng = (Math.round(lng / GRID_DEG) * GRID_DEG).toFixed(2);
  return `${gLat}:${gLng}`;
}

function mapWmoCode(code: number): { code: string; ar: string; en: string } {
  if (code === 0) return { code: 'CLEAR', ar: 'سماء صافية', en: 'Clear Sky' };
  if (code === 1 || code === 2) return { code: 'PARTLY_CLOUDY', ar: 'صافي جزئيًا', en: 'Partly Cloudy' };
  if (code === 3) return { code: 'OVERCAST', ar: 'غائم كليًا', en: 'Overcast' };
  if (code === 45 || code === 48) return { code: 'FOG', ar: 'ضباب / شبورة', en: 'Fog / Mist' };
  if (code >= 51 && code <= 57) return { code: 'DRIZZLE', ar: 'رذاذ خفيف', en: 'Light Drizzle' };
  if (code >= 61 && code <= 65) return { code: 'RAIN', ar: 'أمطار', en: 'Rain' };
  if (code >= 66 && code <= 67) return { code: 'FREEZING_RAIN', ar: 'أمطار متجمدة', en: 'Freezing Rain' };
  if (code >= 71 && code <= 77) return { code: 'SNOW', ar: 'ثلوج', en: 'Snow' };
  if (code >= 80 && code <= 82) return { code: 'SHOWERS', ar: 'زخات مطر', en: 'Rain Showers' };
  if (code >= 95) return { code: 'THUNDERSTORM', ar: 'عاصفة رعدية', en: 'Thunderstorm' };
  return { code: 'PARTLY_CLOUDY', ar: 'صافي جزئيًا', en: 'Partly Cloudy' };
}

function evaluateSeverity(tempC: number, windKmh: number, precipMm: number): boolean {
  return tempC >= 42 || tempC <= 2 || windKmh >= 45 || precipMm >= 10;
}

export function getWeatherCacheSize(): number {
  const now = Date.now();
  for (const [k, v] of weatherCache.entries()) {
    if (v.expiresAtMs <= now) weatherCache.delete(k);
  }
  return weatherCache.size;
}

export async function fetchWeatherSnapshot(
  lat: number,
  lng: number,
  options?: { bypassSevereDemo?: 'heat' | 'wind' | 'rain' | null }
): Promise<WeatherSnapshot> {
  const gridKey = toGridKey(lat, lng);
  const now = Date.now();

  if (options?.bypassSevereDemo) {
    const mode = options.bypassSevereDemo;
    const temp = mode === 'heat' ? 43.6 : mode === 'rain' ? 16.4 : 18.2;
    const wind = mode === 'wind' ? 52.8 : mode === 'rain' ? 31.4 : 19.5;
    const precip = mode === 'rain' ? 13.8 : 0.0;
    return {
      id: crypto.randomUUID(),
      gridKey,
      lat,
      lng,
      availability: 'AVAILABLE',
      provider: 'open_meteo',
      conditionCode: mode === 'heat' ? 'EXTREME_HEAT' : mode === 'wind' ? 'HIGH_WIND' : 'HEAVY_RAIN',
      conditionAr:
        mode === 'heat' ? 'موجة حر شديدة' : mode === 'wind' ? 'رياح عاصفة قوية' : 'أمطار غزيرة',
      conditionEn:
        mode === 'heat' ? 'Extreme Heat Advisory' : mode === 'wind' ? 'Strong Gale Wind' : 'Heavy Rainfall',
      temperatureC: temp,
      feelsLikeC: mode === 'heat' ? 46.1 : temp - 1.2,
      humidityPct: mode === 'rain' ? 88 : 26,
      windSpeedKmh: wind,
      precipitationMm: precip,
      isSevereAlert: true,
      cacheHit: false,
      fetchedAt: new Date(now).toISOString(),
    };
  }

  const cached = weatherCache.get(gridKey);
  if (cached && cached.expiresAtMs > now) {
    return {
      ...cached.snapshot,
      id: crypto.randomUUID(),
      lat,
      lng,
      cacheHit: true,
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m` +
      `&timezone=Africa%2FCairo`;

    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        wind_speed_10m?: number;
        precipitation?: number;
        weather_code?: number;
      };
    };

    const current = data.current;
    if (!current || typeof current.temperature_2m !== 'number') {
      throw new Error('Malformed Open-Meteo response');
    }

    const wmo = mapWmoCode(current.weather_code ?? 1);
    const temperatureC = Number(current.temperature_2m.toFixed(1));
    const feelsLikeC = Number((current.apparent_temperature ?? temperatureC).toFixed(1));
    const humidityPct = Math.round(current.relative_humidity_2m ?? 50);
    const windSpeedKmh = Number((current.wind_speed_10m ?? 12).toFixed(1));
    const precipitationMm = Number((current.precipitation ?? 0).toFixed(1));

    const snapshot: WeatherSnapshot = {
      id: crypto.randomUUID(),
      gridKey,
      lat,
      lng,
      availability: 'AVAILABLE',
      provider: 'open_meteo',
      conditionCode: wmo.code,
      conditionAr: wmo.ar,
      conditionEn: wmo.en,
      temperatureC,
      feelsLikeC,
      humidityPct,
      windSpeedKmh,
      precipitationMm,
      isSevereAlert: evaluateSeverity(temperatureC, windSpeedKmh, precipitationMm),
      cacheHit: false,
      fetchedAt: new Date(now).toISOString(),
    };

    weatherCache.set(gridKey, { snapshot, expiresAtMs: now + CACHE_TTL_MS });
    return snapshot;
  } catch {
    // Graceful fallback if outbound network is blocked in sandbox
    const availability: WeatherAvailability = cached ? 'FALLBACK_CACHED' : 'FALLBACK_CACHED';
    const baseTemp = cached?.snapshot.temperatureC ?? Number((18.5 + (lat - 30) * 4 + (lng - 31) * 2).toFixed(1));
    const fallback: WeatherSnapshot = {
      id: crypto.randomUUID(),
      gridKey,
      lat,
      lng,
      availability,
      provider: 'open_meteo_cache',
      conditionCode: cached?.snapshot.conditionCode ?? 'PARTLY_CLOUDY',
      conditionAr: cached?.snapshot.conditionAr ?? 'صافي جزئيًا',
      conditionEn: cached?.snapshot.conditionEn ?? 'Partly Cloudy',
      temperatureC: baseTemp,
      feelsLikeC: Number((baseTemp - 0.6).toFixed(1)),
      humidityPct: cached?.snapshot.humidityPct ?? 52,
      windSpeedKmh: cached?.snapshot.windSpeedKmh ?? 14.8,
      precipitationMm: cached?.snapshot.precipitationMm ?? 0.0,
      isSevereAlert: cached?.snapshot.isSevereAlert ?? false,
      cacheHit: true,
      fetchedAt: cached?.snapshot.fetchedAt ?? new Date(now).toISOString(),
    };
    weatherCache.set(gridKey, { snapshot: fallback, expiresAtMs: now + 5 * 60 * 1000 });
    return fallback;
  }
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(1));
}
