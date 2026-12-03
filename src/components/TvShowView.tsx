import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Tv,
  Image as ImageIcon,
  FileText,
  Globe,
  Megaphone,
  Upload,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Pin,
  PinOff,
  Eye,
  Edit3,
  Check,
  X,
  Save,
  ExternalLink,
  Copy,
  Clock,
  Calendar,
  Sparkles,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  MonitorPlay,
  Loader2,
  Bell,
  ListOrdered,
  Moon,
  Sun,
} from 'lucide-react';
import {
  AppConfig,
  SystemStatus,
  TvAnnouncementTheme,
  TvDisplayMode,
  TvOffHoursFallback,
  TvOffHoursMode,
  TvShowDuring,
  TvSlideFitMode,
  TvSlideItem,
  TvSlideshowConfig,
  TvSpecialSchedule,
} from '../types/bell';
import { DEFAULT_TV_SLIDESHOW_CONFIG } from '../data/defaultConfig';
import { apiFetch } from '../utils/apiClient';
import { getPdfPageCountFromBuffer } from '../utils/pdfTools';
import {
  buildTvPlaylist,
  detectEmbeddableUrlSuggestion,
  findActiveSpecialSchedule,
  formatDurationSeconds,
  formatLocalDateTimeInput,
  getSlideScheduleStatus,
  getSlideTotalDuration,
  getSpecialScheduleStatus,
  isSafeHttpUrl,
  isWithinTvActiveHours,
  SlideScheduleStatus,
  SpecialScheduleStatus,
} from '../utils/tvSlideshow';
import { PdfSlideCanvas } from './PdfSlideCanvas';

interface TvShowViewProps {
  config: AppConfig;
  status: SystemStatus | null;
  onSaveConfig: (updatedConfig: AppConfig) => Promise<void>;
  onOpenTvMode: () => void;
}

type CreatorKind = 'file' | 'url' | 'announcement';
type FilterMode = 'all' | SlideScheduleStatus;

const ANNOUNCEMENT_THEMES: { id: TvAnnouncementTheme; label: string; bg: string; border: string; accent: string }[] = [
  { id: 'amber', label: 'Bursztynowy (Szkolny)', bg: 'bg-amber-950/80', border: 'border-amber-500/60', accent: 'text-amber-300' },
  { id: 'emerald', label: 'Szmaragdowy (Sukces)', bg: 'bg-emerald-950/80', border: 'border-emerald-500/60', accent: 'text-emerald-300' },
  { id: 'sky', label: 'Błękitny (Informacyjny)', bg: 'bg-sky-950/80', border: 'border-sky-500/60', accent: 'text-sky-300' },
  { id: 'rose', label: 'Karmazynowy (Pilne)', bg: 'bg-rose-950/80', border: 'border-rose-500/60', accent: 'text-rose-300' },
  { id: 'slate', label: 'Grafitowy (Neutralny)', bg: 'bg-slate-900', border: 'border-slate-600', accent: 'text-slate-200' },
];

interface NumericDurationInputProps {
  value: number;
  min: number;
  max: number;
  fallback: number;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  onChangeValue: (val: number) => void;
}

const NumericDurationInput: React.FC<NumericDurationInputProps> = ({
  value,
  min,
  max,
  fallback,
  disabled,
  required,
  className,
  onChangeValue,
}) => {
  const [rawText, setRawText] = useState<string>(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setRawText(String(value));
    }
  }, [value, focused]);

  const commitValue = (text: string) => {
    const trimmed = text.trim();
    const parsed = Number(trimmed);
    const clamped =
      trimmed === '' || !Number.isFinite(parsed)
        ? Math.min(max, Math.max(min, fallback))
        : Math.min(max, Math.max(min, Math.round(parsed)));
    setRawText(String(clamped));
    if (clamped !== value) {
      onChangeValue(clamped);
    }
  };

  return (
    <input
      type="number"
      min={min}
      max={max}
      required={required}
      disabled={disabled}
      value={rawText}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const nextText = e.target.value;
        setRawText(nextText);
        if (nextText.trim() !== '') {
          const parsed = Number(nextText);
          if (Number.isFinite(parsed) && parsed >= min) {
            onChangeValue(Math.min(max, Math.round(parsed)));
          }
        }
      }}
      onBlur={(e) => {
        setFocused(false);
        commitValue(e.target.value);
      }}
      className={className}
    />
  );
};

const TV_WEEK_DAYS = [
  { key: 1, short: 'Pn', name: 'Poniedziałek' },
  { key: 2, short: 'Wt', name: 'Wtorek' },
  { key: 3, short: 'Śr', name: 'Środa' },
  { key: 4, short: 'Cz', name: 'Czwartek' },
  { key: 5, short: 'Pt', name: 'Piątek' },
  { key: 6, short: 'So', name: 'Sobota' },
  { key: 0, short: 'Nd', name: 'Niedziela' },
] as const;

const TV_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function sortTvDays(days: number[]): number[] {
  const uniq = new Set(days.filter((d) => TV_DAY_ORDER.includes(d)));
  return TV_DAY_ORDER.filter((d) => uniq.has(d));
}

function formatActiveDaysSummary(days: number[] | undefined): string {
  const sorted = sortTvDays(Array.isArray(days) ? days : TV_DAY_ORDER);
  if (sorted.length === 0) return 'Brak wybranych dni';
  if (sorted.length === 7) return 'Cały tydzień';
  const keyStr = sorted.join(',');
  if (keyStr === '1,2,3,4,5') return 'Pon–Pt';
  if (keyStr === '1,2,3,4,5,6') return 'Pon–Sob';
  if (keyStr === '6,0') return 'Weekend (So–Nd)';
  return sorted
    .map((d) => TV_WEEK_DAYS.find((w) => w.key === d)?.short || '')
    .filter(Boolean)
    .join(', ');
}

const normalizeSlideshowState = (raw?: Partial<TvSlideshowConfig>): TvSlideshowConfig => ({
  ...DEFAULT_TV_SLIDESHOW_CONFIG,
  ...(raw || {}),
  activeHoursEnabled: Boolean(raw?.activeHoursEnabled),
  activeDays: Array.isArray(raw?.activeDays)
    ? sortTvDays(raw.activeDays)
    : [...(DEFAULT_TV_SLIDESHOW_CONFIG.activeDays || TV_DAY_ORDER)],
  activeFromTime: raw?.activeFromTime || DEFAULT_TV_SLIDESHOW_CONFIG.activeFromTime || '07:00',
  activeToTime: raw?.activeToTime || DEFAULT_TV_SLIDESHOW_CONFIG.activeToTime || '18:00',
  showSlideTitle:
    typeof raw?.showSlideTitle === 'boolean'
      ? raw.showSlideTitle
      : typeof raw?.showSlideProgress === 'boolean'
      ? raw.showSlideProgress
      : DEFAULT_TV_SLIDESHOW_CONFIG.showSlideTitle ?? true,
  offHoursFallback: {
    ...DEFAULT_TV_SLIDESHOW_CONFIG.offHoursFallback,
    ...(raw?.offHoursFallback || {}),
    mode: raw?.offHoursFallback?.mode || 'bells',
  },
  slides: Array.isArray(raw?.slides) ? raw.slides : [],
  specialSchedules: Array.isArray(raw?.specialSchedules) ? raw.specialSchedules : [],
});

