import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  Flame,
  KeyRound,
  MonitorSmartphone,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Siren,
  Square,
  Terminal,
  Volume2,
} from 'lucide-react';
import {
  AlarmButtonColor,
  AlarmButtonConfig,
  AlarmButtonId,
  AlarmSystemConfig,
  AppConfig,
  RpiDisplayTarget,
  RpiHardwareModel,
  RpiLcd35Rotation,
  RpiRenderBackend,
  SoundTrack,
  SystemStatus,
} from '../types/bell';
import { DEFAULT_ALARM_CONFIG } from '../data/defaultConfig';
import { bellPlayer } from '../utils/audioPlayer';
import { apiFetch } from '../utils/apiClient';
import {
  buildLcd35DriverScript,
  buildRpiInstallScript,
  buildRpiPythonApp,
  normalizeLcd35Rotation,
} from '../utils/rpiAlarmScripts';

interface AlarmsViewProps {
  config: AppConfig;
  sounds: SoundTrack[];
  status: SystemStatus | null;
  canTriggerAlarms: boolean;
  onSaveConfig: (updatedConfig: AppConfig) => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  onRefreshHistory: () => Promise<void>;
  onOpenAlarmPanelKiosk: (token?: string) => void;
}

const COLOR_OPTIONS: { id: AlarmButtonColor; label: string; swatch: string; btnClass: string }[] = [
  {
    id: 'rose',
    label: 'Czerwony (Pożar / Krytyczny)',
    swatch: 'bg-rose-600',
    btnClass: 'bg-rose-700 hover:bg-rose-600 border-rose-400/70 text-white',
  },
  {
    id: 'amber',
    label: 'Pomarańczowy (Nalot / Ostrzegawczy)',
    swatch: 'bg-amber-500',
    btnClass: 'bg-amber-600 hover:bg-amber-500 border-amber-300/70 text-slate-950',
  },
  {
    id: 'violet',
    label: 'Fioletowy (Lockdown / Napastnik)',
    swatch: 'bg-violet-600',
    btnClass: 'bg-violet-700 hover:bg-violet-600 border-violet-400/70 text-white',
  },
  {
    id: 'sky',
    label: 'Niebieski (Komunikat)',
    swatch: 'bg-sky-600',
    btnClass: 'bg-sky-700 hover:bg-sky-600 border-sky-400/70 text-white',
  },
  {
    id: 'emerald',
    label: 'Zielony (Odwołanie)',
    swatch: 'bg-emerald-600',
    btnClass: 'bg-emerald-700 hover:bg-emerald-600 border-emerald-400/70 text-white',
  },
];

function getButtonIcon(btn: AlarmButtonConfig) {
  if (btn.action === 'cancel') return CheckCircle2;
  if (btn.id === 'alarm_1') return Flame;
  if (btn.id === 'alarm_2') return Siren;
  if (btn.id === 'alarm_3') return ShieldAlert;
  return AlertOctagon;
}

function normalizeClientAlarmConfig(raw?: AlarmSystemConfig): AlarmSystemConfig {
  const src = raw || DEFAULT_ALARM_CONFIG;
  const buttons: AlarmButtonConfig[] = DEFAULT_ALARM_CONFIG.buttons.map((defBtn) => {
    const found = src.buttons?.find((b) => b.id === defBtn.id);
    return found ? { ...defBtn, ...found } : { ...defBtn };
  });
  return {
    rpiApiKey: src.rpiApiKey || '',
    controllerHostUrl: src.controllerHostUrl || '',
    showBannerOnTv: typeof src.showBannerOnTv === 'boolean' ? src.showBannerOnTv : true,
    pauseSchoolBellsDuringAlarm:
      typeof src.pauseSchoolBellsDuringAlarm === 'boolean' ? src.pauseSchoolBellsDuringAlarm : true,
    rpiDisplayTarget: src.rpiDisplayTarget || 'auto',
    rpiLcd35Rotation: normalizeLcd35Rotation(src.rpiLcd35Rotation),
    rpiRenderBackend: src.rpiRenderBackend || 'x11',
    rpiHardwareModel: src.rpiHardwareModel || 'auto',
    buttons,
  };
}

