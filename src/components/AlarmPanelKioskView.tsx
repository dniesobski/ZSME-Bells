import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertOctagon,
  ShieldAlert,
  Flame,
  Siren,
  CheckCircle2,
  Wifi,
  WifiOff,
  KeyRound,
  ArrowLeft,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { ActiveAlarmState, AlarmButtonColor, AlarmButtonConfig, AlarmButtonId } from '../types/bell';

const ALARM_TOKEN_STORAGE_KEY = 'zsme_alarm_panel_token';

interface AlarmPanelStateResponse {
  schoolName: string;
  schoolSubtitle: string;
  serverTime: string;
  currentTimeStr: string;
  activeAlarm: ActiveAlarmState | null;
  buttons: (AlarmButtonConfig & { soundName?: string })[];
}

interface AlarmPanelKioskViewProps {
  onExitPanel?: () => void;
}

const COLOR_STYLES: Record<
  AlarmButtonColor,
  { card: string; border: string; badge: string; iconBg: string }
> = {
  rose: {
    card: 'bg-rose-700 hover:bg-rose-600 active:bg-rose-800 text-white',
    border: 'border-rose-300/70',
    badge: 'bg-rose-950/60 text-rose-100 border-rose-300/40',
    iconBg: 'bg-rose-900/60 text-white',
  },
  amber: {
    card: 'bg-amber-600 hover:bg-amber-500 active:bg-amber-700 text-slate-950',
    border: 'border-amber-200/80',
    badge: 'bg-amber-950/25 text-slate-950 border-slate-950/25',
    iconBg: 'bg-amber-950/20 text-slate-950',
  },
  violet: {
    card: 'bg-violet-700 hover:bg-violet-600 active:bg-violet-800 text-white',
    border: 'border-violet-300/70',
    badge: 'bg-violet-950/60 text-violet-100 border-violet-300/40',
    iconBg: 'bg-violet-900/60 text-white',
  },
  sky: {
    card: 'bg-sky-700 hover:bg-sky-600 active:bg-sky-800 text-white',
    border: 'border-sky-300/70',
    badge: 'bg-sky-950/60 text-sky-100 border-sky-300/40',
    iconBg: 'bg-sky-900/60 text-white',
  },
  emerald: {
    card: 'bg-emerald-700 hover:bg-emerald-600 active:bg-emerald-800 text-white',
    border: 'border-emerald-300/70',
    badge: 'bg-emerald-950/60 text-emerald-100 border-emerald-300/40',
    iconBg: 'bg-emerald-900/60 text-white',
  },
};

function getButtonIcon(btn: AlarmButtonConfig) {
  if (btn.action === 'cancel') return CheckCircle2;
  if (btn.id === 'alarm_1') return Flame;
  if (btn.id === 'alarm_2') return Siren;
  if (btn.id === 'alarm_3') return ShieldAlert;
  return AlertOctagon;
}

