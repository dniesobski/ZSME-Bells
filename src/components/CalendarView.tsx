import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Plus, Trash2, Save, Check, Pencil, X } from 'lucide-react';
import { AppConfig, SchoolHoliday } from '../types/bell';

interface CalendarViewProps {
  config: AppConfig;
  onSaveConfig: (updatedConfig: AppConfig) => Promise<void>;
}

export const CalendarView: React.FC<CalendarViewProps> = ({ config, onSaveConfig }) => {
  const [holidays, setHolidays] = useState<SchoolHoliday[]>(config.holidays);
  const [weekMapping, setWeekMapping] = useState(config.weekMapping);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Add / Edit holiday form
  const [editingHolidayId, setEditingHolidayId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newStart, setNewStart] = useState('');
  const [newEnd, setNewEnd] = useState('');
  const [newType, setNewType] = useState<'holiday' | 'special_schedule' | 'silent_day'>('holiday');
  const [newOverrideProfile, setNewOverrideProfile] = useState(config.schedules[0]?.id || '');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setHolidays(config.holidays);
  }, [config.holidays]);

  useEffect(() => {
    setWeekMapping(config.weekMapping);
  }, [config.weekMapping]);

  const hasUnsavedChanges = useMemo(
    () =>
      JSON.stringify(holidays) !== JSON.stringify(config.holidays) ||
      JSON.stringify(weekMapping) !== JSON.stringify(config.weekMapping),
    [holidays, weekMapping, config.holidays, config.weekMapping]
  );

  const dayNames = [
    { key: 1, name: 'Poniedziałek' },
    { key: 2, name: 'Wtorek' },
    { key: 3, name: 'Środa' },
    { key: 4, name: 'Czwartek' },
    { key: 5, name: 'Piątek' },
    { key: 6, name: 'Sobota' },
    { key: 0, name: 'Niedziela' },
  ];

  const resetForm = () => {
    setEditingHolidayId(null);
    setNewName('');
    setNewStart('');
    setNewEnd('');
    setNewType('holiday');
    setNewOverrideProfile(config.schedules[0]?.id || '');
    setFormError(null);
  };

  const handleStartEdit = (h: SchoolHoliday) => {
    setEditingHolidayId(h.id);
    setNewName(h.name);
    setNewStart(h.startDate);
    setNewEnd(h.endDate && h.endDate !== h.startDate ? h.endDate : '');
    setNewType(h.type);
    setNewOverrideProfile(h.overrideProfileId || config.schedules[0]?.id || '');
    setFormError(null);
  };

  const handleSubmitHoliday = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const trimmedName = newName.trim();
    if (!trimmedName || !newStart) {
      setFormError('Podaj nazwę oraz datę początkową.');
      return;
    }

    const effectiveEnd = newEnd || newStart;
    if (effectiveEnd < newStart) {
      setFormError('Data końcowa nie może być wcześniejsza niż data początkowa.');
      return;
    }

    const updatedItem: SchoolHoliday = {
      id: editingHolidayId || `hol_${Date.now()}`,
      name: trimmedName,
      startDate: newStart,
      endDate: effectiveEnd,
      type: newType,
      overrideProfileId: newType === 'special_schedule' ? newOverrideProfile : undefined,
    };

    if (editingHolidayId) {
      setHolidays((prev) => prev.map((h) => (h.id === editingHolidayId ? updatedItem : h)));
    } else {
      setHolidays((prev) => [...prev, updatedItem]);
    }
    resetForm();
  };

  const handleDeleteHoliday = (id: string) => {
    setHolidays((prev) => prev.filter((h) => h.id !== id));
    if (editingHolidayId === id) {
      resetForm();
    }
  };

  const handleSave = async () => {
    try {
      setIsSaving(true);
      await onSaveConfig({
        ...config,
        holidays,
        weekMapping,
      });
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Calendar className="w-5 h-5 text-amber-400" />
            Kalendarz Szkolny i Dni Wolne
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Zdefiniuj ferie, święta państwowe oraz przypisz plany lekcji do konkretnych dni tygodnia
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {hasUnsavedChanges && (
            <span className="px-2.5 py-1 rounded bg-amber-950/70 border border-amber-700/80 text-amber-300 text-[11px] font-medium">
              Niezapisane zmiany
            </span>
          )}
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="px-4 py-2 text-xs font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm"
          >
            {saveSuccess ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
            <span>{isSaving ? 'Zapisywanie...' : saveSuccess ? 'Zapisano!' : 'Zapisz Kalendarz'}</span>
          </button>
        </div>
      </div>

      {/* Weekday Profile Assignment */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider">
            Harmonogram Dni Tygodnia (Poniedziałek – Niedziela)
          </h3>
          <span className="text-[11px] text-slate-400">
            Wybierz profil lekcji dla każdego dnia (w tym dla soboty) lub ustaw dzień wolny
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-3 text-xs">
          {dayNames.map((d) => {
            const currentVal = weekMapping[d.key] || (d.key === 0 ? '__silent__' : config.activeProfileId);
            const isSilent = currentVal === '__silent__';
            return (
              <div
                key={d.key}
                className={`p-3 rounded-lg border space-y-1.5 ${
                  isSilent
                    ? 'bg-slate-900/40 border-slate-800'
                    : 'bg-slate-900/80 border-slate-700/60'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-200">{d.name}</span>
                  {isSilent && (
                    <span className="text-[10px] text-slate-400 bg-slate-800 px-1.5 py-0.5 rounded">
                      Wolne
                    </span>
                  )}
                </div>
                <select
                  value={currentVal}
                  onChange={(e) =>
                    setWeekMapping({
                      ...weekMapping,
                      [d.key]: e.target.value,
                    })
                  }
                  className={`w-full bg-slate-800 border border-slate-700 rounded px-2 py-1.5 text-xs focus:outline-none focus:border-amber-400 ${
                    isSilent ? 'text-slate-400' : 'text-amber-300'
                  }`}
                >
                  <option value="__silent__">Brak zajęć (Dzień wolny)</option>
                  {config.schedules.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </div>

      {/* Holidays & Exceptions Manager */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Form: Add / Edit holiday (5 cols) */}
        <div
          className={`lg:col-span-5 min-w-0 bg-slate-800/80 border rounded-xl p-5 shadow-sm space-y-4 transition-colors ${
            editingHolidayId ? 'border-amber-400/70' : 'border-slate-700/80'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-700/60">
            <div className="flex items-center gap-2">
              {editingHolidayId ? (
                <Pencil className="w-4 h-4 text-amber-400" />
              ) : (
                <Plus className="w-4 h-4 text-amber-400" />
              )}
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                {editingHolidayId ? 'Edytuj Dzień Wolny / Wyjątek' : 'Dodaj Dzień Wolny / Wyjątek'}
              </h3>
            </div>
            {editingHolidayId && (
              <button
                type="button"
                onClick={resetForm}
                className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-700 text-slate-300 text-[11px] flex items-center gap-1 cursor-pointer"
                title="Anuluj edycję"
              >
                <X className="w-3 h-3" />
                <span>Anuluj</span>
              </button>
            )}
          </div>

          <form onSubmit={handleSubmitHoliday} className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-300 mb-1">Nazwa święta / okazji</label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="np. Dzień Edukacji Narodowej, Rekolekcje"
                className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300 mb-1">Data początkowa</label>
                <input
                  type="date"
                  required
                  value={newStart}
                  onChange={(e) => setNewStart(e.target.value)}
                  className="w-full px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 font-mono"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1">Data końcowa (opcjonalnie)</label>
                <input
                  type="date"
                  value={newEnd}
                  onChange={(e) => setNewEnd(e.target.value)}
                  className="w-full px-2 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-slate-300 mb-1">Zachowanie dzwonków</label>
              <select
                value={newType}
                onChange={(e) => setNewType(e.target.value as 'holiday' | 'special_schedule' | 'silent_day')}
                className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-amber-400"
              >
                <option value="holiday">Dzień wolny (Całkowite wyciszenie dzwonków)</option>
                <option value="special_schedule">Wyjątek rozkładu (Uruchom specjalny profil)</option>
                <option value="silent_day">Dzień cichy (Egzaminy / Cisza)</option>
              </select>
            </div>

            {newType === 'special_schedule' && (
              <div>
                <label className="block text-slate-300 mb-1">Wybierz profil zastępczy</label>
                <select
                  value={newOverrideProfile}
                  onChange={(e) => setNewOverrideProfile(e.target.value)}
                  className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded text-amber-300"
                >
                  {config.schedules.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {formError && (
              <div className="p-2 rounded bg-rose-950/60 border border-rose-800 text-rose-200 text-[11px]">
                {formError}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="flex-1 py-2 px-4 rounded-lg bg-amber-400 hover:bg-amber-300 active:bg-amber-500 text-slate-950 font-semibold text-xs transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-sm"
              >
                {editingHolidayId ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                <span>{editingHolidayId ? 'Zapisz zmiany' : 'Dodaj do Kalendarza'}</span>
              </button>
              {editingHolidayId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="py-2 px-3 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 font-medium text-xs transition-colors cursor-pointer"
                >
                  Anuluj
                </button>
              )}
            </div>
          </form>
        </div>

        {/* List of holidays (7 cols) */}
        <div className="lg:col-span-7 min-w-0 bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-700/60">
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">
              Zarejestrowane Dni Wolne i Wyjątki ({holidays.length})
            </h3>
            <span className="text-xs text-slate-400">Rok Szkolny 2026/2027</span>
          </div>

          {holidays.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400 bg-slate-900/40 border border-slate-800 rounded-lg">
              Brak zdefiniowanych dni wolnych ani wyjątków w kalendarzu.
            </div>
          ) : (
            <div className="divide-y divide-slate-700/50 max-h-[420px] overflow-y-auto pr-1">
              {holidays.map((h) => {
                const isDateRange = h.startDate !== h.endDate;
                const isBeingEdited = editingHolidayId === h.id;
                const overrideProfileName =
                  h.type === 'special_schedule' && h.overrideProfileId
                    ? config.schedules.find((s) => s.id === h.overrideProfileId)?.name
                    : null;
                return (
                  <div
                    key={h.id}
                    className={`py-2.5 px-2 -mx-2 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
                      isBeingEdited ? 'bg-amber-500/10 ring-1 ring-amber-400/50' : 'hover:bg-slate-700/30'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-white flex items-center gap-2">
                        <span>{h.name}</span>
                        {isBeingEdited && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-400/20 text-amber-300 border border-amber-500/40">
                            Edytowany
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {h.startDate} {isDateRange ? ` do ${h.endDate}` : ''}
                        {overrideProfileName ? ` · Profil: ${overrideProfileName}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded border ${
                          h.type === 'holiday'
                            ? 'bg-amber-950/60 text-amber-300 border-amber-800/80'
                            : h.type === 'special_schedule'
                            ? 'bg-sky-950/60 text-sky-300 border-sky-800/80'
                            : 'bg-rose-950/60 text-rose-300 border-rose-800/80'
                        }`}
                      >
                        {h.type === 'holiday'
                          ? 'Dzień Wolny'
                          : h.type === 'special_schedule'
                          ? 'Profil Specjalny'
                          : 'Cisza'}
                      </span>

                      <button
                        type="button"
                        onClick={() => handleStartEdit(h)}
                        className={`p-1.5 rounded transition-colors cursor-pointer ${
                          isBeingEdited
                            ? 'text-amber-300 bg-amber-500/20'
                            : 'text-slate-400 hover:text-amber-300 hover:bg-amber-500/10'
                        }`}
                        title="Edytuj wpis"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteHoliday(h.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-950/40 rounded transition-colors cursor-pointer"
                        title="Usuń"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