export const AlarmsView: React.FC<AlarmsViewProps> = ({
  config,
  sounds,
  status,
  canTriggerAlarms,
  onSaveConfig,
  onRefreshStatus,
  onRefreshHistory,
  onOpenAlarmPanelKiosk,
}) => {
  const [draft, setDraft] = useState<AlarmSystemConfig>(() =>
    normalizeClientAlarmConfig(config.alarmConfig)
  );
  const [saving, setSaving] = useState(false);
  const [triggerBusyId, setTriggerBusyId] = useState<AlarmButtonId | null>(null);
  const [regeneratingKey, setRegeneratingKey] = useState(false);
  const [confirmRegenKey, setConfirmRegenKey] = useState(false);
  const [confirmResetDefaults, setConfirmResetDefaults] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [playingSoundId, setPlayingSoundId] = useState<string | null>(null);
  const [rpiModeTab, setRpiModeTab] = useState<'python' | 'chromium'>('python');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  useEffect(() => {
    setDraft(normalizeClientAlarmConfig(config.alarmConfig));
  }, [config.alarmConfig]);

  const savedNormalized = useMemo(
    () => normalizeClientAlarmConfig(config.alarmConfig),
    [config.alarmConfig]
  );

  const hasUnsavedChanges = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(savedNormalized),
    [draft, savedNormalized]
  );

  const detectedOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.10:3000';
  const effectiveControllerUrl = (draft.controllerHostUrl || detectedOrigin).trim().replace(/\/+$/, '');
  const kioskFullUrl = `${effectiveControllerUrl}/alarm-panel?token=${encodeURIComponent(
    draft.rpiApiKey || ''
  )}`;

  const scriptOptions = useMemo(
    () => ({
      displayTarget: draft.rpiDisplayTarget || 'auto',
      lcd35Rotation: normalizeLcd35Rotation(draft.rpiLcd35Rotation),
      renderBackend: draft.rpiRenderBackend || 'x11',
      hardwareModel: draft.rpiHardwareModel || 'auto',
    }),
    [draft.rpiDisplayTarget, draft.rpiLcd35Rotation, draft.rpiRenderBackend, draft.rpiHardwareModel]
  );

  const pythonScriptContent = useMemo(
    () => buildRpiPythonApp(effectiveControllerUrl, draft.rpiApiKey, scriptOptions),
    [effectiveControllerUrl, draft.rpiApiKey, scriptOptions]
  );

  const installScriptContent = useMemo(
    () => buildRpiInstallScript(effectiveControllerUrl, draft.rpiApiKey, scriptOptions),
    [effectiveControllerUrl, draft.rpiApiKey, scriptOptions]
  );

  const lcd35ScriptContent = useMemo(
    () =>
      buildLcd35DriverScript({
        defaultRotate: scriptOptions.lcd35Rotation,
        defaultMode: 'install',
      }),
    [scriptOptions.lcd35Rotation]
  );

  const scriptQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (draft.rpiApiKey) params.set('token', draft.rpiApiKey);
    params.set('display', draft.rpiDisplayTarget || 'auto');
    params.set('rotate', String(normalizeLcd35Rotation(draft.rpiLcd35Rotation)));
    params.set('backend', draft.rpiRenderBackend || 'x11');
    params.set('model', draft.rpiHardwareModel || 'auto');
    return params.toString();
  }, [
    draft.rpiApiKey,
    draft.rpiDisplayTarget,
    draft.rpiLcd35Rotation,
    draft.rpiRenderBackend,
    draft.rpiHardwareModel,
  ]);

  const installScriptUrl = `${effectiveControllerUrl}/api/alarm-panel/scripts/install_rpi_alarm.sh?${scriptQuery}`;
  const pythonScriptUrl = `${effectiveControllerUrl}/api/alarm-panel/scripts/rpi_alarm_panel.py?${scriptQuery}`;
  const lcd35ScriptUrl = `${effectiveControllerUrl}/api/alarm-panel/scripts/install_lcd35_show.sh?${scriptQuery}`;

  const curlInstallCommand = useMemo(
    () =>
      `curl -fsSL "${installScriptUrl}" -o install_rpi_alarm.sh && sudo bash install_rpi_alarm.sh`,
    [installScriptUrl]
  );

  const curlLcd35Command = useMemo(
    () =>
      `curl -fsSL "${lcd35ScriptUrl}" -o install_lcd35_show.sh && sudo bash install_lcd35_show.sh install ${scriptOptions.lcd35Rotation}`,
    [lcd35ScriptUrl, scriptOptions.lcd35Rotation]
  );

  const curlPythonCommand = useMemo(
    () =>
      `curl -fsSL "${pythonScriptUrl}" -o /opt/zsme-alarm-panel/rpi_alarm_panel.py && sudo chmod +x /opt/zsme-alarm-panel/rpi_alarm_panel.py && sudo systemctl restart zsme-alarm-kiosk.service`,
    [pythonScriptUrl]
  );

  const terminalQuickCommands = useMemo(() => {
    return `# Krok 1 (dla ekranów LCD35-show 3.5" SPI TFT — instalacja/kalibracja sterownika):
${curlLcd35Command}

# Krok 2 (zalecany): Pobierz i uruchom instalator panelu bezpośrednio z kontrolera:
${curlInstallCommand}

# Aktualizacja samego pliku aplikacji rpi_alarm_panel.py (bez ponownej instalacji pakietów):
${curlPythonCommand}

# Zmiana obrotu LCD35-show / powrót na HDMI:
sudo zsme-lcd35-show 90    # lub 0 / 180 / 270 / hdmi

# Diagnostyka wykrytego ekranu GPIO / LCD35-show / dotyku i logów:
sudo zsme-alarm-diagnose`;
  }, [curlLcd35Command, curlInstallCommand, curlPythonCommand]);

  const chromiumKioskCommands = useMemo(() => {
    return `# Instalacja przeglądarki Chromium Kiosk na Raspberry Pi 2 (Debian / RPi OS)
sudo apt-get update && sudo apt-get install -y chromium unclutter xdotool xserver-xorg-video-fbdev

# Jeśli masz ekran GPIO (/dev/fb1), uruchom Xorg na właściwym buforze ramki:
FRAMEBUFFER=/dev/fb1 DISPLAY=:0 chromium --kiosk --noerrdialogs --disable-infobars --no-first-run "${kioskFullUrl}"`;
  }, [kioskFullUrl]);

  const showTempAction = (text: string, type: 'success' | 'error' = 'success') => {
    setActionMsg({ text, type });
    setTimeout(() => setActionMsg(null), 4000);
  };

  const handleCopyText = async (id: string, text: string) => {
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.top = '-9999px';
        textarea.style.left = '-9999px';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, text.length);
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedId(id);
      showTempAction('Skopiowano do schowka.', 'success');
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } else {
      showTempAction(
        'Przeglądarka zablokowała automatyczne kopiowanie — zaznacz tekst w polu poniżej i użyj Ctrl+C.',
        'error'
      );
    }
  };

  const handleDownloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const updateButton = (id: AlarmButtonId, patch: Partial<AlarmButtonConfig>) => {
    setDraft((prev) => ({
      ...prev,
      buttons: prev.buttons.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveConfig({
        ...config,
        alarmConfig: draft,
      });
    } finally {
      setSaving(false);
    }
  };

  const handlePreviewSound = (soundId: string, volumePercent: number) => {
    if (playingSoundId === soundId) {
      bellPlayer.stop();
      setPlayingSoundId(null);
      return;
    }
    const snd = sounds.find((s) => s.id === soundId);
    setPlayingSoundId(soundId);
    bellPlayer.playSound(soundId, {
      volume: Math.max(0.1, Math.min(1, volumePercent / 100)),
      fileUrl: snd?.fileUrl,
      onEnded: () => setPlayingSoundId((curr) => (curr === soundId ? null : curr)),
    });
  };

  const handleTriggerButton = async (btn: AlarmButtonConfig) => {
    if (!canTriggerAlarms) return;
    setTriggerBusyId(btn.id);
    try {
      const res = await apiFetch('/api/alarms/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ buttonId: btn.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showTempAction(data?.error || 'Błąd wyzwalania sygnału alarmowego.', 'error');
      } else {
        showTempAction(data?.message || `Wykonano: ${btn.label}`, 'success');
        await Promise.all([onRefreshStatus(), onRefreshHistory()]);
      }
    } catch {
      showTempAction('Błąd komunikacji z serwerem.', 'error');
    } finally {
      setTriggerBusyId(null);
    }
  };

  const handleRegenerateKey = async () => {
    setRegeneratingKey(true);
    setConfirmRegenKey(false);
    try {
      const res = await apiFetch('/api/alarms/regenerate-key', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.rpiApiKey) {
        setDraft((prev) => ({ ...prev, rpiApiKey: data.rpiApiKey }));
        showTempAction('Wygenerowano nowy klucz API dla panelu RPi 2.', 'success');
        await onRefreshHistory();
      } else {
        showTempAction(data?.error || 'Nie udało się odnowić klucza API.', 'error');
      }
    } finally {
      setRegeneratingKey(false);
    }
  };

  const handleResetButtonsToDefaults = () => {
    setConfirmResetDefaults(false);
    setDraft((prev) => ({
      ...prev,
      showBannerOnTv: true,
      pauseSchoolBellsDuringAlarm: true,
      buttons: DEFAULT_ALARM_CONFIG.buttons.map((b) => ({ ...b })),
    }));
    showTempAction('Przywrócono domyślne definicje 4 przycisków (kliknij Zapisz, aby utrwalić).', 'success');
  };

  const activeAlarm = status?.activeAlarm?.active ? status.activeAlarm : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <AlertOctagon className="w-5 h-5 text-rose-400" />
            <span>System Alarmowy (3 Sygnały + Odwołanie) &amp; Panel RPi 2</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Programowalne klawisze alarmowe (pożar, nalot, napastnik, odwołanie) sterowane z WWW oraz z ekranu dotykowego Raspberry Pi 2
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenAlarmPanelKiosk(draft.rpiApiKey)}
            className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-700 border border-slate-600 text-xs font-medium text-amber-300 flex items-center gap-1.5 cursor-pointer"
          >
            <MonitorSmartphone className="w-3.5 h-3.5" />
            <span>Otwórz widok dotykowy RPi (/alarm-panel)</span>
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors ${
              hasUnsavedChanges
                ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 shadow-sm'
                : 'bg-slate-700 hover:bg-slate-600 border border-slate-600 text-slate-200'
            }`}
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {saving
                ? 'Zapisywanie...'
                : hasUnsavedChanges
                ? 'Zapisz programowanie klawiszy'
                : 'Ustawienia zapisane'}
            </span>
          </button>
        </div>
      </div>

      {hasUnsavedChanges && (
        <div className="px-4 py-2.5 rounded-xl border bg-amber-950/40 border-amber-600/60 text-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
          <span>
            Masz niezapisane zmiany w programowaniu klawiszy lub adresu serwera — przyciski na żywo i panel RPi 2 zastosują je po kliknięciu{' '}
            <strong>Zapisz programowanie klawiszy</strong>.
          </span>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-3 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold cursor-pointer shrink-0"
          >
            Zapisz teraz
          </button>
        </div>
      )}

      {actionMsg && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs font-medium ${
            actionMsg.type === 'error'
              ? 'bg-rose-950/60 border-rose-700 text-rose-200'
              : 'bg-emerald-950/60 border-emerald-700 text-emerald-200'
          }`}
        >
          {actionMsg.text}
        </div>
      )}

      {/* Active Alarm Live Banner + 4 Quick Trigger Buttons */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div className="flex items-center gap-2">
            <Siren className={`w-4 h-4 ${activeAlarm ? 'text-rose-400 animate-pulse' : 'text-slate-400'}`} />
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">
              Panel Sterowania Alarmem na Żywo
            </h3>
          </div>
          {activeAlarm ? (
            <span className="px-3 py-1 rounded-md bg-rose-600 text-white text-xs font-extrabold uppercase tracking-wider animate-pulse">
              AKTYWNY: {activeAlarm.label}
            </span>
          ) : (
            <span className="px-2.5 py-1 rounded-md bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs font-semibold">
              Stan normalny (brak aktywnego alarmu)
            </span>
          )}
        </div>

        {activeAlarm && (
          <div className="p-4 rounded-xl bg-rose-950/60 border border-rose-500/70 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-extrabold text-white">{activeAlarm.tvBannerText || activeAlarm.label}</div>
              <div className="text-xs text-rose-200">
                Melodia: <strong>{activeAlarm.soundName}</strong> · Wyzwolił: <strong>{activeAlarm.triggeredBy}</strong> ·{' '}
                {activeAlarm.loopSound ? 'Odtwarzanie ciągłe w pętli aż do odwołania' : 'Pojedyncza emisja'}
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {draft.buttons.map((btn) => {
            const colorMeta = COLOR_OPTIONS.find((c) => c.id === btn.color) || COLOR_OPTIONS[0];
            const Icon = getButtonIcon(btn);
            const isThisActive = activeAlarm?.buttonId === btn.id;
            const soundObj = sounds.find((s) => s.id === btn.soundId);

            return (
              <button
                key={btn.id}
                type="button"
                disabled={!btn.enabled || !canTriggerAlarms || triggerBusyId === btn.id}
                onClick={() => handleTriggerButton(btn)}
                className={`p-4 rounded-xl border-2 text-left transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex flex-col justify-between gap-3 min-h-[128px] shadow-md ${
                  btn.enabled
                    ? `${colorMeta.btnClass} ${isThisActive ? 'ring-4 ring-white/50 border-white' : ''}`
                    : 'bg-slate-900 border-slate-800 text-slate-500'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon className="w-5 h-5 shrink-0" />
                    <span className="text-[11px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-black/25">
                      {btn.shortLabel}
                    </span>
                  </div>
                  {isThisActive && (
                    <span className="text-[10px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-black/40 animate-pulse">
                      GRA
                    </span>
                  )}
                </div>

                <div>
                  <div className="text-base font-extrabold leading-tight">{btn.label}</div>
                  <div className="text-xs opacity-85 mt-1 line-clamp-2">{btn.description}</div>
                </div>

                <div className="text-[11px] opacity-85 font-mono truncate pt-1 border-t border-black/20">
                  Dźwięk: {soundObj?.name || btn.soundId} ({btn.volumePercent}%)
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Global Alarm Behavior Switches */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <label className="flex items-start gap-3 p-3.5 rounded-lg bg-slate-900/80 border border-slate-700/70 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.showBannerOnTv}
            onChange={(e) => setDraft((prev) => ({ ...prev, showBannerOnTv: e.target.checked }))}
            className="mt-0.5 w-4 h-4 accent-amber-400 cursor-pointer"
          />
          <div>
            <div className="font-semibold text-white">Wyświetlaj nakładkę alarmową na ekranach TV (/tv)</div>
            <div className="text-slate-400 mt-0.5">
              Gdy alarm jest aktywny, wszystkie telewizory na korytarzach natychmiast pokazują pełnoekranowy komunikat zagrożenia.
            </div>
          </div>
        </label>

        <label className="flex items-start gap-3 p-3.5 rounded-lg bg-slate-900/80 border border-slate-700/70 cursor-pointer">
          <input
            type="checkbox"
            checked={draft.pauseSchoolBellsDuringAlarm}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, pauseSchoolBellsDuringAlarm: e.target.checked }))
            }
            className="mt-0.5 w-4 h-4 accent-amber-400 cursor-pointer"
          />
          <div>
            <div className="font-semibold text-white">Wstrzymaj zwykłe dzwonki lekcyjne i radio podczas alarmu</div>
            <div className="text-slate-400 mt-0.5">
              Zapobiega nakładaniu się zwykłego dzwonka na lekcję/przerwę lub muzyki radiowęzła na syrenę alarmową.
            </div>
          </div>
        </label>
      </div>

      {/* Programmable 4 Button Editor */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div>
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">
              Programowanie 4 Klawiszy Alarmowych
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Każda zmiana nazwy, koloru lub dźwięku automatycznie aktualizuje również wyświetlacz dotykowy Raspberry Pi 2
            </p>
          </div>

          {confirmResetDefaults ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-amber-300">Przywrócić domyślne 4 klawisze?</span>
              <button
                type="button"
                onClick={handleResetButtonsToDefaults}
                className="px-2.5 py-1 rounded bg-amber-400 text-slate-950 font-bold cursor-pointer"
              >
                Tak, przywróć
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetDefaults(false)}
                className="px-2.5 py-1 rounded bg-slate-700 text-slate-200 cursor-pointer"
              >
                Anuluj
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmResetDefaults(true)}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 border border-slate-700 text-xs text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Przywróć domyślne etykiety</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {draft.buttons.map((btn, index) => {
            const isCancel = btn.action === 'cancel';
            const colorMeta = COLOR_OPTIONS.find((c) => c.id === btn.color) || COLOR_OPTIONS[0];
            const isPreviewing = playingSoundId === btn.soundId;

            return (
              <div
                key={btn.id}
                className="bg-slate-900/75 border border-slate-700/80 rounded-xl p-4 space-y-3.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
                  <div className="flex items-center gap-2">
                    <span className={`w-3 h-3 rounded-full ${colorMeta.swatch}`} />
                    <span className="font-bold text-white text-sm">
                      {isCancel ? 'Klawisz 4 — Odwołanie alarmu' : `Klawisz ${index + 1} — Sygnał alarmowy`}
                    </span>
                  </div>

                  <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                    <input
                      type="checkbox"
                      checked={btn.enabled}
                      onChange={(e) => updateButton(btn.id, { enabled: e.target.checked })}
                      className="w-4 h-4 accent-amber-400 cursor-pointer"
                    />
                    <span>Aktywny</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">Nazwa przycisku</label>
                    <input
                      type="text"
                      value={btn.label}
                      maxLength={80}
                      onChange={(e) => updateButton(btn.id, { label: e.target.value })}
                      className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white focus:outline-none focus:border-amber-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Krótki skrót</label>
                    <input
                      type="text"
                      value={btn.shortLabel}
                      maxLength={24}
                      onChange={(e) => updateButton(btn.id, { shortLabel: e.target.value })}
                      className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-amber-300 font-mono uppercase focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Opis pod napisem (na RPi)</label>
                    <input
                      type="text"
                      value={btn.description}
                      maxLength={140}
                      onChange={(e) => updateButton(btn.id, { description: e.target.value })}
                      className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">Kolor klawisza</label>
                    <select
                      value={btn.color}
                      onChange={(e) =>
                        updateButton(btn.id, { color: e.target.value as AlarmButtonColor })
                      }
                      className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                    >
                      {COLOR_OPTIONS.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Komunikat wyświetlany na ekranach TV (/tv)
                  </label>
                  <input
                    type="text"
                    value={btn.tvBannerText}
                    maxLength={220}
                    onChange={(e) => updateButton(btn.id, { tvBannerText: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                  />
                </div>

                {/* Sound assignment + preview */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-8">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Przypisany plik audio / syrena
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={btn.soundId}
                        onChange={(e) => updateButton(btn.id, { soundId: e.target.value })}
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                      >
                        {!sounds.some((s) => s.id === btn.soundId) && (
                          <option value={btn.soundId}>
                            Brak pliku w bazie ({btn.soundId}) — używany sygnał zapasowy
                          </option>
                        )}
                        {sounds.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.durationSeconds.toFixed(1)}s)
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => handlePreviewSound(btn.soundId, btn.volumePercent)}
                        title="Odsłuchaj w przeglądarce"
                        className={`p-2 rounded-lg border cursor-pointer shrink-0 ${
                          isPreviewing
                            ? 'bg-rose-600 border-rose-500 text-white'
                            : 'bg-slate-800 hover:bg-slate-700 border-slate-600 text-amber-300'
                        }`}
                      >
                        {isPreviewing ? (
                          <Square className="w-3.5 h-3.5 fill-current" />
                        ) : (
                          <Play className="w-3.5 h-3.5 fill-current" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="sm:col-span-4">
                    <label className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                      <span className="flex items-center gap-1">
                        <Volume2 className="w-3 h-3" />
                        Głośność
                      </span>
                      <span className="font-mono text-amber-300 font-bold">{btn.volumePercent}%</span>
                    </label>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      value={btn.volumePercent}
                      onChange={(e) =>
                        updateButton(btn.id, { volumePercent: Number(e.target.value) })
                      }
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </div>
                </div>

                {/* Playback Loop & Safety Confirm */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
                  {!isCancel ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                        <input
                          type="checkbox"
                          checked={btn.loopSound}
                          onChange={(e) => updateButton(btn.id, { loopSound: e.target.checked })}
                          className="w-3.5 h-3.5 accent-amber-400 cursor-pointer"
                        />
                        <span>Zapętlaj sygnał do odwołania</span>
                      </label>

                      {btn.loopSound && (
                        <div className="flex items-center gap-1.5 text-slate-400">
                          <span>Przerwa (s):</span>
                          <input
                            type="number"
                            min={0}
                            max={15}
                            value={btn.loopPauseSeconds}
                            onChange={(e) =>
                              updateButton(btn.id, {
                                loopPauseSeconds: Math.min(15, Math.max(0, Number(e.target.value) || 0)),
                              })
                            }
                            className="w-14 px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-white font-mono text-center"
                          />
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className="text-[11px] text-emerald-300">
                      Zatrzymuje aktywny alarm i odtwarza sygnał odwołania raz.
                    </span>
                  )}

                  <label className="flex items-center gap-1.5 cursor-pointer text-slate-300">
                    <input
                      type="checkbox"
                      checked={btn.confirmRequired}
                      onChange={(e) =>
                        updateButton(btn.id, { confirmRequired: e.target.checked })
                      }
                      className="w-3.5 h-3.5 accent-amber-400 cursor-pointer"
                    />
                    <span>Wymagaj 2. dotknięcia na RPi</span>
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Raspberry Pi 2 + Debian Terminal Touch Display Setup */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Terminal className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Raspberry Pi 2 (Debian Terminal + Ekran Dotykowy) — Instalacja Aplikacji
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Połączenie zdalnego panelu 4-przyciskowego na Raspberry Pi 2 z tym serwerem ZSMEBellController
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 bg-slate-900 border border-slate-700 rounded-lg p-1 text-xs">
            <button
              type="button"
              onClick={() => setRpiModeTab('python')}
              className={`px-3 py-1 rounded font-semibold cursor-pointer ${
                rpiModeTab === 'python'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Aplikacja Natywna Python (Zalecane dla RPi 2)
            </button>
            <button
              type="button"
              onClick={() => setRpiModeTab('chromium')}
              className={`px-3 py-1 rounded font-semibold cursor-pointer ${
                rpiModeTab === 'chromium'
                  ? 'bg-amber-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Tryb Kiosk WWW (/alarm-panel)
            </button>
          </div>
        </div>

        {/* Controller URL & API Token */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-4 space-y-2">
            <label className="block font-semibold text-slate-200">
              Adres LAN tego serwera dzwonków (wpisywany w skrypcie RPi 2)
            </label>
            <input
              type="url"
              value={draft.controllerHostUrl || ''}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, controllerHostUrl: e.target.value }))
              }
              placeholder={detectedOrigin}
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-amber-300 focus:outline-none focus:border-amber-400"
            />
            <p className="text-[11px] text-slate-400">
              Jeśli otwierasz panel po IP sieci szkolnej (np. <code className="text-slate-300">http://192.168.1.10:3000</code>), pozostaw puste lub wpisz stałe IP serwera Debian.
            </p>
          </div>

          <div className="bg-slate-900/80 border border-slate-700/70 rounded-xl p-4 space-y-2">
            <label className="block font-semibold text-slate-200 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-amber-400" />
              <span>Klucz dostępu API dla Panelu Dotykowego RPi</span>
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type={showApiKey ? 'text' : 'password'}
                readOnly
                value={draft.rpiApiKey}
                className="flex-1 min-w-[180px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-emerald-300"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                title={showApiKey ? 'Ukryj klucz' : 'Pokaż klucz'}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-300 cursor-pointer"
              >
                {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => handleCopyText('apikey', draft.rpiApiKey)}
                className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copiedId === 'apikey' ? 'Skopiowano' : 'Kopiuj'}</span>
              </button>
              {confirmRegenKey ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={regeneratingKey}
                    onClick={handleRegenerateKey}
                    className="px-2.5 py-2 rounded-lg bg-rose-600 text-white font-bold cursor-pointer"
                  >
                    Potwierdź zmianę
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRegenKey(false)}
                    className="px-2 py-2 rounded-lg bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    Anuluj
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmRegenKey(true)}
                  className="px-2.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Nowy klucz</span>
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Umożliwia Raspberry Pi 2 wyzwalanie i odwoływanie alarmów bez podawania hasła administratora.
            </p>
          </div>
        </div>

        {rpiModeTab === 'python' ? (
          <div className="space-y-4 text-xs">
            {/* Hardware Model, GPIO vs HDMI Display Target & Backend Selector */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 bg-slate-900/75 border border-slate-700/70 rounded-xl p-4">
              <div>
                <label className="block font-semibold text-slate-200 mb-1.5">
                  Model Raspberry Pi
                </label>
                <select
                  value={draft.rpiHardwareModel || 'auto'}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rpiHardwareModel: e.target.value as RpiHardwareModel,
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                >
                  <option value="auto">Automatycznie (wykrywa armv6l / RPi 1 B+ oraz RPi 2+)</option>
                  <option value="rpi1_bplus">Raspberry Pi 1 Model B+ (armv6l, 512 MB RAM — tryb lekki)</option>
                  <option value="rpi2_plus">Raspberry Pi 2 / 3 / 4 (standardowy kiosk)</option>
                </select>
                <p className="text-[11px] text-slate-400 mt-1.5">
                  Dla <strong>Raspberry Pi 1 B+</strong> instalator pomija ciężki <code className="text-amber-300">Openbox</code>, instaluje minimalne pakiety i ogranicza obciążenie procesora oraz magistrali SPI.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-200 mb-1.5">
                  Typ wyświetlacza (GPIO vs port dedykowany)
                </label>
                <select
                  value={draft.rpiDisplayTarget || 'auto'}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rpiDisplayTarget: e.target.value as RpiDisplayTarget,
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                >
                  <option value="auto">Automatycznie (/dev/fb1 dla GPIO lub /dev/fb0 dla HDMI/DSI)</option>
                  <option value="lcd35_show">LCD35-show (3.5&quot; SPI TFT 480×320 — ILI9486 + XPT2046)</option>
                  <option value="gpio_fb1">Ekran GPIO / SPI TFT (/dev/fb1 — np. 3.5&quot; / 2.8&quot; XPT2046)</option>
                  <option value="hdmi_fb0">Port dedykowany HDMI / DSI (/dev/fb0)</option>
                </select>
                <p className="text-[11px] text-slate-400 mt-1.5">
                  Tryb <strong>LCD35-show</strong> automatycznie konfiguruje <code className="text-amber-300">config.txt</code>, nakładkę <code className="text-amber-300">tft35a / waveshare35a / piscreen</code>, mapowanie konsoli <code className="text-slate-200">fbcon=map:10</code> oraz kalibrację dotyku <code className="text-slate-200">ADS7846</code>.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-slate-200 mb-1.5">
                  Silnik wyświetlania na Debian Terminal
                </label>
                <select
                  value={draft.rpiRenderBackend || 'x11'}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rpiRenderBackend: e.target.value as RpiRenderBackend,
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 focus:outline-none focus:border-amber-400"
                >
                  <option value="x11">X11 Kiosk (Tkinter — obsługuje kalibrację dotyku X11)</option>
                  <option value="fbdev">Bezpośredni Framebuffer (bez X11 — bezpośrednio na /dev/fb1 lub /dev/fb0)</option>
                </select>
                <p className="text-[11px] text-slate-400 mt-1.5">
                  Jeśli mimo konfiguracji X11 ekran GPIO nie wyświetla okna (lub chcesz jeszcze mniej RAM na RPi 1 B+), przełącz na <strong>Bezpośredni Framebuffer</strong>.
                </p>
              </div>

              {draft.rpiDisplayTarget === 'lcd35_show' && (
                <div className="lg:col-span-3 pt-3 border-t border-slate-800/80 grid grid-cols-1 lg:grid-cols-3 gap-4 items-center">
                  <div>
                    <label className="block font-semibold text-sky-300 mb-1.5">
                      Orientacja ekranu LCD35-show (obrót obrazu i dotyku)
                    </label>
                    <select
                      value={normalizeLcd35Rotation(draft.rpiLcd35Rotation)}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          rpiLcd35Rotation: normalizeLcd35Rotation(e.target.value) as RpiLcd35Rotation,
                        }))
                      }
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-sky-700/70 text-slate-200 focus:outline-none focus:border-sky-400"
                    >
                      <option value={90}>90° — Poziomo (domyślny dla LCD35-show)</option>
                      <option value={270}>270° — Poziomo odwrócony (kabel u góry)</option>
                      <option value={0}>0° — Pionowo (standardowy)</option>
                      <option value={180}>180° — Pionowo odwrócony</option>
                    </select>
                  </div>
                  <div className="lg:col-span-2 text-[11px] text-slate-300 leading-relaxed">
                    Dobrana zostanie zgodna macierz <code className="text-sky-300">TransformationMatrix</code> w <code className="text-slate-200">99-calibration.conf</code> (dla X11 <code className="text-slate-200">evdev / libinput</code>) oraz orientacja osi dotyku (<code className="text-slate-200">fbSwapXy / fbInvertX / fbInvertY</code>) dla trybu bezpośredniego framebuffer. Po instalacji można obracać ekran poleceniem <code className="text-emerald-300">sudo zsme-lcd35-show 0|90|180|270</code> lub przywrócić HDMI przez <code className="text-emerald-300">sudo zsme-lcd35-show hdmi</code>.
                  </div>
                </div>
              )}
            </div>

            {/* Direct Controller Download Links & One-Line Terminal Commands */}
            <div className="bg-slate-900/75 border border-slate-700/70 rounded-xl p-4 space-y-3.5">
              <div>
                <div className="font-semibold text-slate-200 mb-1">
                  Bezpośrednie linki do pobrania z kontrolera (dla Raspberry Pi)
                </div>
                <p className="text-[11px] text-slate-400">
                  Skopiuj link lub krótkie polecenie <code className="text-emerald-300">curl</code> i wklej w terminalu Raspberry Pi — działa również bez HTTPS w sieci szkolnej LAN.
                </p>
              </div>

              {/* install_rpi_alarm.sh row */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-emerald-300">install_rpi_alarm.sh</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyText('url_install', installScriptUrl)}
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedId === 'url_install' ? 'Skopiowano link!' : 'Kopiuj link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyText('curl_install', curlInstallCommand)}
                      className="px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-600 text-white font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Terminal className="w-3 h-3" />
                      <span>{copiedId === 'curl_install' ? 'Skopiowano!' : 'Kopiuj polecenie curl'}</span>
                    </button>
                    <a
                      href={installScriptUrl}
                      download="install_rpi_alarm.sh"
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-emerald-300 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      <span>Pobierz z serwera</span>
                    </a>
                  </div>
                </div>
                <input
                  type="text"
                  readOnly
                  value={installScriptUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="Link do pobrania install_rpi_alarm.sh"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-300 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {/* rpi_alarm_panel.py row */}
              <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-amber-300">rpi_alarm_panel.py</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyText('url_python', pythonScriptUrl)}
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedId === 'url_python' ? 'Skopiowano link!' : 'Kopiuj link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyText('curl_python', curlPythonCommand)}
                      className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-slate-950 font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Terminal className="w-3 h-3" />
                      <span>{copiedId === 'curl_python' ? 'Skopiowano!' : 'Kopiuj polecenie curl'}</span>
                    </button>
                    <a
                      href={pythonScriptUrl}
                      download="rpi_alarm_panel.py"
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      <span>Pobierz z serwera</span>
                    </a>
                  </div>
                </div>
                <input
                  type="text"
                  readOnly
                  value={pythonScriptUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="Link do pobrania rpi_alarm_panel.py"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-300 focus:outline-none focus:border-amber-500"
                />
              </div>
              {/* install_lcd35_show.sh row */}
              <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-sky-300">
                    install_lcd35_show.sh{' '}
                    <span className="text-[10px] font-sans font-normal text-slate-400">
                      (sterownik LCD35-show 3.5&quot; SPI TFT, obrót {scriptOptions.lcd35Rotation}°)
                    </span>
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyText('url_lcd35', lcd35ScriptUrl)}
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedId === 'url_lcd35' ? 'Skopiowano link!' : 'Kopiuj link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCopyText('curl_lcd35', curlLcd35Command)}
                      className="px-2.5 py-1 rounded-md bg-sky-700 hover:bg-sky-600 text-white font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Terminal className="w-3 h-3" />
                      <span>{copiedId === 'curl_lcd35' ? 'Skopiowano!' : 'Kopiuj polecenie curl'}</span>
                    </button>
                    <a
                      href={lcd35ScriptUrl}
                      download="install_lcd35_show.sh"
                      className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-600 text-sky-300 flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      <span>Pobierz z serwera</span>
                    </a>
                  </div>
                </div>
                <input
                  type="text"
                  readOnly
                  value={lcd35ScriptUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label="Link do pobrania install_lcd35_show.sh"
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-300 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-slate-300">
                Lekka natywna aplikacja <code className="text-amber-300">Python 3</code> — automatycznie skaluje układ 4 przycisków pod małe ekrany GPIO (<code className="text-slate-200">320x240</code>, <code className="text-slate-200">480x320</code>) oraz HDMI (<code className="text-slate-200">800x480+</code>).
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownloadFile('install_lcd35_show.sh', lcd35ScriptContent)}
                  className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Pobierz LCD35-show .sh</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadFile('install_rpi_alarm.sh', installScriptContent)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Pobierz install_rpi_alarm.sh</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadFile('rpi_alarm_panel.py', pythonScriptContent)}
                  className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-100 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Pobierz rpi_alarm_panel.py</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyText('cmd_full_install', installScriptContent)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 border border-slate-600 text-amber-300 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedId === 'cmd_full_install' ? 'Skopiowano!' : 'Kopiuj pełny kod .sh'}</span>
                </button>
              </div>
            </div>

            <pre className="bg-slate-950 border border-slate-800 rounded-xl p-4 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-64 leading-relaxed select-all">
              {terminalQuickCommands}
            </pre>

            {/* GPIO Display Diagnostics Box */}
            <div className="bg-amber-950/25 border border-amber-700/50 rounded-xl p-4 space-y-2 text-[11px] text-amber-100/90">
              <div className="font-bold text-amber-300 text-xs">
                Ekran jest czarny, ale po dotknięciu pojawia się kursor (lub nie ma przycisków)?
              </div>
              <ul className="list-disc pl-4 space-y-1 text-slate-300">
                <li>
                  <strong>Co to oznacza:</strong> Widoczny kursor oznacza, że ekran GPIO (<code className="text-amber-300">/dev/fb1</code>), X11 i dotyk działają poprawnie — nie wystartowało jedynie okno aplikacji <code className="text-amber-300">rpi_alarm_panel.py</code> (wcześniejszy instalator polegał na <code className="text-slate-200">openbox-session</code> i błędnie ustawiał <code className="text-slate-200">HOME=/home/root</code> przy uruchomieniu jako root).
                </li>
                <li>
                  <strong>Poprawka w nowym instalatorze:</strong> Skrypt uruchamia teraz panel bezpośrednio przez <code className="text-amber-300">/usr/local/bin/zsme-alarm-xsession</code> z automatycznym restartem, poprawnym <code className="text-slate-200">HOME</code>, bezpiecznym trybem pełnoekranowym Tkinter i pełnym logowaniem do <code className="text-emerald-300">/var/log/zsme-alarm-panel.log</code>. Pobierz i uruchom ponownie <code className="text-emerald-300">install_rpi_alarm.sh</code>.
                </li>
                <li>
                  <strong>Diagnostyka w razie problemów:</strong> Wykonaj <code className="text-emerald-300">sudo zsme-alarm-diagnose</code> (pokazuje status procesów Xorg/panelu, test Tkinter oraz ostatnie linijki logu). Jeśli nadal chcesz ominąć X11, wybierz silnik <strong>Bezpośredni Framebuffer</strong>.
                </li>
              </ul>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-slate-300">
                Bezpośredni adres ekranu dotykowego WWW:{' '}
                <code className="text-amber-300 break-all">{kioskFullUrl}</code>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyText('kiosk_url', kioskFullUrl)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 border border-slate-600 text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedId === 'kiosk_url' ? 'Skopiowano URL' : 'Kopiuj URL Kiosk'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyText('cmd_chromium', chromiumKioskCommands)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 border border-slate-600 text-amber-300 flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedId === 'cmd_chromium' ? 'Skopiowano!' : 'Kopiuj komendę Chromium'}</span>
                </button>
              </div>
            </div>

            <pre className="bg-slate-950 border border-slate-800 rounded-xl p-4 text-[11px] font-mono text-sky-300 overflow-x-auto leading-relaxed">
              {chromiumKioskCommands}
            </pre>

            <div className="bg-amber-950/25 border border-amber-700/50 rounded-xl p-3.5 text-[11px] text-amber-100/90">
              <strong>Uwaga dla Raspberry Pi 1 Model B+ (512 MB RAM / armv6l):</strong> Przeglądarka Chromium jest zbyt ciężka dla tej płytki — użyj zakładki <strong>Aplikacja Natywna Python</strong> z profilem <strong>Raspberry Pi 1 Model B+ (tryb lekki)</strong> lub silnikiem <strong>Bezpośredni Framebuffer</strong>.
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