export const AlarmPanelKioskView: React.FC<AlarmPanelKioskViewProps> = ({ onExitPanel }) => {
  const [token, setToken] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlTok = params.get('token')?.trim();
      if (urlTok) {
        try {
          window.localStorage.setItem(ALARM_TOKEN_STORAGE_KEY, urlTok);
        } catch {}
        return urlTok;
      }
      try {
        return window.localStorage.getItem(ALARM_TOKEN_STORAGE_KEY) || '';
      } catch {}
    }
    return '';
  });

  const [tokenInput, setTokenInput] = useState(token);
  const [stateData, setStateData] = useState<AlarmPanelStateResponse | null>(null);
  const [connected, setConnected] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<AlarmButtonId | null>(null);
  const [pendingConfirmId, setPendingConfirmId] = useState<AlarmButtonId | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [localClock, setLocalClock] = useState<string>(() =>
    new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setLocalClock(
        new Date().toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    }, 500);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    if (!pendingConfirmId) return;
    const t = setTimeout(() => setPendingConfirmId(null), 5000);
    return () => clearTimeout(t);
  }, [pendingConfirmId]);

  const fetchState = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (token) headers['X-Alarm-Token'] = token;
      const authSessTok =
        typeof window !== 'undefined' ? window.localStorage.getItem('zsme_bell_auth_token') : null;
      if (!token && authSessTok) {
        headers['Authorization'] = `Bearer ${authSessTok}`;
      }
      const res = await fetch('/api/alarm-panel/state', { headers });
      if (res.status === 401 || res.status === 403) {
        setConnected(false);
        setAuthError('Podaj poprawny klucz dostępu panelu RPi z zakładki Alarmy.');
        return;
      }
      if (!res.ok) {
        setConnected(false);
        setAuthError(`Błąd serwera (${res.status})`);
        return;
      }
      const data: AlarmPanelStateResponse = await res.json();
      setStateData(data);
      setConnected(true);
      setAuthError(null);
    } catch {
      setConnected(false);
      setAuthError('Brak połączenia z kontrolerem dzwonków.');
    }
  }, [token]);

  useEffect(() => {
    fetchState();
    const id = setInterval(fetchState, 1500);
    return () => clearInterval(id);
  }, [fetchState]);

  const handleSaveToken = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    setToken(cleaned);
    try {
      if (cleaned) {
        window.localStorage.setItem(ALARM_TOKEN_STORAGE_KEY, cleaned);
      } else {
        window.localStorage.removeItem(ALARM_TOKEN_STORAGE_KEY);
      }
    } catch {}
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
  };

  const handlePressButton = async (btn: AlarmButtonConfig) => {
    if (!btn.enabled || busyId) return;
    if (btn.confirmRequired && pendingConfirmId !== btn.id) {
      setPendingConfirmId(btn.id);
      return;
    }
    setPendingConfirmId(null);
    setBusyId(btn.id);
    setFeedbackMsg(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) {
        headers['X-Alarm-Token'] = token;
      } else {
        const authSessTok =
          typeof window !== 'undefined' ? window.localStorage.getItem('zsme_bell_auth_token') : null;
        if (authSessTok) {
          headers['Authorization'] = `Bearer ${authSessTok}`;
        }
      }
      const res = await fetch('/api/alarm-panel/trigger', {
        method: 'POST',
        headers,
        body: JSON.stringify({ buttonId: btn.id, source: 'Panel Dotykowy RPi (Kiosk WWW)' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedbackMsg(data?.error || 'Nie udało się wysłać sygnału alarmowego.');
      } else {
        setFeedbackMsg(data?.message || 'Wysłano sygnał.');
        await fetchState();
      }
    } catch {
      setFeedbackMsg('Błąd sieci podczas wyzwalania alarmu.');
    } finally {
      setBusyId(null);
    }
  };

  if (authError && !stateData) {
    return (
      <div className="min-h-dvh bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <form
          onSubmit={handleSaveToken}
          className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl p-6 space-y-4 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-400 shrink-0">
              <KeyRound className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">Panel Alarmowy RPi 2</h1>
              <p className="text-xs text-slate-400">Parowanie ekranu dotykowego z kontrolerem</p>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
            {authError}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Klucz API Panelu RPi (z zakładki Alarmy)
            </label>
            <input
              type="text"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Wklej token panelu RPi..."
              className="w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-sm font-mono text-white focus:outline-none focus:border-amber-400"
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="flex-1 py-2.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-sm font-bold cursor-pointer"
            >
              Połącz Panel RPi
            </button>
            {onExitPanel && (
              <button
                type="button"
                onClick={onExitPanel}
                className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
              >
                Powrót
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  const activeAlarm = stateData?.activeAlarm?.active ? stateData.activeAlarm : null;
  const buttons = stateData?.buttons || [];

  return (
    <div className="h-dvh w-full bg-slate-950 text-slate-100 flex flex-col p-2.5 sm:p-4 gap-2.5 sm:gap-3 select-none overflow-hidden">
      {/* Top Status Strip */}
      <header className="shrink-0 bg-slate-900 border border-slate-800 rounded-xl px-3 sm:px-4 py-2 sm:py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <AlertOctagon className="w-5 h-5 text-rose-400 shrink-0" />
          <div className="min-w-0">
            <div className="text-sm sm:text-base font-bold text-white truncate">
              {stateData?.schoolName || 'ZSMEBellController'} · Panel Alarmowy
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3">
          <span
            className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1.5 border ${
              connected
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300'
                : 'bg-rose-950/70 border-rose-700 text-rose-200'
            }`}
          >
            {connected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            <span>{connected ? 'POŁĄCZONO' : 'OFFLINE'}</span>
          </span>

          <span className="font-mono text-base sm:text-xl font-extrabold tabular-nums text-amber-300">
            {stateData?.currentTimeStr || localClock}
          </span>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            title="Pełny ekran"
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          {onExitPanel && (
            <button
              type="button"
              onClick={onExitPanel}
              title="Powrót do panelu administratora"
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Active Alarm / Status Banner */}
      {activeAlarm ? (
        <div className="shrink-0 rounded-xl bg-rose-600 border-2 border-rose-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-lg animate-pulse">
          <div className="flex items-center gap-2.5 text-white">
            <Siren className="w-6 h-6 shrink-0" />
            <div>
              <div className="text-sm sm:text-lg font-extrabold uppercase tracking-wide">
                AKTYWNY ALARM: {activeAlarm.label}
              </div>
              <div className="text-xs text-rose-100">
                Wyzwolono: {activeAlarm.triggeredBy || 'Operator'}
              </div>
            </div>
          </div>
          <span className="px-2.5 py-1 rounded bg-white/20 text-white font-mono text-xs font-bold">
            SYRENA AKTYWNA
          </span>
        </div>
      ) : (
        <div className="shrink-0 rounded-xl bg-slate-900/80 border border-slate-800 px-4 py-2 flex items-center justify-between text-xs text-slate-400">
          <span>STAN NORMALNY — Dotknij przycisku, aby uruchomić lub odwołać sygnał alarmowy</span>
          {feedbackMsg && <span className="text-amber-300 font-semibold">{feedbackMsg}</span>}
        </div>
      )}

      {/* 4 Big Touch Buttons (2x2 Grid) */}
      <div className="flex-1 min-h-0 grid grid-cols-1 sm:grid-cols-2 grid-rows-4 sm:grid-rows-2 gap-2.5 sm:gap-3.5">
        {buttons.map((btn) => {
          const style = COLOR_STYLES[btn.color] || COLOR_STYLES.rose;
          const Icon = getButtonIcon(btn);
          const isActiveThis = activeAlarm?.buttonId === btn.id;
          const isConfirming = pendingConfirmId === btn.id;

          return (
            <button
              key={btn.id}
              type="button"
              disabled={!btn.enabled || busyId === btn.id}
              onClick={() => handlePressButton(btn)}
              className={`relative rounded-2xl border-2 p-4 sm:p-6 flex flex-col items-center justify-center text-center gap-2 sm:gap-3 transition-transform active:scale-[0.98] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xl ${
                !btn.enabled
                  ? 'bg-slate-900 border-slate-800 text-slate-500'
                  : isConfirming
                  ? 'bg-yellow-400 hover:bg-yellow-300 text-slate-950 border-white'
                  : `${style.card} ${isActiveThis ? 'border-white ring-4 ring-white/50' : style.border}`
              }`}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-10 h-10 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center ${
                    isConfirming ? 'bg-slate-950/15 text-slate-950' : style.iconBg
                  }`}
                >
                  <Icon className="w-6 h-6 sm:w-8 sm:h-8" />
                </div>
                {btn.shortLabel && (
                  <span
                    className={`px-2.5 py-0.5 rounded-md border text-xs sm:text-sm font-extrabold tracking-widest uppercase ${
                      isConfirming
                        ? 'bg-slate-950/15 text-slate-950 border-slate-950/30'
                        : style.badge
                    }`}
                  >
                    {btn.shortLabel}
                  </span>
                )}
              </div>

              <div className="text-lg sm:text-2xl lg:text-3xl font-extrabold tracking-tight leading-tight">
                {isConfirming ? `DOTKNIJ PONOWNIE: ${btn.label}` : btn.label}
              </div>

              {btn.description && (
                <div className="text-xs sm:text-sm opacity-90 max-w-md line-clamp-2">
                  {isConfirming ? 'Potwierdzenie uruchomienia sygnału alarmowego' : btn.description}
                </div>
              )}

              {isActiveThis && (
                <span className="mt-1 px-3 py-1 rounded-md bg-black/35 border border-white/40 text-xs font-mono font-bold tracking-wider uppercase animate-pulse">
                  SYGNAŁ AKTYWNY
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
