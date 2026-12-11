import React, { useState, useEffect, useCallback } from 'react';
import { TopBar } from './components/TopBar';
import { DashboardView } from './components/DashboardView';
import { SchedulesView } from './components/SchedulesView';
import { SoundsView } from './components/SoundsView';
import { CalendarView } from './components/CalendarView';
import { VolumeView } from './components/VolumeView';
import { DebianGuideView } from './components/DebianGuideView';
import { TerminalView } from './components/TerminalView';
import { LogsView } from './components/LogsView';
import { RadioView } from './components/RadioView';
import { TvDisplayView } from './components/TvDisplayView';
import { TvShowView } from './components/TvShowView';
import { AlarmsView } from './components/AlarmsView';
import { AlarmPanelKioskView } from './components/AlarmPanelKioskView';
import { LoginView } from './components/LoginView';
import { AccountView } from './components/AccountView';
import { ManualBellModal } from './components/ManualBellModal';
import {
  AppConfig,
  AuthStatus,
  BellHistoryEntry,
  PermissionKey,
  SoundTrack,
  SystemStatus,
  TvPublicData,
} from './types/bell';
import { INITIAL_CONFIG } from './data/defaultConfig';
import { PRESET_SOUNDS } from './utils/wavGenerator';
import { apiFetch, setStoredAuthToken } from './utils/apiClient';
import { getDefaultTabForPermissions, hasPermission } from './utils/permissions';
import { AlertOctagon, KeyRound, ShieldAlert, Siren } from 'lucide-react';

