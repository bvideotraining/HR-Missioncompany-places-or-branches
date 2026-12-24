import { useState } from 'react';
import { Check, Copy, Download, Play } from 'lucide-react';
import type { AppLocale, UserRecord } from '../types';
import {
  ANDROID_STRUCTURE_SNIPPET,
  DOCKER_COMPOSE_SNIPPET,
  ENV_EXAMPLE_SNIPPET,
  LIVE_API_CATALOG,
  MASVS_CONTROLS,
  PERMISSION_MATRIX,
  POSTGRES_DDL_SNIPPET,
  type ApiSpecItem,
} from '../data/blueprintData';
import { apiRequest } from '../api';
import { t } from '../i18n';

interface BlueprintApiViewProps {
  locale: AppLocale;
  actor: UserRecord;
}

type BlueprintTab = 'api' | 'ddl' | 'android' | 'docker' | 'rbac' | 'masvs';

export function BlueprintApiView({ locale, actor }: BlueprintApiViewProps) {
  const copy = t(locale);
  const [tab, setTab] = useState<BlueprintTab>('api');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedEndpoint, setSelectedEndpoint] = useState<ApiSpecItem>(LIVE_API_CATALOG[0]);
  const [apiResponse, setApiResponse] = useState<{
    status: number;
    durationMs: number;
    body: string;
  } | null>(null);
  const [runningApi, setRunningApi] = useState(false);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const handleDownload = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const runEndpoint = async (item: ApiSpecItem) => {
    setSelectedEndpoint(item);
    setRunningApi(true);
    const started = performance.now();
    try {
      const res = await apiRequest<unknown>(
        item.path,
        { actorId: actor.id, locale },
        {
          method: item.method,
          body: item.defaultBody ? JSON.stringify(item.defaultBody) : undefined,
        }
      );
      setApiResponse({
        status: res.status,
        durationMs: Math.round(performance.now() - started),
        body: JSON.stringify(res.data, null, 2),
      });
    } finally {
      setRunningApi(false);
    }
  };

  const tabs: Array<{ id: BlueprintTab; labelEn: string; labelAr: string }> = [
    { id: 'api', labelEn: 'Live API Tester', labelAr: 'مختبر الواجهة البرمجية' },
    { id: 'ddl', labelEn: 'PostgreSQL / PostGIS', labelAr: 'مخطط قاعدة البيانات' },
    { id: 'android', labelEn: 'Android Kotlin', labelAr: 'تطبيق أندرويد' },
    { id: 'docker', labelEn: 'Docker & Env', labelAr: 'Docker والمتغيرات' },
    { id: 'rbac', labelEn: 'RBAC Matrix', labelAr: 'مصفوفة الصلاحيات' },
    { id: 'masvs', labelEn: 'OWASP MASVS', labelAr: 'ضوابط الأمان' },
  ];

  const renderCodePanel = (id: string, title: string, filename: string, code: string) => (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
        <span className="text-sm font-semibold text-slate-900">{title}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleCopy(id, code)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {copiedId === id ? <Check className="h-3.5 w-3.5 text-[#15803D]" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedId === id ? copy.copied : copy.copy}
          </button>
          <button
            type="button"
            onClick={() => handleDownload(filename, code)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            {copy.download}
          </button>
        </div>
      </div>
      <pre dir="ltr" className="max-h-[540px] overflow-auto bg-slate-950 p-5 font-mono text-xs leading-relaxed text-slate-100">
        {code}
      </pre>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === item.id
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {locale === 'ar' ? item.labelAr : item.labelEn}
          </button>
        ))}
      </div>

      {tab === 'api' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-6">
            <div className="border-b border-slate-200 px-4 py-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {locale === 'ar' ? 'نقاط النهاية الحية (/v1/*)' : 'Live REST Endpoints (/v1/*)'}
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                {locale === 'ar'
                  ? `تُنفّذ باستخدام الدور النشط: ${actor.role}`
                  : `Requests execute under active role: ${actor.role}`}
              </p>
            </div>
            <div className="divide-y divide-slate-100">
              {LIVE_API_CATALOG.map((item) => {
                const isSelected = selectedEndpoint.id === item.id;
                return (
                  <div
                    key={item.id}
                    className={`flex items-center justify-between gap-3 px-4 py-3 ${
                      isSelected ? 'bg-[#EDF4FA]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div dir="ltr" className="flex items-center gap-2 font-mono text-xs">
                        <span className="font-semibold text-[#0F4C81]">{item.method}</span>
                        <span className="truncate text-slate-900">{item.path}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500">
                        {locale === 'ar' ? item.summaryAr : item.summaryEn}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={runningApi}
                      onClick={() => runEndpoint(item)}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      {locale === 'ar' ? 'تشغيل' : 'Run'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <div dir="ltr" className="font-mono text-xs font-semibold text-slate-900">
                {selectedEndpoint.method} {selectedEndpoint.path}
              </div>
              {apiResponse && (
                <div dir="ltr" className="font-mono text-xs tabular-nums">
                  <span
                    className={
                      apiResponse.status >= 400 ? 'font-semibold text-[#B91C1C]' : 'font-semibold text-[#15803D]'
                    }
                  >
                    HTTP {apiResponse.status}
                  </span>
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span className="text-slate-500">{apiResponse.durationMs} ms</span>
                </div>
              )}
            </div>
            <pre
              dir="ltr"
              className="h-[440px] overflow-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100"
            >
              {apiResponse
                ? apiResponse.body
                : '// Click "Run" on any endpoint to inspect the live response from Express /v1/*'}
            </pre>
          </div>
        </div>
      )}

      {tab === 'ddl' &&
        renderCodePanel(
          'ddl',
          'PostgreSQL 16 + PostGIS 3.4 Schema (V1__init.sql)',
          'V1__fieldmission_postgis.sql',
          POSTGRES_DDL_SNIPPET
        )}

      {tab === 'android' &&
        renderCodePanel(
          'android',
          'Android Kotlin + Compose Multi-Module Structure & StrongBox Key',
          'fieldmission_android_architecture.kt',
          ANDROID_STRUCTURE_SNIPPET
        )}

      {tab === 'docker' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {renderCodePanel('docker', 'docker-compose.yml', 'docker-compose.yml', DOCKER_COMPOSE_SNIPPET)}
          {renderCodePanel('env', '.env.example (Secrets Server-Side Only)', '.env.example', ENV_EXAMPLE_SNIPPET)}
        </div>
      )}

      {tab === 'rbac' && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-5 py-3 text-start">{locale === 'ar' ? 'الصلاحية' : 'Capability'}</th>
                  <th className="px-4 py-3 text-center">SUPER_ADMIN</th>
                  <th className="px-4 py-3 text-center">DIRECT_MANAGER</th>
                  <th className="px-4 py-3 text-center">EMPLOYEE</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {PERMISSION_MATRIX.map((row) => (
                  <tr key={row.capabilityEn} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 text-xs font-medium text-slate-800">
                      {locale === 'ar' ? row.capabilityAr : row.capabilityEn}
                    </td>
                    {([row.superAdmin, row.directManager, row.employee] as const).map((val, idx) => (
                      <td key={idx} className="px-4 py-2.5 text-center font-mono text-[11px] font-semibold">
                        <span
                          className={
                            val === 'ALLOW'
                              ? 'text-[#15803D]'
                              : val === 'SCOPED'
                              ? 'text-[#0F4C81]'
                              : 'text-slate-400'
                          }
                        >
                          {val}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'masvs' && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="divide-y divide-slate-100">
            {MASVS_CONTROLS.map((ctrl) => (
              <div key={ctrl.id + ctrl.titleEn} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`font-mono font-semibold ${
                      ctrl.severity === 'CRITICAL' ? 'text-[#B91C1C]' : 'text-[#B45309]'
                    }`}
                  >
                    {ctrl.severity}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <span className="font-mono text-slate-500">{ctrl.id}</span>
                </div>
                <h4 className="mt-1 text-sm font-semibold text-slate-900">
                  {locale === 'ar' ? ctrl.titleAr : ctrl.titleEn}
                </h4>
                <p className="mt-0.5 text-xs text-slate-600">
                  {locale === 'ar' ? ctrl.detailAr : ctrl.detailEn}
                </p>
                <pre
                  dir="ltr"
                  className="mt-2 overflow-x-auto rounded-lg bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700"
                >
                  {ctrl.snippet}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
