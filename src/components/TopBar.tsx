import React, { useEffect, useRef, useState } from 'react';
import {
  Volume2,
  VolumeX,
  Bell,
  Radio,
  LogOut,
  ChevronDown,
  Clock,
  SlidersHorizontal,
} from 'lucide-react';
import { AuthStatus, PermissionKey, SystemStatus } from '../types/bell';
import { hasPermission } from '../utils/permissions';

interface TopBarProps {
  status: SystemStatus | null;
  auth: AuthStatus;
  activeTab: string;
  onTabChange: (tab: string) => void;
  onOpenManualBell: () => void;
  onToggleMute: () => void;
  onLogout: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  status,
  auth,
  activeTab,
  onTabChange,
  onOpenManualBell,
  onToggleMute,
  onLogout,
}) => {
  const [actionsOpen, setActionsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const canManageUsers = hasPermission(auth, 'users_manage');
  const canManualBell = hasPermission(auth, 'manual_bell');

  useEffect(() => {
    if (!actionsOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setActionsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActionsOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [actionsOpen]);

  const allNavItems: {
    id: string;
    label: string;
    requiredPerm?: PermissionKey;
    requiredAnyPerms?: PermissionKey[];
  }[] = [
    { id: 'dashboard', label: 'Pulpit', requiredPerm: 'dashboard_view' },
    { id: 'schedules', label: 'Harmonogram', requiredPerm: 'schedules_edit' },
    { id: 'alarms', label: 'Alarmy', requiredAnyPerms: ['manual_bell', 'schedules_edit'] },
    { id: 'radio', label: 'Radio', requiredPerm: 'radio_control' },
    { id: 'sounds', label: 'Melodie', requiredPerm: 'sounds_manage' },
    { id: 'calendar', label: 'Kalendarz', requiredPerm: 'calendar_edit' },
    { id: 'volume', label: 'Ustawienia', requiredPerm: 'volume_edit' },
    { id: 'tvshow', label: 'Pokaz TV', requiredPerm: 'tv_show_edit' },
    { id: 'tv', label: 'Ekran TV' },
    { id: 'debian', label: 'Debian 13', requiredPerm: 'debian_view' },
    { id: 'terminal', label: 'Terminal', requiredPerm: 'terminal_access' },
    { id: 'logs', label: 'Dziennik', requiredPerm: 'logs_view' },
    { id: 'account', label: canManageUsers ? 'Konta i Grupy' : 'Moje konto' },
  ];

  const navItems = allNavItems.filter((item) => {
    if (item.requiredAnyPerms && item.requiredAnyPerms.length > 0) {
      return item.requiredAnyPerms.some((p) => hasPermission(auth, p));
    }
    return !item.requiredPerm || hasPermission(auth, item.requiredPerm);
  });

  const hasActiveAlarm = Boolean(status?.activeAlarm?.active);

  const timeText = status?.currentTimeStr || '--:--:--';

  return (
    <header className="sticky top-0 z-40 bg-slate-900/95 backdrop-blur-md border-b border-slate-800">
      <div className="w-full max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 sm:gap-3 h-14 sm:h-16 min-w-0">
          {/* Zone 1: Compact Brand Wordmark */}
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
              <Radio className="w-4 h-4" />
            </div>
            <a
              href="#dashboard"
              onClick={(e) => {
                e.preventDefault();
                if (navItems.length > 0) {
                  onTabChange(navItems[0].id);
                }
              }}
              className="text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 hover:text-amber-400 transition-colors"
            >
              ZSMEBellController{' '}
              <span className="hidden 2xl:inline font-mono text-xs font-normal text-slate-400 ml-1">
                Debian 13
              </span>
            </a>
          </div>

          {/* Zone 2: Single-line navigation links on desktop */}
          <nav className="hidden xl:flex flex-1 min-w-0 items-center justify-center gap-2.5 2xl:gap-4 text-xs 2xl:text-sm font-medium text-slate-300 overflow-x-auto no-scrollbar px-2">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              const isAlarmActive = item.id === 'alarms' && hasActiveAlarm;
              return (
                <button
                  key={item.id}
                  onClick={() => onTabChange(item.id)}
                  className={`relative py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer flex items-center gap-1.5 ${
                    isAlarmActive
                      ? 'text-rose-400 font-bold'
                      : isActive
                      ? 'text-amber-400 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {isAlarmActive && (
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping shrink-0" />
                  )}
                  <span>{item.label}</span>
                  {isActive && (
                    <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-amber-400 rounded-full" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Collapsed single dropdown trigger (Czas, Cisza, Dzwonek ręczny, Wyloguj) */}
          <div className="relative shrink-0" ref={dropdownRef}>
            <button
              type="button"
              onClick={() => setActionsOpen((prev) => !prev)}
              aria-expanded={actionsOpen}
              aria-haspopup="menu"
              title="Czas, wyciszenie, dzwonek ręczny i wylogowanie"
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap ${
                status?.isMuted
                  ? 'bg-rose-950/70 border-rose-700/80 text-rose-200 hover:bg-rose-900/70'
                  : actionsOpen
                  ? 'bg-slate-800 border-amber-400/70 text-white'
                  : 'bg-slate-800/90 border-slate-700 text-slate-200 hover:bg-slate-800 hover:border-slate-600'
              }`}
            >
              {status?.isMuted ? (
                <VolumeX className="w-4 h-4 text-rose-400 shrink-0" />
              ) : (
                <SlidersHorizontal className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="font-mono tabular-nums text-amber-300">{timeText}</span>
              <span className="hidden sm:inline text-slate-400">·</span>
              <span className="hidden sm:inline">
                {status?.isMuted ? 'Wyciszony' : 'Akcje'}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${
                  actionsOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {actionsOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-2 w-72 rounded-xl bg-slate-900 border border-slate-700/90 shadow-2xl p-2 space-y-1.5 z-50"
              >
                {/* Live Clock Header */}
                <div className="px-3 py-2 rounded-lg bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Czas systemu</span>
                  </div>
                  <span className="font-mono text-sm font-bold tabular-nums text-amber-300">
                    {timeText}
                  </span>
                </div>

                {canManualBell && (
                  <>
                    {/* Mute / Cisza */}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => onToggleMute()}
                      className={`w-full px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                        status?.isMuted
                          ? 'bg-rose-950/60 border-rose-800/80 text-rose-200 hover:bg-rose-900/70'
                          : 'bg-slate-800/80 border-slate-700/80 text-slate-200 hover:bg-slate-800'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {status?.isMuted ? (
                          <VolumeX className="w-4 h-4 text-rose-400 shrink-0" />
                        ) : (
                          <Volume2 className="w-4 h-4 text-slate-300 shrink-0" />
                        )}
                        <span>{status?.isMuted ? 'Wyciszenie aktywne' : 'Cisza (wycisz na dziś)'}</span>
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                          status?.isMuted
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-slate-700 text-slate-300'
                        }`}
                      >
                        {status?.isMuted ? 'Włączony' : 'Wył.'}
                      </span>
                    </button>

                    {/* Manual Bell */}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionsOpen(false);
                        onOpenManualBell();
                      }}
                      className="w-full px-3 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 active:bg-amber-500 text-slate-950 text-xs font-bold transition-colors flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                    >
                      <Bell className="w-4 h-4 fill-current shrink-0" />
                      <span>Dzwonek Ręczny</span>
                    </button>
                  </>
                )}

                <div className="border-t border-slate-800 pt-1.5 mt-1">
                  <div className="px-3 py-1 text-[11px] text-slate-400 truncate">
                    Zalogowany: <span className="text-slate-200 font-medium">{auth.username}</span>
                    {auth.groupName ? ` (${auth.groupName})` : ''}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActionsOpen(false);
                      onLogout();
                    }}
                    className="w-full mt-1 px-3 py-2 rounded-lg border bg-slate-800/60 border-slate-700/70 text-slate-200 hover:text-rose-300 hover:bg-rose-950/50 hover:border-rose-800/70 text-xs font-medium transition-colors cursor-pointer flex items-center gap-2"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    <span>Wyloguj</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Mobile / Tablet secondary tab strip */}
        <div className="xl:hidden flex items-center gap-1.5 sm:gap-2 py-2 overflow-x-auto border-t border-slate-800/60 no-scrollbar">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            const isAlarmActive = item.id === 'alarms' && hasActiveAlarm;
            return (
              <button
                key={item.id}
                onClick={() => onTabChange(item.id)}
                className={`px-2.5 sm:px-3 py-1 text-xs rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer flex items-center gap-1.5 ${
                  isAlarmActive
                    ? 'bg-rose-600/25 text-rose-300 font-bold border border-rose-500/60'
                    : isActive
                    ? 'bg-amber-400/15 text-amber-300 font-semibold border border-amber-400/30'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isAlarmActive && (
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping shrink-0" />
                )}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
};
