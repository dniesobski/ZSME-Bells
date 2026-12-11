import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Clock,
  Coffee,
  Maximize2,
  Minimize2,
  ArrowLeft,
  Radio,
  BookOpen,
  Calendar,
  VolumeX,
  Moon,
  Megaphone,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Pin,
  Sparkles,
  Wind,
  Siren,
} from 'lucide-react';
import {
  AppConfig,
  SystemStatus,
  TvAnnouncementTheme,
  TvDisplayConfig,
  TvPublicData,
  TvSlideItem,
} from '../types/bell';
import { DEFAULT_TV_DISPLAY_CONFIG, DEFAULT_TV_SLIDESHOW_CONFIG } from '../data/defaultConfig';
import {
  buildTvPlaylist,
  formatLocalDateTimeInput,
  isSafeHttpUrl,
} from '../utils/tvSlideshow';
import { formatTvDate, TvWeatherIcon } from '../utils/tvFormatters';
import { PdfSlideCanvas } from './PdfSlideCanvas';

interface TvDisplayViewProps {
  status: SystemStatus | null;
  config: AppConfig;
  tvData?: TvPublicData | null;
  onExitTvMode: () => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : '0f172a';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const SLIDE_THEME_STYLES: Record<
  TvAnnouncementTheme,
  { bg: string; border: string; accent: string }
> = {
  amber: {
    bg: 'rgba(245, 158, 11, 0.14)',
    border: 'rgba(245, 158, 11, 0.55)',
    accent: '#fbbf24',
  },
  emerald: {
    bg: 'rgba(16, 185, 129, 0.14)',
    border: 'rgba(16, 185, 129, 0.55)',
    accent: '#34d399',
  },
  sky: {
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.55)',
    accent: '#38bdf8',
  },
  rose: {
    bg: 'rgba(244, 63, 94, 0.15)',
    border: 'rgba(244, 63, 94, 0.6)',
    accent: '#fb7185',
  },
  slate: {
    bg: 'rgba(148, 163, 184, 0.12)',
    border: 'rgba(148, 163, 184, 0.4)',
    accent: '#e2e8f0',
  },
};

