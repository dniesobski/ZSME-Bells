import React, { useEffect, useMemo, useState } from 'react';
import {
  History,
  Download,
  Trash2,
  Search,
  CheckCircle2,
  AlertTriangle,
  Filter,
  CalendarClock,
  User,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from 'lucide-react';
import { BellHistoryEntry, BellType } from '../types/bell';

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
type PageSizeOption = (typeof PAGE_SIZE_OPTIONS)[number];

interface LogsViewProps {
  history: BellHistoryEntry[];
  onClearHistory: () => Promise<void>;
}

const AUDIT_EVENT_TYPES = new Set<BellType>([
  'file_add',
  'file_delete',
  'user_login',
  'user_logout',
  'user_action',
  'settings_change',
  'bell_draw',
]);

function formatLocalDateTimeInput(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

function formatEntryDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function getBellTypeMeta(type: BellType): { label: string; badgeClass: string } {
  switch (type) {
    case 'lesson_start':
      return {
        label: 'Dzwonek na lekcję',
        badgeClass: 'bg-amber-950/50 border-amber-700/60 text-amber-300',
      };
    case 'lesson_end':
      return {
        label: 'Dzwonek na przerwę',
        badgeClass: 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300',
      };
    case 'warning':
      return {
        label: 'Przywoławczy (1 min)',
        badgeClass: 'bg-sky-950/50 border-sky-700/60 text-sky-300',
      };
    case 'emergency':
      return {
        label: 'Sygnał alarmowy',
        badgeClass: 'bg-rose-950/60 border-rose-700/70 text-rose-300',
      };
    case 'alarm_trigger':
      return {
        label: 'Wyzwolenie alarmu',
        badgeClass: 'bg-rose-950/80 border-rose-500 text-rose-200 font-bold',
      };
    case 'alarm_cancel':
      return {
        label: 'Odwołanie alarmu',
        badgeClass: 'bg-emerald-950/60 border-emerald-600 text-emerald-200 font-semibold',
      };
    case 'radio_start':
      return {
        label: 'Radio - Start',
        badgeClass: 'bg-teal-950/50 border-teal-700/60 text-teal-300',
      };
    case 'radio_stop':
      return {
        label: 'Radio - Stop',
        badgeClass: 'bg-slate-900 border-slate-700 text-slate-300',
      };
    case 'amplifier_on':
      return {
        label: 'Wzmacniacz Wł. (1)',
        badgeClass: 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300',
      };
    case 'amplifier_off':
      return {
        label: 'Wzmacniacz Wył. (0)',
        badgeClass: 'bg-slate-900 border-slate-700 text-slate-300',
      };
    case 'bell_draw':
      return {
        label: 'Losowanie / Zmiana dzwonka',
        badgeClass: 'bg-purple-950/50 border-purple-700/60 text-purple-300',
      };
    case 'file_add':
      return {
        label: 'Dodanie pliku',
        badgeClass: 'bg-emerald-950/50 border-emerald-700/60 text-emerald-300',
      };
    case 'file_delete':
      return {
        label: 'Usunięcie pliku',
        badgeClass: 'bg-rose-950/50 border-rose-700/60 text-rose-300',
      };
    case 'user_login':
      return {
        label: 'Logowanie',
        badgeClass: 'bg-sky-950/50 border-sky-700/60 text-sky-300',
      };
    case 'user_logout':
      return {
        label: 'Wylogowanie',
        badgeClass: 'bg-slate-900 border-slate-600 text-slate-300',
      };
    case 'user_action':
      return {
        label: 'Działanie użytkownika',
        badgeClass: 'bg-indigo-950/50 border-indigo-700/60 text-indigo-300',
      };
    case 'settings_change':
      return {
        label: 'Zmiana ustawień',
        badgeClass: 'bg-amber-950/50 border-amber-700/60 text-amber-300',
      };
    default:
      return {
        label: 'Wyzwolenie ręczne',
        badgeClass: 'bg-slate-900 border-slate-700 text-slate-300',
      };
  }
}

export const LogsView: React.FC<LogsViewProps> = ({ history, onClearHistory }) => {
  const [filterType, setFilterType] = useState<string>('all');
  const [filterUser, setFilterUser] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [pageSize, setPageSize] = useState<PageSizeOption>(20);
  const [currentPage, setCurrentPage] = useState<number>(1);

  const availableUsers = useMemo(() => {
    const set = new Set<string>();
    for (const entry of history) {
      set.add(entry.username?.trim() || 'System');
    }
    return Array.from(set).sort((a, b) => {
      if (a === 'System') return -1;
      if (b === 'System') return 1;
      return a.localeCompare(b, 'pl');
    });
  }, [history]);

  const filteredHistory = useMemo(() => {
    const fromMs = dateFrom ? new Date(dateFrom).getTime() : null;
    const toMs = dateTo
      ? new Date(dateTo).getTime() + (dateTo.length === 16 ? 59_999 : 999)
      : null;

    return history.filter((entry) => {
      if (filterType !== 'all' && entry.bellType !== filterType) return false;

      const actor = entry.username?.trim() || 'System';
      if (filterUser !== 'all' && actor !== filterUser) return false;

      if (fromMs !== null && Number.isFinite(fromMs)) {
        const entryMs = new Date(entry.timestamp).getTime();
        if (!Number.isFinite(entryMs) || entryMs < fromMs) return false;
      }

      if (toMs !== null && Number.isFinite(toMs)) {
        const entryMs = new Date(entry.timestamp).getTime();
        if (!Number.isFinite(entryMs) || entryMs > toMs) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const dateStr = formatEntryDate(entry.timestamp).toLowerCase();
        return (
          entry.title.toLowerCase().includes(q) ||
          entry.soundName.toLowerCase().includes(q) ||
          (entry.details || '').toLowerCase().includes(q) ||
          actor.toLowerCase().includes(q) ||
          entry.timeStr.includes(q) ||
          dateStr.includes(q)
        );
      }

      return true;
    });
  }, [history, filterType, filterUser, dateFrom, dateTo, searchQuery]);

  const applyQuickRange = (preset: '1h' | 'today' | '24h' | '7d' | 'clear') => {
    if (preset === 'clear') {
      setDateFrom('');
      setDateTo('');
      return;
    }
    const now = new Date();
    let start = new Date(now);
    if (preset === '1h') {
      start = new Date(now.getTime() - 60 * 60 * 1000);
    } else if (preset === 'today') {
      start.setHours(0, 0, 0, 0);
    } else if (preset === '24h') {
      start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    } else if (preset === '7d') {
      start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }
    setDateFrom(formatLocalDateTimeInput(start));
    setDateTo(formatLocalDateTimeInput(now));
  };

  const resetAllFilters = () => {
    setFilterType('all');
    setFilterUser('all');
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
  };

  const hasActiveFilters =
    filterType !== 'all' || filterUser !== 'all' || Boolean(dateFrom) || Boolean(dateTo) || Boolean(searchQuery.trim());

  const totalPages = Math.max(1, Math.ceil(filteredHistory.length / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const pageStartIndex = (safePage - 1) * pageSize;
  const pageEndIndex = Math.min(filteredHistory.length, pageStartIndex + pageSize);

  const paginatedHistory = useMemo(
    () => filteredHistory.slice(pageStartIndex, pageEndIndex),
    [filteredHistory, pageStartIndex, pageEndIndex]
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [filterType, filterUser, dateFrom, dateTo, searchQuery, pageSize]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const visiblePageNumbers = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: (number | 'ellipsis')[] = [1];
    const left = Math.max(2, safePage - 1);
    const right = Math.min(totalPages - 1, safePage + 1);
    if (left > 2) pages.push('ellipsis');
    for (let p = left; p <= right; p++) {
      pages.push(p);
    }
    if (right < totalPages - 1) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [safePage, totalPages]);

  const handleExportCSV = () => {
    const headers = ['Data', 'Godzina', 'Użytkownik', 'Typ', 'Zdarzenie', 'Obiekt / Melodia', 'Status', 'Szczegóły'];
    const rows = filteredHistory.map((e) => [
      formatEntryDate(e.timestamp),
      e.timeStr,
      `"${(e.username || 'System').replace(/"/g, '""')}"`,
      `"${getBellTypeMeta(e.bellType).label.replace(/"/g, '""')}"`,
      `"${e.title.replace(/"/g, '""')}"`,
      `"${e.soundName.replace(/"/g, '""')}"`,
      e.status,
      `"${(e.details || '').replace(/"/g, '""')}"`,
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dziennik_zdarzen_${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <History className="w-5 h-5 text-amber-400" />
            Dziennik Zdarzeń, Dzwonków i Audytu
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Historia dzwonków, radia, operacji na plikach, logowań użytkowników, losowań oraz zmian konfiguracji
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2.5 py-1.5 rounded-lg bg-slate-900/90 border border-slate-700 text-[11px] font-mono text-slate-300">
            Wpisy: {filteredHistory.length} / {history.length}
          </span>

          <button
            onClick={handleExportCSV}
            disabled={filteredHistory.length === 0}
            className="px-3.5 py-2 text-xs font-medium text-slate-300 bg-slate-700/80 hover:bg-slate-700 border border-slate-600/70 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Eksportuj do CSV</span>
          </button>

          {confirmClear ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-950/70 border border-rose-700 text-xs">
              <span className="text-rose-200 font-medium">Wyczyścić historię?</span>
              <button
                type="button"
                onClick={async () => {
                  setConfirmClear(false);
                  await onClearHistory();
                }}
                className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-bold cursor-pointer"
              >
                Potwierdź
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              >
                Anuluj
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              disabled={history.length === 0}
              className="px-3.5 py-2 text-xs font-medium text-rose-300 bg-rose-950/40 hover:bg-rose-900/60 border border-rose-800/60 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Wyczyść Dziennik</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter & Date/Time Range Bar */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-4 shadow-sm space-y-3 text-xs">
        {/* Category Chips */}
        <div className="flex items-start gap-2">
          <Filter className="w-3.5 h-3.5 text-slate-400 mt-1.5 shrink-0" />
          <div className="flex flex-wrap gap-1">
            {[
              { id: 'all', label: 'Wszystkie' },
              { id: 'lesson_start', label: 'Na Lekcję' },
              { id: 'lesson_end', label: 'Na Przerwę' },
              { id: 'warning', label: 'Przywoławcze' },
              { id: 'manual', label: 'Ręczne' },
              { id: 'alarm_trigger', label: 'Alarmy (!)' },
              { id: 'alarm_cancel', label: 'Odwołania alarmu' },
              { id: 'bell_draw', label: 'Losowanie / Zmiana' },
              { id: 'file_add', label: 'Pliki (+)' },
              { id: 'file_delete', label: 'Pliki (-)' },
              { id: 'user_login', label: 'Logowania' },
              { id: 'user_logout', label: 'Wylogowania' },
              { id: 'user_action', label: 'Działania kont' },
              { id: 'settings_change', label: 'Ustawienia' },
              { id: 'radio_start', label: 'Radio Start' },
              { id: 'radio_stop', label: 'Radio Stop' },
              { id: 'amplifier_on', label: 'Wzmacniacz Wł.' },
              { id: 'amplifier_off', label: 'Wzmacniacz Wył.' },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setFilterType(f.id)}
                className={`px-2.5 py-1 rounded transition-colors cursor-pointer ${
                  filterType === f.id
                    ? 'bg-amber-400 text-slate-950 font-semibold'
                    : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Date/Time Range, User Filter & Search */}
        <div className="pt-2.5 border-t border-slate-700/60 flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1 flex items-center gap-1">
                <CalendarClock className="w-3 h-3 text-amber-400" />
                <span>Od daty i godziny</span>
              </label>
              <input
                type="datetime-local"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 text-xs focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Do daty i godziny</label>
              <input
                type="datetime-local"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 text-xs focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1 pb-0.5">
              {[
                { id: '1h' as const, label: '1 godz.' },
                { id: 'today' as const, label: 'Dzisiaj' },
                { id: '24h' as const, label: '24 godz.' },
                { id: '7d' as const, label: '7 dni' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyQuickRange(p.id)}
                  className="px-2 py-1.5 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[11px] transition-colors cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
              {(dateFrom || dateTo) && (
                <button
                  type="button"
                  onClick={() => applyQuickRange('clear')}
                  className="px-2 py-1.5 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-amber-300 text-[11px] transition-colors cursor-pointer"
                >
                  Usuń zakres
                </button>
              )}
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1 flex items-center gap-1">
                <User className="w-3 h-3 text-sky-400" />
                <span>Użytkownik</span>
              </label>
              <select
                value={filterUser}
                onChange={(e) => setFilterUser(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 text-xs focus:outline-none focus:border-amber-400"
              >
                <option value="all">Wszyscy ({availableUsers.length})</option>
                {availableUsers.map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full lg:w-auto">
            <div className="relative flex-1 lg:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Szukaj zdarzenia, pliku, użytkownika..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 text-xs focus:outline-none focus:border-amber-400"
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                title="Resetuj wszystkie filtry"
                className="px-2.5 py-1.5 rounded bg-slate-700/80 hover:bg-slate-700 border border-slate-600 text-slate-200 text-xs flex items-center gap-1 cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Resetuj</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60 text-xs">
          <div className="text-slate-300 font-mono tabular-nums">
            {filteredHistory.length === 0 ? (
              <span>Brak pasujących wpisów</span>
            ) : (
              <span>
                Pokazywane:{' '}
                <strong className="text-amber-300">
                  {pageStartIndex + 1}–{pageEndIndex}
                </strong>{' '}
                z <strong className="text-white">{filteredHistory.length}</strong> wpisów
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-400">Wpisów na stronę:</span>
            <div className="flex items-center gap-1 bg-slate-900 border border-slate-700 rounded-lg p-0.5">
              {PAGE_SIZE_OPTIONS.map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPageSize(size)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono transition-colors cursor-pointer ${
                    pageSize === size
                      ? 'bg-amber-400 text-slate-950 font-bold'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredHistory.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            Brak zdarzeń spełniających wybrane kryteria wyszukiwania lub zakres dat i godzin.
          </div>
        ) : (
          <div className="overflow-x-auto -mx-1 px-1">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-700 text-slate-400 uppercase tracking-wider text-[11px]">
                  <th className="py-2.5 px-3">Data i Godzina</th>
                  <th className="py-2.5 px-3">Użytkownik</th>
                  <th className="py-2.5 px-3">Zdarzenie / Tytuł</th>
                  <th className="py-2.5 px-3">Kategoria</th>
                  <th className="py-2.5 px-3">Obiekt / Melodia</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Szczegóły</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-700/50">
                {paginatedHistory.map((item) => {
                  const typeMeta = getBellTypeMeta(item.bellType);
                  const actor = item.username?.trim() || 'System';
                  const isAuditEvent = AUDIT_EVENT_TYPES.has(item.bellType);

                  return (
                    <tr key={item.id} className="hover:bg-slate-750 transition-colors">
                      <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                        <div className="font-bold text-amber-300">{item.timeStr}</div>
                        <div className="text-[11px] text-slate-500">{formatEntryDate(item.timestamp)}</div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                            actor === 'System'
                              ? 'bg-slate-900 border-slate-700 text-slate-400'
                              : 'bg-sky-950/50 border-sky-700/60 text-sky-300'
                          }`}
                        >
                          <User className="w-3 h-3" />
                          <span>{actor}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 font-semibold text-white">{item.title}</td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className={`text-[11px] px-2 py-0.5 rounded border ${typeMeta.badgeClass}`}>
                          {typeMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-slate-300">{item.soundName}</td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {item.status === 'error' ? (
                          <span className="text-rose-400 font-medium flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>{isAuditEvent ? 'Błąd / Odmowa' : 'Błąd odtwarzania'}</span>
                          </span>
                        ) : isAuditEvent ? (
                          <span className="text-emerald-400 font-medium flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Zarejestrowano</span>
                          </span>
                        ) : item.status === 'played_linux' ? (
                          <span className="text-emerald-400 font-medium flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Linux ALSA/Pulse OK</span>
                          </span>
                        ) : (
                          <span className="text-sky-400 font-medium flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Serwer Web OK</span>
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-400 max-w-xs break-words">
                        {item.details || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {filteredHistory.length > 0 && (
          <div className="pt-3 border-t border-slate-700/60 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="text-slate-400 font-mono tabular-nums">
              Strona <strong className="text-white">{safePage}</strong> z{' '}
              <strong className="text-white">{totalPages}</strong>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage(1)}
                title="Pierwsza strona"
                className="p-1.5 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronsLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-slate-300 flex items-center gap-1 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Poprzednia</span>
              </button>

              {visiblePageNumbers.map((pageItem, idx) =>
                pageItem === 'ellipsis' ? (
                  <span key={`ell_${idx}`} className="px-2 text-slate-500 font-mono">
                    …
                  </span>
                ) : (
                  <button
                    key={pageItem}
                    type="button"
                    onClick={() => setCurrentPage(pageItem)}
                    className={`min-w-[2rem] px-2 py-1 rounded font-mono border transition-colors cursor-pointer ${
                      pageItem === safePage
                        ? 'bg-amber-400 border-amber-300 text-slate-950 font-bold'
                        : 'bg-slate-900 hover:bg-slate-700 border-slate-700 text-slate-300'
                    }`}
                  >
                    {pageItem}
                  </button>
                )
              )}

              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-slate-300 flex items-center gap-1 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <span className="hidden sm:inline">Następna</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage(totalPages)}
                title="Ostatnia strona"
                className="p-1.5 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronsRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