export default function App() {
  const [activeTab, setActiveTab] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      if (
        window.location.pathname === '/alarm-panel' ||
        window.location.search.includes('alarm=1')
      ) {
        return 'alarm_panel';
      }
      if (window.location.pathname === '/tv' || window.location.search.includes('tv=1')) {
        return 'tv';
      }
    }
    return 'dashboard';
  });

  const [auth, setAuth] = useState<AuthStatus>({
    authenticated: false,
    userId: null,
    username: null,
    displayName: null,
    groupId: null,
    groupName: null,
    permissions: [],
    mustChangePassword: true,
  });
  const [authLoading, setAuthLoading] = useState<boolean>(true);

  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [tvData, setTvData] = useState<TvPublicData | null>(null);
  const [config, setConfig] = useState<AppConfig>(INITIAL_CONFIG);
  const [sounds, setSounds] = useState<SoundTrack[]>(
    PRESET_SOUNDS.map((p) => ({
      id: p.id,
      name: p.name,
      category: 'preset',
      description: p.description,
      musicalKey: p.musicalKey,
      durationSeconds: p.durationSeconds,
      tags: p.tags,
      filename: `${p.id}.wav`,
      fileUrl: `/sounds/${p.id}.wav`,
    }))
  );
  const [history, setHistory] = useState<BellHistoryEntry[]>([]);
  const [terminalToken, setTerminalToken] = useState<string | null>(null);
  const [terminalExpiresAt, setTerminalExpiresAt] = useState<number | null>(null);
  const [isManualBellOpen, setIsManualBellOpen] = useState(false);
  const [notification, setNotification] = useState<{
    msg: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);

  const showNotification = (msg: string, type: 'success' | 'error' | 'info' = 'info') => {
    setNotification({ msg, type });
    setTimeout(() => setNotification(null), 4000);
  };

  const handleUnauthorized = useCallback(() => {
    setStoredAuthToken(null);
    setTerminalToken(null);
    setTerminalExpiresAt(null);
    setAuth((prev) => ({
      ...prev,
      authenticated: false,
      userId: null,
      username: null,
      displayName: null,
      groupId: null,
      groupName: null,
      permissions: [],
    }));
  }, []);

  // Check current auth session
  const fetchAuthMe = useCallback(async () => {
    try {
      const res = await apiFetch('/api/auth/me');
      if (res.ok) {
        const data: AuthStatus = await res.json();
        setAuth(data);
        if (!data.authenticated) {
          setStoredAuthToken(null);
        }
      }
    } catch {
      // Ignore network hiccup during boot
    } finally {
      setAuthLoading(false);
    }
  }, []);

  // Fetch public status (used both on dashboard & public /tv screen)
  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        const data = await res.json();
        setStatus(data);
      }
    } catch {
      // Fallback local status simulation if running before server boots
    }
  }, []);

  // Fetch public TV display metadata (safe subset without auth)
  const fetchTvData = useCallback(async () => {
    try {
      const res = await fetch('/api/tv-data');
      if (res.ok) {
        const data: TvPublicData = await res.json();
        setTvData(data);
      }
    } catch {}
  }, []);

  // Fetch protected admin config
  const fetchConfig = useCallback(async () => {
    try {
      const res = await apiFetch('/api/config');
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
      }
    } catch {}
  }, [handleUnauthorized]);

  // Fetch protected sounds
  const fetchSounds = useCallback(async () => {
    try {
      const res = await apiFetch('/api/sounds');
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (data.presets && data.custom) {
          setSounds([...data.presets, ...data.custom]);
        }
      }
    } catch {}
  }, [handleUnauthorized]);

  // Fetch protected history
  const fetchHistory = useCallback(async () => {
    try {
      const res = await apiFetch('/api/history');
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setHistory(data);
      }
    } catch {}
  }, [handleUnauthorized]);

  // Initial auth + public status/tv-data polling
  useEffect(() => {
    fetchAuthMe();
    fetchStatus();
    fetchTvData();

    const statusInterval = setInterval(() => {
      fetchStatus();
    }, 1000);

    return () => clearInterval(statusInterval);
  }, [fetchAuthMe, fetchStatus, fetchTvData]);

  // Load admin data whenever authenticated
  useEffect(() => {
    if (!auth.authenticated) return;
    fetchConfig();
    fetchSounds();

    const canReadHistory =
      hasPermission(auth, 'logs_view') || hasPermission(auth, 'dashboard_view');
    if (canReadHistory) {
      fetchHistory();
    } else {
      setHistory([]);
    }

    const histInterval = setInterval(() => {
      if (canReadHistory) {
        fetchHistory();
      }
    }, 10000);
    return () => clearInterval(histInterval);
  }, [auth, fetchConfig, fetchSounds, fetchHistory]);

  // Ensure active tab is permitted for the current user's group
  useEffect(() => {
    if (
      !auth.authenticated ||
      activeTab === 'tv' ||
      activeTab === 'alarm_panel' ||
      activeTab === 'account'
    ) {
      return;
    }
    if (activeTab === 'alarms') {
      if (!hasPermission(auth, 'manual_bell') && !hasPermission(auth, 'schedules_edit')) {
        setActiveTab(getDefaultTabForPermissions(auth.permissions));
      }
      return;
    }
    const tabPermMap: Record<string, PermissionKey> = {
      dashboard: 'dashboard_view',
      schedules: 'schedules_edit',
      radio: 'radio_control',
      sounds: 'sounds_manage',
      calendar: 'calendar_edit',
      volume: 'volume_edit',
      tvshow: 'tv_show_edit',
      debian: 'debian_view',
      terminal: 'terminal_access',
      logs: 'logs_view',
    };
    const needed = tabPermMap[activeTab];
    if (needed && !hasPermission(auth, needed)) {
      setActiveTab(getDefaultTabForPermissions(auth.permissions));
    }
  }, [auth, activeTab]);

  // Refresh public /tv data periodically while in TV mode
  useEffect(() => {
    if (activeTab !== 'tv') return;
    fetchTvData();
    const tvInterval = setInterval(() => {
      fetchTvData();
    }, 10000);
    return () => clearInterval(tvInterval);
  }, [activeTab, fetchTvData]);

  // Keep URL synced when entering/exiting /tv or /alarm-panel mode & listen to browser back button
  useEffect(() => {
    const onPopState = () => {
      if (
        window.location.pathname === '/alarm-panel' ||
        window.location.search.includes('alarm=1')
      ) {
        setActiveTab('alarm_panel');
        return;
      }
      const isTvPath =
        window.location.pathname === '/tv' || window.location.search.includes('tv=1');
      setActiveTab(isTvPath ? 'tv' : 'dashboard');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleTabChange = (tab: string, alarmToken?: string) => {
    setActiveTab(tab);
    if (tab === 'tv') {
      if (window.location.pathname !== '/tv') {
        window.history.pushState({}, '', '/tv');
      }
    } else if (tab === 'alarm_panel') {
      const target = alarmToken
        ? `/alarm-panel?token=${encodeURIComponent(alarmToken)}`
        : '/alarm-panel';
      window.history.pushState({}, '', target);
    } else if (
      window.location.pathname === '/tv' ||
      window.location.pathname === '/alarm-panel'
    ) {
      window.history.pushState({}, '', '/');
    }
  };

  const handleLoginSuccess = (data: {
    userId: string;
    username: string;
    displayName: string;
    groupId: string;
    groupName: string;
    permissions: PermissionKey[];
    mustChangePassword: boolean;
    token?: string;
  }) => {
    if (data.token) {
      setStoredAuthToken(data.token);
    }
    setAuth({
      authenticated: true,
      userId: data.userId,
      username: data.username,
      displayName: data.displayName,
      groupId: data.groupId,
      groupName: data.groupName,
      permissions: data.permissions,
      mustChangePassword: data.mustChangePassword,
    });
    const nextDefaultTab = getDefaultTabForPermissions(data.permissions);
    if (activeTab === 'tv') {
      handleTabChange(nextDefaultTab);
    } else {
      setActiveTab(nextDefaultTab);
    }
  };

  const handleLogout = async () => {
    try {
      if (terminalToken) {
        await apiFetch('/api/terminal/lock', {
          method: 'POST',
          headers: { 'X-Terminal-Token': terminalToken },
        });
      }
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore error on logout
    }
    setStoredAuthToken(null);
    setTerminalToken(null);
    setTerminalExpiresAt(null);
    setAuth((prev) => ({
      ...prev,
      authenticated: false,
      userId: null,
      username: null,
      displayName: null,
      groupId: null,
      groupName: null,
      permissions: [],
    }));
    setActiveTab('dashboard');
  };

  // Handle Save Config
  const handleSaveConfig = async (updatedConfig: AppConfig) => {
    try {
      const res = await apiFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatedConfig),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        setConfig(updatedConfig);
        await fetchStatus();
        await fetchTvData();
        await fetchHistory();
        showNotification('Konfiguracja została pomyślnie zapisana na serwerze Debian!', 'success');
      } else {
        const errData = await res.json().catch(() => null);
        showNotification(errData?.error || 'Błąd zapisu konfiguracji.', 'error');
      }
    } catch (e: any) {
      showNotification(`Błąd komunikacji z serwerem: ${e.message}`, 'error');
    }
  };

  // Handle Manual Bell Trigger
  const handleTriggerBell = async (soundId: string, type: string, title: string, volume: number) => {
    try {
      const res = await apiFetch('/api/trigger-bell', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ soundId, type, title, customVolume: volume }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await res.json();
      if (data.success) {
        showNotification(`Wyzwolono dzwonek: ${data.message}`, 'success');
        await fetchHistory();
      } else {
        showNotification(`Błąd odtworzenia dzwonka: ${data.error}`, 'error');
      }
    } catch (e: any) {
      showNotification(`Błąd połączenia: ${e.message}`, 'error');
    }
  };

  // Test speaker
  const handleTestSpeaker = async () => {
    const res = await apiFetch('/api/test-audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ soundId: config.defaultStartSoundId, volume: config.masterVolume }),
    });
    if (res.status === 401) {
      handleUnauthorized();
      return;
    }
    const data = await res.json();
    if (data.success) {
      showNotification('Sygnał testowy został wysłany do wzmacniacza.', 'success');
      await fetchHistory();
    } else {
      showNotification(`Błąd testu: ${data.error}`, 'error');
    }
  };

  // Toggle Mute
  const handleToggleMute = async () => {
    const isCurrentlyMuted = status?.isMuted;
    let nextMute: string | null = null;
    if (!isCurrentlyMuted) {
      const midnight = new Date();
      midnight.setHours(23, 59, 59, 999);
      nextMute = midnight.toISOString();
    }

    try {
      const res = await apiFetch('/api/set-mute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ muteUntil: nextMute }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        await fetchStatus();
        await fetchHistory();
        showNotification(
          nextMute ? 'Dzwonki zostały wyciszone do końca dnia!' : 'Dzwonki zostały przywrócone!',
          'info'
        );
      }
    } catch {}
  };

  // Quick Profile Change
  const handleQuickProfileChange = async (profileId: string) => {
    const updated = { ...config, activeProfileId: profileId };
    await handleSaveConfig(updated);
  };

  // Upload Custom Sound
  const handleUploadCustomSound = async (soundData: {
    name: string;
    description: string;
    musicalKey: string;
    base64Data: string;
    filename: string;
    folderId?: string | null;
    trimStartSeconds?: number | null;
    trimEndSeconds?: number | null;
    fadeOut?: boolean;
  }) => {
    const res = await apiFetch('/api/sounds/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(soundData),
    });
    if (res.status === 401) {
      handleUnauthorized();
      return;
    }
    if (res.ok) {
      await fetchSounds();
      await fetchHistory();
      showNotification('Plik audio dodany do bazy dzwonków!', 'success');
    } else {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson?.error || 'Błąd wgrywania pliku audio');
    }
  };

  // Delete Custom Sound
  const handleDeleteCustomSound = async (id: string) => {
    const res = await apiFetch(`/api/sounds/${id}`, { method: 'DELETE' });
    if (res.status === 401) {
      handleUnauthorized();
      return;
    }
    if (res.ok) {
      await fetchSounds();
      await fetchHistory();
      showNotification('Plik został usunięty.', 'info');
    }
  };

  // Clear History
  const handleClearHistory = async () => {
    const res = await apiFetch('/api/history/clear', { method: 'POST' });
    if (res.status === 401) {
      handleUnauthorized();
      return;
    }
    if (res.ok) {
      await fetchHistory();
      showNotification('Historia została wyczyszczona.', 'info');
    }
  };

  // Update default sounds
  const handleUpdateDefaultSounds = async (updates: {
    defaultStartSoundId?: string;
    defaultEndSoundId?: string;
    defaultWarningSoundId?: string;
  }) => {
    const updated = { ...config, ...updates };
    await handleSaveConfig(updated);
  };

  // Instant toggle between drawn daily bells and default schedule bells
  const handleToggleRandomBells = async (enabled: boolean) => {
    try {
      const res = await apiFetch('/api/sounds/randomizer/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        showNotification(data?.error || 'Nie udało się przełączyć dzwonków wylosowanych.', 'error');
        return;
      }
      await Promise.all([fetchConfig(), fetchStatus(), fetchHistory()]);
      showNotification(
        enabled
          ? 'Włączono wylosowane dzwonki na dzień.'
          : 'Wyłączono wylosowane dzwonki — przywrócono domyślne z harmonogramu.',
        enabled ? 'success' : 'info'
      );
    } catch {
      showNotification('Błąd komunikacji z serwerem przy zmianie trybu dzwonków.', 'error');
    }
  };

  // Start / Stop Internet Radio on Debian server
  const handlePlayRadioLinux = async (stationId: string, volume?: number) => {
    try {
      const res = await apiFetch('/api/radio/play', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stationId, volume }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await res.json();
      if (data.success) {
        await fetchStatus();
        await fetchHistory();
        showNotification(data.message || 'Uruchomiono radio w radiowęźle!', 'success');
      } else {
        showNotification(data.error || 'Błąd uruchamiania stacji radiowej.', 'error');
      }
    } catch (e: any) {
      showNotification(`Błąd połączenia: ${e.message}`, 'error');
    }
  };

  const handleStopRadioLinux = async () => {
    try {
      const res = await apiFetch('/api/radio/stop', { method: 'POST' });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        await fetchStatus();
        await fetchHistory();
        showNotification('Zatrzymano radio w radiowęźle.', 'info');
      }
    } catch (e: any) {
      showNotification(`Błąd zatrzymywania radia: ${e.message}`, 'error');
    }
  };

  // Control Amplifier Power (1 = ON, 0 = OFF, auto = resume schedule)
  const handleControlAmplifier = async (
    action: 'on' | 'off' | 'auto',
    options?: { devicePath?: string; appendNewline?: boolean }
  ) => {
    try {
      const res = await apiFetch('/api/amplifier/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(options?.devicePath ? { devicePath: options.devicePath } : {}),
          ...(typeof options?.appendNewline === 'boolean'
            ? { appendNewline: options.appendNewline }
            : {}),
        }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        await fetchStatus();
        if (hasPermission(auth, 'logs_view') || hasPermission(auth, 'dashboard_view')) {
          await fetchHistory();
        }
        showNotification(data.message || 'Zaktualizowano stan wzmacniacza.', 'success');
      } else {
        showNotification(data.error || 'Błąd sterowania wzmacniaczem.', 'error');
      }
    } catch (e: any) {
      showNotification(`Błąd komunikacji ze sterownikiem wzmacniacza: ${e.message}`, 'error');
    }
  };

  // 1a. Dedicated RPi 2 Touch Alarm Panel (/alarm-panel)
  if (activeTab === 'alarm_panel') {
    return (
      <AlarmPanelKioskView
        onExitPanel={() =>
          handleTabChange(auth.authenticated ? 'alarms' : 'dashboard')
        }
      />
    );
  }

  // 1b. Public fullscreen TV mode ALWAYS works without authentication
  if (activeTab === 'tv') {
    return (
      <TvDisplayView
        status={status}
        config={config}
        tvData={tvData}
        onExitTvMode={() => handleTabChange('dashboard')}
      />
    );
  }

  // 2. Loading auth session state
  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center text-xs font-mono">
        Sprawdzanie sesji ZSMEBellController...
      </div>
    );
  }

  // 3. Unauthenticated -> show Login screen with /tv bypass
  if (!auth.authenticated) {
    return (
      <LoginView
        mustChangePasswordHint={auth.mustChangePassword}
        onLoginSuccess={handleLoginSuccess}
        onOpenTvMode={() => handleTabChange('tv')}
      />
    );
  }

  const canDashboard = hasPermission(auth, 'dashboard_view');
  const canManualBell = hasPermission(auth, 'manual_bell');
  const canSchedules = hasPermission(auth, 'schedules_edit');
  const canRadio = hasPermission(auth, 'radio_control');
  const canSounds = hasPermission(auth, 'sounds_manage');
  const canCalendar = hasPermission(auth, 'calendar_edit');
  const canVolume = hasPermission(auth, 'volume_edit');
  const canTvShow = hasPermission(auth, 'tv_show_edit');
  const canDebian = hasPermission(auth, 'debian_view');
  const canTerminal = hasPermission(auth, 'terminal_access');
  const canLogs = hasPermission(auth, 'logs_view');

  const noAccessCard = (
    <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-8 text-center space-y-2 max-w-lg mx-auto my-8">
      <ShieldAlert className="w-8 h-8 text-amber-400 mx-auto" />
      <h3 className="text-base font-bold text-white">Brak dostępu do tego modułu</h3>
      <p className="text-xs text-slate-400">
        Twoja grupa uprawnień ({auth.groupName || 'Brak'}) nie posiada dostępu do tej zakładki. Skontaktuj się z administratorem systemu.
      </p>
    </div>
  );

  return (
    <div className="min-h-dvh bg-slate-900 text-slate-100 flex flex-col font-sans overflow-x-clip">
      {/* Top Navigation Bar */}
      <TopBar
        status={status}
        auth={auth}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        onOpenManualBell={() => setIsManualBellOpen(true)}
        onToggleMute={handleToggleMute}
        onLogout={handleLogout}
      />

      {/* Floating Toast Notification */}
      {notification && (
        <div className="fixed bottom-4 left-4 right-4 sm:left-auto sm:bottom-6 sm:right-6 sm:max-w-md z-50 animate-bounce-in">
          <div
            className={`px-4 py-2.5 rounded-lg border shadow-xl text-xs font-medium flex items-center gap-2 ${
              notification.type === 'success'
                ? 'bg-emerald-950/95 border-emerald-800 text-emerald-200'
                : notification.type === 'error'
                ? 'bg-rose-950/95 border-rose-800 text-rose-200'
                : 'bg-slate-800/95 border-slate-700 text-slate-200'
            }`}
          >
            <span className="break-words">{notification.msg}</span>
          </div>
        </div>
      )}

      {/* Default credentials reminder banner */}
      {auth.mustChangePassword && activeTab !== 'account' && (
        <div className="bg-amber-500/10 border-b border-amber-500/25">
          <div className="w-full max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-amber-200 min-w-0">
              <KeyRound className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                {auth.username === 'admin' ? (
                  <>
                    Używasz domyślnego hasła logowania (<code className="font-mono font-bold">admin / admin</code>). Zalecamy ustawienie własnego loginu i hasła w zakładce Moje konto.
                  </>
                ) : (
                  'Używasz hasła tymczasowego nadanego przez administratora. Zalecamy ustawienie własnego hasła w zakładce Moje konto.'
                )}
              </span>
            </div>
            <button
              onClick={() => handleTabChange('account')}
              className="px-3 py-1 rounded-md bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              Zmień hasło
            </button>
          </div>
        </div>
      )}

      {/* Active Emergency Alarm Global Banner */}
      {status?.activeAlarm?.active && (
        <div className="bg-rose-700 border-b-2 border-rose-300 text-white">
          <div className="w-full max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <Siren className="w-5 h-5 shrink-0 animate-pulse" />
              <div className="min-w-0">
                <span className="font-extrabold uppercase tracking-wider mr-2">
                  AKTYWNY ALARM: {status.activeAlarm.label}
                </span>
                <span className="text-rose-100">
                  ({status.activeAlarm.soundName} · Wyzwolił: {status.activeAlarm.triggeredBy})
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {activeTab !== 'alarms' && (canManualBell || canSchedules) && (
                <button
                  type="button"
                  onClick={() => handleTabChange('alarms')}
                  className="px-3 py-1 rounded-md bg-rose-950/60 hover:bg-rose-950 border border-rose-300/50 text-white font-semibold cursor-pointer"
                >
                  Otwórz Alarmy
                </button>
              )}
              {canManualBell && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await apiFetch('/api/alarms/cancel', { method: 'POST' });
                    if (res.ok) {
                      await Promise.all([fetchStatus(), fetchHistory()]);
                      showNotification('Alarm został odwołany.', 'info');
                    }
                  }}
                  className="px-3 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold cursor-pointer flex items-center gap-1"
                >
                  <AlertOctagon className="w-3.5 h-3.5" />
                  <span>Odwołaj alarm</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 w-full max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 min-w-0">
        {activeTab === 'dashboard' &&
          (canDashboard ? (
            <DashboardView
              status={status}
              config={config}
              sounds={sounds}
              history={history}
              onOpenManualBell={() => setIsManualBellOpen(true)}
              onRefreshStatus={fetchStatus}
              onTriggerBell={handleTriggerBell}
              onTestSpeaker={handleTestSpeaker}
              onQuickProfileChange={handleQuickProfileChange}
              onPlayRadioLinux={handlePlayRadioLinux}
              onStopRadioLinux={handleStopRadioLinux}
              onOpenRadioTab={() => handleTabChange('radio')}
              onOpenTvMode={() => handleTabChange('tv')}
              onOpenAlarmsTab={canManualBell || canSchedules ? () => handleTabChange('alarms') : undefined}
              canManualBell={canManualBell}
              canChangeSchedule={canSchedules}
              canControlRadio={canRadio}
              canToggleRandomBells={canSounds || canSchedules}
              onToggleRandomBells={handleToggleRandomBells}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'schedules' &&
          (canSchedules ? (
            <SchedulesView
              config={config}
              sounds={sounds}
              status={status}
              onSaveConfig={handleSaveConfig}
              onControlAmplifier={handleControlAmplifier}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'alarms' &&
          (canManualBell || canSchedules ? (
            <AlarmsView
              config={config}
              sounds={sounds}
              status={status}
              canTriggerAlarms={canManualBell}
              onSaveConfig={handleSaveConfig}
              onRefreshStatus={fetchStatus}
              onRefreshHistory={fetchHistory}
              onOpenAlarmPanelKiosk={(tok) => handleTabChange('alarm_panel', tok)}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'radio' &&
          (canRadio ? (
            <RadioView
              config={config}
              status={status}
              onSaveConfig={handleSaveConfig}
              onPlayRadioLinux={handlePlayRadioLinux}
              onStopRadioLinux={handleStopRadioLinux}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'sounds' &&
          (canSounds ? (
            <SoundsView
              config={config}
              sounds={sounds}
              status={status}
              onUploadCustomSound={handleUploadCustomSound}
              onDeleteCustomSound={handleDeleteCustomSound}
              onUpdateDefaultSounds={handleUpdateDefaultSounds}
              onSaveConfig={handleSaveConfig}
              onRefreshSounds={async () => {
                await fetchSounds();
                await fetchConfig();
                await fetchStatus();
                await fetchHistory();
              }}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'calendar' &&
          (canCalendar ? (
            <CalendarView config={config} onSaveConfig={handleSaveConfig} />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'volume' &&
          (canVolume ? (
            <VolumeView
              config={config}
              status={status}
              onSaveConfig={handleSaveConfig}
              onTestSpeaker={handleTestSpeaker}
              onControlAmplifier={handleControlAmplifier}
              onOpenTvShowTab={canTvShow ? () => handleTabChange('tvshow') : undefined}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'tvshow' &&
          (canTvShow ? (
            <TvShowView
              config={config}
              status={status}
              onSaveConfig={handleSaveConfig}
              onOpenTvMode={() => handleTabChange('tv')}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'debian' &&
          (canDebian ? (
            <DebianGuideView config={config} onImportConfig={handleSaveConfig} />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'terminal' &&
          (canTerminal ? (
            <TerminalView
              terminalToken={terminalToken}
              terminalExpiresAt={terminalExpiresAt}
              onTerminalAuthChange={(tok, exp) => {
                setTerminalToken(tok);
                setTerminalExpiresAt(exp);
              }}
            />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'logs' &&
          (canLogs ? (
            <LogsView history={history} onClearHistory={handleClearHistory} />
          ) : (
            noAccessCard
          ))}

        {activeTab === 'account' && (
          <AccountView
            auth={auth}
            onCredentialsUpdated={(nextAuth) => {
              setAuth(nextAuth);
              showNotification('Dane logowania zostały zaktualizowane.', 'success');
            }}
            onRefreshAuth={fetchAuthMe}
            onLogout={handleLogout}
          />
        )}
      </main>

      {/* Manual Bell Trigger Modal */}
      <ManualBellModal
        isOpen={isManualBellOpen}
        onClose={() => setIsManualBellOpen(false)}
        sounds={sounds}
        onTriggerBell={handleTriggerBell}
      />

      {/* Institutional Footer */}
      <footer className="mt-auto border-t border-slate-800 py-5 text-xs text-slate-400">
        <div className="w-full max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2.5 text-center sm:text-left">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1">
            <span className="font-semibold text-slate-300">ZSMEBellController</span>
            <span>·</span>
            <span>System Bezstresowych Dzwonków Szkolnych dla Linux Debian 13</span>
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-end gap-x-3 gap-y-1 text-slate-400">
            <span>Sterownik ALSA / PulseAudio</span>
            <span>·</span>
            <span>Port 3000</span>
            <span>·</span>
            <span className="font-mono text-slate-300">Debian 13 (Trixie) Ready</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