export const TvDisplayView: React.FC<TvDisplayViewProps> = ({
  status,
  config,
  tvData,
  onExitTvMode,
}) => {
  const [isFullscreen, setIsFullscreen] = useState<boolean>(Boolean(document.fullscreenElement));
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const [fallbackTime, setFallbackTime] = useState<string>(() =>
    new Date().toLocaleTimeString('pl-PL', { hour12: false })
  );
  const [minuteKey, setMinuteKey] = useState<string>(() => formatLocalDateTimeInput(new Date()));

  // Slideshow player state
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const slideStartAtRef = useRef<number>(Date.now());

  // Fallback clock tick & minute schedule bucket
  useEffect(() => {
    const t = setInterval(() => {
      const now = new Date();
      setFallbackTime(now.toLocaleTimeString('pl-PL', { hour12: false }));
      const nextMinuteKey = formatLocalDateTimeInput(now);
      setMinuteKey((prev) => (prev === nextMinuteKey ? prev : nextMinuteKey));
    }, 1000);
    return () => clearInterval(t);
  }, []);

  // Track fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Screen Wake Lock so public TV / kiosk screen stays awake
  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const requestWakeLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          wakeLock = await nav.wakeLock.request('screen');
        }
      } catch {
        // Ignore if not supported or blocked
      }
    };
    requestWakeLock();
    return () => {
      wakeLock?.release().catch(() => {});
    };
  }, []);

  // Auto-hide corner controls after 3.5s of no mouse movement
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const resetTimer = () => {
      setControlsVisible(true);
      clearTimeout(timer);
      timer = setTimeout(() => setControlsVisible(false), 3500);
    };
    resetTimer();
    window.addEventListener('mousemove', resetTimer);
    window.addEventListener('touchstart', resetTimer);
    window.addEventListener('keydown', resetTimer);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousemove', resetTimer);
      window.removeEventListener('touchstart', resetTimer);
      window.removeEventListener('keydown', resetTimer);
    };
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial in restricted iframes
    }
  };

  const handleExit = async () => {
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {}
    }
    onExitTvMode();
  };

  const formatCountdown = (sec: number) => {
    const total = Math.max(0, Math.floor(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h} godz. ${String(m).padStart(2, '0')} min ${String(s).padStart(2, '0')} s`;
    }
    return `${m} min ${String(s).padStart(2, '0')} s`;
  };

  const formatCountdownCompact = (sec: number) => {
    const total = Math.max(0, Math.floor(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const tvCfg: TvDisplayConfig = {
    ...DEFAULT_TV_DISPLAY_CONFIG,
    ...(config.tvDisplay || {}),
    ...(tvData?.tvDisplay || {}),
  };

  const tvSlideshow = useMemo(
    () => ({
      ...DEFAULT_TV_SLIDESHOW_CONFIG,
      ...(config.tvSlideshow || {}),
      ...(tvData?.tvSlideshow || {}),
      slides: Array.isArray(tvData?.tvSlideshow?.slides)
        ? tvData.tvSlideshow.slides
        : Array.isArray(config.tvSlideshow?.slides)
        ? config.tvSlideshow.slides
        : [],
      specialSchedules: Array.isArray(tvData?.tvSlideshow?.specialSchedules)
        ? tvData.tvSlideshow.specialSchedules
        : Array.isArray(config.tvSlideshow?.specialSchedules)
        ? config.tvSlideshow.specialSchedules
        : [],
    }),
    [config.tvSlideshow, tvData?.tvSlideshow]
  );

  const periodType = status?.currentPeriod.type || 'before_school';

  // Build active virtual playlist (including multi-page PDF expansion + optional bells slot)
  const playlist = useMemo(() => {
    const evalNow = status?.serverTime ? new Date(status.serverTime) : new Date();
    return buildTvPlaylist(tvSlideshow, periodType, evalNow);
    // minuteKey ensures time-window start/expiration transitions are checked every minute
  }, [tvSlideshow, periodType, minuteKey, status?.serverTime ? Math.floor(new Date(status.serverTime).getTime() / 60000) : 0]);

  const playlistSignature = useMemo(
    () =>
      playlist.items
        .map((i) => `${i.key}:${i.durationSeconds}`)
        .join('|'),
    [playlist.items]
  );

  // Reset index cleanly when playlist structure changes
  useEffect(() => {
    setActiveIndex(0);
    setElapsedSec(0);
    slideStartAtRef.current = Date.now();
  }, [playlistSignature]);

  // Preload next image slide to eliminate flicker
  useEffect(() => {
    if (playlist.items.length < 2) return;
    const nextIdx = (activeIndex + 1) % playlist.items.length;
    const nextItem = playlist.items[nextIdx];
    if (nextItem?.kind === 'slide' && nextItem.slide?.type === 'image' && nextItem.slide.mediaUrl) {
      const img = new Image();
      img.src = nextItem.slide.mediaUrl;
    }
  }, [activeIndex, playlist.items]);

  const playlistItemsRef = useRef(playlist.items);
  playlistItemsRef.current = playlist.items;

  // Slide advancement timer
  useEffect(() => {
    const items = playlistItemsRef.current;
    if (items.length === 0 || isPaused) return;
    const safeIdx = activeIndex % items.length;
    const currentItem = items[safeIdx];
    if (!currentItem) return;

    const timer = setInterval(() => {
      const latestItems = playlistItemsRef.current;
      if (latestItems.length === 0) return;
      const latestItem = latestItems[activeIndex % latestItems.length];
      if (!latestItem) return;
      const nowMs = Date.now();
      const elapsed = (nowMs - slideStartAtRef.current) / 1000;
      if (elapsed >= latestItem.durationSeconds) {
        slideStartAtRef.current = nowMs;
        setElapsedSec(0);
        if (latestItems.length > 1) {
          setActiveIndex((prev) => (prev + 1) % latestItems.length);
        }
      } else {
        setElapsedSec(elapsed);
      }
    }, 250);

    return () => clearInterval(timer);
  }, [activeIndex, playlistSignature, isPaused]);

  const currentVirtualItem =
    playlist.items.length > 0 ? playlist.items[activeIndex % playlist.items.length] : null;

  const isShowingSlide =
    Boolean(currentVirtualItem) && currentVirtualItem?.kind === 'slide' && Boolean(currentVirtualItem.slide);

  const handleStepSlide = (delta: -1 | 1) => {
    if (playlist.items.length === 0) return;
    slideStartAtRef.current = Date.now();
    setElapsedSec(0);
    setActiveIndex((prev) => (prev + delta + playlist.items.length) % playlist.items.length);
  };

  const handleTogglePause = () => {
    setIsPaused((prev) => {
      if (prev) {
        slideStartAtRef.current = Date.now() - elapsedSec * 1000;
      }
      return !prev;
    });
  };

  const activeProfile =
    tvData?.activeProfile ||
    config.schedules.find((s) => s.id === (status?.activeProfileId || config.activeProfileId)) ||
    config.schedules[0];

  const schoolTitle =
    tvCfg.headerTitle.trim() ||
    tvData?.schoolSubtitle ||
    tvData?.schoolName ||
    config.schoolSubtitle ||
    config.schoolName;

  const radioEnabled = tvData ? tvData.radioEnabled : config.radioEnabled;
  const radioStations = tvData?.radioStations || config.radioStations || [];
  const defaultRadioStationId = tvData?.defaultRadioStationId || config.defaultRadioStationId;

  const rawTime = status?.currentTimeStr || fallbackTime;
  const displayTime = tvCfg.showClockSeconds ? rawTime : rawTime.slice(0, 5);
  const nowHHMM = rawTime.slice(0, 5);
  const weather = tvCfg.weatherEnabled ? tvData?.weather || null : null;

  const todayFormatted = formatTvDate(new Date(), tvCfg.dateFormat || 'full');

  const activeTvAlarm =
    tvData !== undefined
      ? tvData?.activeAlarm?.active
        ? tvData.activeAlarm
        : null
      : status?.activeAlarm?.active
      ? status.activeAlarm
      : null;

  const getStatePresentation = () => {
    if (activeTvAlarm) {
      const color = '#e11d48';
      return {
        badge: `ALARM AKTYWNY · ${activeTvAlarm.shortLabel || 'SYRENA'}`,
        headline: activeTvAlarm.tvBannerText || activeTvAlarm.label,
        subline: `Sygnał: ${activeTvAlarm.soundName} · Wyzwolił: ${activeTvAlarm.triggeredBy}`,
        icon: Siren,
        accent: color,
        cardBg: hexToRgba(color, 0.22),
        cardBorder: hexToRgba('#ffffff', 0.65),
      };
    }
    if (status?.isMuted) {
      const color = '#f43f5e';
      return {
        badge: 'TRYB CICHY AKTYWNY',
        headline: 'Dzwonki zostały tymczasowo wyciszone',
        subline: status.currentPeriod.timeRange,
        icon: VolumeX,
        accent: color,
        cardBg: hexToRgba(color, 0.12),
        cardBorder: hexToRgba(color, 0.55),
      };
    }
    if (status?.isHoliday) {
      return {
        badge: 'DZIEŃ WOLNY OD ZAJĘĆ',
        headline: status.holidayName || 'Święto / Dzień wolny',
        subline: 'Harmonogram dzwonków wstrzymany',
        icon: Moon,
        accent: tvCfg.accentColor,
        cardBg: hexToRgba(tvCfg.accentColor, 0.1),
        cardBorder: hexToRgba(tvCfg.accentColor, 0.45),
      };
    }
    if (status?.isWeekend) {
      return {
        badge: 'DZIEŃ BEZ ZAJĘĆ',
        headline: 'Brak zajęć szkolnych',
        subline: 'Harmonogram dzwonków jest dziś wyłączony',
        icon: Moon,
        accent: tvCfg.mutedTextColor,
        cardBg: hexToRgba(tvCfg.panelColor, 0.85),
        cardBorder: hexToRgba(tvCfg.textColor, 0.14),
      };
    }
    if (periodType === 'break') {
      return {
        badge: 'TRWA PRZERWA',
        headline: status?.currentPeriod.label || 'Przerwa',
        subline: status?.currentPeriod.timeRange || '',
        icon: Coffee,
        accent: tvCfg.breakColor,
        cardBg: hexToRgba(tvCfg.breakColor, 0.14),
        cardBorder: hexToRgba(tvCfg.breakColor, 0.6),
      };
    }
    if (periodType === 'lesson') {
      return {
        badge: 'TRWA LEKCJA',
        headline: status?.currentPeriod.label || 'Lekcja',
        subline: status?.currentPeriod.timeRange || '',
        icon: BookOpen,
        accent: tvCfg.lessonColor,
        cardBg: hexToRgba(tvCfg.lessonColor, 0.13),
        cardBorder: hexToRgba(tvCfg.lessonColor, 0.6),
      };
    }
    if (periodType === 'before_school') {
      return {
        badge: 'PRZED ZAJĘCIAMI',
        headline: 'Oczekiwanie na pierwszą lekcję',
        subline: status?.currentPeriod.timeRange || '',
        icon: Clock,
        accent: tvCfg.accentColor,
        cardBg: hexToRgba(tvCfg.accentColor, 0.1),
        cardBorder: hexToRgba(tvCfg.accentColor, 0.45),
      };
    }
    return {
      badge: 'PO ZAJĘCIACH',
      headline: 'Zajęcia na dziś zostały zakończone',
      subline: status?.currentPeriod.timeRange || '',
      icon: Moon,
      accent: tvCfg.mutedTextColor,
      cardBg: hexToRgba(tvCfg.panelColor, 0.85),
      cardBorder: hexToRgba(tvCfg.textColor, 0.14),
    };
  };

  const stateInfo = getStatePresentation();
  const StateIcon = stateInfo.icon;
  const hasRightColumn = tvCfg.showNextBellBlock || tvCfg.showRadioBlock;
  const subtleBorder = hexToRgba(tvCfg.textColor, 0.12);

  const floatingControls = (
    <div
      className={`fixed ${
        activeTvAlarm ? 'bottom-3 right-3 sm:bottom-4 sm:right-4' : 'top-3 right-3 sm:top-4 sm:right-4'
      } max-w-[calc(100vw-1.5rem)] z-50 flex flex-wrap justify-end items-center gap-2 transition-opacity duration-300 ${
        controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
      }`}
    >
      {playlist.items.length > 0 && (
        <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-700 rounded-lg p-1 shadow-lg">
          <button
            type="button"
            onClick={() => handleStepSlide(-1)}
            title="Poprzedni slajd"
            className="p-1.5 rounded hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleTogglePause}
            title={isPaused ? 'Wznów pokaz' : 'Wstrzymaj pokaz'}
            className="p-1.5 rounded hover:bg-slate-800 text-amber-300 cursor-pointer"
          >
            {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => handleStepSlide(1)}
            title="Następny slajd"
            className="p-1.5 rounded hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={toggleFullscreen}
        className="px-3 py-2 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-slate-200 flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
      >
        {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
        <span>{isFullscreen ? 'Wyjdź z pełnego ekranu' : 'Pełny ekran'}</span>
      </button>

      <button
        type="button"
        onClick={handleExit}
        className="px-3 py-2 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs font-medium text-amber-300 flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        <span>Powrót do panelu</span>
      </button>
    </div>
  );

  const emergencyTvOverlay = activeTvAlarm ? (
    <div className="fixed inset-x-0 top-0 z-50 bg-rose-700 border-b-4 border-white shadow-2xl px-4 sm:px-8 py-4 sm:py-5 flex flex-wrap items-center justify-between gap-4 animate-pulse">
      <div className="flex items-center gap-4 min-w-0">
        <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-2xl bg-white/20 border-2 border-white/60 flex items-center justify-center text-white shrink-0">
          <Siren className="w-7 h-7 sm:w-10 sm:h-10" />
        </div>
        <div className="min-w-0 text-white">
          <div className="text-xs sm:text-sm font-extrabold uppercase tracking-widest text-rose-100">
            KOMUNIKAT ALARMOWY · {activeTvAlarm.shortLabel || 'ALARM'}
          </div>
          <div className="text-xl sm:text-3xl lg:text-4xl font-black tracking-tight leading-tight break-words">
            {activeTvAlarm.tvBannerText || activeTvAlarm.label}
          </div>
        </div>
      </div>
      <div className="font-mono text-2xl sm:text-4xl font-black tabular-nums text-white bg-black/30 px-4 py-2 rounded-xl border border-white/30">
        {displayTime}
      </div>
    </div>
  ) : null;

  // ==================== SLIDE STAGE RENDERER ====================
  if (isShowingSlide && currentVirtualItem?.slide) {
    const activeSlide: TvSlideItem = currentVirtualItem.slide;
    const showClockBar = playlist.isOffHours
      ? playlist.offHoursShowClockBar !== false
      : playlist.activeSpecialSchedule
      ? tvSlideshow.showClockBarOnSlides && playlist.activeSpecialSchedule.displayMode !== 'slides_only'
      : tvSlideshow.showClockBarOnSlides && tvSlideshow.displayMode !== 'slides_only';
    const showSlideTitleBadge =
      typeof tvSlideshow.showSlideTitle === 'boolean'
        ? tvSlideshow.showSlideTitle
        : tvSlideshow.showSlideProgress;
    const progressPct = Math.min(
      100,
      Math.max(0, (elapsedSec / Math.max(1, currentVirtualItem.durationSeconds)) * 100)
    );
    const totalSlidesOnly = playlist.items.filter((i) => i.kind === 'slide').length;
    const currentSlideOrdinal =
      playlist.items
        .slice(0, (activeIndex % playlist.items.length) + 1)
        .filter((i) => i.kind === 'slide').length || 1;
    const themeStyle = SLIDE_THEME_STYLES[activeSlide.textTheme || 'amber'];
    const barPos = tvCfg.slideBarPosition === 'top' ? 'top' : 'bottom';
    const barScale = tvCfg.slideBarScale || 'normal';
    const barShowClock = tvCfg.slideBarShowClock !== false;
    const barShowDate = tvCfg.slideBarShowDate !== false;
    const barShowSchool = tvCfg.slideBarShowSchoolName !== false;
    const barShowBells = tvCfg.slideBarShowBellStatus !== false;
    const barShowWeather = tvCfg.slideBarShowWeather !== false && Boolean(weather);
    const barCustomText = (tvCfg.slideBarCustomText || '').trim();
    const hasSlideBarContent =
      barShowClock || barShowDate || barShowSchool || barShowBells || barShowWeather || Boolean(barCustomText);

    const barPaddingClass =
      barScale === 'compact'
        ? 'px-3 sm:px-5 py-1.5 sm:py-2'
        : barScale === 'large'
        ? 'px-4 sm:px-7 py-3 sm:py-4'
        : 'px-4 sm:px-6 py-2.5 sm:py-3';
    const barClockClass =
      barScale === 'compact'
        ? 'text-lg sm:text-2xl'
        : barScale === 'large'
        ? 'text-2xl sm:text-4xl'
        : 'text-xl sm:text-3xl';
    const barTextClass =
      barScale === 'compact'
        ? 'text-[11px] sm:text-xs'
        : barScale === 'large'
        ? 'text-sm sm:text-base'
        : 'text-xs sm:text-sm';

    const compactSlideBarElement =
      showClockBar && hasSlideBarContent ? (
        <div
          className={`shrink-0 ${barPaddingClass} ${
            barPos === 'top' ? 'border-b' : 'border-t'
          } flex flex-wrap items-center justify-between gap-x-4 gap-y-2`}
          style={{
            backgroundColor: tvCfg.panelColor,
            borderColor: subtleBorder,
          }}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0">
            {barShowClock && (
              <div
                className={`${barClockClass} font-extrabold font-mono tabular-nums tracking-tight leading-none`}
                style={{ color: tvCfg.textColor }}
              >
                {displayTime}
              </div>
            )}

            {(barShowSchool || barShowDate) && (
              <div className={`${barTextClass} flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0`}>
                {barShowSchool && (
                  <span className="font-bold truncate max-w-[260px] sm:max-w-sm" style={{ color: tvCfg.accentColor }}>
                    {schoolTitle}
                  </span>
                )}
                {barShowSchool && barShowDate && (
                  <span aria-hidden="true" style={{ color: tvCfg.mutedTextColor }}>
                    ·
                  </span>
                )}
                {barShowDate && (
                  <span className="font-medium capitalize" style={{ color: tvCfg.mutedTextColor }}>
                    {todayFormatted}
                  </span>
                )}
              </div>
            )}

            {barShowBells && (
              <div className={`flex items-center gap-2 ${barTextClass} min-w-0`}>
                <StateIcon className="w-4 h-4 shrink-0" style={{ color: stateInfo.accent }} />
                <span className="font-bold uppercase tracking-wider" style={{ color: stateInfo.accent }}>
                  {stateInfo.badge}
                </span>
                <span aria-hidden="true" style={{ color: tvCfg.mutedTextColor }}>
                  ·
                </span>
                <span className="font-semibold truncate" style={{ color: tvCfg.textColor }}>
                  {stateInfo.headline}
                </span>
                {status &&
                  status.currentPeriod.remainingSeconds > 0 &&
                  !status.isHoliday &&
                  !status.isWeekend && (
                    <span className="font-mono tabular-nums hidden md:inline" style={{ color: tvCfg.mutedTextColor }}>
                      (pozostało {formatCountdownCompact(status.currentPeriod.remainingSeconds)})
                    </span>
                  )}
              </div>
            )}

            {barCustomText && (
              <div
                className={`${barTextClass} font-medium flex items-center gap-1.5 px-2.5 py-0.5 rounded border`}
                style={{
                  backgroundColor: hexToRgba(tvCfg.accentColor, 0.12),
                  borderColor: hexToRgba(tvCfg.accentColor, 0.35),
                  color: tvCfg.textColor,
                }}
              >
                <Megaphone className="w-3.5 h-3.5 shrink-0" style={{ color: tvCfg.accentColor }} />
                <span className="truncate max-w-md">{barCustomText}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 shrink-0">
            {barShowWeather && weather && (
              <div
                className={`flex items-center gap-2 ${barTextClass} font-mono tabular-nums`}
                style={{ color: tvCfg.textColor }}
              >
                <TvWeatherIcon type={weather.iconType} className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
                <span className="font-bold">{Math.round(weather.temperatureC)}°C</span>
                <span className="font-sans text-xs hidden sm:inline" style={{ color: tvCfg.mutedTextColor }}>
                  {weather.city} · {weather.conditionLabel}
                </span>
              </div>
            )}

            {barShowBells && status?.nextBell && !status.isHoliday && !status.isWeekend && (
              <div className={`flex items-center gap-2 ${barTextClass} font-mono tabular-nums shrink-0`}>
                <Bell className="w-4 h-4 shrink-0" style={{ color: tvCfg.accentColor }} />
                <span style={{ color: tvCfg.mutedTextColor }}>
                  Następny dzwonek <strong style={{ color: tvCfg.textColor }}>{status.nextBell.timeStr}</strong>
                </span>
                <span
                  className="font-bold"
                  style={{ color: tvCfg.breakColor }}
                >
                  za {formatCountdownCompact(status.nextBell.secondsRemaining)}
                </span>
              </div>
            )}
          </div>
        </div>
      ) : null;

    return (
      <div
        className="h-dvh w-full flex flex-col justify-between select-none relative overflow-hidden"
        style={{
          backgroundColor: tvCfg.backgroundColor,
          color: tvCfg.textColor,
        }}
      >
        {emergencyTvOverlay}
        {floatingControls}

        {barPos === 'top' && compactSlideBarElement}

        {/* Main Slide Viewport */}
        <div
          key={currentVirtualItem.key}
          className={`flex-1 min-h-0 w-full relative flex items-center justify-center overflow-hidden ${
            tvSlideshow.transition === 'fade' ? 'animate-tv-fade' : ''
          }`}
        >
          {activeSlide.type === 'image' && activeSlide.mediaUrl && (
            <div className="absolute inset-0 w-full h-full flex items-center justify-center">
              <img
                src={activeSlide.mediaUrl}
                alt={activeSlide.title}
                referrerPolicy="no-referrer"
                className={`w-full h-full block ${
                  activeSlide.fitMode === 'cover' ? 'object-cover' : 'object-contain'
                }`}
              />
            </div>
          )}

          {activeSlide.type === 'pdf' && activeSlide.mediaUrl && (
            <div className="absolute inset-0 w-full h-full">
              <PdfSlideCanvas
                url={activeSlide.mediaUrl}
                pageNumber={currentVirtualItem.pageNumber || 1}
                fitMode={activeSlide.fitMode || 'contain'}
              />
            </div>
          )}

          {activeSlide.type === 'url' && activeSlide.url && isSafeHttpUrl(activeSlide.url) && (
            <iframe
              src={activeSlide.url}
              title={activeSlide.title}
              sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full border-0 bg-white"
            />
          )}

          {activeSlide.type === 'announcement' && (
            <div className="w-full h-full p-4 sm:p-8 lg:p-[clamp(1.25rem,3.5vh,3rem)] flex items-center justify-center overflow-hidden">
              <div
                className="w-full max-w-5xl max-h-full overflow-y-auto rounded-3xl border p-5 sm:p-10 lg:p-[clamp(1.5rem,4vh,3.5rem)] flex flex-col items-center justify-center text-center space-y-4 sm:space-y-6 shadow-2xl"
                style={{
                  backgroundColor: themeStyle.bg,
                  borderColor: themeStyle.border,
                }}
              >
                <div
                  className="w-12 h-12 sm:w-16 sm:h-16 lg:w-20 lg:h-20 shrink-0 rounded-2xl border flex items-center justify-center"
                  style={{
                    backgroundColor: hexToRgba(themeStyle.accent, 0.14),
                    borderColor: hexToRgba(themeStyle.accent, 0.4),
                    color: themeStyle.accent,
                  }}
                >
                  <Megaphone className="w-6 h-6 sm:w-8 sm:h-8 lg:w-10 lg:h-10" />
                </div>

                <h2
                  className="text-[clamp(1.35rem,min(4vw,5.5vh),3.5rem)] font-extrabold tracking-tight leading-tight text-balance max-w-4xl"
                  style={{ color: tvCfg.textColor }}
                >
                  {activeSlide.textTitle || activeSlide.title}
                </h2>

                {activeSlide.textBody && (
                  <p
                    className="text-[clamp(0.95rem,min(2vw,3vh),1.75rem)] leading-relaxed whitespace-pre-wrap max-w-3xl"
                    style={{ color: hexToRgba(tvCfg.textColor, 0.9) }}
                  >
                    {activeSlide.textBody}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Subtle Top-Left Slide / PDF Page Indicator */}
          {showSlideTitleBadge && (
            <div
              className="absolute top-3 left-3 sm:top-4 sm:left-4 z-20 px-3 py-1.5 rounded-lg border backdrop-blur-md text-xs font-mono tabular-nums flex items-center gap-2 pointer-events-none"
              style={{
                backgroundColor: hexToRgba(tvCfg.panelColor, 0.82),
                borderColor: subtleBorder,
                color: tvCfg.textColor,
              }}
            >
              {playlist.pinnedActive && (
                <Pin className="w-3.5 h-3.5 shrink-0" style={{ color: tvCfg.accentColor }} />
              )}
              {playlist.activeSpecialSchedule && !playlist.pinnedActive && (
                <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: tvCfg.accentColor }} />
              )}
              {playlist.isOffHours && (
                <Moon className="w-3.5 h-3.5 shrink-0" style={{ color: tvCfg.accentColor }} />
              )}
              <span className="font-sans font-semibold max-w-[240px] sm:max-w-sm truncate">
                {playlist.isOffHours
                  ? `Poza harmonogramem · ${activeSlide.title}`
                  : playlist.activeSpecialSchedule
                  ? `${playlist.activeSpecialSchedule.name} · ${activeSlide.title}`
                  : activeSlide.title}
              </span>
              {activeSlide.type === 'pdf' && (currentVirtualItem.totalPages || 1) > 1 && (
                <span style={{ color: tvCfg.accentColor }}>
                  str. {currentVirtualItem.pageNumber}/{currentVirtualItem.totalPages}
                </span>
              )}
              {totalSlidesOnly > 1 && (
                <span style={{ color: tvCfg.mutedTextColor }}>
                  · {currentSlideOrdinal}/{totalSlidesOnly}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Optional Compact Bell & Clock Bar at Bottom of Slides */}
        {barPos === 'bottom' && compactSlideBarElement}

        {/* Thin Slide Progress Line */}
        {tvSlideshow.showSlideProgress && !(playlist.isOffHours && playlist.items.length <= 1) && (
          <div
            className="w-full h-1 shrink-0"
            style={{ backgroundColor: hexToRgba(tvCfg.textColor, 0.1) }}
          >
            <div
              className="h-full transition-all duration-200 ease-linear"
              style={{
                width: `${progressPct}%`,
                backgroundColor: tvCfg.accentColor,
              }}
            />
          </div>
        )}
      </div>
    );
  }

  // ==================== CLASSIC BELL & SCHEDULE TV SCREEN ====================
  const bellProgressPct =
    currentVirtualItem?.kind === 'bells'
      ? Math.min(100, Math.max(0, (elapsedSec / Math.max(1, currentVirtualItem.durationSeconds)) * 100))
      : 0;

  return (
    <div
      className="min-h-dvh w-full flex flex-col justify-between p-3 sm:p-5 lg:p-[clamp(1rem,2.4vh,2.5rem)] gap-3 lg:gap-[clamp(0.75rem,1.6vh,1.5rem)] select-none relative overflow-x-clip transition-colors duration-300"
      style={{
        backgroundColor: tvCfg.backgroundColor,
        color: tvCfg.textColor,
      }}
    >
      {emergencyTvOverlay}
      {floatingControls}

      {/* 1. TV Header Bar */}
      {tvCfg.showHeader && (
        <header
          className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 pb-3 sm:pb-4 border-b min-w-0"
          style={{ borderColor: subtleBorder }}
        >
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <div
              className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: hexToRgba(tvCfg.accentColor, 0.14),
                borderColor: hexToRgba(tvCfg.accentColor, 0.35),
                color: tvCfg.accentColor,
              }}
            >
              <Radio className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div className="min-w-0">
              <h1
                className="text-[clamp(1.1rem,2.2vw,1.65rem)] font-bold tracking-tight truncate"
                style={{ color: tvCfg.textColor }}
              >
                {schoolTitle}
              </h1>
              <div className="text-xs sm:text-sm flex flex-wrap items-center gap-x-2 gap-y-0.5" style={{ color: tvCfg.mutedTextColor }}>
                {tvCfg.headerSubtitlePrefix && <span>{tvCfg.headerSubtitlePrefix}</span>}
                <span className="font-semibold" style={{ color: tvCfg.accentColor }}>
                  {activeProfile.name}
                </span>
              </div>
            </div>
          </div>

          {(tvCfg.showDate || weather) && (
            <div className="flex flex-wrap items-center gap-4 sm:gap-5 text-left sm:text-right">
              {weather && (
                <div
                  className="px-3.5 py-2 rounded-xl border flex items-center gap-3"
                  style={{
                    backgroundColor: tvCfg.panelColor,
                    borderColor: subtleBorder,
                  }}
                >
                  <TvWeatherIcon type={weather.iconType} className="w-6 h-6 sm:w-7 sm:h-7 shrink-0" />
                  <div className="text-left leading-tight">
                    <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
                      <span className="text-lg sm:text-xl font-extrabold" style={{ color: tvCfg.textColor }}>
                        {Math.round(weather.temperatureC)}°C
                      </span>
                      <span className="text-xs font-sans font-semibold" style={{ color: tvCfg.accentColor }}>
                        {weather.city}
                      </span>
                    </div>
                    <div className="text-[11px] flex items-center gap-2" style={{ color: tvCfg.mutedTextColor }}>
                      <span>{weather.conditionLabel}</span>
                      {tvCfg.weatherShowWind !== false && typeof weather.windSpeedKmh === 'number' && (
                        <span className="flex items-center gap-0.5 font-mono">
                          · <Wind className="w-3 h-3 inline" /> {weather.windSpeedKmh} km/h
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {tvCfg.showDate && (
                <div>
                  <div
                    className="text-[clamp(0.95rem,1.6vw,1.35rem)] font-semibold capitalize flex items-center gap-2 sm:justify-end"
                    style={{ color: tvCfg.textColor }}
                  >
                    <Calendar className="w-4 h-4 sm:w-5 sm:h-5 hidden sm:inline shrink-0" style={{ color: tvCfg.accentColor }} />
                    <span>{todayFormatted}</span>
                  </div>
                  <div className="text-xs sm:text-sm font-mono" style={{ color: tvCfg.mutedTextColor }}>
                    {status?.isHoliday
                      ? `Dzień wolny: ${status.holidayName}`
                      : status?.isWeekend
                      ? 'Dzień bez zajęć'
                      : status?.isMuted
                      ? 'System wyciszony'
                      : 'System dzwonków aktywny'}
                  </div>
                </div>
              )}
            </div>
          )}
        </header>
      )}

      {/* Optional Announcement Banner */}
      {tvCfg.announcementText && (
        <div
          className="rounded-xl border px-4 py-2.5 sm:px-5 sm:py-3 flex items-center gap-3 min-w-0"
          style={{
            backgroundColor: hexToRgba(tvCfg.accentColor, 0.12),
            borderColor: hexToRgba(tvCfg.accentColor, 0.45),
          }}
        >
          <Megaphone className="w-5 h-5 shrink-0" style={{ color: tvCfg.accentColor }} />
          <span className="text-sm sm:text-lg font-semibold tracking-tight break-words" style={{ color: tvCfg.textColor }}>
            {tvCfg.announcementText}
          </span>
        </div>
      )}

      {/* 2. Center Main Grid: Massive Clock + State + Next Bell + Radio */}
      <main className="my-auto py-2 sm:py-3 lg:py-[clamp(0.5rem,1.5vh,1.5rem)] grid grid-cols-1 xl:grid-cols-12 gap-4 lg:gap-[clamp(1rem,2vw,1.75rem)] items-stretch min-w-0">
        {/* Left Focal Card: Digital Clock & Current Lesson / Break State */}
        <section
          className={`${
            hasRightColumn ? 'xl:col-span-7' : 'xl:col-span-12'
          } min-w-0 rounded-2xl border p-4 sm:p-6 lg:p-[clamp(1.25rem,2.5vh,2.5rem)] flex flex-col justify-between gap-4 lg:gap-[clamp(0.75rem,2vh,1.5rem)]`}
          style={{
            backgroundColor: stateInfo.cardBg,
            borderColor: stateInfo.cardBorder,
          }}
        >
          {/* Clock Row */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-sm sm:text-base font-bold tracking-wider uppercase">
              <StateIcon className="w-6 h-6" style={{ color: stateInfo.accent }} />
              <span style={{ color: stateInfo.accent }}>{stateInfo.badge}</span>
            </div>

            {tvCfg.showProgressBar &&
              status &&
              status.currentPeriod.totalSeconds > 0 &&
              !status.isHoliday &&
              !status.isWeekend && (
                <div className="text-sm sm:text-base font-mono tabular-nums" style={{ color: tvCfg.mutedTextColor }}>
                  Postęp:{' '}
                  <span className="font-bold" style={{ color: tvCfg.textColor }}>
                    {status.currentPeriod.progressPercent}%
                  </span>
                </div>
              )}
          </div>

          {/* Giant Clock */}
          <div>
            <div
              className="text-[clamp(2.75rem,min(11vw,14vh),7.75rem)] leading-none font-extrabold font-mono tabular-nums tracking-tight"
              style={{ color: tvCfg.textColor }}
            >
              {displayTime}
            </div>
          </div>

          {/* Current Lesson / Break Headline + Progress Bar */}
          <div className="space-y-3 sm:space-y-4 pt-3 sm:pt-4 border-t" style={{ borderColor: subtleBorder }}>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div className="min-w-0">
                <div
                  className="text-[clamp(1.35rem,min(3.5vw,4.5vh),2.5rem)] font-bold tracking-tight break-words"
                  style={{ color: tvCfg.textColor }}
                >
                  {stateInfo.headline}
                </div>
                {stateInfo.subline && (
                  <div
                    className="text-[clamp(0.95rem,2vw,1.35rem)] font-mono tabular-nums mt-1"
                    style={{ color: tvCfg.mutedTextColor }}
                  >
                    Godziny: {stateInfo.subline}
                  </div>
                )}
              </div>

              {tvCfg.showProgressBar &&
                status &&
                status.currentPeriod.remainingSeconds > 0 &&
                !status.isHoliday &&
                !status.isWeekend && (
                  <div className="text-left sm:text-right">
                    <span className="text-xs uppercase tracking-wider block" style={{ color: tvCfg.mutedTextColor }}>
                      Do końca pozostało
                    </span>
                    <span
                      className="text-[clamp(1.25rem,min(3vw,4vh),2.25rem)] font-extrabold font-mono tabular-nums"
                      style={{ color: tvCfg.textColor }}
                    >
                      {formatCountdown(status.currentPeriod.remainingSeconds)}
                    </span>
                  </div>
                )}
            </div>

            {tvCfg.showProgressBar &&
              status &&
              status.currentPeriod.totalSeconds > 0 &&
              !status.isHoliday &&
              !status.isWeekend && (
                <div
                  className="w-full h-3 sm:h-4 rounded-full overflow-hidden border"
                  style={{
                    backgroundColor: hexToRgba(tvCfg.backgroundColor, 0.75),
                    borderColor: subtleBorder,
                  }}
                >
                  <div
                    className="h-full transition-all duration-1000 ease-linear rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(0, status.currentPeriod.progressPercent))}%`,
                      backgroundColor: stateInfo.accent,
                    }}
                  />
                </div>
              )}
          </div>
        </section>

        {/* Right Info Stack: Next Bell + Radio Status (5 cols) */}
        {hasRightColumn && (
          <section className="xl:col-span-5 min-w-0 flex flex-col gap-4 lg:gap-[clamp(0.75rem,1.8vh,1.5rem)] justify-between">
            {/* Next Bell Panel */}
            {tvCfg.showNextBellBlock && (
              <div
                className="flex-1 rounded-2xl border p-4 sm:p-6 lg:p-[clamp(1rem,2.2vh,2rem)] flex flex-col justify-between"
                style={{
                  backgroundColor: tvCfg.panelColor,
                  borderColor: subtleBorder,
                }}
              >
                <div
                  className="flex items-center justify-between pb-3 border-b"
                  style={{ borderColor: subtleBorder }}
                >
                  <div
                    className="flex items-center gap-2.5 text-sm font-bold uppercase tracking-wider"
                    style={{ color: tvCfg.textColor }}
                  >
                    <Bell className="w-5 h-5" style={{ color: tvCfg.accentColor }} />
                    <span>{tvCfg.nextBellTitle}</span>
                  </div>
                  {status?.nextBell && (
                    <span
                      className="text-xl sm:text-2xl font-extrabold font-mono tabular-nums"
                      style={{ color: tvCfg.accentColor }}
                    >
                      {status.nextBell.timeStr}
                    </span>
                  )}
                </div>

                {status?.nextBell && !status.isHoliday && !status.isWeekend ? (
                  <div className="py-4 space-y-4">
                    <div>
                      <div className="text-xl sm:text-2xl font-bold" style={{ color: tvCfg.textColor }}>
                        {status.nextBell.label}
                      </div>
                      <div className="text-sm sm:text-base mt-1" style={{ color: tvCfg.mutedTextColor }}>
                        Melodia:{' '}
                        <span className="font-medium" style={{ color: tvCfg.accentColor }}>
                          {status.nextBell.soundName}
                        </span>
                      </div>
                    </div>

                    <div
                      className="pt-4 border-t flex items-baseline justify-between"
                      style={{ borderColor: subtleBorder }}
                    >
                      <span
                        className="text-sm uppercase tracking-wider font-medium"
                        style={{ color: tvCfg.mutedTextColor }}
                      >
                        Odliczanie
                      </span>
                      <span
                        className="text-3xl sm:text-4xl font-extrabold font-mono tabular-nums"
                        style={{ color: tvCfg.breakColor }}
                      >
                        {formatCountdownCompact(status.nextBell.secondsRemaining)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="py-8 text-center text-base" style={{ color: tvCfg.mutedTextColor }}>
                    Brak zaplanowanych dzwonków na pozostałą część dnia.
                  </div>
                )}
              </div>
            )}

            {/* Radio On-Air Panel */}
            {tvCfg.showRadioBlock && (
              <div
                className="rounded-2xl border p-4 sm:p-6 lg:p-[clamp(1rem,2vh,1.75rem)] flex flex-col justify-between"
                style={{
                  backgroundColor: status?.radioStatus?.isPlaying
                    ? hexToRgba(tvCfg.breakColor, 0.14)
                    : tvCfg.panelColor,
                  borderColor: status?.radioStatus?.isPlaying
                    ? hexToRgba(tvCfg.breakColor, 0.55)
                    : subtleBorder,
                }}
              >
                <div
                  className="flex items-center justify-between pb-3 border-b"
                  style={{ borderColor: subtleBorder }}
                >
                  <div
                    className="flex items-center gap-2.5 text-sm font-bold uppercase tracking-wider"
                    style={{ color: tvCfg.textColor }}
                  >
                    <Radio
                      className="w-5 h-5"
                      style={{
                        color: status?.radioStatus?.isPlaying ? tvCfg.breakColor : tvCfg.mutedTextColor,
                      }}
                    />
                    <span>{tvCfg.radioBlockTitle}</span>
                  </div>
                  <span
                    className="text-xs font-bold uppercase tracking-wider"
                    style={{
                      color: status?.radioStatus?.isPlaying ? tvCfg.breakColor : tvCfg.mutedTextColor,
                    }}
                  >
                    {status?.radioStatus?.isPlaying ? 'Na antenie' : 'Cisza'}
                  </span>
                </div>

                <div className="pt-4">
                  {status?.radioStatus?.isPlaying ? (
                    <div>
                      <div className="text-xl sm:text-2xl font-bold" style={{ color: tvCfg.textColor }}>
                        {status.radioStatus.stationName}
                      </div>
                      <div className="text-sm mt-1" style={{ color: tvCfg.breakColor }}>
                        {status.radioStatus.mode === 'auto_break'
                          ? 'Automatyczna muzyka podczas przerwy'
                          : 'Audycja uruchomiona ręcznie'}
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm sm:text-base" style={{ color: tvCfg.mutedTextColor }}>
                      {radioEnabled
                        ? `Radio włączy się automatycznie na wybranych przerwach (${
                            radioStations.find((s) => s.id === defaultRadioStationId)?.name ||
                            'Stacja domyślna'
                          }).`
                        : 'Automatyczna emisja radia na przerwach jest obecnie wyłączona.'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      {/* 3. Bottom Strip: Today's Lesson & Break Timeline */}
      {tvCfg.showScheduleStrip && (
        <footer className="pt-3 sm:pt-4 border-t space-y-2.5" style={{ borderColor: subtleBorder }}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
            <span className="font-semibold uppercase tracking-wider" style={{ color: tvCfg.textColor }}>
              {tvCfg.scheduleStripTitle} ({activeProfile.items.length} lekcji)
            </span>
            {tvCfg.footerModeText && (
              <span className="font-mono" style={{ color: tvCfg.mutedTextColor }}>
                {tvCfg.footerModeText}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-[repeat(auto-fit,minmax(135px,1fr))] gap-2 sm:gap-2.5">
            {activeProfile.items
              .filter((item) => item.enabled)
              .map((item, idx, arr) => {
                const isCurrentLesson =
                  periodType === 'lesson' && status?.currentPeriod.label === item.name;
                const isPast = !isCurrentLesson && nowHHMM >= item.endTime;
                const hasRadioBreak =
                  idx < arr.length - 1 && radioEnabled && item.playRadioOnBreak;

                return (
                  <div
                    key={item.id}
                    className="rounded-xl border p-3 transition-colors"
                    style={{
                      backgroundColor: isCurrentLesson
                        ? hexToRgba(tvCfg.lessonColor, 0.16)
                        : isPast
                        ? hexToRgba(tvCfg.panelColor, 0.45)
                        : tvCfg.panelColor,
                      borderColor: isCurrentLesson ? tvCfg.lessonColor : subtleBorder,
                      color: isPast ? tvCfg.mutedTextColor : tvCfg.textColor,
                      opacity: isPast ? 0.72 : 1,
                    }}
                  >
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span style={{ color: isCurrentLesson ? tvCfg.accentColor : undefined }}>
                        {item.name}
                      </span>
                      {isCurrentLesson && (
                        <span className="text-[10px] uppercase font-mono" style={{ color: tvCfg.accentColor }}>
                          Teraz
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-mono tabular-nums font-semibold mt-1">
                      {item.startTime}–{item.endTime}
                    </div>
                    {hasRadioBreak && (
                      <div
                        className="text-[11px] mt-1 flex items-center gap-1"
                        style={{ color: tvCfg.breakColor }}
                      >
                        <Radio className="w-3 h-3 shrink-0" />
                        <span className="truncate">Radio na przerwie</span>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </footer>
      )}

      {/* Subtle progress line & countdown at bottom when Bell Screen is interleaved with slides */}
      {currentVirtualItem?.kind === 'bells' && tvSlideshow.showSlideProgress && (
        <>
          {playlist.items.length > 1 && (
            <div
              className="fixed bottom-2.5 right-3 sm:right-4 z-30 px-2.5 py-1 rounded-md border backdrop-blur-md text-[11px] font-mono tabular-nums pointer-events-none"
              style={{
                backgroundColor: hexToRgba(tvCfg.panelColor, 0.85),
                borderColor: subtleBorder,
                color: tvCfg.mutedTextColor,
              }}
            >
              Ekran dzwonków · następny slajd za{' '}
              <strong style={{ color: tvCfg.accentColor }}>
                {Math.max(1, Math.ceil(currentVirtualItem.durationSeconds - elapsedSec))} s
              </strong>
            </div>
          )}
          <div
            className="fixed bottom-0 left-0 right-0 h-1 z-30"
            style={{ backgroundColor: hexToRgba(tvCfg.textColor, 0.1) }}
          >
            <div
              className="h-full transition-all duration-200 ease-linear"
              style={{
                width: `${bellProgressPct}%`,
                backgroundColor: tvCfg.accentColor,
              }}
            />
          </div>
        </>
      )}
    </div>
  );
};