export const TvShowView: React.FC<TvShowViewProps> = ({
  config,
  status,
  onSaveConfig,
  onOpenTvMode,
}) => {
  const [slideshow, setSlideshow] = useState<TvSlideshowConfig>(() =>
    normalizeSlideshowState(config.tvSlideshow)
  );

  useEffect(() => {
    setSlideshow(normalizeSlideshowState(config.tvSlideshow));
  }, [config.tvSlideshow]);

  const [isSaving, setIsSaving] = useState(false);
  const [hasUnsavedSettings, setHasUnsavedSettings] = useState(false);
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [nowTick, setNowTick] = useState(() => new Date());

  // Off-hours fallback UI state
  const offHoursFileInputRef = useRef<HTMLInputElement | null>(null);
  const [isUploadingOffHours, setIsUploadingOffHours] = useState(false);
  const [offHoursShowUrlTest, setOffHoursShowUrlTest] = useState(false);
  const [offHoursError, setOffHoursError] = useState<string | null>(null);
  const [offHoursUrlCheck, setOffHoursUrlCheck] = useState<{
    loading: boolean;
    embeddable?: boolean;
    reason?: string;
    checkedUrl?: string;
  }>({ loading: false });

  // Creator Form State
  const [creatorKind, setCreatorKind] = useState<CreatorKind>('file');
  const [slideTitle, setSlideTitle] = useState('');
  const [slideDuration, setSlideDuration] = useState<number>(10);
  const [slideFitMode, setSlideFitMode] = useState<TvSlideFitMode>('contain');
  const [publishStart, setPublishStart] = useState('');
  const [publishEnd, setPublishEnd] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // File Upload State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [detectedPdfPages, setDetectedPdfPages] = useState<number>(1);
  const [isAnalyzingFile, setIsAnalyzingFile] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  // URL Slide State
  const [urlInput, setUrlInput] = useState('');
  const [showUrlTestFrame, setShowUrlTestFrame] = useState(false);
  const [creatorUrlCheck, setCreatorUrlCheck] = useState<{
    loading: boolean;
    embeddable?: boolean;
    reason?: string;
    checkedUrl?: string;
  }>({ loading: false });

  // Announcement Slide State
  const [textTitleInput, setTextTitleInput] = useState('');
  const [textBodyInput, setTextBodyInput] = useState('');
  const [textThemeInput, setTextThemeInput] = useState<TvAnnouncementTheme>('amber');

  // Inline Edit Modal State
  const [editingSlide, setEditingSlide] = useState<TvSlideItem | null>(null);

  // Live Preview Modal State
  const [previewSlide, setPreviewSlide] = useState<TvSlideItem | null>(null);
  const [previewPdfPage, setPreviewPdfPage] = useState<number>(1);

  // Inline Delete Confirmation State
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteSpecialId, setConfirmDeleteSpecialId] = useState<string | null>(null);

  // Special Priority Schedules Modal State
  const [editingSpecial, setEditingSpecial] = useState<TvSpecialSchedule | null>(null);
  const [specialModalError, setSpecialModalError] = useState<string | null>(null);
  const [specialAddTab, setSpecialAddTab] = useState<'file' | 'url' | 'announcement' | 'copy'>('file');
  const spFileInputRef = useRef<HTMLInputElement | null>(null);
  const [spSelectedFile, setSpSelectedFile] = useState<File | null>(null);
  const [spPdfPages, setSpPdfPages] = useState<number>(1);
  const [spIsAnalyzing, setSpIsAnalyzing] = useState(false);
  const [spIsUploading, setSpIsUploading] = useState(false);
  const [spUrlInput, setSpUrlInput] = useState('');
  const [spTextTitle, setSpTextTitle] = useState('');
  const [spTextBody, setSpTextBody] = useState('');
  const [spTextTheme, setSpTextTheme] = useState<TvAnnouncementTheme>('amber');
  const [spSlideTitle, setSpSlideTitle] = useState('');
  const [spSlideDuration, setSpSlideDuration] = useState<number>(12);
  const [spSlideFitMode, setSpSlideFitMode] = useState<TvSlideFitMode>('contain');
  const [spCopySourceId, setSpCopySourceId] = useState<string>('');

  // Playlist Preview Expansion State (for very large multi-page PDFs)
  const [showAllPreviewItems, setShowAllPreviewItems] = useState(false);

  // Refresh live schedule status every 15s
  useEffect(() => {
    const t = setInterval(() => setNowTick(new Date()), 15000);
    return () => clearInterval(t);
  }, []);

  const persistSlideshow = async (next: TvSlideshowConfig) => {
    setSlideshow(next);
    setIsSaving(true);
    try {
      await onSaveConfig({
        ...config,
        tvSlideshow: {
          ...next,
          updatedAt: new Date().toISOString(),
        },
      });
      setHasUnsavedSettings(false);
    } finally {
      setIsSaving(false);
    }
  };

  const updateSettings = (patch: Partial<TvSlideshowConfig>) => {
    setSlideshow((prev) => ({ ...prev, ...patch }));
    setHasUnsavedSettings(true);
  };

  const toggleActiveDay = (dayKey: number) => {
    setSlideshow((prev) => {
      const current = Array.isArray(prev.activeDays) ? prev.activeDays : TV_DAY_ORDER;
      const nextDays = current.includes(dayKey)
        ? current.filter((d) => d !== dayKey)
        : [...current, dayKey];
      return { ...prev, activeDays: sortTvDays(nextDays) };
    });
    setHasUnsavedSettings(true);
  };

  const updateOffHours = (patch: Partial<TvOffHoursFallback>) => {
    setOffHoursError(null);
    if ('url' in patch) {
      setOffHoursUrlCheck({ loading: false });
    }
    setSlideshow((prev) => ({
      ...prev,
      offHoursFallback: {
        mode: 'bells',
        fitMode: 'contain',
        pageDurationSeconds: 15,
        showClockBar: true,
        title: 'Ekran po godzinach',
        ...(prev.offHoursFallback || {}),
        ...patch,
      },
    }));
    setHasUnsavedSettings(true);
  };

  const runUrlEmbedCheck = async (
    targetUrl: string,
    target: 'offHours' | 'creator'
  ) => {
    const trimmed = targetUrl.trim();
    if (!isSafeHttpUrl(trimmed)) return;
    const setState = target === 'offHours' ? setOffHoursUrlCheck : setCreatorUrlCheck;
    setState({ loading: true, checkedUrl: trimmed });
    try {
      const res = await apiFetch('/api/tv-show/check-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
      const data = await res.json();
      if (data?.success) {
        setState({
          loading: false,
          embeddable: Boolean(data.embeddable),
          reason: data.reason || '',
          checkedUrl: trimmed,
        });
      } else {
        setState({
          loading: false,
          embeddable: false,
          reason: data?.error || 'Nie udało się zweryfikować adresu URL.',
          checkedUrl: trimmed,
        });
      }
    } catch {
      setState({ loading: false, checkedUrl: trimmed });
    }
  };

  const validateOffHoursBeforeSave = (cfg: TvSlideshowConfig): boolean => {
    setOffHoursError(null);
    if (!cfg.activeHoursEnabled) return true;
    const fb = cfg.offHoursFallback;
    if (fb?.mode === 'url' && !isSafeHttpUrl(fb.url)) {
      setOffHoursError(
        'Podaj prawidłowy adres URL (http:// lub https://) do wyświetlania poza godzinami emisji slajdów.'
      );
      return false;
    }
    if (fb?.mode === 'file' && !fb.mediaUrl) {
      setOffHoursError(
        'Wgraj plik graficzny lub PDF (albo wybierz istniejący z listy) dla trybu po godzinach.'
      );
      return false;
    }
    return true;
  };

  const handleSaveSettingsOnly = async () => {
    if (!validateOffHoursBeforeSave(slideshow)) return;
    await persistSlideshow(slideshow);
  };

  const handleOpenTvWithAutoSave = async () => {
    if (hasUnsavedSettings) {
      if (!validateOffHoursBeforeSave(slideshow)) return;
      await persistSlideshow(slideshow);
    }
    onOpenTvMode();
  };

  const handleOffHoursFileSelected = async (file: File | null) => {
    setOffHoursError(null);
    if (!file) return;
    if (file.size > 35 * 1024 * 1024) {
      setOffHoursError('Plik jest zbyt duży (maksymalnie 35 MB).');
      return;
    }

    setIsUploadingOffHours(true);
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      let pageCount = 1;
      if (isPdf) {
        try {
          const buffer = await file.arrayBuffer();
          pageCount = await getPdfPageCountFromBuffer(buffer);
        } catch {
          pageCount = 1;
        }
      }

      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Nie udało się odczytać pliku.'));
        reader.readAsDataURL(file);
      });

      const res = await apiFetch('/api/tv-show/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64Data,
          filename: file.name,
          pageCount,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Błąd przesyłania pliku na serwer.');
      }

      const nextSlideshow: TvSlideshowConfig = {
        ...slideshow,
        offHoursFallback: {
          mode: 'file',
          fitMode: 'contain',
          pageDurationSeconds: 15,
          showClockBar: true,
          ...(slideshow.offHoursFallback || {}),
          mediaType: data.type,
          mediaFilename: data.filename,
          mediaUrl: data.mediaUrl,
          title: file.name.replace(/\.[^.]+$/, '') || 'Ekran po godzinach',
          ...(data.type === 'pdf' ? { pageCount: data.pageCount || pageCount } : { pageCount: undefined }),
        },
      };

      if (offHoursFileInputRef.current) offHoursFileInputRef.current.value = '';
      await persistSlideshow(nextSlideshow);
    } catch (err: any) {
      setOffHoursError(err?.message || 'Błąd przesyłania pliku dla trybu po godzinach.');
    } finally {
      setIsUploadingOffHours(false);
    }
  };

  const handleFileSelected = async (file: File | null) => {
    setFormError(null);
    setSelectedFile(file);
    setDetectedPdfPages(1);
    if (!file) return;

    if (!slideTitle.trim()) {
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      setSlideTitle(cleanName);
    }

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      setIsAnalyzingFile(true);
      try {
        const buffer = await file.arrayBuffer();
        const pages = await getPdfPageCountFromBuffer(buffer);
        setDetectedPdfPages(pages);
      } catch {
        setDetectedPdfPages(1);
        setFormError('Nie udało się automatycznie odczytać liczby stron PDF — ustawiono domyślnie 1 stronę (możesz ją zmienić ręcznie).');
      } finally {
        setIsAnalyzingFile(false);
      }
    }
  };

  const applyQuickEndPreset = (hoursToAdd: number) => {
    const base = publishStart ? new Date(publishStart) : new Date();
    const validBase = Number.isNaN(base.getTime()) ? new Date() : base;
    if (!publishStart) {
      setPublishStart(formatLocalDateTimeInput(validBase));
    }
    const end = new Date(validBase.getTime() + hoursToAdd * 3600 * 1000);
    setPublishEnd(formatLocalDateTimeInput(end));
  };

  const validateDatesRange = (start: string, end: string): string | null => {
    if (start && end && end <= start) {
      return 'Data i godzina zakończenia publikacji musi być późniejsza niż data rozpoczęcia.';
    }
    return null;
  };

  const handleAddSlide = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const dateErr = validateDatesRange(publishStart, publishEnd);
    if (dateErr) {
      setFormError(dateErr);
      return;
    }

    const safeDuration = Math.min(3600, Math.max(2, Math.round(Number(slideDuration) || 10)));

    if (creatorKind === 'file') {
      if (!selectedFile) {
        setFormError('Wybierz plik graficzny (JPG, PNG, WEBP, GIF) lub dokument PDF.');
        return;
      }
      if (selectedFile.size > 35 * 1024 * 1024) {
        setFormError('Plik jest zbyt duży (maksymalnie 35 MB).');
        return;
      }

      setIsUploading(true);
      try {
        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Nie udało się odczytać pliku.'));
          reader.readAsDataURL(selectedFile);
        });

        const res = await apiFetch('/api/tv-show/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base64Data,
            filename: selectedFile.name,
            pageCount: detectedPdfPages,
          }),
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Błąd przesyłania pliku na serwer.');
        }

        const newSlide: TvSlideItem = {
          id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title: slideTitle.trim() || selectedFile.name,
          type: data.type,
          enabled: true,
          durationSeconds: safeDuration,
          publishStart: publishStart || null,
          publishEnd: publishEnd || null,
          mediaFilename: data.filename,
          mediaUrl: data.mediaUrl,
          fitMode: slideFitMode,
          ...(data.type === 'pdf' ? { pageCount: data.pageCount || detectedPdfPages } : {}),
          createdAt: new Date().toISOString(),
        };

        await persistSlideshow({
          ...slideshow,
          slides: [...slideshow.slides, newSlide],
        });

        // Reset file inputs
        setSelectedFile(null);
        setDetectedPdfPages(1);
        setSlideTitle('');
        setPublishStart('');
        setPublishEnd('');
        if (fileInputRef.current) fileInputRef.current.value = '';
      } catch (err: any) {
        setFormError(err?.message || 'Błąd przesyłania pliku.');
      } finally {
        setIsUploading(false);
      }
      return;
    }

    if (creatorKind === 'url') {
      const trimmedUrl = urlInput.trim();
      if (!isSafeHttpUrl(trimmedUrl)) {
        setFormError('Podaj poprawny adres URL zaczynający się od http:// lub https://');
        return;
      }

      const newSlide: TvSlideItem = {
        id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: slideTitle.trim() || new URL(trimmedUrl).hostname,
        type: 'url',
        enabled: true,
        durationSeconds: safeDuration,
        publishStart: publishStart || null,
        publishEnd: publishEnd || null,
        url: trimmedUrl,
        createdAt: new Date().toISOString(),
      };

      await persistSlideshow({
        ...slideshow,
        slides: [...slideshow.slides, newSlide],
      });

      setUrlInput('');
      setShowUrlTestFrame(false);
      setSlideTitle('');
      setPublishStart('');
      setPublishEnd('');
      return;
    }

    // Announcement slide
    if (!textTitleInput.trim() && !textBodyInput.trim()) {
      setFormError('Wpisz nagłówek lub treść komunikatu dla uczniów.');
      return;
    }

    const newSlide: TvSlideItem = {
      id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: slideTitle.trim() || textTitleInput.trim() || 'Ogłoszenie szkolne',
      type: 'announcement',
      enabled: true,
      durationSeconds: safeDuration,
      publishStart: publishStart || null,
      publishEnd: publishEnd || null,
      textTitle: textTitleInput.trim() || slideTitle.trim() || 'Komunikat',
      textBody: textBodyInput.trim(),
      textTheme: textThemeInput,
      createdAt: new Date().toISOString(),
    };

    await persistSlideshow({
      ...slideshow,
      slides: [...slideshow.slides, newSlide],
    });

    setTextTitleInput('');
    setTextBodyInput('');
    setSlideTitle('');
    setPublishStart('');
    setPublishEnd('');
  };

  const handleToggleSlideEnabled = async (id: string) => {
    const nextSlides = slideshow.slides.map((s) =>
      s.id === id ? { ...s, enabled: !s.enabled } : s
    );
    await persistSlideshow({ ...slideshow, slides: nextSlides });
  };

  const handlePinSlide = async (id: string) => {
    const nextPinned = slideshow.pinnedSlideId === id ? null : id;
    await persistSlideshow({ ...slideshow, pinnedSlideId: nextPinned });
  };

  const handleMoveSlide = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= slideshow.slides.length) return;
    const copy = [...slideshow.slides];
    const [removed] = copy.splice(index, 1);
    copy.splice(targetIdx, 0, removed);
    await persistSlideshow({ ...slideshow, slides: copy });
  };

  const handleDuplicateSlide = async (slide: TvSlideItem) => {
    const dup: TvSlideItem = {
      ...slide,
      id: `slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: `${slide.title} (kopia)`,
      createdAt: new Date().toISOString(),
    };
    await persistSlideshow({
      ...slideshow,
      slides: [...slideshow.slides, dup],
    });
  };

  const handleDeleteSlide = async (id: string) => {
    const nextSlides = slideshow.slides.filter((s) => s.id !== id);
    const nextPinned = slideshow.pinnedSlideId === id ? null : slideshow.pinnedSlideId;
    setConfirmDeleteId(null);
    await persistSlideshow({
      ...slideshow,
      pinnedSlideId: nextPinned,
      slides: nextSlides,
    });
  };

  const handleSaveEditedSlide = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSlide) return;
    if (editingSlide.publishStart && editingSlide.publishEnd && editingSlide.publishEnd <= editingSlide.publishStart) {
      setFormError('Data zakończenia publikacji musi być późniejsza niż data rozpoczęcia.');
      return;
    }
    if (editingSlide.type === 'url' && !isSafeHttpUrl(editingSlide.url)) {
      setFormError('Adres URL musi zaczynać się od http:// lub https://');
      return;
    }
    setFormError(null);
    const nextSlides = slideshow.slides.map((s) =>
      s.id === editingSlide.id ? editingSlide : s
    );
    setEditingSlide(null);
    await persistSlideshow({ ...slideshow, slides: nextSlides });
  };

  const playlistStats = useMemo(() => {
    const previewNow = nowTick;
    const activeSlides = slideshow.slides.filter(
      (s) => getSlideScheduleStatus(s, previewNow) === 'active'
    );
    const activeScreens = activeSlides.reduce(
      (acc, s) => acc + (s.type === 'pdf' ? Math.max(1, s.pageCount || 1) : 1),
      0
    );
    const built = buildTvPlaylist(
      { ...slideshow, showDuring: 'always', pinnedSlideId: null },
      status?.currentPeriod.type,
      previewNow
    );
    return {
      totalSlides: slideshow.slides.length,
      activeCount: activeSlides.length,
      activeScreens,
      totalLoopSeconds: built.totalLoopSeconds,
      scheduledCount: slideshow.slides.filter((s) => getSlideScheduleStatus(s, previewNow) === 'scheduled').length,
      expiredCount: slideshow.slides.filter((s) => getSlideScheduleStatus(s, previewNow) === 'expired').length,
      disabledCount: slideshow.slides.filter((s) => getSlideScheduleStatus(s, previewNow) === 'disabled').length,
    };
  }, [slideshow, status?.currentPeriod.type, nowTick]);

  const filteredSlides = useMemo(() => {
    if (filterMode === 'all') return slideshow.slides;
    return slideshow.slides.filter((s) => getSlideScheduleStatus(s, nowTick) === filterMode);
  }, [slideshow.slides, filterMode, nowTick]);

  const urlEmbedSuggestion = useMemo(
    () => detectEmbeddableUrlSuggestion(urlInput, slideDuration),
    [urlInput, slideDuration]
  );

  const specialSchedulesList = useMemo(
    () => (Array.isArray(slideshow.specialSchedules) ? slideshow.specialSchedules : []),
    [slideshow.specialSchedules]
  );

  const activeSpecialMatch = useMemo(
    () => findActiveSpecialSchedule(slideshow, nowTick),
    [slideshow, nowTick]
  );

  const pinnedSlide = useMemo(() => {
    if (!slideshow.pinnedSlideId) return null;
    return (
      slideshow.slides.find((s) => s.id === slideshow.pinnedSlideId) ||
      specialSchedulesList.flatMap((sch) => sch.slides || []).find((s) => s.id === slideshow.pinnedSlideId) ||
      null
    );
  }, [slideshow.pinnedSlideId, slideshow.slides, specialSchedulesList]);

  const isCurrentlyActiveHours = isWithinTvActiveHours(slideshow, nowTick);
  const currentActiveDays = Array.isArray(slideshow.activeDays) ? slideshow.activeDays : TV_DAY_ORDER;
  const activeDaysSummary = formatActiveDaysSummary(currentActiveDays);
  const offHoursCfg: TvOffHoursFallback = slideshow.offHoursFallback || {
    mode: 'bells',
    fitMode: 'contain',
    pageDurationSeconds: 15,
    showClockBar: true,
    title: 'Ekran po godzinach',
  };
  const offHoursUrlEmbedSuggestion = useMemo(
    () =>
      offHoursCfg.mode === 'url' && offHoursCfg.url
        ? detectEmbeddableUrlSuggestion(offHoursCfg.url, 60)
        : null,
    [offHoursCfg.mode, offHoursCfg.url]
  );
  const existingMediaSlides = useMemo(() => {
    const all = [
      ...slideshow.slides,
      ...specialSchedulesList.flatMap((sch) => sch.slides || []),
    ].filter(
      (s) => (s.type === 'image' || s.type === 'pdf') && Boolean(s.mediaUrl) && Boolean(s.mediaFilename)
    );
    const seen = new Set<string>();
    return all.filter((s) => {
      const key = s.mediaFilename || s.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [slideshow.slides, specialSchedulesList]);

  const resetSpecialSlideDraftInputs = () => {
    setSpecialModalError(null);
    setSpSelectedFile(null);
    setSpPdfPages(1);
    setSpUrlInput('');
    setSpTextTitle('');
    setSpTextBody('');
    setSpTextTheme('amber');
    setSpSlideTitle('');
    setSpSlideDuration(12);
    setSpSlideFitMode('contain');
    setSpCopySourceId('');
    if (spFileInputRef.current) spFileInputRef.current.value = '';
  };

  const openCreateSpecialSchedule = () => {
    const now = new Date();
    const todayPrefix = formatLocalDateTimeInput(now).slice(0, 10);
    const currentHHMM = formatLocalDateTimeInput(now).slice(11, 16);
    let defaultStart = `${todayPrefix}T16:00`;
    let defaultEnd = `${todayPrefix}T19:00`;
    if (currentHHMM >= '16:00') {
      defaultStart = formatLocalDateTimeInput(now);
      defaultEnd = formatLocalDateTimeInput(new Date(now.getTime() + 3 * 3600 * 1000));
    }
    resetSpecialSlideDraftInputs();
    setSpecialAddTab('file');
    setEditingSpecial({
      id: `special_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: '',
      enabled: true,
      startAt: defaultStart,
      endAt: defaultEnd,
      displayMode: 'slides_with_bar',
      slides: [],
      createdAt: new Date().toISOString(),
    });
  };

  const openEditSpecialSchedule = (sch: TvSpecialSchedule) => {
    resetSpecialSlideDraftInputs();
    setSpecialAddTab('file');
    setEditingSpecial({
      ...sch,
      displayMode: sch.displayMode || 'slides_with_bar',
      slides: (sch.slides || []).map((s) => ({ ...s })),
    });
  };

  const handleToggleSpecialScheduleEnabled = async (id: string) => {
    const nextSpecials = specialSchedulesList.map((sch) =>
      sch.id === id ? { ...sch, enabled: !sch.enabled, updatedAt: new Date().toISOString() } : sch
    );
    await persistSlideshow({ ...slideshow, specialSchedules: nextSpecials });
  };

  const handleMoveSpecialSchedule = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= specialSchedulesList.length) return;
    const copy = [...specialSchedulesList];
    const [removed] = copy.splice(index, 1);
    copy.splice(target, 0, removed);
    await persistSlideshow({ ...slideshow, specialSchedules: copy });
  };

  const handleDeleteSpecialSchedule = async (id: string) => {
    const removedSch = specialSchedulesList.find((s) => s.id === id);
    const removedSlideIds = new Set((removedSch?.slides || []).map((s) => s.id));
    const nextPinned =
      slideshow.pinnedSlideId && removedSlideIds.has(slideshow.pinnedSlideId)
        ? null
        : slideshow.pinnedSlideId;
    const nextSpecials = specialSchedulesList.filter((s) => s.id !== id);
    setConfirmDeleteSpecialId(null);
    await persistSlideshow({
      ...slideshow,
      pinnedSlideId: nextPinned,
      specialSchedules: nextSpecials,
    });
  };

  const shiftScheduleTimesToToday = (startAt: string, endAt: string): { startAt: string; endAt: string } => {
    const todayStr = formatLocalDateTimeInput(new Date()).slice(0, 10);
    const startTime = startAt && startAt.length >= 16 ? startAt.slice(11, 16) : '16:00';
    const endTime = endAt && endAt.length >= 16 ? endAt.slice(11, 16) : '19:00';
    const nextStart = `${todayStr}T${startTime}`;
    let nextEnd = `${todayStr}T${endTime}`;
    if (nextEnd <= nextStart) {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      nextEnd = `${formatLocalDateTimeInput(tomorrow).slice(0, 10)}T${endTime}`;
    }
    return { startAt: nextStart, endAt: nextEnd };
  };

  const handleReuseSpecialToday = async (sch: TvSpecialSchedule) => {
    const shifted = shiftScheduleTimesToToday(sch.startAt, sch.endAt);
    const nextSpecials = specialSchedulesList.map((item) =>
      item.id === sch.id
        ? { ...item, ...shifted, enabled: true, updatedAt: new Date().toISOString() }
        : item
    );
    await persistSlideshow({ ...slideshow, specialSchedules: nextSpecials });
  };

  const handleSpecialFileSelected = async (file: File | null) => {
    setSpecialModalError(null);
    setSpSelectedFile(file);
    setSpPdfPages(1);
    if (!file) return;
    if (!spSlideTitle.trim()) {
      setSpSlideTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      setSpIsAnalyzing(true);
      try {
        const buffer = await file.arrayBuffer();
        const pages = await getPdfPageCountFromBuffer(buffer);
        setSpPdfPages(pages);
      } catch {
        setSpPdfPages(1);
      } finally {
        setSpIsAnalyzing(false);
      }
    }
  };

  const handleAddSlideToDraftSpecial = async () => {
    if (!editingSpecial) return;
    setSpecialModalError(null);
    const safeDuration = Math.min(3600, Math.max(2, Math.round(Number(spSlideDuration) || 12)));

    if (specialAddTab === 'copy') {
      const src = slideshow.slides.find((s) => s.id === spCopySourceId);
      if (!src) {
        setSpecialModalError('Wybierz slajd z listy powyżej, aby skopiować go do tego harmonogramu.');
        return;
      }
      const cloned: TvSlideItem = {
        ...src,
        id: `sp_slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        enabled: true,
        publishStart: null,
        publishEnd: null,
        createdAt: new Date().toISOString(),
      };
      setEditingSpecial((prev) => (prev ? { ...prev, slides: [...prev.slides, cloned] } : prev));
      setSpCopySourceId('');
      return;
    }

    if (specialAddTab === 'file') {
      if (!spSelectedFile) {
        setSpecialModalError('Wybierz zdjęcie (JPG/PNG/WEBP) lub plik PDF do dodania.');
        return;
      }
      if (spSelectedFile.size > 35 * 1024 * 1024) {
        setSpecialModalError('Plik jest zbyt duży (maksymalnie 35 MB).');
        return;
      }
      setSpIsUploading(true);
      try {
        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Nie udało się odczytać pliku.'));
          reader.readAsDataURL(spSelectedFile);
        });
        const res = await apiFetch('/api/tv-show/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            base64Data,
            filename: spSelectedFile.name,
            pageCount: spPdfPages,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Błąd przesyłania pliku na serwer.');
        }
        const newSlide: TvSlideItem = {
          id: `sp_slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title: spSlideTitle.trim() || spSelectedFile.name,
          type: data.type,
          enabled: true,
          durationSeconds: safeDuration,
          mediaFilename: data.filename,
          mediaUrl: data.mediaUrl,
          fitMode: spSlideFitMode,
          ...(data.type === 'pdf' ? { pageCount: data.pageCount || spPdfPages } : {}),
          createdAt: new Date().toISOString(),
        };
        setEditingSpecial((prev) => (prev ? { ...prev, slides: [...prev.slides, newSlide] } : prev));
        setSpSelectedFile(null);
        setSpPdfPages(1);
        setSpSlideTitle('');
        if (spFileInputRef.current) spFileInputRef.current.value = '';
      } catch (err: any) {
        setSpecialModalError(err?.message || 'Błąd przesyłania pliku.');
      } finally {
        setSpIsUploading(false);
      }
      return;
    }

    if (specialAddTab === 'url') {
      const trimmed = spUrlInput.trim();
      if (!isSafeHttpUrl(trimmed)) {
        setSpecialModalError('Podaj poprawny adres URL zaczynający się od http:// lub https://');
        return;
      }
      const newSlide: TvSlideItem = {
        id: `sp_slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: spSlideTitle.trim() || new URL(trimmed).hostname,
        type: 'url',
        enabled: true,
        durationSeconds: safeDuration,
        url: trimmed,
        createdAt: new Date().toISOString(),
      };
      setEditingSpecial((prev) => (prev ? { ...prev, slides: [...prev.slides, newSlide] } : prev));
      setSpUrlInput('');
      setSpSlideTitle('');
      return;
    }

    if (!spTextTitle.trim() && !spTextBody.trim()) {
      setSpecialModalError('Wpisz nagłówek lub treść komunikatu.');
      return;
    }
    const newSlide: TvSlideItem = {
      id: `sp_slide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: spSlideTitle.trim() || spTextTitle.trim() || 'Komunikat specjalny',
      type: 'announcement',
      enabled: true,
      durationSeconds: safeDuration,
      textTitle: spTextTitle.trim() || spSlideTitle.trim() || 'Komunikat',
      textBody: spTextBody.trim(),
      textTheme: spTextTheme,
      createdAt: new Date().toISOString(),
    };
    setEditingSpecial((prev) => (prev ? { ...prev, slides: [...prev.slides, newSlide] } : prev));
    setSpTextTitle('');
    setSpTextBody('');
    setSpSlideTitle('');
  };

  const handleSaveSpecialSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSpecial) return;
    setSpecialModalError(null);

    const trimmedName = editingSpecial.name.trim();
    if (!trimmedName) {
      setSpecialModalError('Podaj nazwę harmonogramu specjalnego (np. Dzień wywiadówek).');
      return;
    }
    if (!editingSpecial.startAt || !editingSpecial.endAt) {
      setSpecialModalError('Ustaw datę i godzinę „Od” oraz „Do”.');
      return;
    }
    if (editingSpecial.endAt <= editingSpecial.startAt) {
      setSpecialModalError('Czas zakończenia „Do” musi być późniejszy niż rozpoczęcia „Od”.');
      return;
    }

    const savedSchedule: TvSpecialSchedule = {
      ...editingSpecial,
      name: trimmedName,
      updatedAt: new Date().toISOString(),
    };

    const exists = specialSchedulesList.some((s) => s.id === savedSchedule.id);
    const nextSpecials = exists
      ? specialSchedulesList.map((s) => (s.id === savedSchedule.id ? savedSchedule : s))
      : [...specialSchedulesList, savedSchedule];

    setEditingSpecial(null);
    await persistSlideshow({
      ...slideshow,
      specialSchedules: nextSpecials,
    });
  };

  const playlistPreviewData = useMemo(() => {
    const live = buildTvPlaylist(slideshow, status?.currentPeriod.type, nowTick);
    const planned = buildTvPlaylist(
      { ...slideshow, showDuring: 'always', activeHoursEnabled: false },
      status?.currentPeriod.type,
      nowTick
    );
    const display = live.items.length > 0 ? live : planned;
    const isPausedByOffHours = live.isOffHours && slideshow.enabled && slideshow.displayMode !== 'bells_only';
    const isPausedByPeriod =
      !live.isOffHours &&
      slideshow.enabled &&
      slideshow.displayMode !== 'bells_only' &&
      live.items.length === 0 &&
      planned.items.length > 0;

    const urlItems = display.items
      .map((item, idx) => ({ item, queuePosition: idx + 1 }))
      .filter(
        ({ item }) =>
          item.kind === 'slide' &&
          item.slide?.type === 'url' &&
          Boolean(item.slide.url)
      );

    return {
      live,
      planned,
      display,
      isPausedByOffHours,
      isPausedByPeriod,
      urlItems,
    };
  }, [slideshow, status?.currentPeriod.type, nowTick]);

  return (
    <div className="space-y-6">
      {/* Top Header Banner */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Tv className="w-5 h-5 text-amber-400 shrink-0" />
            <span>Pokaz TV — Slajdy, Obrazy, PDF i Strony WWW</span>
          </h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 mt-1 tabular-nums">
            <span>
              Aktywnych slajdów:{' '}
              <strong className="text-emerald-300">{playlistStats.activeCount}</strong>/{playlistStats.totalSlides}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Ekranów w pętli: <strong className="text-slate-200">{playlistStats.activeScreens}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Łączny czas pętli:{' '}
              <strong className="text-amber-300">
                {playlistStats.totalLoopSeconds > 0
                  ? formatDurationSeconds(playlistStats.totalLoopSeconds)
                  : '0 s (tylko dzwonki)'}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleOpenTvWithAutoSave}
            disabled={isSaving}
            className="px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-700/80 hover:bg-slate-700 border border-slate-600/70 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <MonitorPlay className="w-3.5 h-3.5 text-amber-400" />
            <span>Otwórz Ekran TV (/tv)</span>
          </button>

          <button
            type="button"
            onClick={handleSaveSettingsOnly}
            disabled={isSaving}
            className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm whitespace-nowrap shrink-0 ${
              hasUnsavedSettings
                ? 'text-slate-950 bg-amber-400 hover:bg-amber-300'
                : 'text-slate-200 bg-slate-700 hover:bg-slate-600 border border-slate-600'
            }`}
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>
              {isSaving
                ? 'Zapisywanie...'
                : hasUnsavedSettings
                ? 'Zapisz Ustawienia Pokazu'
                : 'Ustawienia Zapisane'}
            </span>
          </button>
        </div>
      </div>

      {/* Pinned Slide Active Alert */}
      {pinnedSlide && (
        <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-500/40 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-amber-100 min-w-0">
            <Pin className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              Na wszystkich ekranach TV przypięty jest teraz slajd:{' '}
              <strong className="text-white">{pinnedSlide.title}</strong>
              {pinnedSlide.type === 'pdf' && (pinnedSlide.pageCount || 1) > 1
                ? ` (${pinnedSlide.pageCount} stron PDF w pętli)`
                : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => handlePinSlide(pinnedSlide.id)}
            className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <PinOff className="w-3.5 h-3.5" />
            <span>Odepnij i wróć do pętli</span>
          </button>
        </div>
      )}

      {/* Priority Special Schedule Live Banner */}
      {activeSpecialMatch && slideshow.enabled && !pinnedSlide && (
        <div className="p-4 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5 text-emerald-100 min-w-0">
            <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Aktywny harmonogram priorytetowy:{' '}
              <strong className="text-white">{activeSpecialMatch.schedule.name}</strong> (
              {activeSpecialMatch.schedule.startAt.replace('T', ' ')} –{' '}
              {activeSpecialMatch.schedule.endAt.replace('T', ' ')}) · zastępuje zwykłą pętlę slajdów.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openEditSpecialSchedule(activeSpecialMatch.schedule)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-medium cursor-pointer whitespace-nowrap"
            >
              Edytuj
            </button>
            <button
              type="button"
              onClick={() => handleToggleSpecialScheduleEnabled(activeSpecialMatch.schedule.id)}
              className="px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-semibold cursor-pointer whitespace-nowrap"
            >
              Wyłącz priorytet
            </button>
          </div>
        </div>
      )}

      {/* Global Playback & Integration Settings */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div>
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">
              Sposób wyświetlania na ekranie TV (/tv)
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Zdecyduj, jak pętla slajdów współpracuje z zegarem i harmonogramem dzwonków
            </p>
          </div>

          <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={slideshow.enabled}
              onChange={(e) => updateSettings({ enabled: e.target.checked })}
              className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-400 focus:ring-0 cursor-pointer"
            />
            <span>Pokaz slajdów włączony</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block text-slate-300 font-medium mb-1">Tryb ekranu TV</label>
            <select
              value={slideshow.displayMode}
              onChange={(e) => updateSettings({ displayMode: e.target.value as TvDisplayMode })}
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
            >
              <option value="interleaved">Naprzemiennie (Dzwonki ↔ Slajdy)</option>
              <option value="slides_with_bar">Ciągły pokaz slajdów + pasek dzwonków</option>
              <option value="slides_only">Tylko slajdy (pełny ekran)</option>
              <option value="bells_only">Tylko ekran dzwonków (bez slajdów)</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-300 font-medium mb-1">
              Czas ekranu dzwonków w pętli (s)
            </label>
            <NumericDurationInput
              min={3}
              max={600}
              fallback={15}
              disabled={slideshow.displayMode !== 'interleaved'}
              value={slideshow.bellsDurationSeconds}
              onChangeValue={(val) => updateSettings({ bellsDurationSeconds: val })}
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums focus:outline-none focus:border-amber-400 disabled:opacity-40"
            />
          </div>

          <div>
            <label className="block text-slate-300 font-medium mb-1">Kiedy wyświetlać slajdy</label>
            <select
              value={slideshow.showDuring}
              onChange={(e) => updateSettings({ showDuring: e.target.value as TvShowDuring })}
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
            >
              <option value="always">Zawsze (cały dzień)</option>
              <option value="breaks_only">Tylko podczas przerw</option>
              <option value="outside_lessons">Poza lekcjami (przerwy, przed i po)</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-300 font-medium mb-1">Animacja przejścia</label>
            <select
              value={slideshow.transition}
              onChange={(e) => updateSettings({ transition: e.target.value as 'fade' | 'none' })}
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
            >
              <option value="fade">Płynne przenikanie (Fade)</option>
              <option value="none">Natychmiastowe przełączenie</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1 text-xs">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={slideshow.showClockBarOnSlides}
              onChange={(e) => updateSettings({ showClockBarOnSlides: e.target.checked })}
              className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-400 focus:ring-0"
            />
            <span>Pokazuj kompaktowy pasek zegara i najbliższego dzwonka pod slajdami</span>
          </label>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={slideshow.showSlideProgress}
              onChange={(e) => updateSettings({ showSlideProgress: e.target.checked })}
              className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-400 focus:ring-0"
            />
            <span>Pokazuj pasek postępu czasu slajdu</span>
          </label>

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={
                typeof slideshow.showSlideTitle === 'boolean'
                  ? slideshow.showSlideTitle
                  : slideshow.showSlideProgress
              }
              onChange={(e) => updateSettings({ showSlideTitle: e.target.checked })}
              className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-400 focus:ring-0"
            />
            <span>Pokazuj nazwę slajdu i licznik stron (np. PDF str. 2/3)</span>
          </label>
        </div>

        {/* Active Schedule Window (Days of Week + Hours) & Off-Hours Fallback Screen */}
        <div className="mt-4 pt-4 border-t border-slate-700/60 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400 shrink-0" />
                <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                  Dni tygodnia i godziny emisji slajdów oraz ekran poza nimi (np. nocny / weekend)
                </h4>
                {slideshow.activeHoursEnabled && (
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center gap-1 ${
                      isCurrentlyActiveHours
                        ? 'bg-emerald-950/70 border border-emerald-700/70 text-emerald-300'
                        : 'bg-indigo-950/70 border border-indigo-700/70 text-indigo-300'
                    }`}
                  >
                    {isCurrentlyActiveHours ? (
                      <>
                        <Sun className="w-3 h-3" />
                        <span>Teraz: aktywna pętla slajdów</span>
                      </>
                    ) : (
                      <>
                        <Moon className="w-3 h-3" />
                        <span>Teraz: tryb poza harmonogramem</span>
                      </>
                    )}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                Ustaw dni tygodnia i godziny działania pokazu slajdów oraz treść zastępczą (plik lub adres URL) wyświetlaną poza tym czasem
              </p>
            </div>

            <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={Boolean(slideshow.activeHoursEnabled)}
                onChange={(e) => {
                  setOffHoursError(null);
                  updateSettings({ activeHoursEnabled: e.target.checked });
                }}
                className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-400 focus:ring-0 cursor-pointer"
              />
              <span>Włącz harmonogram dni i godzin</span>
            </label>
          </div>

          {slideshow.activeHoursEnabled && (
            <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-700/70 space-y-4 text-xs">
              {offHoursError && (
                <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/80 text-xs text-rose-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{offHoursError}</span>
                </div>
              )}

              {/* Row 1: Days of Week */}
              <div className="space-y-2 pb-3 border-b border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-slate-200 font-semibold flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-amber-400" />
                    <span>Dni tygodnia wyświetlania slajdów:</span>
                    <span className="text-amber-300 font-mono font-normal">({activeDaysSummary})</span>
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: 'Pon–Pt', days: [1, 2, 3, 4, 5] },
                      { label: 'Pon–Sob', days: [1, 2, 3, 4, 5, 6] },
                      { label: 'Cały tydzień', days: [1, 2, 3, 4, 5, 6, 0] },
                      { label: 'Weekend', days: [6, 0] },
                    ].map((preset) => {
                      const matches =
                        sortTvDays(preset.days).join(',') === currentActiveDays.join(',');
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => updateSettings({ activeDays: [...preset.days] })}
                          className={`px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                            matches
                              ? 'bg-amber-400/20 border-amber-400 text-amber-300 font-semibold'
                              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-1.5">
                  {TV_WEEK_DAYS.map((day) => {
                    const selected = currentActiveDays.includes(day.key);
                    return (
                      <button
                        key={day.key}
                        type="button"
                        title={day.name}
                        onClick={() => toggleActiveDay(day.key)}
                        className={`py-2 px-1 rounded-lg border text-center font-semibold transition-colors cursor-pointer ${
                          selected
                            ? 'bg-amber-400/20 border-amber-400 text-amber-200'
                            : 'bg-slate-950/70 border-slate-800 text-slate-500 hover:text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <div className="text-xs">{day.short}</div>
                      </button>
                    );
                  })}
                </div>

                {currentActiveDays.length === 0 && (
                  <p className="text-[11px] text-amber-300">
                    Nie wybrano żadnego dnia — ekran TV będzie stale wyświetlać wybraną poniżej treść zastępczą.
                  </p>
                )}
              </div>

              {/* Row 2: Time Window From - To */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                <div className="md:col-span-3">
                  <label className="block text-slate-300 font-medium mb-1">
                    Slajdy aktywne od godziny
                  </label>
                  <input
                    type="time"
                    value={slideshow.activeFromTime || '07:00'}
                    onChange={(e) => updateSettings({ activeFromTime: e.target.value || '07:00' })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-slate-300 font-medium mb-1">
                    Slajdy aktywne do godziny
                  </label>
                  <input
                    type="time"
                    value={slideshow.activeToTime || '18:00'}
                    onChange={(e) => updateSettings({ activeToTime: e.target.value || '18:00' })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div className="md:col-span-6 space-y-1.5">
                  <span className="block text-slate-400 text-[11px]">Szybkie szablony godzin:</span>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: '07:00 – 16:00', from: '07:00', to: '16:00' },
                      { label: '07:00 – 18:00', from: '07:00', to: '18:00' },
                      { label: '07:30 – 19:30', from: '07:30', to: '19:30' },
                      { label: 'Cała doba (00:00)', from: '00:00', to: '00:00' },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          updateSettings({ activeFromTime: preset.from, activeToTime: preset.to })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-mono text-[11px] cursor-pointer transition-colors"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {(slideshow.activeFromTime || '07:00') === (slideshow.activeToTime || '18:00') && (
                <p className="text-[11px] text-sky-300">
                  Godzina „od” i „do” są takie same — slajdy wyświetlają się przez całą dobę w wybrane dni tygodnia, a w pozostałe dni działa ekran zastępczy.
                </p>
              )}

              {/* Row 3: Off-Hours Mode Selector */}
              <div className="space-y-2.5 pt-2 border-t border-slate-800">
                <label className="block text-slate-200 font-semibold">
                  Co wyświetlać poza wybranymi dniami ({activeDaysSummary}) i godzinami (
                  {(slideshow.activeFromTime || '07:00') === (slideshow.activeToTime || '18:00')
                    ? 'cała doba'
                    : `${slideshow.activeFromTime || '07:00'}–${slideshow.activeToTime || '18:00'}`}
                  ):
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'file',
                        label: 'Plik (Zdjęcie / PDF)',
                        desc: 'Wyświetl grafikę nocną lub dokument PDF',
                        icon: ImageIcon,
                      },
                      {
                        id: 'url',
                        label: 'Adres URL (Strona WWW)',
                        desc: 'Osadź wybraną stronę lub zegar nocny',
                        icon: Globe,
                      },
                      {
                        id: 'bells',
                        label: 'Ekran dzwonków / zegar',
                        desc: 'Powrót do standardowej planszy systemu',
                        icon: Bell,
                      },
                    ] as { id: TvOffHoursMode; label: string; desc: string; icon: React.ComponentType<{ className?: string }> }[]
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = offHoursCfg.mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateOffHours({ mode: opt.id })}
                        className={`p-3 rounded-lg border text-left transition-colors cursor-pointer flex items-start gap-2.5 ${
                          active
                            ? 'bg-amber-400/15 border-amber-400 text-white'
                            : 'bg-slate-950/60 border-slate-700/80 text-slate-300 hover:border-slate-600'
                        }`}
                      >
                        <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${active ? 'text-amber-400' : 'text-slate-400'}`} />
                        <div className="min-w-0">
                          <div className="font-semibold text-xs">{opt.label}</div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{opt.desc}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Row 3A: Off-Hours File Config */}
              {offHoursCfg.mode === 'file' && (
                <div className="p-3.5 rounded-lg bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
                    <div className="lg:col-span-6 space-y-2">
                      <label className="block text-slate-300 font-medium">
                        Wgraj plik graficzny lub PDF na godziny po zamknięciu
                      </label>
                      <label className="flex items-center justify-center gap-2 p-3 rounded-lg border border-dashed border-slate-600 bg-slate-900/70 hover:border-amber-400/70 transition-colors cursor-pointer text-center">
                        {isUploadingOffHours ? (
                          <>
                            <Loader2 className="w-4 h-4 text-amber-400 animate-spin" />
                            <span className="text-slate-200 font-medium">Przesyłanie pliku...</span>
                          </>
                        ) : (
                          <>
                            <Upload className="w-4 h-4 text-amber-400" />
                            <span className="text-slate-200 font-medium">
                              Kliknij, aby wgrać zdjęcie (JPG/PNG/WEBP) lub PDF
                            </span>
                          </>
                        )}
                        <input
                          ref={offHoursFileInputRef}
                          type="file"
                          disabled={isUploadingOffHours}
                          accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,application/pdf,image/*"
                          onChange={(e) => void handleOffHoursFileSelected(e.target.files?.[0] || null)}
                          className="hidden"
                        />
                      </label>

                      {existingMediaSlides.length > 0 && (
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">
                            Lub wybierz z już dodanych plików w kolejce:
                          </label>
                          <select
                            value=""
                            onChange={(e) => {
                              const picked = existingMediaSlides.find((s) => s.id === e.target.value);
                              if (!picked) return;
                              updateOffHours({
                                mode: 'file',
                                mediaType: picked.type === 'pdf' ? 'pdf' : 'image',
                                mediaFilename: picked.mediaFilename,
                                mediaUrl: picked.mediaUrl,
                                pageCount: picked.type === 'pdf' ? picked.pageCount || 1 : undefined,
                                fitMode: picked.fitMode || 'contain',
                                title: picked.title,
                              });
                            }}
                            className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-200 text-xs focus:outline-none focus:border-amber-400"
                          >
                            <option value="">-- Wybierz istniejący plik ze slajdów --</option>
                            {existingMediaSlides.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.title} ({s.type === 'pdf' ? `PDF ${s.pageCount || 1} str.` : 'Obraz'})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    <div className="lg:col-span-6 space-y-2.5">
                      {offHoursCfg.mediaUrl ? (
                        <div className="p-3 rounded-lg bg-slate-900 border border-slate-700 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-16 h-11 rounded bg-slate-950 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                              {offHoursCfg.mediaType === 'pdf' ? (
                                <div className="flex flex-col items-center text-sky-400">
                                  <FileText className="w-4 h-4" />
                                  <span className="text-[10px] font-mono font-bold">
                                    {offHoursCfg.pageCount || 1} str.
                                  </span>
                                </div>
                              ) : (
                                <img
                                  src={offHoursCfg.mediaUrl}
                                  alt={offHoursCfg.title || 'Ekran nocny'}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-white truncate">
                                {offHoursCfg.title || offHoursCfg.mediaFilename}
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono truncate">
                                {offHoursCfg.mediaType === 'pdf'
                                  ? `PDF (${offHoursCfg.pageCount || 1} str.)`
                                  : 'Obrazek nocny'}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewSlide({
                                  id: '__off_hours_preview__',
                                  title: offHoursCfg.title || 'Ekran po godzinach',
                                  type: offHoursCfg.mediaType === 'pdf' ? 'pdf' : 'image',
                                  enabled: true,
                                  durationSeconds: offHoursCfg.pageDurationSeconds || 15,
                                  mediaUrl: offHoursCfg.mediaUrl,
                                  mediaFilename: offHoursCfg.mediaFilename,
                                  pageCount: offHoursCfg.pageCount,
                                  fitMode: offHoursCfg.fitMode || 'contain',
                                });
                                setPreviewPdfPage(1);
                              }}
                              className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 text-amber-400" />
                              <span>Podgląd</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateOffHours({
                                  mediaFilename: undefined,
                                  mediaUrl: undefined,
                                  mediaType: undefined,
                                  pageCount: undefined,
                                })
                              }
                              title="Usuń przypisany plik"
                              className="p-1.5 rounded bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-800 text-slate-400 hover:text-rose-300 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="p-3 rounded-lg bg-slate-900/50 border border-slate-800 text-slate-400 text-[11px]">
                          Brak przypisanego pliku — wgraj obrazek lub PDF po lewej stronie. Dopóki plik nie zostanie wybrany, po godzinach pokaże się ekran dzwonków.
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Dopasowanie na ekranie</label>
                          <select
                            value={offHoursCfg.fitMode || 'contain'}
                            onChange={(e) => updateOffHours({ fitMode: e.target.value as TvSlideFitMode })}
                            className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 text-xs"
                          >
                            <option value="contain">Dopasuj do wysokości/szerokości (bez przycinania)</option>
                            <option value="cover">Wypełnij cały ekran (cover)</option>
                          </select>
                        </div>

                        {offHoursCfg.mediaType === 'pdf' && (
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">
                              Czas 1 strony PDF (s)
                            </label>
                            <NumericDurationInput
                              min={2}
                              max={3600}
                              fallback={15}
                              value={offHoursCfg.pageDurationSeconds || 15}
                              onChangeValue={(val) => updateOffHours({ pageDurationSeconds: val })}
                              className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums text-xs"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Row 3B: Off-Hours URL Config */}
              {offHoursCfg.mode === 'url' && (
                <div className="p-3.5 rounded-lg bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                    <div className="lg:col-span-8">
                      <label className="block text-slate-300 font-medium mb-1">
                        Adres URL wyświetlany poza godzinami emisji slajdów *
                      </label>
                      <input
                        type="url"
                        value={offHoursCfg.url || ''}
                        onChange={(e) => updateOffHours({ url: e.target.value })}
                        placeholder="https://twojaszkola.pl/ekran-nocny"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-200 font-mono focus:outline-none focus:border-amber-400"
                      />
                    </div>
                    <div className="lg:col-span-4">
                      <label className="block text-slate-300 font-medium mb-1">Nazwa ekranu (opcjonalnie)</label>
                      <input
                        type="text"
                        maxLength={140}
                        value={offHoursCfg.title || ''}
                        onChange={(e) => updateOffHours({ title: e.target.value })}
                        placeholder="np. Tryb nocny"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  </div>

                  {offHoursUrlEmbedSuggestion && (
                    <button
                      type="button"
                      onClick={() => updateOffHours({ url: offHoursUrlEmbedSuggestion.embedUrl })}
                      className="w-full p-2.5 rounded-lg bg-emerald-950/50 hover:bg-emerald-900/60 border border-emerald-700/70 text-emerald-200 text-left flex items-center gap-2 cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-[11px] font-medium">{offHoursUrlEmbedSuggestion.label}</span>
                    </button>
                  )}

                  {isSafeHttpUrl(offHoursCfg.url) && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            const nextOpen = !offHoursShowUrlTest;
                            setOffHoursShowUrlTest(nextOpen);
                            if (nextOpen && offHoursCfg.url) {
                              void runUrlEmbedCheck(offHoursCfg.url, 'offHours');
                            }
                          }}
                          className="text-[11px] text-amber-300 hover:underline flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{offHoursShowUrlTest ? 'Ukryj podgląd URL' : 'Przetestuj osadzanie URL poniżej'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => offHoursCfg.url && void runUrlEmbedCheck(offHoursCfg.url, 'offHours')}
                          disabled={offHoursUrlCheck.loading}
                          className="text-[11px] text-sky-300 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          {offHoursUrlCheck.loading ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Globe className="w-3.5 h-3.5" />
                          )}
                          <span>Sprawdź nagłówki strony</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewSlide({
                              id: '__off_hours_url_preview__',
                              title: offHoursCfg.title || 'Ekran po godzinach',
                              type: 'url',
                              enabled: true,
                              durationSeconds: 60,
                              url: offHoursCfg.url,
                            });
                            setPreviewPdfPage(1);
                          }}
                          className="text-[11px] text-slate-300 hover:text-white flex items-center gap-1 cursor-pointer"
                        >
                          <MonitorPlay className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Pełny podgląd w oknie</span>
                        </button>
                      </div>

                      {typeof window !== 'undefined' &&
                        window.location.protocol === 'https:' &&
                        offHoursCfg.url?.trim().toLowerCase().startsWith('http://') && (
                          <div className="p-2.5 rounded-lg bg-amber-950/60 border border-amber-700/80 text-[11px] text-amber-200 flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                            <span>
                              Panel działa po HTTPS, a podany adres zaczyna się od http:// — przeglądarka może zablokować zawartość mieszaną (Mixed Content).
                            </span>
                          </div>
                        )}

                      {!offHoursUrlCheck.loading &&
                        offHoursUrlCheck.checkedUrl === offHoursCfg.url?.trim() &&
                        offHoursUrlCheck.reason && (
                          <div
                            className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${
                              offHoursUrlCheck.embeddable === false
                                ? 'bg-rose-950/60 border-rose-700/80 text-rose-200'
                                : 'bg-emerald-950/40 border-emerald-700/70 text-emerald-200'
                            }`}
                          >
                            {offHoursUrlCheck.embeddable === false ? (
                              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            ) : (
                              <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                            )}
                            <span>{offHoursUrlCheck.reason}</span>
                          </div>
                        )}

                      {offHoursShowUrlTest && (
                        <div className="rounded-lg border border-slate-700 bg-slate-950 overflow-hidden h-44">
                          <iframe
                            src={offHoursCfg.url}
                            title="Podgląd URL po godzinach"
                            sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
                            referrerPolicy="no-referrer"
                            className="w-full h-full border-0 bg-white"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Row 4: Clock bar toggle on off-hours screen */}
              {(offHoursCfg.mode === 'file' || offHoursCfg.mode === 'url') && (
                <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={offHoursCfg.showClockBar !== false}
                    onChange={(e) => updateOffHours({ showClockBar: e.target.checked })}
                    className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-400 focus:ring-0"
                  />
                  <span>Pokazuj kompaktowy pasek zegara i statusu również na ekranie po godzinach</span>
                </label>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Priority / Special TV Schedules (e.g., Wywiadówki, Konsultacje, Dzień Otwarty) */}
      <section
        aria-labelledby="tv-special-schedules-heading"
        className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div className="min-w-0">
            <h3
              id="tv-special-schedules-heading"
              className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2"
            >
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Harmonogramy priorytetowe / specjalne (np. Dzień wywiadówek)</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              W wybranych godzinach „od–do” włączony harmonogram specjalny automatycznie przejmuje ekran TV (również poza zwykłymi godzinami emisji). Możesz go wyłączyć przełącznikiem bez usuwania, zmodyfikować i wykorzystać ponownie w innym terminie.
            </p>
          </div>

          <button
            type="button"
            onClick={openCreateSpecialSchedule}
            className="px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>Dodaj harmonogram specjalny</span>
          </button>
        </div>

        {specialSchedulesList.length === 0 ? (
          <div className="p-5 rounded-xl bg-slate-900/50 border border-dashed border-slate-700/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
            <div className="space-y-1 text-center sm:text-left">
              <div className="font-semibold text-slate-200">
                Brak zapisanych harmonogramów priorytetowych
              </div>
              <p className="text-slate-400">
                Utwórz osobny zestaw slajdów np. na wywiadówki (rozpiska sal i nauczycieli), dni otwarte lub konsultacje — włączaj go jednym przełącznikiem kiedy potrzebujesz.
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateSpecialSchedule}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
            >
              Utwórz pierwszy harmonogram
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {specialSchedulesList.map((sch, idx) => {
              const spStatus: SpecialScheduleStatus = getSpecialScheduleStatus(sch, nowTick);
              const spActiveSlides = (sch.slides || []).filter(
                (sl) => getSlideScheduleStatus(sl, nowTick) === 'active'
              );
              const spTotalSec = spActiveSlides.reduce(
                (acc, sl) => acc + getSlideTotalDuration(sl),
                0
              );
              const isLiveNow = activeSpecialMatch?.schedule.id === sch.id;
              const modeLabel =
                sch.displayMode === 'slides_only'
                  ? 'Tylko slajdy'
                  : sch.displayMode === 'interleaved'
                  ? 'Naprzemiennie z dzwonkami'
                  : 'Slajdy + pasek zegara';

              return (
                <div
                  key={sch.id}
                  className={`p-4 rounded-xl border transition-colors ${
                    isLiveNow
                      ? 'bg-emerald-950/30 border-emerald-500/60'
                      : sch.enabled
                      ? 'bg-slate-900/75 border-slate-700/80'
                      : 'bg-slate-950/60 border-slate-800 opacity-85'
                  }`}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    {/* Left: ON/OFF Switch + Name + Range + Slides summary */}
                    <div className="flex items-start gap-3.5 min-w-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={sch.enabled}
                        aria-label={
                          sch.enabled
                            ? `Wyłącz harmonogram ${sch.name}`
                            : `Włącz harmonogram ${sch.name}`
                        }
                        title={
                          sch.enabled
                            ? 'Wyłącz harmonogram (pozostanie zapisany do późniejszego użycia)'
                            : 'Włącz harmonogram'
                        }
                        onClick={() => handleToggleSpecialScheduleEnabled(sch.id)}
                        className={`mt-0.5 relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                          sch.enabled
                            ? 'bg-emerald-500 border-emerald-400'
                            : 'bg-slate-800 border-slate-600'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                            sch.enabled ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>

                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-white truncate max-w-xs sm:max-w-md">
                            {sch.name}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                              isLiveNow
                                ? 'bg-emerald-500/20 border border-emerald-500/50 text-emerald-300'
                                : spStatus === 'active'
                                ? 'bg-amber-500/20 border border-amber-500/50 text-amber-300'
                                : spStatus === 'scheduled'
                                ? 'bg-sky-950/70 border border-sky-700/70 text-sky-300'
                                : spStatus === 'expired'
                                ? 'bg-amber-950/70 border border-amber-700/70 text-amber-300'
                                : 'bg-slate-800 border border-slate-700 text-slate-400'
                            }`}
                          >
                            {isLiveNow
                              ? 'Aktywny teraz (Priorytet)'
                              : spStatus === 'active'
                              ? 'W godzinach (dodaj slajdy / wyższy priorytet aktywny)'
                              : spStatus === 'scheduled'
                              ? 'Zaplanowany'
                              : spStatus === 'expired'
                              ? 'Zakończony'
                              : 'Wyłączony (zapisany)'}
                          </span>
                          {sch.enabled && (sch.slides || []).length === 0 && (
                            <span className="px-2 py-0.5 rounded bg-rose-950/70 border border-rose-700/70 text-rose-300 text-[11px] font-medium">
                              Brak slajdów
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300 font-mono tabular-nums">
                          <span>
                            Od: <strong className="text-amber-300">{sch.startAt.replace('T', ' ')}</strong>
                          </span>
                          <span aria-hidden="true">→</span>
                          <span>
                            Do: <strong className="text-amber-300">{sch.endAt.replace('T', ' ')}</strong>
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-400">
                          <span>{modeLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Slajdów w harmonogramie:{' '}
                            <strong className="text-slate-200">{(sch.slides || []).length}</strong>
                            {spTotalSec > 0 ? ` (${formatDurationSeconds(spTotalSec)})` : ''}
                          </span>
                          {(sch.slides || []).length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-md text-slate-300">
                                {(sch.slides || []).map((s) => s.title).join(', ')}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right: Quick reuse / order / edit / delete */}
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {(spStatus === 'expired' || !sch.enabled) && (
                        <button
                          type="button"
                          onClick={() => handleReuseSpecialToday(sch)}
                          title="Ustaw datę na dzisiejszy dzień (zachowując godziny) i włącz harmonogram"
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-emerald-950/60 border border-slate-700 hover:border-emerald-600/70 text-[11px] font-medium text-emerald-300 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Calendar className="w-3.5 h-3.5" />
                          <span>Użyj dziś (te same godz.)</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openEditSpecialSchedule(sch)}
                        className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-100 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-amber-400" />
                        <span>Edytuj i slajdy</span>
                      </button>

                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveSpecialSchedule(idx, -1)}
                        title="Wyższy priorytet (przesuń w górę)"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={idx >= specialSchedulesList.length - 1}
                        onClick={() => handleMoveSpecialSchedule(idx, 1)}
                        title="Niższy priorytet (przesuń w dół)"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>

                      {confirmDeleteSpecialId === sch.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteSpecialSchedule(sch.id)}
                            className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            Usuń
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSpecialId(null)}
                            className="p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSpecialId(sch.id)}
                          title="Usuń harmonogram na stałe"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-800 text-slate-400 hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Main 2-Column Workspace: Left Creator + Right Playlist Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Add New Slide (5 cols) */}
        <div className="lg:col-span-5 min-w-0 bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-700/60">
            <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
              <Plus className="w-4 h-4 text-amber-400" />
              <span>Dodaj Element do Pokazu</span>
            </h3>
          </div>

          {/* Segmented Creator Type Selector */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-900 border border-slate-700/80 text-xs">
            <button
              type="button"
              onClick={() => {
                setCreatorKind('file');
                setFormError(null);
              }}
              className={`py-2 px-2 rounded-md font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                creatorKind === 'file'
                  ? 'bg-amber-400 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5 shrink-0" />
              <span>Zdjęcie / PDF</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatorKind('url');
                setFormError(null);
              }}
              className={`py-2 px-2 rounded-md font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                creatorKind === 'url'
                  ? 'bg-amber-400 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0" />
              <span>Adres URL</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatorKind('announcement');
                setFormError(null);
              }}
              className={`py-2 px-2 rounded-md font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                creatorKind === 'announcement'
                  ? 'bg-amber-400 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Megaphone className="w-3.5 h-3.5 shrink-0" />
              <span>Komunikat</span>
            </button>
          </div>

          {formError && (
            <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/80 text-xs text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <form onSubmit={handleAddSlide} className="space-y-3.5 text-xs">
            {/* Kind 1: File (Image or PDF) */}
            {creatorKind === 'file' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">
                    Plik graficzny lub dokument PDF *
                  </label>
                  <label className="flex flex-col items-center justify-center gap-2 p-4 rounded-lg border border-dashed border-slate-600 bg-slate-900/70 hover:border-amber-400/70 hover:bg-slate-900 transition-colors cursor-pointer text-center">
                    <Upload className="w-5 h-5 text-amber-400" />
                    <span className="text-slate-200 font-medium break-all">
                      {selectedFile ? selectedFile.name : 'Kliknij, aby wybrać zdjęcie lub plik PDF'}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      JPG, PNG, WEBP, GIF lub wielostronicowy PDF (maks. 35 MB)
                    </span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,application/pdf,image/*"
                      onChange={(e) => void handleFileSelected(e.target.files?.[0] || null)}
                      className="hidden"
                    />
                  </label>
                </div>

                {selectedFile &&
                  (selectedFile.type === 'application/pdf' ||
                    selectedFile.name.toLowerCase().endsWith('.pdf')) && (
                    <div className="p-3 rounded-lg bg-sky-950/40 border border-sky-700/60 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sky-200 font-semibold flex items-center gap-1.5">
                          <FileText className="w-3.5 h-3.5 text-sky-400" />
                          {isAnalyzingFile
                            ? 'Liczenie stron dokumentu PDF...'
                            : `Wykryto ${detectedPdfPages} ${
                                detectedPdfPages === 1
                                  ? 'stronę'
                                  : detectedPdfPages < 5
                                  ? 'strony'
                                  : 'stron'
                              } PDF`}
                        </span>
                        <span className="font-mono text-amber-300 tabular-nums font-bold">
                          Łącznie: {formatDurationSeconds(detectedPdfPages * (slideDuration || 10))}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-300">
                        Każda strona PDF wyświetli się jako osobny slajd przez ustawiony czas pojedynczego slajdu ({slideDuration || 10} s).
                      </p>
                      <div className="flex items-center gap-2 pt-0.5">
                        <label className="text-[11px] text-slate-400">Liczba stron do emisji:</label>
                        <NumericDurationInput
                          min={1}
                          max={500}
                          fallback={1}
                          value={detectedPdfPages}
                          onChangeValue={setDetectedPdfPages}
                          className="w-20 px-2 py-1 bg-slate-950 border border-slate-700 rounded text-slate-100 font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  )}

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Dopasowanie na ekranie</label>
                  <select
                    value={slideFitMode}
                    onChange={(e) => setSlideFitMode(e.target.value as TvSlideFitMode)}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                  >
                    <option value="contain">Dopasuj do wysokości/szerokości (bez przycinania)</option>
                    <option value="cover">Wypełnij cały ekran (przytnij krawędzie)</option>
                  </select>
                </div>
              </div>
            )}

            {/* Kind 2: URL */}
            {creatorKind === 'url' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">
                    Adres URL strony WWW lub prezentacji *
                  </label>
                  <input
                    type="url"
                    required
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      setCreatorUrlCheck({ loading: false });
                    }}
                    placeholder="https://twojaszkola.pl/plan-zajec"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-200 font-mono focus:outline-none focus:border-amber-400"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    Strona zostanie osadzona w pełnoekranowej ramce na TV (wymagany brak blokady X-Frame-Options / CSP frame-ancestors po stronie serwera docelowego).
                  </p>
                </div>

                {urlEmbedSuggestion && (
                  <button
                    type="button"
                    onClick={() => setUrlInput(urlEmbedSuggestion.embedUrl)}
                    className="w-full p-2.5 rounded-lg bg-emerald-950/50 hover:bg-emerald-900/60 border border-emerald-700/70 text-emerald-200 text-left flex items-center gap-2 cursor-pointer transition-colors"
                  >
                    <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="text-[11px] font-medium">{urlEmbedSuggestion.label}</span>
                  </button>
                )}

                {isSafeHttpUrl(urlInput) && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          const nextOpen = !showUrlTestFrame;
                          setShowUrlTestFrame(nextOpen);
                          if (nextOpen) {
                            void runUrlEmbedCheck(urlInput, 'creator');
                          }
                        }}
                        className="text-[11px] text-amber-300 hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{showUrlTestFrame ? 'Ukryj testowy podgląd URL' : 'Przetestuj osadzanie URL poniżej'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void runUrlEmbedCheck(urlInput, 'creator')}
                        disabled={creatorUrlCheck.loading}
                        className="text-[11px] text-sky-300 hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-60"
                      >
                        {creatorUrlCheck.loading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Globe className="w-3.5 h-3.5" />
                        )}
                        <span>Sprawdź nagłówki strony</span>
                      </button>
                    </div>

                    {!creatorUrlCheck.loading &&
                      creatorUrlCheck.checkedUrl === urlInput.trim() &&
                      creatorUrlCheck.reason && (
                        <div
                          className={`p-2.5 rounded-lg border text-[11px] flex items-start gap-2 ${
                            creatorUrlCheck.embeddable === false
                              ? 'bg-rose-950/60 border-rose-700/80 text-rose-200'
                              : 'bg-emerald-950/40 border-emerald-700/70 text-emerald-200'
                          }`}
                        >
                          {creatorUrlCheck.embeddable === false ? (
                            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                          ) : (
                            <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                          )}
                          <span>{creatorUrlCheck.reason}</span>
                        </div>
                      )}

                    {showUrlTestFrame && (
                      <div className="rounded-lg border border-slate-700 bg-slate-950 overflow-hidden h-44">
                        <iframe
                          src={urlInput}
                          title="Test osadzania URL"
                          sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
                          referrerPolicy="no-referrer"
                          className="w-full h-full border-0 bg-white"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Kind 3: School Announcement Slide */}
            {creatorKind === 'announcement' && (
              <div className="space-y-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Nagłówek komunikatu *</label>
                  <input
                    type="text"
                    maxLength={160}
                    value={textTitleInput}
                    onChange={(e) => setTextTitleInput(e.target.value)}
                    placeholder="np. Zebranie z Rodzicami — Czwartek 17:00"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Treść ogłoszenia</label>
                  <textarea
                    rows={3}
                    maxLength={1200}
                    value={textBodyInput}
                    onChange={(e) => setTextBodyInput(e.target.value)}
                    placeholder="np. Zapraszamy wszystkich rodziców klas 1–4 do auli szkolnej na spotkanie organizacyjne."
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Styl wizualny tablicy</label>
                  <select
                    value={textThemeInput}
                    onChange={(e) => setTextThemeInput(e.target.value as TvAnnouncementTheme)}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                  >
                    {ANNOUNCEMENT_THEMES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Common Fields: Title & Duration */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div className="sm:col-span-2">
                <label className="block text-slate-300 font-medium mb-1">Nazwa robocza na liście</label>
                <input
                  type="text"
                  maxLength={140}
                  value={slideTitle}
                  onChange={(e) => setSlideTitle(e.target.value)}
                  placeholder="np. Plakat Konkursowy"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  {creatorKind === 'file' &&
                  selectedFile &&
                  (selectedFile.type === 'application/pdf' ||
                    selectedFile.name.toLowerCase().endsWith('.pdf'))
                    ? 'Czas 1 strony (s)'
                    : 'Czas slajdu (s)'}
                </label>
                <NumericDurationInput
                  min={2}
                  max={3600}
                  fallback={10}
                  required
                  value={slideDuration}
                  onChangeValue={setSlideDuration}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums focus:outline-none focus:border-amber-400"
                />
              </div>
            </div>

            {/* Publication Window: Start & End Date + Time */}
            <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-700/70 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-amber-400" />
                  <span>Okno publikacji (opcjonalne)</span>
                </span>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => applyQuickEndPreset(24)}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    +24h
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickEndPreset(24 * 7)}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    +7 dni
                  </button>
                  {(publishStart || publishEnd) && (
                    <button
                      type="button"
                      onClick={() => {
                        setPublishStart('');
                        setPublishEnd('');
                      }}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-rose-950 text-rose-300 cursor-pointer"
                    >
                      Wyczyść
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="min-w-0">
                  <label className="block text-[11px] text-slate-400 mb-1">Początek publikacji</label>
                  <input
                    type="datetime-local"
                    value={publishStart}
                    onChange={(e) => setPublishStart(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-200 font-mono text-[11px] focus:outline-none focus:border-amber-400"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-[11px] text-slate-400 mb-1">Koniec publikacji</label>
                  <input
                    type="datetime-local"
                    value={publishEnd}
                    onChange={(e) => setPublishEnd(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-200 font-mono text-[11px] focus:outline-none focus:border-amber-400"
                  />
                </div>
              </div>
              <p className="text-[10px] text-slate-400">
                Puste pola oznaczają publikację bezterminową od momentu dodania.
              </p>
            </div>

            <button
              type="submit"
              disabled={isUploading || isAnalyzingFile}
              className="w-full py-2.5 px-4 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-semibold text-xs transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-sm"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Przesyłanie i zapisywanie...</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>Dodaj do pętli pokazu TV</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Right: Playlist Queue (7 cols) */}
        <div className="lg:col-span-7 min-w-0 bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Kolejka Slajdów w Pętli ({slideshow.slides.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Wszystkie aktywne slajdy odtwarzają się automatycznie w pętli zgodnie z kolejnością
              </p>
            </div>

            {/* Filter Segmented Control */}
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-700/80 text-[11px]">
              {(
                [
                  { id: 'all', label: `Wszystkie (${playlistStats.totalSlides})` },
                  { id: 'active', label: `Aktywne (${playlistStats.activeCount})` },
                  { id: 'scheduled', label: `Zaplanowane (${playlistStats.scheduledCount})` },
                  { id: 'expired', label: `Wygasłe (${playlistStats.expiredCount})` },
                ] as { id: FilterMode; label: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilterMode(f.id)}
                  className={`px-2.5 py-1 rounded transition-colors cursor-pointer whitespace-nowrap ${
                    filterMode === f.id
                      ? 'bg-amber-400 text-slate-950 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {filteredSlides.length === 0 ? (
            <div className="p-8 rounded-xl bg-slate-900/50 border border-slate-700/50 text-center space-y-2">
              <Tv className="w-8 h-8 text-slate-500 mx-auto" />
              <div className="text-sm font-semibold text-slate-200">
                {slideshow.slides.length === 0
                  ? 'Brak slajdów w pokazie TV'
                  : 'Brak slajdów spełniających wybrany filtr'}
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {slideshow.slides.length === 0
                  ? 'Dodaj pierwsze zdjęcie, wielostronicowy plik PDF, adres strony WWW lub szkolne ogłoszenie po lewej stronie.'
                  : 'Zmień filtr powyżej, aby zobaczyć pozostałe slajdy.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredSlides.map((slide) => {
                const realIdx = slideshow.slides.findIndex((s) => s.id === slide.id);
                const schedStatus = getSlideScheduleStatus(slide, nowTick);
                const totalDur = getSlideTotalDuration(slide);
                const isPinned = slideshow.pinnedSlideId === slide.id;

                return (
                  <div
                    key={slide.id}
                    className={`p-3.5 rounded-xl border transition-colors ${
                      isPinned
                        ? 'bg-amber-500/10 border-amber-500/60'
                        : schedStatus === 'active'
                        ? 'bg-slate-900/75 border-slate-700/80'
                        : 'bg-slate-950/60 border-slate-800 opacity-80'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      {/* Left: Thumbnail & Metadata */}
                      <div className="flex items-start gap-3 min-w-0">
                        {/* Thumbnail Box */}
                        <div className="w-16 h-12 rounded-lg bg-slate-950 border border-slate-700/80 flex items-center justify-center overflow-hidden shrink-0">
                          {slide.type === 'image' && slide.mediaUrl ? (
                            <img
                              src={slide.mediaUrl}
                              alt={slide.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : slide.type === 'pdf' ? (
                            <div className="flex flex-col items-center justify-center text-sky-400">
                              <FileText className="w-4 h-4" />
                              <span className="text-[10px] font-mono font-bold tabular-nums">
                                {slide.pageCount || 1} str.
                              </span>
                            </div>
                          ) : slide.type === 'url' ? (
                            <Globe className="w-5 h-5 text-emerald-400" />
                          ) : (
                            <Megaphone className="w-5 h-5 text-amber-400" />
                          )}
                        </div>

                        {/* Title + Clean Unboxed Metadata */}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="font-bold text-sm text-white truncate max-w-[280px] sm:max-w-xs">
                              {slide.title}
                            </span>
                            {isPinned && (
                              <span className="text-[11px] font-semibold text-amber-300 flex items-center gap-1">
                                <Pin className="w-3 h-3" /> Przypięty
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 tabular-nums">
                            <span className="text-slate-300 font-medium">
                              {slide.type === 'image'
                                ? 'Obraz'
                                : slide.type === 'pdf'
                                ? `PDF (${slide.pageCount || 1} str.)`
                                : slide.type === 'url'
                                ? 'Strona WWW'
                                : 'Komunikat'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-amber-300 font-mono">
                              {slide.type === 'pdf' && (slide.pageCount || 1) > 1
                                ? `${slide.durationSeconds} s/str. = ${formatDurationSeconds(totalDur)} łącznie`
                                : formatDurationSeconds(slide.durationSeconds)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                schedStatus === 'active'
                                  ? 'text-emerald-400 font-semibold'
                                  : schedStatus === 'scheduled'
                                  ? 'text-sky-300 font-semibold'
                                  : schedStatus === 'expired'
                                  ? 'text-rose-400 font-semibold'
                                  : 'text-slate-500 font-semibold'
                              }
                            >
                              {schedStatus === 'active'
                                ? 'Aktywny teraz'
                                : schedStatus === 'scheduled'
                                ? 'Zaplanowany'
                                : schedStatus === 'expired'
                                ? 'Wygasł'
                                : 'Wyłączony'}
                            </span>
                          </div>

                          {(slide.publishStart || slide.publishEnd || slide.url) && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 font-mono">
                              {slide.publishStart && (
                                <span>Od: {slide.publishStart.replace('T', ' ')}</span>
                              )}
                              {slide.publishStart && slide.publishEnd && <span aria-hidden="true">·</span>}
                              {slide.publishEnd && (
                                <span>Do: {slide.publishEnd.replace('T', ' ')}</span>
                              )}
                              {slide.type === 'url' && slide.url && (
                                <span className="truncate max-w-[280px] text-slate-400" title={slide.url}>
                                  {slide.url}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Right: Controls */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleSlideEnabled(slide.id)}
                          title={slide.enabled ? 'Wyłącz slajd' : 'Włącz slajd'}
                          className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer transition-colors ${
                            slide.enabled
                              ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300 hover:bg-emerald-900/60'
                              : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-white'
                          }`}
                        >
                          {slide.enabled ? 'Wł.' : 'Wył.'}
                        </button>

                        <button
                          type="button"
                          onClick={() => handlePinSlide(slide.id)}
                          title={isPinned ? 'Odepnij z ekranu TV' : 'Pokaż teraz na wszystkich TV'}
                          className={`p-1.5 rounded-lg border cursor-pointer transition-colors ${
                            isPinned
                              ? 'bg-amber-400 text-slate-950 border-amber-400'
                              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300'
                          }`}
                        >
                          {isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPreviewSlide(slide);
                            setPreviewPdfPage(1);
                          }}
                          title="Podgląd slajdu"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setFormError(null);
                            setEditingSlide({ ...slide });
                          }}
                          title="Edytuj czas, daty i treść"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5 text-amber-400" />
                        </button>

                        <button
                          type="button"
                          disabled={realIdx <= 0}
                          onClick={() => handleMoveSlide(realIdx, -1)}
                          title="Przesuń w górę"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          disabled={realIdx < 0 || realIdx >= slideshow.slides.length - 1}
                          onClick={() => handleMoveSlide(realIdx, 1)}
                          title="Przesuń w dół"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDuplicateSlide(slide)}
                          title="Duplikuj slajd"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>

                        {confirmDeleteId === slide.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDeleteSlide(slide.id)}
                              className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Usuń
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="p-1 rounded bg-slate-800 text-slate-300 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(slide.id)}
                            title="Usuń slajd"
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 hover:border-rose-800 text-slate-400 hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Playlist Loop Preview Section */}
      <section
        aria-labelledby="tv-playlist-preview-heading"
        className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div>
            <h3
              id="tv-playlist-preview-heading"
              className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2"
            >
              <ListOrdered className="w-4 h-4 text-amber-400 shrink-0" />
              <span>Podgląd listy odtwarzania</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Miniatury plików (PDF strona po stronie, zdjęcia) oraz lista adresów URL w dokładnej kolejności zaplanowanej pętli TV
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
            {!slideshow.enabled ? (
              <span className="text-slate-400 font-medium">
                Pokaz wyłączony — na TV wyświetla się wyłącznie ekran dzwonków
              </span>
            ) : playlistPreviewData.display.pinnedActive ? (
              <span className="text-amber-300 font-semibold">
                Tryb przypiętego slajdu · {playlistPreviewData.display.items.length}{' '}
                {playlistPreviewData.display.items.length === 1 ? 'ekran' : 'ekranów'} (
                {formatDurationSeconds(playlistPreviewData.display.totalLoopSeconds)})
              </span>
            ) : playlistPreviewData.display.activeSpecialSchedule ? (
              <span className="text-emerald-300 font-semibold flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Harmonogram priorytetowy „{playlistPreviewData.display.activeSpecialSchedule.name}” ·{' '}
                  {playlistPreviewData.display.items.length}{' '}
                  {playlistPreviewData.display.items.length === 1 ? 'ekran' : 'ekranów'} (
                  {formatDurationSeconds(playlistPreviewData.display.totalLoopSeconds)})
                </span>
              </span>
            ) : slideshow.displayMode === 'bells_only' ? (
              <span className="text-slate-400 font-medium">
                Tryb tylko dzwonków — na TV wyświetla się wyłącznie ekran dzwonków
              </span>
            ) : playlistPreviewData.isPausedByOffHours ? (
              <span className="text-indigo-300 font-semibold flex items-center gap-1.5">
                <Moon className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Poza harmonogramem ({activeDaysSummary},{' '}
                  {(slideshow.activeFromTime || '07:00') === (slideshow.activeToTime || '18:00')
                    ? 'cała doba'
                    : `${slideshow.activeFromTime || '07:00'}–${slideshow.activeToTime || '18:00'}`}
                  ) · aktywny ekran zastępczy (
                  {offHoursCfg.mode === 'file' && offHoursCfg.mediaUrl
                    ? offHoursCfg.mediaType === 'pdf'
                      ? 'Plik PDF'
                      : 'Grafika'
                    : offHoursCfg.mode === 'url' && isSafeHttpUrl(offHoursCfg.url)
                    ? 'Strona WWW'
                    : 'Ekran dzwonków'}
                  )
                </span>
              </span>
            ) : playlistPreviewData.isPausedByPeriod ? (
              <span className="text-sky-300 font-semibold">
                Wstrzymany na czas lekcji · Zaplanowana pętla:{' '}
                {playlistPreviewData.display.items.length} ekranów (
                {formatDurationSeconds(playlistPreviewData.display.totalLoopSeconds)})
              </span>
            ) : playlistPreviewData.display.items.length > 0 ? (
              <span className="text-emerald-300 font-semibold">
                Aktywna kolejka · {playlistPreviewData.display.items.length}{' '}
                {playlistPreviewData.display.items.length === 1
                  ? 'ekran'
                  : playlistPreviewData.display.items.length < 5
                  ? 'ekrany'
                  : 'ekranów'}{' '}
                ({formatDurationSeconds(playlistPreviewData.display.totalLoopSeconds)})
              </span>
            ) : (
              <span className="text-slate-400">Brak aktywnych elementów w kolejce</span>
            )}
          </div>
        </div>

        {playlistPreviewData.display.items.length === 0 ? (
          <div className="p-6 rounded-xl bg-slate-900/50 border border-slate-700/50 text-center space-y-1.5">
            <MonitorPlay className="w-7 h-7 text-slate-500 mx-auto" />
            <div className="text-xs font-semibold text-slate-200">
              {!slideshow.enabled || slideshow.displayMode === 'bells_only'
                ? 'Pokaz slajdów jest obecnie wyłączony w ustawieniach powyżej'
                : 'Kolejka odtwarzania jest obecnie pusta'}
            </div>
            <p className="text-[11px] text-slate-400 max-w-lg mx-auto">
              Dodaj i aktywuj zdjęcia, dokumenty PDF, adresy URL lub komunikaty, aby zobaczyć tutaj podgląd ich kolejności i miniatur w pętli TV.
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Visual Thumbnail Strip in Planned Loop Order */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-200">
                  Kolejność wyświetlania w pętli ({playlistPreviewData.display.items.length})
                </span>
                {playlistPreviewData.display.items.length > 24 && (
                  <button
                    type="button"
                    onClick={() => setShowAllPreviewItems((prev) => !prev)}
                    className="text-[11px] text-amber-300 hover:underline cursor-pointer"
                  >
                    {showAllPreviewItems
                      ? 'Zwiń do pierwszych 24 ekranów'
                      : `Pokaż wszystkie ${playlistPreviewData.display.items.length} ekranów`}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
                {(showAllPreviewItems
                  ? playlistPreviewData.display.items
                  : playlistPreviewData.display.items.slice(0, 24)
                ).map((item, idx) => {
                  const pos = idx + 1;

                  if (item.kind === 'bells') {
                    return (
                      <div
                        key={item.key}
                        className="rounded-lg bg-slate-900/80 border border-amber-500/40 overflow-hidden flex flex-col"
                      >
                        <div className="aspect-video bg-slate-950 relative flex flex-col items-center justify-center gap-1.5 border-b border-slate-800 p-2 text-center">
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-950/90 border border-slate-700/80 text-[10px] font-mono font-bold text-amber-300 tabular-nums">
                            #{pos}
                          </span>
                          <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-950/90 border border-slate-700/80 text-[10px] font-mono text-slate-200 tabular-nums">
                            {item.durationSeconds} s
                          </span>
                          <Bell className="w-6 h-6 text-amber-400" />
                          <span className="text-[10px] font-semibold text-amber-200">
                            Ekran dzwonków
                          </span>
                        </div>
                        <div className="p-2 space-y-0.5">
                          <div className="text-[11px] font-semibold text-white truncate">
                            Zegar i harmonogram
                          </div>
                          <div className="text-[10px] text-slate-400 tabular-nums truncate">
                            Plansza TV · {formatDurationSeconds(item.durationSeconds)}
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const slide = item.slide;
                  if (!slide) return null;
                  const theme =
                    ANNOUNCEMENT_THEMES.find((t) => t.id === slide.textTheme) ||
                    ANNOUNCEMENT_THEMES[0];
                  const safeHostname = (() => {
                    if (slide.type !== 'url' || !slide.url) return '';
                    try {
                      return new URL(slide.url).hostname;
                    } catch {
                      return slide.url;
                    }
                  })();

                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setPreviewSlide(slide);
                        setPreviewPdfPage(item.pageNumber || 1);
                      }}
                      title={`Podgląd: ${slide.title}`}
                      className="group text-left rounded-lg bg-slate-900/80 border border-slate-700/80 hover:border-amber-400/70 overflow-hidden flex flex-col transition-colors cursor-pointer"
                    >
                      <div className="w-full aspect-video bg-slate-950 relative flex items-center justify-center overflow-hidden border-b border-slate-800">
                        <span className="absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded bg-slate-950/90 border border-slate-700/80 text-[10px] font-mono font-bold text-amber-300 tabular-nums">
                          #{pos}
                        </span>
                        <span className="absolute top-1.5 right-1.5 z-10 px-1.5 py-0.5 rounded bg-slate-950/90 border border-slate-700/80 text-[10px] font-mono text-slate-200 tabular-nums">
                          {item.durationSeconds} s
                        </span>

                        {slide.type === 'image' && slide.mediaUrl && (
                          <img
                            src={slide.mediaUrl}
                            alt={slide.title}
                            referrerPolicy="no-referrer"
                            className={`w-full h-full transition-transform duration-300 group-hover:scale-105 ${
                              slide.fitMode === 'cover' ? 'object-cover' : 'object-contain'
                            }`}
                          />
                        )}

                        {slide.type === 'pdf' && slide.mediaUrl && (
                          <>
                            <PdfSlideCanvas
                              url={slide.mediaUrl}
                              pageNumber={item.pageNumber || 1}
                              fitMode={slide.fitMode}
                              compact
                              className="w-full h-full"
                            />
                            <span className="absolute bottom-1.5 right-1.5 z-10 px-1.5 py-0.5 rounded bg-slate-950/90 border border-sky-700/70 text-[10px] font-mono text-sky-300 tabular-nums">
                              str. {item.pageNumber || 1}/{item.totalPages || 1}
                            </span>
                          </>
                        )}

                        {slide.type === 'url' && (
                          <div className="w-full h-full flex flex-col items-center justify-center gap-1 px-2 text-center bg-emerald-950/20">
                            <Globe className="w-5 h-5 text-emerald-400 shrink-0" />
                            <span className="text-[10px] font-mono text-emerald-200 truncate max-w-full">
                              {safeHostname}
                            </span>
                          </div>
                        )}

                        {slide.type === 'announcement' && (
                          <div
                            className={`w-full h-full p-2.5 flex flex-col items-center justify-center text-center gap-1 ${theme.bg}`}
                          >
                            <Megaphone className={`w-4 h-4 shrink-0 ${theme.accent}`} />
                            <span className="text-[10px] font-bold text-white line-clamp-2 leading-tight">
                              {slide.textTitle || slide.title}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="p-2 w-full space-y-0.5">
                        <div className="text-[11px] font-semibold text-white truncate group-hover:text-amber-200">
                          {slide.title}
                        </div>
                        <div className="text-[10px] text-slate-400 tabular-nums truncate">
                          {slide.type === 'pdf'
                            ? `PDF str. ${item.pageNumber || 1}/${item.totalPages || 1}`
                            : slide.type === 'image'
                            ? 'Zdjęcie'
                            : slide.type === 'url'
                            ? 'Adres URL'
                            : 'Komunikat'}{' '}
                          · {formatDurationSeconds(item.durationSeconds)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Ordered List of URLs in the Planned Loop */}
            <div className="pt-3 border-t border-slate-700/60 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Adresy URL w kolejności pętli ({playlistPreviewData.urlItems.length})</span>
                </h4>
              </div>

              {playlistPreviewData.urlItems.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Brak aktywnych adresów URL w zaplanowanej kolejce odtwarzania.
                </p>
              ) : (
                <ol className="space-y-2">
                  {playlistPreviewData.urlItems.map(({ item, queuePosition }) => {
                    const slide = item.slide;
                    if (!slide || !slide.url) return null;
                    const validUrl = isSafeHttpUrl(slide.url);

                    return (
                      <li
                        key={item.key}
                        className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-700/80 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-700 font-mono text-[11px] font-bold text-amber-300 tabular-nums shrink-0">
                            #{queuePosition}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="font-semibold text-white truncate max-w-xs">
                                {slide.title}
                              </span>
                              <span className="text-[11px] text-amber-300 font-mono tabular-nums">
                                {formatDurationSeconds(item.durationSeconds)}
                              </span>
                              {(slide.publishStart || slide.publishEnd) && (
                                <span className="text-[11px] text-slate-400 font-mono">
                                  {slide.publishStart ? `Od: ${slide.publishStart.replace('T', ' ')}` : ''}
                                  {slide.publishStart && slide.publishEnd ? ' · ' : ''}
                                  {slide.publishEnd ? `Do: ${slide.publishEnd.replace('T', ' ')}` : ''}
                                </span>
                              )}
                            </div>
                            {validUrl ? (
                              <a
                                href={slide.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[11px] font-mono text-emerald-300 hover:text-emerald-200 hover:underline truncate block mt-0.5"
                                title={slide.url}
                              >
                                {slide.url}
                              </a>
                            ) : (
                              <span className="text-[11px] font-mono text-slate-400 truncate block mt-0.5">
                                {slide.url}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setPreviewSlide(slide);
                              setPreviewPdfPage(1);
                            }}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5 text-amber-400" />
                            <span>Podgląd</span>
                          </button>
                          {validUrl && (
                            <a
                              href={slide.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white"
                              title="Otwórz URL w nowej karcie"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Edit Slide Modal */}
      {editingSlide && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[92dvh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-xl p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-amber-400" />
                <span>Edycja slajdu</span>
              </h3>
              <button
                type="button"
                onClick={() => setEditingSlide(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditedSlide} className="space-y-3.5">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Nazwa slajdu</label>
                <input
                  type="text"
                  required
                  maxLength={140}
                  value={editingSlide.title}
                  onChange={(e) => setEditingSlide({ ...editingSlide, title: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">
                    {editingSlide.type === 'pdf'
                      ? 'Czas wyświetlania 1 strony (s)'
                      : 'Czas wyświetlania (s)'}
                  </label>
                  <NumericDurationInput
                    min={2}
                    max={3600}
                    fallback={10}
                    required
                    value={editingSlide.durationSeconds}
                    onChangeValue={(val) =>
                      setEditingSlide({ ...editingSlide, durationSeconds: val })
                    }
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums"
                  />
                </div>

                {editingSlide.type === 'pdf' && (
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">
                      Liczba stron PDF (łącznie: {formatDurationSeconds(getSlideTotalDuration(editingSlide))})
                    </label>
                    <NumericDurationInput
                      min={1}
                      max={500}
                      fallback={1}
                      value={editingSlide.pageCount || 1}
                      onChangeValue={(val) =>
                        setEditingSlide({ ...editingSlide, pageCount: val })
                      }
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100 font-mono tabular-nums"
                    />
                  </div>
                )}

                {(editingSlide.type === 'image' || editingSlide.type === 'pdf') && (
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Dopasowanie</label>
                    <select
                      value={editingSlide.fitMode || 'contain'}
                      onChange={(e) =>
                        setEditingSlide({ ...editingSlide, fitMode: e.target.value as TvSlideFitMode })
                      }
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                    >
                      <option value="contain">Dopasuj do wysokości/szerokości (bez przycinania)</option>
                      <option value="cover">Wypełnij ekran (cover)</option>
                    </select>
                  </div>
                )}
              </div>

              {editingSlide.type === 'url' && (
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Adres URL</label>
                  <input
                    type="url"
                    required
                    value={editingSlide.url || ''}
                    onChange={(e) => setEditingSlide({ ...editingSlide, url: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-amber-200 font-mono"
                  />
                </div>
              )}

              {editingSlide.type === 'announcement' && (
                <>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Nagłówek komunikatu</label>
                    <input
                      type="text"
                      maxLength={160}
                      value={editingSlide.textTitle || ''}
                      onChange={(e) => setEditingSlide({ ...editingSlide, textTitle: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Treść ogłoszenia</label>
                    <textarea
                      rows={3}
                      maxLength={1200}
                      value={editingSlide.textBody || ''}
                      onChange={(e) => setEditingSlide({ ...editingSlide, textBody: e.target.value })}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">Motyw kolorystyczny</label>
                    <select
                      value={editingSlide.textTheme || 'amber'}
                      onChange={(e) =>
                        setEditingSlide({
                          ...editingSlide,
                          textTheme: e.target.value as TvAnnouncementTheme,
                        })
                      }
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-lg text-slate-100"
                    >
                      {ANNOUNCEMENT_THEMES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Początek publikacji</label>
                  <input
                    type="datetime-local"
                    value={editingSlide.publishStart || ''}
                    onChange={(e) =>
                      setEditingSlide({ ...editingSlide, publishStart: e.target.value || null })
                    }
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-slate-100 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Koniec publikacji</label>
                  <input
                    type="datetime-local"
                    value={editingSlide.publishEnd || ''}
                    onChange={(e) =>
                      setEditingSlide({ ...editingSlide, publishEnd: e.target.value || null })
                    }
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-slate-100 font-mono text-[11px]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingSlide(null)}
                  className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  Anuluj
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Zapisz zmiany slajdu</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Live Slide Preview Modal */}
      {previewSlide && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="w-full max-w-6xl h-[88dvh] min-h-[340px] flex flex-col bg-slate-900 border border-slate-700 rounded-xl overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
              <div className="flex items-center gap-2 text-white font-semibold">
                <Eye className="w-4 h-4 text-amber-400" />
                <span>Podgląd slajdu: {previewSlide.title}</span>
                {previewSlide.type === 'pdf' && (
                  <span className="font-mono text-amber-300">
                    (Strona {previewPdfPage}/{previewSlide.pageCount || 1})
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {previewSlide.type === 'pdf' && (previewSlide.pageCount || 1) > 1 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={previewPdfPage <= 1}
                      onClick={() => setPreviewPdfPage((p) => Math.max(1, p - 1))}
                      className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={previewPdfPage >= (previewSlide.pageCount || 1)}
                      onClick={() =>
                        setPreviewPdfPage((p) => Math.min(previewSlide.pageCount || 1, p + 1))
                      }
                      className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {previewSlide.type === 'url' && previewSlide.url && isSafeHttpUrl(previewSlide.url) && (
                  <a
                    href={previewSlide.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Otwórz w nowej karcie</span>
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => setPreviewSlide(null)}
                  className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="relative flex-1 min-h-0 w-full bg-slate-950 flex items-center justify-center overflow-hidden">
              {previewSlide.type === 'image' && previewSlide.mediaUrl && (
                <img
                  src={previewSlide.mediaUrl}
                  alt={previewSlide.title}
                  referrerPolicy="no-referrer"
                  className={`w-full h-full block ${
                    previewSlide.fitMode === 'cover' ? 'object-cover' : 'object-contain'
                  }`}
                />
              )}

              {previewSlide.type === 'pdf' && previewSlide.mediaUrl && (
                <div className="absolute inset-0 w-full h-full">
                  <PdfSlideCanvas
                    url={previewSlide.mediaUrl}
                    pageNumber={previewPdfPage}
                    fitMode={previewSlide.fitMode}
                  />
                </div>
              )}

              {previewSlide.type === 'url' && previewSlide.url && isSafeHttpUrl(previewSlide.url) && (
                <iframe
                  src={previewSlide.url}
                  title={previewSlide.title}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-presentation"
                  referrerPolicy="no-referrer"
                  className="w-full h-full border-0 bg-white"
                />
              )}

              {previewSlide.type === 'announcement' && (
                <div className="w-full h-full p-4 sm:p-6 flex items-center justify-center overflow-hidden">
                  <div
                    className={`w-full h-full max-h-full overflow-y-auto rounded-xl border p-6 sm:p-8 flex flex-col items-center justify-center text-center space-y-4 ${
                      (ANNOUNCEMENT_THEMES.find((t) => t.id === previewSlide.textTheme) ||
                        ANNOUNCEMENT_THEMES[0]
                      ).bg
                    } ${
                      (ANNOUNCEMENT_THEMES.find((t) => t.id === previewSlide.textTheme) ||
                        ANNOUNCEMENT_THEMES[0]
                      ).border
                    }`}
                  >
                    <Megaphone
                      className={`w-10 h-10 shrink-0 ${
                        (ANNOUNCEMENT_THEMES.find((t) => t.id === previewSlide.textTheme) ||
                          ANNOUNCEMENT_THEMES[0]
                        ).accent
                      }`}
                    />
                    <h4 className="text-xl sm:text-3xl font-extrabold text-white max-w-2xl text-balance">
                      {previewSlide.textTitle || previewSlide.title}
                    </h4>
                    {previewSlide.textBody && (
                      <p className="text-sm sm:text-lg text-slate-200 max-w-2xl whitespace-pre-wrap leading-relaxed">
                        {previewSlide.textBody}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Priority Special Schedule Create / Edit Modal */}
      {editingSpecial && (
        <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="w-full max-w-4xl max-h-[92dvh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-xl p-5 shadow-2xl space-y-5 text-xs">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                <h3 className="text-sm font-bold text-white">
                  {specialSchedulesList.some((s) => s.id === editingSpecial.id)
                    ? `Edycja harmonogramu specjalnego: ${editingSpecial.name}`
                    : 'Nowy harmonogram priorytetowy / specjalny'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingSpecial(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {specialModalError && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/80 text-xs text-rose-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{specialModalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveSpecialSchedule} className="space-y-5">
              {/* Schedule Metadata & Window */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-7">
                    <label className="block text-slate-300 font-medium mb-1">
                      Nazwa harmonogramu specjalnego *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={editingSpecial.name}
                      onChange={(e) =>
                        setEditingSpecial({ ...editingSpecial, name: e.target.value })
                      }
                      placeholder="np. Dzień wywiadówek — grudzień"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                    />
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-slate-300 font-medium mb-1">
                      Tryb ekranu w trakcie harmonogramu
                    </label>
                    <select
                      value={editingSpecial.displayMode || 'slides_with_bar'}
                      onChange={(e) =>
                        setEditingSpecial({
                          ...editingSpecial,
                          displayMode: e.target.value as Exclude<TvDisplayMode, 'bells_only'>,
                        })
                      }
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-amber-400"
                    >
                      <option value="slides_with_bar">Ciągły pokaz slajdów + pasek zegara</option>
                      <option value="slides_only">Tylko slajdy (pełny ekran)</option>
                      <option value="interleaved">Naprzemiennie (Dzwonki ↔ Slajdy)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-4">
                    <label className="block text-slate-300 font-medium mb-1">
                      Aktywny od (data i godzina) *
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={editingSpecial.startAt}
                      onChange={(e) =>
                        setEditingSpecial({ ...editingSpecial, startAt: e.target.value })
                      }
                      className="w-full px-2.5 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-200 font-mono text-[11px] focus:outline-none focus:border-amber-400"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label className="block text-slate-300 font-medium mb-1">
                      Aktywny do (data i godzina) *
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={editingSpecial.endAt}
                      onChange={(e) =>
                        setEditingSpecial({ ...editingSpecial, endAt: e.target.value })
                      }
                      className="w-full px-2.5 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-200 font-mono text-[11px] focus:outline-none focus:border-amber-400"
                    />
                  </div>

                  <div className="sm:col-span-4 flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700">
                    <span className="text-slate-200 font-semibold">Harmonogram włączony</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editingSpecial.enabled}
                      onClick={() =>
                        setEditingSpecial({
                          ...editingSpecial,
                          enabled: !editingSpecial.enabled,
                        })
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                        editingSpecial.enabled
                          ? 'bg-emerald-500 border-emerald-400'
                          : 'bg-slate-800 border-slate-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                          editingSpecial.enabled ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Quick time presets for special schedules */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-slate-400 mr-1">Szybkie ustawienie czasu:</span>
                  <button
                    type="button"
                    onClick={() => {
                      const today = formatLocalDateTimeInput(new Date()).slice(0, 10);
                      setEditingSpecial({
                        ...editingSpecial,
                        startAt: `${today}T16:00`,
                        endAt: `${today}T19:00`,
                      });
                    }}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-mono cursor-pointer"
                  >
                    Dziś 16:00–19:00
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const today = formatLocalDateTimeInput(new Date()).slice(0, 10);
                      setEditingSpecial({
                        ...editingSpecial,
                        startAt: `${today}T16:30`,
                        endAt: `${today}T19:30`,
                      });
                    }}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-mono cursor-pointer"
                  >
                    Dziś 16:30–19:30
                  </button>
                  {[2, 3, 4].map((hrs) => (
                    <button
                      key={hrs}
                      type="button"
                      onClick={() => {
                        const base = editingSpecial.startAt
                          ? new Date(editingSpecial.startAt)
                          : new Date();
                        const valid = Number.isNaN(base.getTime()) ? new Date() : base;
                        setEditingSpecial({
                          ...editingSpecial,
                          startAt: formatLocalDateTimeInput(valid),
                          endAt: formatLocalDateTimeInput(
                            new Date(valid.getTime() + hrs * 3600 * 1000)
                          ),
                        });
                      }}
                      className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-mono cursor-pointer"
                    >
                      +{hrs}h od startu
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      const shifted = shiftScheduleTimesToToday(
                        editingSpecial.startAt,
                        editingSpecial.endAt
                      );
                      setEditingSpecial({
                        ...editingSpecial,
                        ...shifted,
                      });
                    }}
                    className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300 cursor-pointer"
                  >
                    Przenieś na dziś (zachowaj godz.)
                  </button>
                </div>
              </div>

              {/* Dedicated Slides Manager inside Special Schedule */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Left: Add slide into this schedule */}
                <div className="lg:col-span-5 p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                    <Plus className="w-3.5 h-3.5 text-amber-400" />
                    <span>Dodaj slajd do tego harmonogramu</span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-1 p-1 rounded-lg bg-slate-900 border border-slate-700/80 text-[11px]">
                    {(
                      [
                        { id: 'file', label: 'Zdjęcie / PDF' },
                        { id: 'url', label: 'Adres URL' },
                        { id: 'announcement', label: 'Komunikat' },
                        { id: 'copy', label: 'Ze zwykłych slajdów' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setSpecialAddTab(tab.id);
                          setSpecialModalError(null);
                        }}
                        className={`py-1.5 px-2 rounded font-medium cursor-pointer transition-colors ${
                          specialAddTab === tab.id
                            ? 'bg-amber-400 text-slate-950 font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {specialAddTab === 'copy' ? (
                    <div className="space-y-2.5">
                      <label className="block text-slate-300 font-medium">
                        Wybierz slajd z głównej kolejki pokazu TV
                      </label>
                      <select
                        value={spCopySourceId}
                        onChange={(e) => setSpCopySourceId(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                      >
                        <option value="">-- Wybierz istniejący slajd --</option>
                        {slideshow.slides.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title} ({s.type === 'pdf' ? `PDF ${s.pageCount || 1} str.` : s.type})
                          </option>
                        ))}
                      </select>
                      {slideshow.slides.length === 0 && (
                        <p className="text-[11px] text-slate-400">
                          Brak slajdów w głównej kolejce — dodaj nowe zdjęcie, PDF, URL lub komunikat w sąsiednich zakładkach.
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      {specialAddTab === 'file' && (
                        <div className="space-y-2.5">
                          <label className="flex flex-col items-center justify-center gap-1.5 p-3 rounded-lg border border-dashed border-slate-600 bg-slate-900/70 hover:border-amber-400/70 cursor-pointer text-center">
                            <Upload className="w-4 h-4 text-amber-400" />
                            <span className="text-slate-200 font-medium break-all">
                              {spSelectedFile
                                ? spSelectedFile.name
                                : 'Wybierz zdjęcie lub plik PDF'}
                            </span>
                            <input
                              ref={spFileInputRef}
                              type="file"
                              accept=".jpg,.jpeg,.png,.webp,.gif,.pdf,application/pdf,image/*"
                              onChange={(e) =>
                                void handleSpecialFileSelected(e.target.files?.[0] || null)
                              }
                              className="hidden"
                            />
                          </label>
                          {spSelectedFile &&
                            (spSelectedFile.type === 'application/pdf' ||
                              spSelectedFile.name.toLowerCase().endsWith('.pdf')) && (
                              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-sky-950/40 border border-sky-700/60 text-sky-200 text-[11px]">
                                <span>
                                  {spIsAnalyzing ? 'Liczenie stron...' : `Stron PDF: ${spPdfPages}`}
                                </span>
                                <NumericDurationInput
                                  min={1}
                                  max={500}
                                  fallback={1}
                                  value={spPdfPages}
                                  onChangeValue={setSpPdfPages}
                                  className="w-16 px-2 py-0.5 bg-slate-950 border border-slate-700 rounded text-slate-100 font-mono"
                                />
                              </div>
                            )}
                          <div>
                            <label className="block text-slate-400 mb-1">Dopasowanie</label>
                            <select
                              value={spSlideFitMode}
                              onChange={(e) =>
                                setSpSlideFitMode(e.target.value as TvSlideFitMode)
                              }
                              className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                            >
                              <option value="contain">Dopasuj do ekranu (bez przycinania)</option>
                              <option value="cover">Wypełnij cały ekran (cover)</option>
                            </select>
                          </div>
                        </div>
                      )}

                      {specialAddTab === 'url' && (
                        <div>
                          <label className="block text-slate-300 font-medium mb-1">Adres URL *</label>
                          <input
                            type="url"
                            value={spUrlInput}
                            onChange={(e) => setSpUrlInput(e.target.value)}
                            placeholder="https://twojaszkola.pl/wywiadowki"
                            className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-200 font-mono"
                          />
                        </div>
                      )}

                      {specialAddTab === 'announcement' && (
                        <div className="space-y-2.5">
                          <div>
                            <label className="block text-slate-300 font-medium mb-1">
                              Nagłówek komunikatu *
                            </label>
                            <input
                              type="text"
                              maxLength={160}
                              value={spTextTitle}
                              onChange={(e) => setSpTextTitle(e.target.value)}
                              placeholder="np. Konsultacje z wychowawcami"
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="block text-slate-300 font-medium mb-1">
                              Treść ogłoszenia
                            </label>
                            <textarea
                              rows={3}
                              maxLength={1200}
                              value={spTextBody}
                              onChange={(e) => setSpTextBody(e.target.value)}
                              placeholder="np. Klasa 1A — sala 12&#10;Klasa 1B — sala 14"
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="block text-slate-400 mb-1">Styl wizualny</label>
                            <select
                              value={spTextTheme}
                              onChange={(e) =>
                                setSpTextTheme(e.target.value as TvAnnouncementTheme)
                              }
                              className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                            >
                              {ANNOUNCEMENT_THEMES.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-3 gap-2">
                        <div className="col-span-2">
                          <label className="block text-slate-400 mb-1">Nazwa slajdu</label>
                          <input
                            type="text"
                            maxLength={140}
                            value={spSlideTitle}
                            onChange={(e) => setSpSlideTitle(e.target.value)}
                            placeholder="np. Przydział sal"
                            className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-400 mb-1">Czas (s)</label>
                          <NumericDurationInput
                            min={2}
                            max={3600}
                            fallback={12}
                            value={spSlideDuration}
                            onChangeValue={setSpSlideDuration}
                            className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-amber-300 font-mono tabular-nums"
                          />
                        </div>
                      </div>
                    </>
                  )}

                  <button
                    type="button"
                    disabled={spIsUploading || spIsAnalyzing}
                    onClick={() => void handleAddSlideToDraftSpecial()}
                    className="w-full py-2 px-3 rounded-lg bg-slate-800 hover:bg-amber-400 hover:text-slate-950 border border-slate-600 text-amber-300 font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {spIsUploading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Przesyłanie...</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        <span>Dodaj do harmonogramu</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Right: Slide queue inside this Special Schedule */}
                <div className="lg:col-span-7 p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-200 uppercase tracking-wider">
                      Slajdy w harmonogramie ({editingSpecial.slides.length})
                    </span>
                    {editingSpecial.slides.length > 0 && (
                      <span className="text-[11px] font-mono text-amber-300 tabular-nums">
                        Pętla:{' '}
                        {formatDurationSeconds(
                          editingSpecial.slides
                            .filter((s) => s.enabled)
                            .reduce((acc, s) => acc + getSlideTotalDuration(s), 0)
                        )}
                      </span>
                    )}
                  </div>

                  {editingSpecial.slides.length === 0 ? (
                    <div className="p-6 rounded-lg bg-slate-900/60 border border-dashed border-slate-700 text-center text-slate-400">
                      Dodaj przynajmniej jeden slajd po lewej stronie (zdjęcie, PDF, URL, komunikat lub kopię ze zwykłej kolejki).
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                      {editingSpecial.slides.map((sl, sIdx) => (
                        <div
                          key={sl.id}
                          className={`p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2.5 ${
                            sl.enabled
                              ? 'bg-slate-900/80 border-slate-700/80'
                              : 'bg-slate-950/70 border-slate-800 opacity-70'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <div className="w-12 h-9 rounded bg-slate-950 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                              {sl.type === 'image' && sl.mediaUrl ? (
                                <img
                                  src={sl.mediaUrl}
                                  alt={sl.title}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              ) : sl.type === 'pdf' ? (
                                <FileText className="w-4 h-4 text-sky-400" />
                              ) : sl.type === 'url' ? (
                                <Globe className="w-4 h-4 text-emerald-400" />
                              ) : (
                                <Megaphone className="w-4 h-4 text-amber-400" />
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1">
                              <input
                                type="text"
                                maxLength={140}
                                value={sl.title}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEditingSpecial((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          slides: prev.slides.map((item) =>
                                            item.id === sl.id ? { ...item, title: val } : item
                                          ),
                                        }
                                      : prev
                                  );
                                }}
                                className="w-full px-2 py-1 bg-slate-950 border border-slate-800 rounded text-slate-100 font-semibold text-xs focus:outline-none focus:border-amber-400"
                              />
                              <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                                <span>
                                  {sl.type === 'pdf'
                                    ? `PDF (${sl.pageCount || 1} str.)`
                                    : sl.type === 'image'
                                    ? 'Obraz'
                                    : sl.type === 'url'
                                    ? 'URL'
                                    : 'Komunikat'}
                                </span>
                                <span>· Czas (s):</span>
                                <NumericDurationInput
                                  min={2}
                                  max={3600}
                                  fallback={10}
                                  value={sl.durationSeconds}
                                  onChangeValue={(val) => {
                                    setEditingSpecial((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            slides: prev.slides.map((item) =>
                                              item.id === sl.id
                                                ? { ...item, durationSeconds: val }
                                                : item
                                            ),
                                          }
                                        : prev
                                    );
                                  }}
                                  className="w-16 px-1.5 py-0.5 bg-slate-950 border border-slate-700 rounded text-amber-300 font-mono"
                                />
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setEditingSpecial((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        slides: prev.slides.map((item) =>
                                          item.id === sl.id
                                            ? { ...item, enabled: !item.enabled }
                                            : item
                                        ),
                                      }
                                    : prev
                                )
                              }
                              className={`px-2 py-1 rounded border text-[10px] font-semibold cursor-pointer ${
                                sl.enabled
                                  ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300'
                                  : 'bg-slate-800 border-slate-700 text-slate-400'
                              }`}
                            >
                              {sl.enabled ? 'Wł.' : 'Wył.'}
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setPreviewSlide(sl);
                                setPreviewPdfPage(1);
                              }}
                              title="Podgląd slajdu"
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={sIdx === 0}
                              onClick={() =>
                                setEditingSpecial((prev) => {
                                  if (!prev || sIdx <= 0) return prev;
                                  const copy = [...prev.slides];
                                  const [mv] = copy.splice(sIdx, 1);
                                  copy.splice(sIdx - 1, 0, mv);
                                  return { ...prev, slides: copy };
                                })
                              }
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              disabled={sIdx >= editingSpecial.slides.length - 1}
                              onClick={() =>
                                setEditingSpecial((prev) => {
                                  if (!prev || sIdx >= prev.slides.length - 1) return prev;
                                  const copy = [...prev.slides];
                                  const [mv] = copy.splice(sIdx, 1);
                                  copy.splice(sIdx + 1, 0, mv);
                                  return { ...prev, slides: copy };
                                })
                              }
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setEditingSpecial((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        slides: prev.slides.filter((item) => item.id !== sl.id),
                                      }
                                    : prev
                                )
                              }
                              title="Usuń z harmonogramu"
                              className="p-1.5 rounded bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingSpecial(null)}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  Anuluj
                </button>
                <button
                  type="submit"
                  disabled={isSaving || spIsUploading}
                  className="px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-50 text-slate-950 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Zapisz harmonogram specjalny</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
