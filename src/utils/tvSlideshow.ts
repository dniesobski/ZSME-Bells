import { TvSlideItem, TvSlideshowConfig } from '../types/bell';

export type SlideScheduleStatus = 'active' | 'scheduled' | 'expired' | 'disabled';

export interface VirtualTvItem {
  kind: 'bells' | 'slide';
  key: string;
  durationSeconds: number;
  slide?: TvSlideItem;
  pageNumber?: number;
  totalPages?: number;
}

export function formatLocalDateTimeInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day}T${hh}:${mm}`;
}

export function getSlideScheduleStatus(slide: TvSlideItem, now: Date = new Date()): SlideScheduleStatus {
  if (!slide.enabled) return 'disabled';
  const nowStr = formatLocalDateTimeInput(now);
  if (slide.publishStart && nowStr < slide.publishStart.slice(0, 16)) {
    return 'scheduled';
  }
  if (slide.publishEnd && nowStr > slide.publishEnd.slice(0, 16)) {
    return 'expired';
  }
  return 'active';
}

export function getSlideTotalDuration(slide: TvSlideItem): number {
  const base = Math.max(2, Math.round(slide.durationSeconds || 10));
  if (slide.type === 'pdf') {
    const pages = Math.max(1, Math.round(slide.pageCount || 1));
    return base * pages;
  }
  return base;
}

export function expandSlideToVirtualItems(slide: TvSlideItem): VirtualTvItem[] {
  const duration = Math.max(2, Math.round(slide.durationSeconds || 10));
  if (slide.type === 'pdf') {
    const pages = Math.max(1, Math.round(slide.pageCount || 1));
    const out: VirtualTvItem[] = [];
    for (let p = 1; p <= pages; p++) {
      out.push({
        kind: 'slide',
        key: `${slide.id}_p${p}`,
        slide,
        pageNumber: p,
        totalPages: pages,
        durationSeconds: duration,
      });
    }
    return out;
  }
  return [
    {
      kind: 'slide',
      key: slide.id,
      slide,
      durationSeconds: duration,
    },
  ];
}

export function parseTimeToMinutes(hhmm: string | undefined | null, fallbackMinutes: number): number {
  if (!hhmm || typeof hhmm !== 'string') return fallbackMinutes;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return fallbackMinutes;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isWithinTvActiveHours(
  slideshow: TvSlideshowConfig | undefined | null,
  now: Date = new Date()
): boolean {
  if (!slideshow || !slideshow.activeHoursEnabled) return true;
  const activeDays = Array.isArray(slideshow.activeDays)
    ? slideshow.activeDays
    : [1, 2, 3, 4, 5, 6, 0];
  const fromMin = parseTimeToMinutes(slideshow.activeFromTime, 7 * 60);
  const toMin = parseTimeToMinutes(slideshow.activeToTime, 18 * 60);
  const today = now.getDay();

  // Cała doba dla wybranych dni tygodnia
  if (fromMin === toMin) {
    return activeDays.includes(today);
  }

  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (fromMin < toMin) {
    return activeDays.includes(today) && nowMin >= fromMin && nowMin < toMin;
  }

  // Okno nocne przechodzące przez północ (np. 20:00 - 06:00):
  // od fromMin do 23:59 dotyczy dnia dzisiejszego, a od 00:00 do toMin jest kontynuacją wczorajszej zmiany
  if (nowMin >= fromMin) {
    return activeDays.includes(today);
  }
  if (nowMin < toMin) {
    const yesterday = (today + 6) % 7;
    return activeDays.includes(yesterday);
  }
  return false;
}

export function buildTvPlaylist(
  slideshow: TvSlideshowConfig | undefined | null,
  periodType: 'lesson' | 'break' | 'before_school' | 'after_school' | undefined,
  now: Date = new Date()
): {
  items: VirtualTvItem[];
  activeSlides: TvSlideItem[];
  totalLoopSeconds: number;
  pinnedActive: boolean;
  isOffHours: boolean;
  offHoursShowClockBar?: boolean;
} {
  if (!slideshow || !slideshow.enabled || slideshow.displayMode === 'bells_only') {
    return {
      items: [],
      activeSlides: [],
      totalLoopSeconds: 0,
      pinnedActive: false,
      isOffHours: false,
    };
  }

  // Pinned slide ("Pokaż teraz na TV") takes priority immediately
  if (slideshow.pinnedSlideId) {
    const pinned = slideshow.slides.find((s) => s.id === slideshow.pinnedSlideId);
    if (pinned) {
      const items = expandSlideToVirtualItems(pinned);
      const totalLoopSeconds = items.reduce((acc, i) => acc + i.durationSeconds, 0);
      return {
        items,
        activeSlides: [pinned],
        totalLoopSeconds,
        pinnedActive: true,
        isOffHours: false,
      };
    }
  }

  // Check active daily hours window (e.g. 07:00 - 18:00) -> otherwise display off-hours screen
  if (!isWithinTvActiveHours(slideshow, now)) {
    const fb = slideshow.offHoursFallback;
    if (fb?.mode === 'file' && fb.mediaUrl && (fb.mediaType === 'image' || fb.mediaType === 'pdf')) {
      const fallbackSlide: TvSlideItem = {
        id: '__off_hours_file__',
        title: fb.title?.trim() || 'Ekran po godzinach',
        type: fb.mediaType,
        enabled: true,
        durationSeconds: Math.max(2, Math.round(fb.pageDurationSeconds || 15)),
        mediaFilename: fb.mediaFilename,
        mediaUrl: fb.mediaUrl,
        pageCount: fb.mediaType === 'pdf' ? Math.max(1, Math.round(fb.pageCount || 1)) : undefined,
        fitMode: fb.fitMode || 'contain',
      };
      const items = expandSlideToVirtualItems(fallbackSlide);
      const totalLoopSeconds = items.reduce((acc, i) => acc + i.durationSeconds, 0);
      return {
        items,
        activeSlides: [fallbackSlide],
        totalLoopSeconds,
        pinnedActive: false,
        isOffHours: true,
        offHoursShowClockBar: fb.showClockBar !== false,
      };
    }

    if (fb?.mode === 'url' && isSafeHttpUrl(fb.url)) {
      const fallbackSlide: TvSlideItem = {
        id: '__off_hours_url__',
        title: fb.title?.trim() || 'Ekran po godzinach',
        type: 'url',
        enabled: true,
        durationSeconds: 60,
        url: fb.url,
      };
      const items = expandSlideToVirtualItems(fallbackSlide);
      return {
        items,
        activeSlides: [fallbackSlide],
        totalLoopSeconds: 60,
        pinnedActive: false,
        isOffHours: true,
        offHoursShowClockBar: fb.showClockBar !== false,
      };
    }

    return {
      items: [],
      activeSlides: [],
      totalLoopSeconds: 0,
      pinnedActive: false,
      isOffHours: true,
      offHoursShowClockBar: false,
    };
  }

  // Respect "showDuring" setting relative to school bell schedule
  if (slideshow.showDuring === 'breaks_only' && periodType !== 'break') {
    return {
      items: [],
      activeSlides: [],
      totalLoopSeconds: 0,
      pinnedActive: false,
      isOffHours: false,
    };
  }
  if (slideshow.showDuring === 'outside_lessons' && periodType === 'lesson') {
    return {
      items: [],
      activeSlides: [],
      totalLoopSeconds: 0,
      pinnedActive: false,
      isOffHours: false,
    };
  }

  const activeSlides = slideshow.slides.filter(
    (s) => getSlideScheduleStatus(s, now) === 'active'
  );
  if (activeSlides.length === 0) {
    return {
      items: [],
      activeSlides: [],
      totalLoopSeconds: 0,
      pinnedActive: false,
      isOffHours: false,
    };
  }

  const expandedSlides: VirtualTvItem[] = [];
  for (const slide of activeSlides) {
    expandedSlides.push(...expandSlideToVirtualItems(slide));
  }

  const items: VirtualTvItem[] = [];
  if (slideshow.displayMode === 'interleaved') {
    items.push({
      kind: 'bells',
      key: 'bells_screen',
      durationSeconds: Math.max(3, Math.round(slideshow.bellsDurationSeconds || 15)),
    });
  }
  items.push(...expandedSlides);

  const totalLoopSeconds = items.reduce((acc, item) => acc + item.durationSeconds, 0);
  return { items, activeSlides, totalLoopSeconds, pinnedActive: false, isOffHours: false };
}

export function isSafeHttpUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function detectEmbeddableUrlSuggestion(
  rawUrl: string,
  slideDurationSeconds: number = 10
): { embedUrl: string; label: string } | null {
  if (!isSafeHttpUrl(rawUrl)) return null;
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();

    // YouTube watch / short links
    if ((host.includes('youtube.com') && u.pathname === '/watch') || host === 'youtu.be') {
      const videoId =
        host === 'youtu.be' ? u.pathname.replace(/^\//, '').split('/')[0] : u.searchParams.get('v');
      if (videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
        return {
          embedUrl: `https://www.youtube.com/embed/${videoId}?autoplay=1&mute=1&rel=0&loop=1&playlist=${videoId}`,
          label: 'Wykryto link YouTube — zamień na tryb osadzania (autoplay bez dźwięku)',
        };
      }
    }

    // Google Slides edit / pub links
    if (host === 'docs.google.com' && u.pathname.includes('/presentation/d/')) {
      const match = /\/presentation\/d\/([a-zA-Z0-9_-]+)/.exec(u.pathname);
      if (match && !u.pathname.endsWith('/embed')) {
        const delayMs = Math.max(2000, slideDurationSeconds * 1000);
        return {
          embedUrl: `https://docs.google.com/presentation/d/${match[1]}/embed?start=true&loop=true&delayms=${delayMs}`,
          label: 'Wykryto Google Prezentacje — zamień na tryb pełnoekranowego osadzania',
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function formatDurationSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  const rem = s % 60;
  if (rem === 0) return `${min} min`;
  return `${min} min ${rem} s`;
}
