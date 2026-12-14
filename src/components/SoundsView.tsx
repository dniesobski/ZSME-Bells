import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Music,
  Play,
  Square,
  Upload,
  Trash2,
  Sparkles,
  FileAudio,
  Globe,
  RefreshCw,
  Download,
  Shuffle,
  Calendar,
  Save,
  Check,
  AlertTriangle,
  Folder,
  FolderPlus,
  Pencil,
  Scissors,
  X,
  Pause,
  RotateCcw,
} from 'lucide-react';
import {
  AppConfig,
  BellFolder,
  BellRandomizerConfig,
  RemoteBellScanResult,
  SoundTrack,
  SystemStatus,
} from '../types/bell';
import {
  DEFAULT_BELL_RANDOMIZER_CONFIG,
  DEFAULT_REMOTE_BELLS_URL,
} from '../data/defaultConfig';
import { bellPlayer } from '../utils/audioPlayer';
import { apiFetch } from '../utils/apiClient';

interface SoundsViewProps {
  config: AppConfig;
  sounds: SoundTrack[];
  status?: SystemStatus | null;
  onUploadCustomSound: (sound: {
    name: string;
    description: string;
    musicalKey: string;
    base64Data: string;
    filename: string;
    folderId?: string | null;
    trimStartSeconds?: number | null;
    trimEndSeconds?: number | null;
    fadeOut?: boolean;
  }) => Promise<void>;
  onDeleteCustomSound: (id: string) => Promise<void>;
  onUpdateDefaultSounds: (updates: {
    defaultStartSoundId?: string;
    defaultEndSoundId?: string;
    defaultWarningSoundId?: string;
  }) => Promise<void>;
  onSaveConfig: (updatedConfig: AppConfig) => Promise<void>;
  onRefreshSounds: () => Promise<void>;
}

const WEEK_DAYS_ORDERED = [
  { key: 1, short: 'Pn', name: 'Poniedziałek' },
  { key: 2, short: 'Wt', name: 'Wtorek' },
  { key: 3, short: 'Śr', name: 'Środa' },
  { key: 4, short: 'Cz', name: 'Czwartek' },
  { key: 5, short: 'Pt', name: 'Piątek' },
  { key: 6, short: 'Sb', name: 'Sobota' },
  { key: 0, short: 'Nd', name: 'Niedziela' },
];

function formatLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getCurrentMondayStr(d: Date = new Date()): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0);
  const offset = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - offset);
  return formatLocalDateStr(copy);
}

function getNextMondayStr(d: Date = new Date()): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0);
  const offset = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - offset + 7);
  return formatLocalDateStr(copy);
}

export const SoundsView: React.FC<SoundsViewProps> = ({
  config,
  sounds,
  status,
  onUploadCustomSound,
  onDeleteCustomSound,
  onUpdateDefaultSounds,
  onSaveConfig,
  onRefreshSounds,
}) => {
  const [activePlayingId, setActivePlayingId] = useState<string | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadKey, setUploadKey] = useState('Dźwięk własny');
  const [uploadFolderId, setUploadFolderId] = useState<string>('');
  const [fileData, setFileData] = useState<{ base64: string; name: string; sizeBytes: number } | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const uploadFileInputRef = useRef<HTMLInputElement | null>(null);

  // Audio upload trimmer state
  const [trimTotalDuration, setTrimTotalDuration] = useState<number>(0);
  const [trimStart, setTrimStart] = useState<number>(0);
  const [trimEnd, setTrimEnd] = useState<number>(0);
  const [trimFadeOut, setTrimFadeOut] = useState<boolean>(false);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [isDecodingAudio, setIsDecodingAudio] = useState<boolean>(false);
  const [trimDecodeNote, setTrimDecodeNote] = useState<string | null>(null);
  const [trimPreviewMode, setTrimPreviewMode] = useState<'full' | 'clip' | null>(null);
  const [trimPlayheadSec, setTrimPlayheadSec] = useState<number>(0);
  const [isStartCutMarked, setIsStartCutMarked] = useState<boolean>(false);
  const decodedAudioBufferRef = useRef<AudioBuffer | null>(null);
  const trimAudioCtxRef = useRef<AudioContext | null>(null);
  const trimSourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const trimRafRef = useRef<number | null>(null);
  const trimPlaybackOffsetRef = useRef<number>(0);
  const trimPlaybackStartedPerfRef = useRef<number>(0);
  const trimPlaybackEndSecRef = useRef<number>(0);
  const trimPreviewModeRef = useRef<'full' | 'clip' | null>(null);
  const isScrubbingWaveformRef = useRef<boolean>(false);
  const lastScrubSeekMsRef = useRef<number>(0);
  const trimPlayheadRef = useRef<number>(0);
  const waveformContainerRef = useRef<HTMLDivElement | null>(null);

  // Bell folders state
  const bellFolders: BellFolder[] = useMemo(
    () => (Array.isArray(config.bellFolders) ? config.bellFolders : []),
    [config.bellFolders]
  );
  const [activeFolderFilter, setActiveFolderFilter] = useState<string>('__all__');
  const [showNewFolderForm, setShowNewFolderForm] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderDesc, setNewFolderDesc] = useState('');
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState('');
  const [editingFolderDesc, setEditingFolderDesc] = useState('');
  const [isSavingFolder, setIsSavingFolder] = useState(false);
  const [confirmDeleteFolderId, setConfirmDeleteFolderId] = useState<string | null>(null);
  const [deleteFolderSoundsToo, setDeleteFolderSoundsToo] = useState(false);
  const [isDeletingFolder, setIsDeletingFolder] = useState(false);
  const [movingSoundId, setMovingSoundId] = useState<string | null>(null);
  const [confirmDeleteSoundId, setConfirmDeleteSoundId] = useState<string | null>(null);
  const [folderMsg, setFolderMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [remoteTargetFolderId, setRemoteTargetFolderId] = useState<string>('');
  const [isNormalizingAll, setIsNormalizingAll] = useState(false);
  const [normalizingSoundId, setNormalizingSoundId] = useState<string | null>(null);
  const [normFeedbackMsg, setNormFeedbackMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Remote directory browser & sync state
  const [remoteUrl, setRemoteUrl] = useState<string>(
    config.remoteBellsUrl || DEFAULT_REMOTE_BELLS_URL
  );
  const prevConfigRemoteUrlRef = useRef<string | undefined>(config.remoteBellsUrl);
  const [isSavingRemoteUrl, setIsSavingRemoteUrl] = useState(false);
  const [remoteUrlSavedOk, setRemoteUrlSavedOk] = useState(false);
  const [scanResult, setScanResult] = useState<RemoteBellScanResult | null>(null);
  const [selectedRemoteUrls, setSelectedRemoteUrls] = useState<string[]>([]);
  const [removeStaleOnSync, setRemoveStaleOnSync] = useState<boolean>(true);
  const [isScanningRemote, setIsScanningRemote] = useState(false);
  const [isDownloadingRemote, setIsDownloadingRemote] = useState(false);
  const [isSyncingRemote, setIsSyncingRemote] = useState(false);
  const [remoteStatusMsg, setRemoteStatusMsg] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const [previewingRemoteUrl, setPreviewingRemoteUrl] = useState<string | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteObjectUrlRef = useRef<string | null>(null);

  // Bell randomizer state
  const [randomizer, setRandomizer] = useState<BellRandomizerConfig>(() => ({
    ...DEFAULT_BELL_RANDOMIZER_CONFIG,
    ...(config.bellRandomizer || {}),
    sourceFolderId: config.bellRandomizer?.sourceFolderId ?? null,
    noRepeatWeeks:
      typeof config.bellRandomizer?.noRepeatWeeks === 'number'
        ? config.bellRandomizer.noRepeatWeeks
        : DEFAULT_BELL_RANDOMIZER_CONFIG.noRepeatWeeks,
    activeDays:
      config.bellRandomizer?.activeDays && config.bellRandomizer.activeDays.length > 0
        ? config.bellRandomizer.activeDays
        : DEFAULT_BELL_RANDOMIZER_CONFIG.activeDays,
    selectedSoundIds: config.bellRandomizer?.selectedSoundIds || [],
    weekAssignments: config.bellRandomizer?.weekAssignments || {},
  }));
  const [isSavingRand, setIsSavingRand] = useState(false);
  const [isDrawingRand, setIsDrawingRand] = useState(false);
  const [isTogglingRand, setIsTogglingRand] = useState(false);
  const [randSavedOk, setRandSavedOk] = useState(false);
  const [randMsg, setRandMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const customWeeksInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (
      config.remoteBellsUrl &&
      config.remoteBellsUrl !== prevConfigRemoteUrlRef.current
    ) {
      setRemoteUrl(config.remoteBellsUrl);
      prevConfigRemoteUrlRef.current = config.remoteBellsUrl;
    }
  }, [config.remoteBellsUrl]);

  useEffect(() => {
    setRandomizer({
      ...DEFAULT_BELL_RANDOMIZER_CONFIG,
      ...(config.bellRandomizer || {}),
      sourceFolderId: config.bellRandomizer?.sourceFolderId ?? null,
      noRepeatWeeks:
        typeof config.bellRandomizer?.noRepeatWeeks === 'number'
          ? config.bellRandomizer.noRepeatWeeks
          : DEFAULT_BELL_RANDOMIZER_CONFIG.noRepeatWeeks,
      activeDays:
        config.bellRandomizer?.activeDays && config.bellRandomizer.activeDays.length > 0
          ? config.bellRandomizer.activeDays
          : DEFAULT_BELL_RANDOMIZER_CONFIG.activeDays,
      selectedSoundIds: config.bellRandomizer?.selectedSoundIds || [],
      weekAssignments: config.bellRandomizer?.weekAssignments || {},
    });
  }, [config.bellRandomizer]);

  useEffect(() => {
    trimPlayheadRef.current = trimPlayheadSec;
  }, [trimPlayheadSec]);

  const formatAudioTime = (sec: number): string => {
    const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const totalHundredths = Math.round(safe * 100);
    const mins = Math.floor(totalHundredths / 6000);
    const remHundredths = totalHundredths % 6000;
    const wholeSec = Math.floor(remHundredths / 100);
    const hundredths = remHundredths % 100;
    return `${mins}:${String(wholeSec).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
  };

  const getLivePlayheadSec = (): number => {
    if (trimPreviewModeRef.current !== null && !isScrubbingWaveformRef.current) {
      const elapsed = (performance.now() - trimPlaybackStartedPerfRef.current) / 1000;
      const limit = trimTotalDuration || trimPlaybackEndSecRef.current || 0;
      return Math.max(0, Math.min(limit, trimPlaybackOffsetRef.current + elapsed));
    }
    return trimPlayheadRef.current;
  };

  const stopTrimPreview = (keepPosition: boolean = true) => {
    const lastLivePos = getLivePlayheadSec();
    if (trimRafRef.current !== null) {
      cancelAnimationFrame(trimRafRef.current);
      trimRafRef.current = null;
    }
    if (trimSourceNodeRef.current) {
      try {
        trimSourceNodeRef.current.onended = null;
        trimSourceNodeRef.current.stop();
      } catch {}
      trimSourceNodeRef.current = null;
    }
    if (trimAudioCtxRef.current) {
      try {
        trimAudioCtxRef.current.close();
      } catch {}
      trimAudioCtxRef.current = null;
    }
    trimPreviewModeRef.current = null;
    setTrimPreviewMode(null);
    if (keepPosition) {
      setTrimPlayheadSec(lastLivePos);
      trimPlayheadRef.current = lastLivePos;
    } else {
      setTrimPlayheadSec(0);
      trimPlayheadRef.current = 0;
    }
  };

  useEffect(() => {
    return () => {
      stopTrimPreview(false);
      if (remoteAudioRef.current) {
        remoteAudioRef.current.pause();
        remoteAudioRef.current = null;
      }
      if (remoteObjectUrlRef.current) {
        URL.revokeObjectURL(remoteObjectUrlRef.current);
        remoteObjectUrlRef.current = null;
      }
    };
  }, []);

  const presets = sounds.filter((s) => s.category === 'preset');
  const custom = sounds.filter((s) => s.category === 'custom');

  const folderById = useMemo(() => {
    const map = new Map<string, BellFolder>();
    for (const f of bellFolders) map.set(f.id, f);
    return map;
  }, [bellFolders]);

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let uncategorized = 0;
    for (const s of custom) {
      if (s.folderId && folderById.has(s.folderId)) {
        counts.set(s.folderId, (counts.get(s.folderId) || 0) + 1);
      } else {
        uncategorized++;
      }
    }
    return { counts, uncategorized };
  }, [custom, folderById]);

  const filteredCustomSounds = useMemo(() => {
    if (activeFolderFilter === '__all__') return custom;
    if (activeFolderFilter === '__uncategorized__') {
      return custom.filter((s) => !s.folderId || !folderById.has(s.folderId));
    }
    return custom.filter((s) => s.folderId === activeFolderFilter);
  }, [custom, activeFolderFilter, folderById]);

  useEffect(() => {
    if (
      activeFolderFilter !== '__all__' &&
      activeFolderFilter !== '__uncategorized__' &&
      !folderById.has(activeFolderFilter)
    ) {
      setActiveFolderFilter('__all__');
    }
  }, [activeFolderFilter, folderById]);

  const stopRemotePreview = () => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.pause();
      remoteAudioRef.current = null;
    }
    if (remoteObjectUrlRef.current) {
      URL.revokeObjectURL(remoteObjectUrlRef.current);
      remoteObjectUrlRef.current = null;
    }
    setPreviewingRemoteUrl(null);
  };

  const handleTogglePlay = async (sound: SoundTrack) => {
    stopRemotePreview();
    if (activePlayingId === sound.id) {
      bellPlayer.stop();
      setActivePlayingId(null);
      return;
    }

    setActivePlayingId(sound.id);
    await bellPlayer.playSound(sound.id, {
      volume: 0.8,
      fileUrl: sound.fileUrl,
      audioData: sound.audioData,
      onEnded: () => setActivePlayingId(null),
    });
  };

  const handleToggleRemotePreview = async (fileUrl: string) => {
    bellPlayer.stop();
    setActivePlayingId(null);

    if (previewingRemoteUrl === fileUrl) {
      stopRemotePreview();
      return;
    }

    stopRemotePreview();
    setPreviewingRemoteUrl(fileUrl);
    try {
      const res = await apiFetch(
        `/api/sounds/remote/preview?url=${encodeURIComponent(fileUrl)}`
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || 'Błąd odtwarzania podglądu');
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      remoteObjectUrlRef.current = objUrl;
      const audio = new Audio(objUrl);
      remoteAudioRef.current = audio;
      audio.onended = () => stopRemotePreview();
      audio.onerror = () => stopRemotePreview();
      await audio.play();
    } catch (err: any) {
      stopRemotePreview();
      setRemoteStatusMsg({
        type: 'error',
        text: err?.message || 'Nie udało się odsłuchać pliku zdalnego.',
      });
    }
  };

  const handleSaveRemoteUrl = async (overrideUrl?: string) => {
    const cleanUrl = (overrideUrl ?? remoteUrl).trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      setRemoteStatusMsg({
        type: 'error',
        text: 'Adres katalogu musi zaczynać się od http:// lub https://.',
      });
      return;
    }
    setIsSavingRemoteUrl(true);
    setRemoteStatusMsg(null);
    try {
      await onSaveConfig({
        ...config,
        remoteBellsUrl: cleanUrl,
      });
      setRemoteUrl(cleanUrl);
      prevConfigRemoteUrlRef.current = cleanUrl;
      setRemoteUrlSavedOk(true);
      setTimeout(() => setRemoteUrlSavedOk(false), 2500);
      setRemoteStatusMsg({
        type: 'success',
        text: `Zapisano adres katalogu WWW: ${cleanUrl}`,
      });
    } catch (err: any) {
      setRemoteStatusMsg({
        type: 'error',
        text: err?.message || 'Nie udało się zapisać adresu katalogu.',
      });
    } finally {
      setIsSavingRemoteUrl(false);
    }
  };

  // Scan remote directory
  const handleScanRemote = async () => {
    setIsScanningRemote(true);
    setRemoteStatusMsg(null);
    try {
      const res = await apiFetch('/api/sounds/remote/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: remoteUrl.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        await onRefreshSounds();
        throw new Error(data?.error || 'Nie udało się odczytać katalogu internetowego.');
      }
      const result: RemoteBellScanResult = data.result;
      setScanResult(result);
      setRemoteUrl(result.directoryUrl);
      prevConfigRemoteUrlRef.current = result.directoryUrl;
      await onRefreshSounds();
      // Pre-select new files by default for convenience
      const newUrls = result.files.filter((f) => !f.alreadyOnController).map((f) => f.url);
      setSelectedRemoteUrls(newUrls);
      setRemoteStatusMsg({
        type: 'info',
        text: `Znaleziono ${result.files.length} plików audio w katalogu (${newUrls.length} nowych, ${result.staleLocalSynced.length} usuniętych ze strony).`,
      });
    } catch (err: any) {
      setRemoteStatusMsg({
        type: 'error',
        text: err?.message || 'Błąd połączenia z katalogiem internetowym.',
      });
    } finally {
      setIsScanningRemote(false);
    }
  };

  const handleToggleSelectRemote = (url: string) => {
    setSelectedRemoteUrls((prev) =>
      prev.includes(url) ? prev.filter((u) => u !== url) : [...prev, url]
    );
  };

  const handleDownloadSelected = async () => {
    if (!scanResult || selectedRemoteUrls.length === 0) return;
    setIsDownloadingRemote(true);
    setRemoteStatusMsg(null);
    try {
      const filesToDownload = scanResult.files
        .filter((f) => selectedRemoteUrls.includes(f.url))
        .map((f) => ({ url: f.url, filename: f.filename }));

      const res = await apiFetch('/api/sounds/remote/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          directoryUrl: scanResult.directoryUrl,
          files: filesToDownload,
          folderId: remoteTargetFolderId || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'Błąd pobierania zaznaczonych plików.');
      }
      if (data.scanResult) {
        setScanResult(data.scanResult);
      }
      setSelectedRemoteUrls([]);
      await onRefreshSounds();
      const failedCount = Array.isArray(data.failed) ? data.failed.length : 0;
      setRemoteStatusMsg({
        type: failedCount > 0 ? 'error' : 'success',
        text: `Pobrano na kontroler: ${data.added || 0} nowych, ${data.updated || 0} zaktualizowanych${
          failedCount > 0 ? `, błędów: ${failedCount}` : '.'
        }`,
      });
    } catch (err: any) {
      setRemoteStatusMsg({
        type: 'error',
        text: err?.message || 'Błąd podczas pobierania plików.',
      });
    } finally {
      setIsDownloadingRemote(false);
    }
  };

  const handleSyncWithRemote = async () => {
    setIsSyncingRemote(true);
    setRemoteStatusMsg(null);
    try {
      const res = await apiFetch('/api/sounds/remote/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          directoryUrl: remoteUrl.trim(),
          removeStale: removeStaleOnSync,
          ...(remoteTargetFolderId ? { folderId: remoteTargetFolderId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        await onRefreshSounds();
        throw new Error(data?.error || 'Błąd synchronizacji ze stroną.');
      }
      if (data.result) {
        setScanResult(data.result);
        setRemoteUrl(data.result.directoryUrl);
        prevConfigRemoteUrlRef.current = data.result.directoryUrl;
      }
      setSelectedRemoteUrls([]);
      await onRefreshSounds();
      const failedCount = Array.isArray(data.failed) ? data.failed.length : 0;
      setRemoteStatusMsg({
        type: failedCount > 0 ? 'error' : 'success',
        text: `Synchronizacja zakończona: dodano ${data.added || 0} nowych, pominięto ${data.skippedExisting || 0} istniejących, usunięto ${data.removed || 0} starych${
          failedCount > 0 ? `, błędów: ${failedCount}` : '.'
        }`,
      });
    } catch (err: any) {
      setRemoteStatusMsg({
        type: 'error',
        text: err?.message || 'Nie udało się zsynchronizować kontrolera ze stroną.',
      });
    } finally {
      setIsSyncingRemote(false);
    }
  };

  // Bell Folder CRUD handlers
  const handleCreateFolder = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmedName = newFolderName.trim();
    if (!trimmedName) return;
    setIsCreatingFolder(true);
    setFolderMsg(null);
    try {
      const res = await apiFetch('/api/sounds/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          description: newFolderDesc.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się utworzyć katalogu.');
      }
      setNewFolderName('');
      setNewFolderDesc('');
      setShowNewFolderForm(false);
      if (data.folder?.id) {
        setUploadFolderId(data.folder.id);
        setActiveFolderFilter(data.folder.id);
      }
      await onRefreshSounds();
      setFolderMsg({
        type: 'success',
        text: `Utworzono katalog „${trimmedName}”.`,
      });
    } catch (err: any) {
      setFolderMsg({
        type: 'error',
        text: err?.message || 'Błąd tworzenia katalogu.',
      });
    } finally {
      setIsCreatingFolder(false);
    }
  };

  const handleSaveEditedFolder = async (folderId: string) => {
    const trimmedName = editingFolderName.trim();
    if (!trimmedName) return;
    setIsSavingFolder(true);
    setFolderMsg(null);
    try {
      const res = await apiFetch(`/api/sounds/folders/${encodeURIComponent(folderId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          description: editingFolderDesc.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się zaktualizować katalogu.');
      }
      setEditingFolderId(null);
      await onRefreshSounds();
      setFolderMsg({
        type: 'success',
        text: `Zaktualizowano nazwę katalogu na „${trimmedName}”.`,
      });
    } catch (err: any) {
      setFolderMsg({
        type: 'error',
        text: err?.message || 'Błąd edycji katalogu.',
      });
    } finally {
      setIsSavingFolder(false);
    }
  };

  const handleConfirmDeleteFolder = async (folderId: string) => {
    setIsDeletingFolder(true);
    setFolderMsg(null);
    try {
      const res = await apiFetch(`/api/sounds/folders/${encodeURIComponent(folderId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteSounds: deleteFolderSoundsToo }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się usunąć katalogu.');
      }
      setConfirmDeleteFolderId(null);
      setDeleteFolderSoundsToo(false);
      if (uploadFolderId === folderId) setUploadFolderId('');
      if (activeFolderFilter === folderId) setActiveFolderFilter('__all__');
      await onRefreshSounds();
      setFolderMsg({
        type: 'success',
        text: deleteFolderSoundsToo
          ? `Usunięto katalog oraz ${data.affectedCount || 0} przypisanych plików.`
          : `Usunięto katalog (przeniesiono ${data.affectedCount || 0} plików do Bez katalogu).`,
      });
    } catch (err: any) {
      setFolderMsg({
        type: 'error',
        text: err?.message || 'Błąd usuwania katalogu.',
      });
    } finally {
      setIsDeletingFolder(false);
    }
  };

  const handleMoveSoundToFolder = async (soundId: string, nextFolderId: string) => {
    setMovingSoundId(soundId);
    setFolderMsg(null);
    try {
      const res = await apiFetch(`/api/sounds/${encodeURIComponent(soundId)}/folder`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: nextFolderId || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się przenieść dzwonka.');
      }
      await onRefreshSounds();
    } catch (err: any) {
      setFolderMsg({
        type: 'error',
        text: err?.message || 'Błąd przenoszenia dzwonka do katalogu.',
      });
    } finally {
      setMovingSoundId(null);
    }
  };

  const handleNormalizeAllSounds = async (force: boolean = false) => {
    if (isNormalizingAll) return;
    setIsNormalizingAll(true);
    setNormFeedbackMsg(null);
    try {
      const res = await apiFetch('/api/sounds/normalize-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się wyrównać głośności.');
      }
      await onRefreshSounds();
      setNormFeedbackMsg({
        type: 'success',
        text: `Wyrównano głośność ${data.normalizedCount} plików do ${data.targetLufs} LUFS (już zgodne: ${data.skippedCount}).`,
      });
    } catch (err: any) {
      setNormFeedbackMsg({
        type: 'error',
        text: err?.message || 'Błąd wyrównywania głośności.',
      });
    } finally {
      setIsNormalizingAll(false);
    }
  };

  const handleNormalizeSingleSound = async (soundId: string) => {
    if (normalizingSoundId) return;
    setNormalizingSoundId(soundId);
    setNormFeedbackMsg(null);
    try {
      const res = await apiFetch(`/api/sounds/${encodeURIComponent(soundId)}/normalize`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się wyrównać głośności pliku.');
      }
      await onRefreshSounds();
      setNormFeedbackMsg({
        type: 'success',
        text: `Wyrównano głośność dzwonka do ${data.targetLufs} LUFS.`,
      });
    } catch (err: any) {
      setNormFeedbackMsg({
        type: 'error',
        text: err?.message || 'Błąd normalizacji dzwonka.',
      });
    } finally {
      setNormalizingSoundId(null);
    }
  };

  // Upload & Audio Trimmer handlers
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    stopTrimPreview(false);
    setIsStartCutMarked(false);
    setUploadMsg(null);
    setTrimDecodeNote(null);

    if (file.size > 25 * 1024 * 1024) {
      setUploadMsg({ type: 'error', text: 'Plik audio nie może być większy niż 25 MB.' });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result as string;
      setFileData({ base64, name: file.name, sizeBytes: file.size });
      setUploadName(file.name.replace(/\.[^/.]+$/, ''));
    };
    reader.readAsDataURL(file);

    // Decode waveform + duration in browser for visual trimming
    setIsDecodingAudio(true);
    decodedAudioBufferRef.current = null;
    setWaveformPeaks([]);
    setTrimTotalDuration(0);
    setTrimStart(0);
    setTrimEnd(0);
    setTrimPlayheadSec(0);
    trimPlayheadRef.current = 0;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      try {
        const arrBuf = await file.arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(arrBuf.slice(0));
        decodedAudioBufferRef.current = audioBuf;
        const dur = Math.round(audioBuf.duration * 100) / 100;
        const barCount = 88;
        const ch0 = audioBuf.getChannelData(0);
        const step = Math.max(1, Math.floor(ch0.length / barCount));
        const peaks: number[] = [];
        for (let i = 0; i < barCount; i++) {
          const startIdx = i * step;
          const endIdx = Math.min(ch0.length, startIdx + step);
          let maxAbs = 0;
          const innerStep = Math.max(1, Math.floor((endIdx - startIdx) / 64));
          for (let j = startIdx; j < endIdx; j += innerStep) {
            const v = Math.abs(ch0[j]);
            if (v > maxAbs) maxAbs = v;
          }
          peaks.push(Math.max(0.08, Math.min(1, maxAbs)));
        }
        setWaveformPeaks(peaks);
        setTrimTotalDuration(dur);
        setTrimStart(0);
        setTrimEnd(dur);
      } finally {
        await ctx.close().catch(() => {});
      }
    } catch {
      setTrimDecodeNote(
        'Przeglądarka nie zdekodowała podglądu fali tego formatu, ale możesz wgrać plik lub podać zakres przycięcia w sekundach.'
      );
    } finally {
      setIsDecodingAudio(false);
    }
  };

  const startTrimAudioAt = async (
    requestedOffsetSec: number,
    mode: 'full' | 'clip',
    overrideStartSec?: number,
    overrideEndSec?: number
  ) => {
    const audioBuf = decodedAudioBufferRef.current;
    if (!audioBuf) return;

    const totalDur = trimTotalDuration > 0 ? trimTotalDuration : audioBuf.duration;
    const effStart = overrideStartSec ?? trimStart;
    const effEnd = overrideEndSec ?? trimEnd;
    const endLimit =
      mode === 'clip'
        ? Math.min(totalDur, Math.max(effStart + 0.3, effEnd))
        : totalDur;

    let safeOffset = Math.max(0, requestedOffsetSec);
    if (mode === 'clip') {
      if (safeOffset < effStart || safeOffset >= endLimit - 0.05) {
        safeOffset = effStart;
      }
    } else if (safeOffset >= endLimit - 0.05) {
      safeOffset = 0;
    }

    const playDuration = Math.max(0.05, endLimit - safeOffset);

    bellPlayer.stop();
    setActivePlayingId(null);
    stopRemotePreview();

    try {
      if (trimRafRef.current !== null) {
        cancelAnimationFrame(trimRafRef.current);
        trimRafRef.current = null;
      }
      if (trimSourceNodeRef.current) {
        try {
          trimSourceNodeRef.current.onended = null;
          trimSourceNodeRef.current.stop();
        } catch {}
        trimSourceNodeRef.current = null;
      }

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let ctx = trimAudioCtxRef.current;
      if (!ctx || ctx.state === 'closed') {
        ctx = new AudioCtx();
        trimAudioCtxRef.current = ctx;
      } else if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;

      const gain = ctx.createGain();
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0.9, now);
      if (mode === 'clip' && trimFadeOut && (effEnd - effStart) >= 1.5) {
        const fadeLen = Math.min(1.0, (effEnd - effStart) * 0.35);
        const fadeAtAbs = endLimit - fadeLen;
        if (fadeAtAbs > safeOffset) {
          gain.gain.setValueAtTime(0.9, now + (fadeAtAbs - safeOffset));
          gain.gain.linearRampToValueAtTime(0.001, now + playDuration);
        } else {
          gain.gain.linearRampToValueAtTime(0.001, now + playDuration);
        }
      }

      src.connect(gain);
      gain.connect(ctx.destination);
      trimSourceNodeRef.current = src;
      trimPlaybackOffsetRef.current = safeOffset;
      trimPlaybackStartedPerfRef.current = performance.now();
      trimPlaybackEndSecRef.current = endLimit;
      trimPreviewModeRef.current = mode;

      setTrimPreviewMode(mode);
      setTrimPlayheadSec(safeOffset);
      trimPlayheadRef.current = safeOffset;

      const updateHead = () => {
        if (trimPreviewModeRef.current === null) return;
        if (!isScrubbingWaveformRef.current) {
          const elapsed = (performance.now() - trimPlaybackStartedPerfRef.current) / 1000;
          const pos = Math.min(trimPlaybackEndSecRef.current, trimPlaybackOffsetRef.current + elapsed);
          setTrimPlayheadSec(pos);
          trimPlayheadRef.current = pos;
        }
        trimRafRef.current = requestAnimationFrame(updateHead);
      };
      trimRafRef.current = requestAnimationFrame(updateHead);

      src.onended = () => {
        if (trimSourceNodeRef.current === src) {
          const resetTo = mode === 'clip' ? effStart : 0;
          if (trimRafRef.current !== null) {
            cancelAnimationFrame(trimRafRef.current);
            trimRafRef.current = null;
          }
          trimSourceNodeRef.current = null;
          trimPreviewModeRef.current = null;
          setTrimPreviewMode(null);
          setTrimPlayheadSec(resetTo);
          trimPlayheadRef.current = resetTo;
        }
      };

      src.start(0, safeOffset, playDuration);
    } catch {
      stopTrimPreview(true);
    }
  };

  const handleToggleFullPreview = async () => {
    if (trimPreviewMode === 'full') {
      stopTrimPreview(true);
      return;
    }
    await startTrimAudioAt(trimPlayheadRef.current, 'full');
  };

  const handleToggleTrimPreview = async () => {
    if (trimPreviewMode === 'clip') {
      stopTrimPreview(true);
      return;
    }
    if (trimEnd <= trimStart) return;
    await startTrimAudioAt(trimStart, 'clip');
  };

  const handleSeekTrimAudio = (targetSec: number, shouldResumeAudio: boolean) => {
    if (trimTotalDuration <= 0) return;
    const clamped = Math.max(0, Math.min(trimTotalDuration, Math.round(targetSec * 100) / 100));
    setTrimPlayheadSec(clamped);
    trimPlayheadRef.current = clamped;

    const activeMode = trimPreviewModeRef.current;
    if (activeMode !== null) {
      const nextMode: 'full' | 'clip' =
        activeMode === 'clip' && (clamped < trimStart || clamped >= trimEnd - 0.1)
          ? 'full'
          : activeMode;
      const nowMs = performance.now();
      if (shouldResumeAudio || nowMs - lastScrubSeekMsRef.current >= 90) {
        lastScrubSeekMsRef.current = nowMs;
        void startTrimAudioAt(clamped, nextMode);
      }
    }
  };

  const getSecFromPointerEvent = (clientX: number): number => {
    const el = waveformContainerRef.current;
    if (!el || trimTotalDuration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(ratio * trimTotalDuration * 100) / 100;
  };

  const handleWaveformPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (trimTotalDuration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    isScrubbingWaveformRef.current = true;
    const sec = getSecFromPointerEvent(e.clientX);
    handleSeekTrimAudio(sec, false);
  };

  const handleWaveformPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingWaveformRef.current) return;
    const sec = getSecFromPointerEvent(e.clientX);
    handleSeekTrimAudio(sec, false);
  };

  const handleWaveformPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingWaveformRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    isScrubbingWaveformRef.current = false;
    const sec = getSecFromPointerEvent(e.clientX);
    handleSeekTrimAudio(sec, true);
  };

  const handleMarkStartCutHere = () => {
    if (trimTotalDuration <= 0) return;
    const cur = Math.round(getLivePlayheadSec() * 100) / 100;
    const clampedStart = Math.max(0, Math.min(Math.max(0, trimTotalDuration - 0.3), cur));
    setTrimStart(clampedStart);
    setIsStartCutMarked(true);

    // Ensure trimEnd stays past the newly marked start while user listens for end point
    if (trimEnd <= clampedStart + 0.3 || trimPreviewModeRef.current === 'clip') {
      const nextEnd = trimTotalDuration;
      setTrimEnd(nextEnd);
      if (trimPreviewModeRef.current === 'clip') {
        void startTrimAudioAt(clampedStart, 'full', clampedStart, nextEnd);
      }
    }
  };

  const handleMarkEndCutHere = () => {
    if (trimTotalDuration <= 0) return;
    const cur = Math.round(getLivePlayheadSec() * 100) / 100;
    const minEnd = Math.min(trimTotalDuration, trimStart + 0.3);
    const clampedEnd = Math.max(minEnd, Math.min(trimTotalDuration, cur));
    setTrimEnd(clampedEnd);
    setIsStartCutMarked(false);
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fileData || !uploadName.trim()) return;

    stopTrimPreview(false);
    setIsStartCutMarked(false);
    setUploadMsg(null);

    const hasValidTrimRange = trimEnd > trimStart && (trimEnd - trimStart) >= 0.3;
    const isTrimModified =
      trimStart > 0.05 ||
      (trimTotalDuration > 0 && trimEnd > 0 && trimEnd < trimTotalDuration - 0.05) ||
      trimFadeOut;

    if (isTrimModified && !hasValidTrimRange) {
      setUploadMsg({
        type: 'error',
        text: 'Zakres przycięcia musi wynosić co najmniej 0.3 s (koniec większy od początku).',
      });
      return;
    }

    try {
      setIsUploading(true);
      await onUploadCustomSound({
        name: uploadName.trim(),
        description: uploadDesc.trim() || 'Wgrany plik audio szkolnego radiowęzła',
        musicalKey: uploadKey || 'Własny',
        base64Data: fileData.base64,
        filename: fileData.name,
        folderId: uploadFolderId || null,
        ...(isTrimModified && hasValidTrimRange
          ? {
              trimStartSeconds: Math.round(trimStart * 100) / 100,
              trimEndSeconds: Math.round(trimEnd * 100) / 100,
              fadeOut: trimFadeOut,
            }
          : {}),
      });
      setFileData(null);
      decodedAudioBufferRef.current = null;
      setWaveformPeaks([]);
      setTrimTotalDuration(0);
      setTrimStart(0);
      setTrimEnd(0);
      setTrimPlayheadSec(0);
      trimPlayheadRef.current = 0;
      setTrimFadeOut(false);
      setTrimDecodeNote(null);
      setUploadName('');
      setUploadDesc('');
      if (uploadFileInputRef.current) {
        uploadFileInputRef.current.value = '';
      }
      setUploadMsg({
        type: 'success',
        text: isTrimModified
          ? 'Dźwięk został przycięty przez FFmpeg i zapisany w bazie!'
          : 'Plik audio został pomyślnie zapisany na serwerze Debian!',
      });
      setTimeout(() => setUploadMsg(null), 4000);
    } catch (err: any) {
      setUploadMsg({
        type: 'error',
        text: err?.message || 'Błąd wgrywania pliku audio.',
      });
    } finally {
      setIsUploading(false);
    }
  };

  // Bell Randomizer handlers
  const updateRandomizer = (patch: Partial<BellRandomizerConfig>) => {
    setRandomizer((prev) => ({ ...prev, ...patch }));
  };

  const toggleRandomizerDay = (dayKey: number) => {
    setRandomizer((prev) => {
      const exists = prev.activeDays.includes(dayKey);
      if (exists && prev.activeDays.length <= 1) return prev; // Keep at least 1 day
      const nextDays = exists
        ? prev.activeDays.filter((d) => d !== dayKey)
        : [...prev.activeDays, dayKey];
      return { ...prev, activeDays: nextDays };
    });
  };

  const toggleRandomizerSelectedSound = (soundId: string) => {
    setRandomizer((prev) => {
      const exists = prev.selectedSoundIds.includes(soundId);
      return {
        ...prev,
        selectedSoundIds: exists
          ? prev.selectedSoundIds.filter((id) => id !== soundId)
          : [...prev.selectedSoundIds, soundId],
      };
    });
  };

  const handleSaveRandomizer = async () => {
    setIsSavingRand(true);
    setRandMsg(null);
    try {
      await onSaveConfig({
        ...config,
        bellRandomizer: randomizer,
      });
      await onRefreshSounds();
      setRandSavedOk(true);
      setTimeout(() => setRandSavedOk(false), 2500);
    } catch (err: any) {
      setRandMsg({
        type: 'error',
        text: err?.message || 'Nie udało się zapisać ustawień losowania.',
      });
    } finally {
      setIsSavingRand(false);
    }
  };

  const handleToggleRandomizerEnabled = async (nextEnabled: boolean) => {
    if (isTogglingRand) return;
    setIsTogglingRand(true);
    setRandMsg(null);
    try {
      const res = await apiFetch('/api/sounds/randomizer/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się zmienić trybu dzwonków.');
      }
      if (data.bellRandomizer) {
        setRandomizer(data.bellRandomizer);
      } else {
        setRandomizer((prev) => ({ ...prev, enabled: nextEnabled }));
      }
      await onRefreshSounds();
      setRandMsg({
        type: 'success',
        text: nextEnabled
          ? 'Włączono dzwonki wylosowane — w aktywne dni grają melodie wylosowane na dany dzień.'
          : 'Wyłączono dzwonki wylosowane — przywrócono domyślne dzwonki z harmonogramu.',
      });
    } catch (err: any) {
      setRandMsg({
        type: 'error',
        text: err?.message || 'Nie udało się przełączyć dzwonków wylosowanych.',
      });
    } finally {
      setIsTogglingRand(false);
    }
  };

  const handleDrawRandomBells = async (
    scope: 'current' | 'next' | 'cycle',
    dayOfWeek?: number,
    weekKey?: string
  ) => {
    setIsDrawingRand(true);
    setRandMsg(null);
    try {
      const normalizedNoRepeatWeeks = Math.min(
        52,
        Math.max(1, Math.round(Number(randomizer.noRepeatWeeks) || 4))
      );
      const nextCfg: BellRandomizerConfig = {
        ...randomizer,
        noRepeatWeeks: normalizedNoRepeatWeeks,
      };
      // Save latest randomizer settings first so activeDays / noRepeatWeeks / pool match user selection
      await onSaveConfig({
        ...config,
        bellRandomizer: nextCfg,
      });

      const res = await apiFetch('/api/sounds/randomizer/draw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          ...(typeof dayOfWeek === 'number' ? { dayOfWeek } : {}),
          ...(weekKey ? { weekKey } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Błąd losowania dzwonków.');
      }
      if (data.bellRandomizer) {
        setRandomizer(data.bellRandomizer);
      }
      await onRefreshSounds();
      setRandMsg({
        type: 'success',
        text:
          typeof dayOfWeek === 'number'
            ? `Wylosowano nowy dzwonek dla wybranego dnia (${
                WEEK_DAYS_ORDERED.find((d) => d.key === dayOfWeek)?.name || ''
              }${weekKey ? `, tydzień ${weekKey}` : ''}).`
            : scope === 'cycle'
            ? `Wylosowano harmonogram bez powtórzeń na ${
                data.weeksCount || normalizedNoRepeatWeeks
              } kolejnych tygodni!`
            : `Wylosowano nowy zestaw dzwonków na ${
                scope === 'next' ? 'przyszły tydzień' : 'bieżący tydzień'
              } (z pominięciem ostatnich ${normalizedNoRepeatWeeks} tyg.)!`,
      });
    } catch (err: any) {
      setRandMsg({
        type: 'error',
        text: err?.message || 'Nie udało się wylosować dzwonków.',
      });
    } finally {
      setIsDrawingRand(false);
    }
  };

  const handleManualAssignDaySound = async (
    weekKey: string,
    dayOfWeek: number,
    soundId: string
  ) => {
    if (!soundId) return;
    setIsDrawingRand(true);
    setRandMsg(null);
    try {
      const res = await apiFetch('/api/sounds/randomizer/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ weekKey, dayOfWeek, soundId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data?.error || 'Nie udało się podmienić melodii.');
      }
      if (data.bellRandomizer) {
        setRandomizer(data.bellRandomizer);
      }
      await onRefreshSounds();
      const dayLabel = WEEK_DAYS_ORDERED.find((d) => d.key === dayOfWeek)?.name || '';
      setRandMsg({
        type: 'success',
        text: `Podmieniono melodię dla ${dayLabel} (${weekKey}) na: ${
          data.soundName || soundById.get(soundId)?.name || soundId
        }.`,
      });
    } catch (err: any) {
      setRandMsg({
        type: 'error',
        text: err?.message || 'Nie udało się podmienić melodii.',
      });
    } finally {
      setIsDrawingRand(false);
    }
  };

  const currentWeekKey = getCurrentMondayStr();
  const nextWeekKey = getNextMondayStr();
  const currentWeekMap = randomizer.weekAssignments[currentWeekKey] || {};
  const todayJsDay = new Date().getDay();

  const noRepeatWeeksValue = Math.min(
    52,
    Math.max(1, Math.round(Number(randomizer.noRepeatWeeks) || 4))
  );

  const plannedFutureWeeks = useMemo(
    () =>
      Object.keys(randomizer.weekAssignments)
        .filter((wk) => wk > currentWeekKey)
        .sort(),
    [randomizer.weekAssignments, currentWeekKey]
  );

  const pastHistoryWeeksCount = useMemo(
    () =>
      Object.keys(randomizer.weekAssignments).filter((wk) => wk < currentWeekKey).length,
    [randomizer.weekAssignments, currentWeekKey]
  );

  const soundById = useMemo(() => {
    const map = new Map<string, SoundTrack>();
    for (const s of sounds) {
      map.set(s.id, s);
    }
    return map;
  }, [sounds]);

  const effectivePoolCount = useMemo(() => {
    if (randomizer.sourceMode === 'folder') {
      const fid = randomizer.sourceFolderId;
      if (!fid) return 0;
      if (fid === '__uncategorized__') {
        return folderCounts.uncategorized;
      }
      return folderCounts.counts.get(fid) || 0;
    }
    if (randomizer.sourceMode === 'all_custom') {
      return custom.length > 0 ? custom.length : sounds.length;
    }
    if (randomizer.sourceMode === 'selected_ids') {
      return randomizer.selectedSoundIds.length > 0
        ? randomizer.selectedSoundIds.length
        : sounds.length;
    }
    return sounds.length;
  }, [
    randomizer.sourceMode,
    randomizer.sourceFolderId,
    randomizer.selectedSoundIds,
    custom.length,
    sounds.length,
    folderCounts,
  ]);

  const sortedActiveDays = useMemo(() => {
    const order = [1, 2, 3, 4, 5, 6, 0];
    return [...randomizer.activeDays].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }, [randomizer.activeDays]);

  const requiredUniqueSlots = noRepeatWeeksValue * sortedActiveDays.length;

  return (
    <div className="space-y-6">
      {/* Intro Header & Pedagogical Value */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div className="lg:col-span-8 space-y-2">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                <Music className="w-4 h-4" />
              </div>
              <h2 className="text-lg font-bold text-white">Baza Harmonicznych Melodii Szkolnych</h2>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Tradycyjne dzwonki elektromechaniczne generują hałas o natężeniu przekraczającym 95-105 dB,
              wywołując nagły skok ciśnienia i poziomu kortyzolu u dzieci i pedagogów. Bezstresowe dzwonki{' '}
              <strong className="text-amber-300">ZSMEBellController</strong> wykorzystują naturalne skale
              pentatoniczne, miękki narastający atak (soft attack) oraz aksamitne wybrzmienie dzwonków
              wietrznych Koshi, marimby i gongów tybetańskich.
            </p>
          </div>

          {/* Quick Defaults Box */}
          <div className="lg:col-span-4 bg-slate-900/90 border border-slate-700/70 rounded-lg p-3.5 text-xs space-y-2">
            <span className="font-semibold text-slate-200 block text-[11px] uppercase tracking-wider">
              Domyślne Dzwonki Systemowe
            </span>
            <div className="space-y-1.5 text-[11px]">
              <div>
                <span className="text-slate-400">Na lekcję: </span>
                <select
                  value={config.defaultStartSoundId}
                  onChange={(e) => onUpdateDefaultSounds({ defaultStartSoundId: e.target.value })}
                  className="bg-slate-800 border border-slate-700 rounded px-2 py-0.5 text-amber-300 text-xs w-full mt-0.5"
                >
                  {sounds.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="text-slate-400">Na przerwę: </span>
                <select
                  value={config.defaultEndSoundId}
                  onChange={(e) => onUpdateDefaultSounds({ defaultEndSoundId: e.target.value })}
                  className="bg-slate-800 border border-slate-700 rounded px-2 py-0.5 text-amber-300 text-xs w-full mt-0.5"
                >
                  {sounds.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="text-slate-400">Dzwonek przywoławczy (1 min przed): </span>
                <select
                  value={config.defaultWarningSoundId}
                  onChange={(e) => onUpdateDefaultSounds({ defaultWarningSoundId: e.target.value })}
                  className="bg-slate-800 border border-slate-700 rounded px-2 py-0.5 text-amber-300 text-xs w-full mt-0.5"
                >
                  {sounds.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* NEW SECTION 1: Online Web Directory Scanner, Downloader & Sync */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div className="flex items-center gap-2.5">
            <Globe className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Katalog Internetowy Dzwonków (Pobieranie i Synchronizacja)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Sprawdź pliki MP3/WAV/OGG na serwerze WWW, pobierz wybrane dźwięki lub zsynchronizuj kontroler ze stroną (pobrane pliki są automatycznie wyrównywane głośnością do{' '}
                {config.audioNormalizationTargetLufs ?? -14} LUFS przed pierwszym odtworzeniem)
              </p>
            </div>
          </div>
        </div>

        {/* URL & Action Bar */}
        <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center text-xs">
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <input
              type="url"
              value={remoteUrl}
              onChange={(e) => setRemoteUrl(e.target.value)}
              placeholder="https://sekretariat.zsme.pl/bells_baza/"
              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-amber-200 font-mono text-xs focus:outline-none focus:border-amber-400"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSavingRemoteUrl || isScanningRemote || isSyncingRemote || !remoteUrl.trim()}
              onClick={() => handleSaveRemoteUrl()}
              className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1.5 shadow-sm"
            >
              {remoteUrlSavedOk ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              <span>
                {isSavingRemoteUrl ? 'Zapisywanie...' : remoteUrlSavedOk ? 'Zapisano!' : 'Zapisz adres'}
              </span>
            </button>

            <button
              type="button"
              disabled={isScanningRemote || isSyncingRemote || !remoteUrl.trim()}
              onClick={handleScanRemote}
              className="px-3.5 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${isScanningRemote ? 'animate-spin' : ''}`} />
              <span>{isScanningRemote ? 'Sprawdzanie...' : 'Sprawdź katalog'}</span>
            </button>

            <button
              type="button"
              disabled={isSyncingRemote || isScanningRemote || !remoteUrl.trim()}
              onClick={handleSyncWithRemote}
              className="px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1.5 shadow-sm"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingRemote ? 'animate-spin' : ''}`} />
              <span>{isSyncingRemote ? 'Synchronizowanie...' : 'Synchronizuj ze stroną'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              Zapisany adres:{' '}
              <span className="font-mono text-slate-300">
                {config.remoteBellsUrl || DEFAULT_REMOTE_BELLS_URL}
              </span>
            </span>
            {remoteUrl.trim() !== (config.remoteBellsUrl || DEFAULT_REMOTE_BELLS_URL) && (
              <span className="px-1.5 py-0.5 rounded bg-amber-950/70 border border-amber-700/70 text-amber-300">
                Niezapisana zmiana adresu
              </span>
            )}
          </div>
          {remoteUrl.trim() !== DEFAULT_REMOTE_BELLS_URL && (
            <button
              type="button"
              onClick={() => setRemoteUrl(DEFAULT_REMOTE_BELLS_URL)}
              className="text-sky-400 hover:text-sky-300 underline cursor-pointer"
            >
              Przywróć domyślny ({DEFAULT_REMOTE_BELLS_URL})
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <label className="flex items-center gap-2 cursor-pointer text-slate-300">
            <input
              type="checkbox"
              checked={removeStaleOnSync}
              onChange={(e) => setRemoveStaleOnSync(e.target.checked)}
              className="w-4 h-4 rounded bg-slate-900 border-slate-700 text-amber-500 focus:ring-0 cursor-pointer"
            />
            <span>
              Podczas synchronizacji usuwaj z kontrolera dźwięki pobrane wcześniej ze strony, jeśli zniknęły z katalogu WWW
            </span>
          </label>
          <span className="text-[11px] text-slate-400">
            Pliki wgrane ręcznie z dysku nie są usuwane przez synchronizację.
          </span>
        </div>

        {remoteStatusMsg && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
              remoteStatusMsg.type === 'error'
                ? 'bg-rose-950/50 border-rose-800 text-rose-200'
                : remoteStatusMsg.type === 'success'
                ? 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
                : 'bg-slate-900 border-amber-500/40 text-amber-200'
            }`}
          >
            {remoteStatusMsg.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{remoteStatusMsg.text}</span>
          </div>
        )}

        {/* Scanned Remote Files Table / Selection */}
        {scanResult && (
          <div className="p-4 rounded-xl bg-slate-900/70 border border-slate-700/70 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-slate-800">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-white">
                  Znalezione dzwonki ({scanResult.files.length})
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-800 text-amber-300 text-[11px] font-mono">
                  Nowe: {scanResult.files.filter((f) => !f.alreadyOnController).length}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-[11px] font-mono">
                  Na kontrolerze: {scanResult.files.filter((f) => f.alreadyOnController).length}
                </span>
                {scanResult.staleLocalSynced.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-rose-950/60 border border-rose-800 text-rose-300 text-[11px] font-mono">
                    Usunięte ze strony: {scanResult.staleLocalSynced.length}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={remoteTargetFolderId}
                  onChange={(e) => setRemoteTargetFolderId(e.target.value)}
                  title="Katalog docelowy dla pobieranych dźwięków"
                  className="px-2 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200 text-xs"
                >
                  <option value="">Bez katalogu (domyślnie)</option>
                  {bellFolders.map((f) => (
                    <option key={f.id} value={f.id}>
                      Katalog: {f.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setSelectedRemoteUrls(scanResult.files.map((f) => f.url))}
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                >
                  Zaznacz wszystkie
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedRemoteUrls(
                      scanResult.files.filter((f) => !f.alreadyOnController).map((f) => f.url)
                    )
                  }
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 cursor-pointer"
                >
                  Tylko nowe
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedRemoteUrls([])}
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 cursor-pointer"
                >
                  Odznacz
                </button>

                <button
                  type="button"
                  disabled={selectedRemoteUrls.length === 0 || isDownloadingRemote}
                  onClick={handleDownloadSelected}
                  className="px-3 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold transition-colors cursor-pointer disabled:opacity-40 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {isDownloadingRemote
                      ? 'Pobieranie...'
                      : `Pobierz zaznaczone (${selectedRemoteUrls.length})`}
                  </span>
                </button>
              </div>
            </div>

            {scanResult.files.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Pod wskazanym adresem nie znaleziono bezpośrednich odnośników do plików audio (.mp3, .wav, .ogg, .flac, .m4a).
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-slate-800/80 pr-1">
                {scanResult.files.map((file) => {
                  const isChecked = selectedRemoteUrls.includes(file.url);
                  const isPreviewing = previewingRemoteUrl === file.url;
                  return (
                    <div
                      key={file.url}
                      className="py-2 px-2 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-800/40 rounded text-xs"
                    >
                      <label className="flex items-center gap-3 cursor-pointer flex-1 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleSelectRemote(file.url)}
                          className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-amber-500 focus:ring-0 cursor-pointer shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-100 truncate">{file.name}</div>
                          <div className="text-[11px] font-mono text-slate-400 truncate">
                            {file.filename}
                            {file.sizeLabel ? ` · ${file.sizeLabel}` : ''}
                            {file.modifiedAt ? ` · ${file.modifiedAt}` : ''}
                          </div>
                        </div>
                      </label>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-400">
                          {file.ext}
                        </span>
                        {file.alreadyOnController ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-[10px] font-medium">
                            Na kontrolerze
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-amber-950/60 border border-amber-800 text-amber-300 text-[10px] font-medium">
                            Nowy
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleRemotePreview(file.url)}
                          title={isPreviewing ? 'Zatrzymaj podgląd' : 'Odsłuchaj ze strony'}
                          className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                            isPreviewing
                              ? 'bg-rose-500 text-white'
                              : 'bg-slate-800 hover:bg-slate-700 text-amber-300'
                          }`}
                        >
                          {isPreviewing ? (
                            <Square className="w-3.5 h-3.5" />
                          ) : (
                            <Play className="w-3.5 h-3.5 fill-current" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {scanResult.staleLocalSynced.length > 0 && (
              <div className="p-2.5 rounded-lg bg-rose-950/30 border border-rose-900/60 text-[11px] text-rose-200 space-y-1">
                <div className="font-semibold">
                  Pliki na kontrolerze usunięte z katalogu WWW ({scanResult.staleLocalSynced.length}) — zostaną usunięte przy synchronizacji:
                </div>
                <div className="flex flex-wrap gap-1.5 font-mono">
                  {scanResult.staleLocalSynced.map((s) => (
                    <span
                      key={s.id}
                      className="px-2 py-0.5 rounded bg-rose-950/70 border border-rose-800/80"
                    >
                      {s.remoteFilename || s.name}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* NEW SECTION 2: Weekly / Daily Bell Randomizer */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div className="flex items-center gap-2.5">
            <Shuffle className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Losowanie Dzwonków Bez Powtórzeń (1 Dzwonek na Cały Dzień)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Losowanie bez powtórzeń na wybraną liczbę tygodni (4, 8, 12 lub własną) po 5 lub 6 dni (z opcją soboty) — wybrany na dany dzień dzwonek gra przez cały dzień
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSaveRandomizer}
              disabled={isSavingRand}
              className="px-3.5 py-1.5 text-xs font-semibold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm"
            >
              {randSavedOk ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              <span>{isSavingRand ? 'Zapisywanie...' : randSavedOk ? 'Zapisano!' : 'Zapisz ustawienia'}</span>
            </button>
          </div>
        </div>

        {/* Dedicated Master Switch: Drawn Daily Bells vs Default Schedule Bells */}
        <div
          className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
            randomizer.enabled
              ? 'bg-emerald-950/35 border-emerald-700/70'
              : 'bg-slate-900/90 border-slate-700/80'
          }`}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-2">
              <span>Włącznik dzwonków wylosowanych</span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                  randomizer.enabled
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-slate-700 text-slate-200'
                }`}
              >
                {randomizer.enabled ? 'WŁĄCZONY' : 'WYŁĄCZONY'}
              </span>
            </div>
            <p className="text-xs text-slate-300">
              {randomizer.enabled
                ? 'Aktywny tryb: w wybrane dni tygodnia dzwonią dzwonki wylosowane na dany dzień (zastępują dzwonki z harmonogramu).'
                : 'Tryb nieaktywny: dzwonią domyślne dzwonki ustawione w harmonogramie lekcji.'}
            </p>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-700 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={randomizer.enabled}
              disabled={isTogglingRand}
              onClick={() => handleToggleRandomizerEnabled(true)}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                randomizer.enabled
                  ? 'bg-emerald-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {isTogglingRand && !randomizer.enabled ? 'Włączanie...' : 'Włączone (Wylosowane)'}
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={!randomizer.enabled}
              disabled={isTogglingRand}
              onClick={() => handleToggleRandomizerEnabled(false)}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                !randomizer.enabled
                  ? 'bg-amber-400 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {isTogglingRand && randomizer.enabled ? 'Wyłączanie...' : 'Wyłączone (Harmonogram)'}
            </button>
          </div>
        </div>

        {status?.dailyRandomBell?.enabled && status.dailyRandomBell.soundName && (
          <div className="p-3 rounded-lg bg-emerald-950/40 border border-emerald-800/70 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-200">
              <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                Dzisiejszy wylosowany dzwonek na cały dzień:{' '}
                <strong className="text-white">{status.dailyRandomBell.soundName}</strong>
              </span>
            </div>
            <span className="font-mono text-[11px] text-emerald-300">
              Tydzień od {status.dailyRandomBell.weekKey}
            </span>
          </div>
        )}

        {/* Randomizer Settings Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          {/* Left: Schedule & Active Days */}
          <div className="lg:col-span-6 p-4 rounded-lg bg-slate-900/70 border border-slate-700/60 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Dzień automatycznego losowania
                </label>
                <select
                  value={randomizer.drawDayOfWeek}
                  onChange={(e) => updateRandomizer({ drawDayOfWeek: Number(e.target.value) })}
                  className="w-full px-2.5 py-1.5 bg-slate-800 border border-slate-700 rounded text-amber-300 text-xs"
                >
                  <option value={0}>Niedziela (losuje na nowy tydzień)</option>
                  <option value={6}>Sobota</option>
                  <option value={5}>Piątek</option>
                  <option value={1}>Poniedziałek (rano na bieżący tydzień)</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Godzina losowania</label>
                <input
                  type="time"
                  value={randomizer.drawTime}
                  onChange={(e) => updateRandomizer({ drawTime: e.target.value })}
                  className="w-full px-2.5 py-1.5 bg-slate-800 border border-slate-700 rounded text-slate-200 font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-300">
                  Dni lekcyjne w tygodniu ({sortedActiveDays.length} dzwonków na tydzień):
                </span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateRandomizer({ activeDays: [1, 2, 3, 4, 5] })}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer"
                  >
                    Pn–Pt (5)
                  </button>
                  <button
                    type="button"
                    onClick={() => updateRandomizer({ activeDays: [1, 2, 3, 4, 5, 6] })}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-amber-300 cursor-pointer"
                  >
                    Pn–Sb (6)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
                {WEEK_DAYS_ORDERED.map((day) => {
                  const selected = randomizer.activeDays.includes(day.key);
                  return (
                    <button
                      key={day.key}
                      type="button"
                      onClick={() => toggleRandomizerDay(day.key)}
                      className={`py-2 rounded-lg border text-center font-semibold transition-colors cursor-pointer ${
                        selected
                          ? 'bg-amber-400/20 border-amber-500 text-amber-300'
                          : 'bg-slate-950/60 border-slate-800 text-slate-500 hover:text-slate-300'
                      }`}
                    >
                      {day.short}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-300">
                  Okres bez powtórzeń (liczba tygodni):
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[4, 8, 12].map((w) => {
                    const isPresetActive = noRepeatWeeksValue === w;
                    return (
                      <button
                        key={w}
                        type="button"
                        onClick={() => updateRandomizer({ noRepeatWeeks: w })}
                        className={`px-2.5 py-1 rounded border text-[11px] font-semibold transition-colors cursor-pointer ${
                          isPresetActive
                            ? 'bg-amber-400 text-slate-950 border-amber-300'
                            : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                        }`}
                      >
                        {w} tyg.
                      </button>
                    );
                  })}
                  <div
                    className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] ${
                      ![4, 8, 12].includes(noRepeatWeeksValue)
                        ? 'bg-amber-400/15 border-amber-500 text-amber-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => customWeeksInputRef.current?.focus()}
                      className="font-semibold cursor-pointer"
                    >
                      Inna:
                    </button>
                    <input
                      ref={customWeeksInputRef}
                      type="number"
                      min={1}
                      max={52}
                      value={noRepeatWeeksValue}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          updateRandomizer({
                            noRepeatWeeks: Math.min(52, Math.max(1, Math.round(val))),
                          });
                        }
                      }}
                      className="w-12 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-center font-mono text-amber-300 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                </div>
              </div>

              <div
                className={`p-2 rounded border text-[11px] ${
                  effectivePoolCount >= requiredUniqueSlots
                    ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300'
                    : 'bg-amber-950/30 border-amber-800/60 text-amber-200'
                }`}
              >
                Potrzebnych dzwonków bez powtórzeń:{' '}
                <strong>
                  {noRepeatWeeksValue} tyg. × {sortedActiveDays.length} dni = {requiredUniqueSlots}
                </strong>{' '}
                (w puli: <strong>{effectivePoolCount}</strong>).{' '}
                {effectivePoolCount >= requiredUniqueSlots
                  ? `Pełne ${noRepeatWeeksValue} tyg. zagrają bez ani jednego powtórzenia.`
                  : `Po wykorzystaniu wszystkich ${effectivePoolCount} unikalnych dźwięków cykl płynnie zacznie się od najdawniej użytych.`}
              </div>
            </div>

            <div className="space-y-2 pt-1 border-t border-slate-800">
              <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={randomizer.avoidRepeatsInWeek}
                  onChange={(e) => updateRandomizer({ avoidRepeatsInWeek: e.target.checked })}
                  className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-amber-500 focus:ring-0 cursor-pointer"
                />
                <span>
                  Nie powtarzaj dzwonków przez wybrane{' '}
                  <strong>{noRepeatWeeksValue}</strong>{' '}
                  {noRepeatWeeksValue === 1 ? 'tydzień' : noRepeatWeeksValue < 5 ? 'tygodnie' : 'tygodni'}
                </span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={randomizer.applyToWarningBell}
                  onChange={(e) => updateRandomizer({ applyToWarningBell: e.target.checked })}
                  className="w-4 h-4 rounded bg-slate-950 border-slate-700 text-amber-500 focus:ring-0 cursor-pointer"
                />
                <span>Zastąp wylosowanym dźwiękiem również dzwonek przywoławczy (1 min przed lekcją)</span>
              </label>
            </div>
          </div>

          {/* Right: Sound Pool & Manual Draw Triggers */}
          <div className="lg:col-span-6 p-4 rounded-lg bg-slate-900/70 border border-slate-700/60 space-y-3 flex flex-col justify-between">
            <div className="space-y-3">
              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Pula dźwięków do losowania (aktywnych: {effectivePoolCount})
                </label>
                <select
                  value={randomizer.sourceMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as BellRandomizerConfig['sourceMode'];
                    updateRandomizer({
                      sourceMode: nextMode,
                      ...(nextMode === 'folder' && !randomizer.sourceFolderId
                        ? { sourceFolderId: bellFolders[0]?.id || '__uncategorized__' }
                        : {}),
                    });
                  }}
                  className="w-full px-2.5 py-1.5 bg-slate-800 border border-slate-700 rounded text-slate-100 text-xs"
                >
                  <option value="all_custom">
                    Wszystkie własne i z katalogu WWW ({custom.length} plików)
                  </option>
                  <option value="folder">
                    Z konkretnego katalogu dzwonków ({bellFolders.length} katalogów)
                  </option>
                  <option value="all_sounds">
                    Wszystkie melodie w kontrolerze (wbudowane + własne: {sounds.length})
                  </option>
                  <option value="selected_ids">
                    Tylko wybrane ręcznie dźwięki ({randomizer.selectedSoundIds.length})
                  </option>
                </select>

                {randomizer.sourceMode === 'folder' && (
                  <div className="mt-2.5 p-2.5 rounded-lg bg-slate-950/70 border border-slate-800 space-y-2">
                    <label className="block text-[11px] font-semibold text-amber-300">
                      Wybierz katalog do losowania:
                    </label>
                    <select
                      value={randomizer.sourceFolderId || ''}
                      onChange={(e) =>
                        updateRandomizer({ sourceFolderId: e.target.value || null })
                      }
                      className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-100 text-xs"
                    >
                      <option value="">-- Wybierz katalog dzwonków --</option>
                      {bellFolders.map((f) => {
                        const cnt = folderCounts.counts.get(f.id) || 0;
                        return (
                          <option key={f.id} value={f.id}>
                            {f.name} ({cnt} {cnt === 1 ? 'plik' : cnt < 5 && cnt > 1 ? 'pliki' : 'plików'})
                          </option>
                        );
                      })}
                      <option value="__uncategorized__">
                        Bez katalogu ({folderCounts.uncategorized} plików)
                      </option>
                    </select>
                    {bellFolders.length === 0 && (
                      <p className="text-[11px] text-amber-300/90">
                        Nie utworzono jeszcze żadnego katalogu — dodaj katalog w sekcji „Katalogi dzwonków” poniżej (np. Dzwonki świąteczne).
                      </p>
                    )}
                    {randomizer.sourceFolderId && effectivePoolCount === 0 && (
                      <p className="text-[11px] text-rose-300">
                        Wybrany katalog nie zawiera jeszcze żadnych dzwonków — wgraj nowe pliki lub przenieś istniejące do tego katalogu.
                      </p>
                    )}
                  </div>
                )}

                {randomizer.sourceMode === 'all_custom' && custom.length === 0 && (
                  <p className="text-[11px] text-amber-300/90 mt-1">
                    Brak własnych dźwięków na kontrolerze — dopóki nie pobierzesz plików z WWW, losowanie skorzysta z wbudowanych melodii.
                  </p>
                )}
              </div>

              {randomizer.sourceMode === 'selected_ids' && (
                <div className="max-h-36 overflow-y-auto p-2 rounded bg-slate-950/70 border border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {sounds.map((s) => (
                    <label
                      key={s.id}
                      className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer truncate"
                    >
                      <input
                        type="checkbox"
                        checked={randomizer.selectedSoundIds.includes(s.id)}
                        onChange={() => toggleRandomizerSelectedSound(s.id)}
                        className="w-3.5 h-3.5 rounded bg-slate-900 border-slate-700 text-amber-500 focus:ring-0 cursor-pointer shrink-0"
                      />
                      <span className="truncate">{s.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-800 space-y-2">
              <button
                type="button"
                disabled={isDrawingRand || (randomizer.sourceMode === 'folder' && effectivePoolCount === 0)}
                onClick={() => handleDrawRandomBells('cycle')}
                className="w-full px-3 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-sm"
              >
                <Shuffle className="w-4 h-4" />
                <span>Wylosuj plan bez powtórzeń na {noRepeatWeeksValue} tyg.</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isDrawingRand}
                  onClick={() => handleDrawRandomBells('current')}
                  className="flex-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  <Shuffle className="w-3.5 h-3.5 text-amber-400" />
                  <span>Tylko bieżący tydzień</span>
                </button>

                <button
                  type="button"
                  disabled={isDrawingRand}
                  onClick={() => handleDrawRandomBells('next')}
                  className="flex-1 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  <Calendar className="w-3.5 h-3.5 text-sky-400" />
                  <span>Tylko przyszły tydzień</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {randMsg && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
              randMsg.type === 'error'
                ? 'bg-rose-950/50 border-rose-800 text-rose-200'
                : 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
            }`}
          >
            {randMsg.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <Check className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{randMsg.text}</span>
          </div>
        )}

        {!randomizer.enabled && Object.keys(randomizer.weekAssignments).length > 0 && (
          <div className="p-3 rounded-lg bg-amber-950/40 border border-amber-700/70 text-xs flex flex-wrap items-center justify-between gap-3 text-amber-100">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                Masz już wylosowane dzwonki, ale włącznik powyżej jest <strong>WYŁĄCZONY</strong> — obecnie nadal dzwonią dzwonki ustawione w harmonogramie.
              </span>
            </div>
            <button
              type="button"
              disabled={isTogglingRand}
              onClick={() => handleToggleRandomizerEnabled(true)}
              className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              Włącz wylosowane dzwonki
            </button>
          </div>
        )}

        {/* Current Week Drawn Bells Schedule */}
        <div className="space-y-3">
          <div className="p-4 rounded-xl bg-slate-900/60 border border-slate-700/60 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-200 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-amber-400" />
                Bieżący tydzień (od {currentWeekKey})
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                {pastHistoryWeeksCount > 0 && (
                  <span>Zapamiętana historia bez powtórzeń: {pastHistoryWeeksCount} tyg. wstecz</span>
                )}
                {randomizer.lastDrawnAt && (
                  <span>
                    Ostatnie losowanie: {new Date(randomizer.lastDrawnAt).toLocaleString('pl-PL')}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              {sortedActiveDays.map((dayKey) => {
                const dayMeta = WEEK_DAYS_ORDERED.find((d) => d.key === dayKey)!;
                const assignedId = currentWeekMap[dayKey] || '';
                const assignedSound = assignedId ? soundById.get(assignedId) : undefined;
                const isToday = dayKey === todayJsDay;
                const isPlayingThis = assignedSound && activePlayingId === assignedSound.id;

                return (
                  <div
                    key={dayKey}
                    className={`p-3 rounded-lg border space-y-2 ${
                      isToday
                        ? 'bg-amber-500/10 border-amber-500/60'
                        : 'bg-slate-950/70 border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-bold text-white">{dayMeta.name}</span>
                        {isToday && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 text-[9px] font-extrabold uppercase">
                            Dziś
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {assignedSound && (
                          <button
                            type="button"
                            onClick={() => handleTogglePlay(assignedSound)}
                            title="Odsłuchaj"
                            className={`p-1.5 rounded-md cursor-pointer ${
                              isPlayingThis
                                ? 'bg-rose-500 text-white'
                                : 'bg-slate-800 hover:bg-slate-700 text-amber-300'
                            }`}
                          >
                            {isPlayingThis ? (
                              <Square className="w-3 h-3" />
                            ) : (
                              <Play className="w-3 h-3 fill-current" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isDrawingRand}
                          onClick={() => handleDrawRandomBells('current', dayKey, currentWeekKey)}
                          title={`Przelosuj dzwonek tylko dla: ${dayMeta.name}`}
                          className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white cursor-pointer disabled:opacity-40"
                        >
                          <Shuffle className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <select
                      aria-label={`Melodia dla ${dayMeta.name} (${currentWeekKey})`}
                      disabled={isDrawingRand}
                      value={assignedSound ? assignedSound.id : ''}
                      onChange={(e) =>
                        handleManualAssignDaySound(currentWeekKey, dayKey, e.target.value)
                      }
                      title="Kliknij, aby ręcznie podmienić wylosowaną melodię na inną"
                      className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700/80 text-[11px] text-amber-300 focus:outline-none focus:border-amber-400 cursor-pointer disabled:opacity-50"
                    >
                      {!assignedSound && (
                        <option value="" disabled>
                          — Wybierz lub wylosuj melodię —
                        </option>
                      )}
                      {custom.length > 0 && (
                        <optgroup label="Własne i z katalogu WWW">
                          {custom.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="Wbudowane melodie">
                        {presets.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                );
              })}
            </div>
          </div>

          {plannedFutureWeeks.length > 0 && (
            <div className="p-4 rounded-xl bg-slate-900/40 border border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-bold text-sky-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>
                    Zaplanowane kolejne tygodnie bez powtórzeń ({plannedFutureWeeks.length})
                  </span>
                </div>
                <span className="text-[11px] text-slate-400">
                  Okno bez powtórzeń: {noRepeatWeeksValue} tyg. · Możesz ręcznie podmienić dowolny dzień
                </span>
              </div>

              <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
                {plannedFutureWeeks.map((wk, idx) => {
                  const wkMap = randomizer.weekAssignments[wk] || {};
                  const isNextWeek = wk === nextWeekKey;
                  return (
                    <div
                      key={wk}
                      className="p-3 rounded-lg bg-slate-950/60 border border-slate-800/90 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-sky-200">
                          Tydzień {idx + 2} (od {wk}){isNextWeek ? ' · Przyszły tydzień' : ''}
                        </span>
                        <button
                          type="button"
                          disabled={isDrawingRand}
                          onClick={() => handleDrawRandomBells('next', undefined, wk)}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[10px] cursor-pointer disabled:opacity-40 flex items-center gap-1"
                        >
                          <Shuffle className="w-2.5 h-2.5" />
                          <span>Przelosuj tydzień</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                        {sortedActiveDays.map((dayKey) => {
                          const dayMeta = WEEK_DAYS_ORDERED.find((d) => d.key === dayKey)!;
                          const assignedId = wkMap[dayKey] || '';
                          const assignedSound = assignedId ? soundById.get(assignedId) : undefined;
                          const isPlayingThis = assignedSound && activePlayingId === assignedSound.id;
                          return (
                            <div
                              key={dayKey}
                              className="p-2 rounded bg-slate-900/70 border border-slate-800/80 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-semibold text-slate-300">{dayMeta.name}</span>
                                <div className="flex items-center gap-0.5 shrink-0">
                                  {assignedSound && (
                                    <button
                                      type="button"
                                      onClick={() => handleTogglePlay(assignedSound)}
                                      title="Odsłuchaj"
                                      className={`p-1 rounded cursor-pointer ${
                                        isPlayingThis
                                          ? 'bg-rose-500 text-white'
                                          : 'text-slate-400 hover:text-amber-300'
                                      }`}
                                    >
                                      {isPlayingThis ? (
                                        <Square className="w-2.5 h-2.5" />
                                      ) : (
                                        <Play className="w-2.5 h-2.5 fill-current" />
                                      )}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={isDrawingRand}
                                    onClick={() => handleDrawRandomBells('next', dayKey, wk)}
                                    title={`Przelosuj ${dayMeta.name} (${wk})`}
                                    className="p-1 rounded text-slate-400 hover:text-white cursor-pointer disabled:opacity-40"
                                  >
                                    <Shuffle className="w-2.5 h-2.5" />
                                  </button>
                                </div>
                              </div>

                              <select
                                aria-label={`Melodia dla ${dayMeta.name} (${wk})`}
                                disabled={isDrawingRand}
                                value={assignedSound ? assignedSound.id : ''}
                                onChange={(e) =>
                                  handleManualAssignDaySound(wk, dayKey, e.target.value)
                                }
                                title="Kliknij, aby ręcznie podmienić wylosowaną melodię na inną"
                                className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800 text-[11px] text-sky-300 focus:outline-none focus:border-sky-400 cursor-pointer disabled:opacity-50"
                              >
                                {!assignedSound && (
                                  <option value="" disabled>
                                    — Wybierz melodię —
                                  </option>
                                )}
                                {custom.length > 0 && (
                                  <optgroup label="Własne i z katalogu WWW">
                                    {custom.map((s) => (
                                      <option key={s.id} value={s.id}>
                                        {s.name}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                <optgroup label="Wbudowane melodie">
                                  {presets.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      {s.name}
                                    </option>
                                  ))}
                                </optgroup>
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Built-in Presets Grid */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-amber-400" />
            Wbudowane Melodie Bezstresowe ({presets.length})
          </h3>
          <span className="text-xs text-slate-400">
            Synteza czystego dźwięku 44.1 kHz PCM bez zniekształceń
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {presets.map((sound) => {
            const isPlaying = activePlayingId === sound.id;
            const isDefaultStart = config.defaultStartSoundId === sound.id;
            const isDefaultEnd = config.defaultEndSoundId === sound.id;

            return (
              <div
                key={sound.id}
                className={`p-4 rounded-xl border transition-all flex flex-col justify-between ${
                  isPlaying
                    ? 'bg-amber-500/10 border-amber-500/50 shadow-md'
                    : 'bg-slate-800/80 border-slate-700/70 hover:border-slate-600'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                        {sound.name}
                      </h4>
                      <div className="text-[11px] text-amber-400/90 font-mono mt-0.5">
                        {sound.musicalKey} · {sound.durationSeconds}s
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleTogglePlay(sound)}
                      className={`p-2.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
                        isPlaying
                          ? 'bg-rose-500 text-white hover:bg-rose-600'
                          : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                      }`}
                      title={isPlaying ? 'Zatrzymaj' : 'Odsłuchaj melodię'}
                    >
                      {isPlaying ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
                    </button>
                  </div>

                  <p className="text-xs text-slate-300 mt-2.5 leading-relaxed">{sound.description}</p>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-700/60 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {sound.tags.map((tag) => (
                      <span
                        key={tag}
                        className="text-[10px] text-slate-400 bg-slate-900 border border-slate-700/80 px-1.5 py-0.5 rounded"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  <div className="text-[11px] font-mono">
                    {isDefaultStart && <span className="text-emerald-400 font-semibold">Domyślny Lekcja</span>}
                    {isDefaultEnd && <span className="text-sky-400 font-semibold">Domyślny Przerwa</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Bell Folders Management & Custom Uploads / Audio Trimmer */}
      <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/60">
          <div className="flex items-center gap-2.5">
            <Folder className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Katalogi Dzwonków ({bellFolders.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Twórz tematyczne foldery (np. Dzwonki świąteczne, Wiosna, Egzaminy) — możesz przypisać dźwięki przy wgrywaniu lub losować z wybranego katalogu.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowNewFolderForm((v) => !v)}
            className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-xs transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>{showNewFolderForm ? 'Ukryj formularz' : 'Dodaj katalog'}</span>
          </button>
        </div>

        {showNewFolderForm && (
          <form
            onSubmit={handleCreateFolder}
            className="p-3.5 rounded-xl bg-slate-900/80 border border-amber-500/40 grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs"
          >
            <div className="md:col-span-4">
              <label className="block text-slate-300 font-medium mb-1">Nazwa katalogu *</label>
              <input
                type="text"
                required
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="np. Dzwonki świąteczne"
                className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="md:col-span-5">
              <label className="block text-slate-300 font-medium mb-1">Opis (opcjonalnie)</label>
              <input
                type="text"
                value={newFolderDesc}
                onChange={(e) => setNewFolderDesc(e.target.value)}
                placeholder="np. Kolędy i dzwonki zimowe na grudzień"
                className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-amber-400"
              />
            </div>
            <div className="md:col-span-3 flex items-center gap-2">
              <button
                type="submit"
                disabled={isCreatingFolder || !newFolderName.trim()}
                className="flex-1 py-1.5 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
              >
                {isCreatingFolder ? 'Tworzenie...' : 'Utwórz katalog'}
              </button>
              <button
                type="button"
                onClick={() => setShowNewFolderForm(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                title="Anuluj"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}

        {folderMsg && (
          <div
            className={`p-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
              folderMsg.type === 'error'
                ? 'bg-rose-950/50 border-rose-800 text-rose-200'
                : 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
            }`}
          >
            <span>{folderMsg.text}</span>
            <button
              type="button"
              onClick={() => setFolderMsg(null)}
              className="text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Folder Filter & Management Bar */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setActiveFolderFilter('__all__')}
            className={`px-3 py-1.5 rounded-lg border font-semibold transition-colors cursor-pointer ${
              activeFolderFilter === '__all__'
                ? 'bg-amber-400 text-slate-950 border-amber-300'
                : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:bg-slate-800'
            }`}
          >
            Wszystkie własne ({custom.length})
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveFolderFilter('__uncategorized__');
              setUploadFolderId('');
            }}
            className={`px-3 py-1.5 rounded-lg border font-medium transition-colors cursor-pointer ${
              activeFolderFilter === '__uncategorized__'
                ? 'bg-amber-400 text-slate-950 border-amber-300'
                : 'bg-slate-900/80 border-slate-700 text-slate-300 hover:bg-slate-800'
            }`}
          >
            Bez katalogu ({folderCounts.uncategorized})
          </button>

          {bellFolders.map((folder) => {
            const count = folderCounts.counts.get(folder.id) || 0;
            const isActive = activeFolderFilter === folder.id;
            const isEditing = editingFolderId === folder.id;
            const isConfirmDelete = confirmDeleteFolderId === folder.id;

            if (isEditing) {
              return (
                <div
                  key={folder.id}
                  className="flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border border-amber-500/70"
                >
                  <input
                    type="text"
                    value={editingFolderName}
                    onChange={(e) => setEditingFolderName(e.target.value)}
                    className="px-2 py-0.5 bg-slate-950 border border-slate-700 rounded text-slate-100 text-xs w-36"
                    placeholder="Nazwa katalogu"
                  />
                  <input
                    type="text"
                    value={editingFolderDesc}
                    onChange={(e) => setEditingFolderDesc(e.target.value)}
                    className="px-2 py-0.5 bg-slate-950 border border-slate-700 rounded text-slate-300 text-xs w-40"
                    placeholder="Opis (opcjonalnie)"
                  />
                  <button
                    type="button"
                    disabled={isSavingFolder || !editingFolderName.trim()}
                    onClick={() => handleSaveEditedFolder(folder.id)}
                    className="px-2 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer disabled:opacity-50"
                  >
                    Zapisz
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingFolderId(null)}
                    className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    Anuluj
                  </button>
                </div>
              );
            }

            if (isConfirmDelete) {
              return (
                <div
                  key={folder.id}
                  className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded-lg bg-rose-950/70 border border-rose-700 text-rose-100"
                >
                  <span className="font-semibold">Usunąć „{folder.name}”?</span>
                  <label className="flex items-center gap-1 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deleteFolderSoundsToo}
                      onChange={(e) => setDeleteFolderSoundsToo(e.target.checked)}
                      className="w-3.5 h-3.5 rounded bg-slate-950 border-rose-700"
                    />
                    <span>Usuń też pliki ({count})</span>
                  </label>
                  <button
                    type="button"
                    disabled={isDeletingFolder}
                    onClick={() => handleConfirmDeleteFolder(folder.id)}
                    className="px-2 py-0.5 rounded bg-rose-500 hover:bg-rose-400 text-white font-bold cursor-pointer"
                  >
                    {isDeletingFolder ? 'Usuwanie...' : 'Potwierdź'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteFolderId(null);
                      setDeleteFolderSoundsToo(false);
                    }}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  >
                    Anuluj
                  </button>
                </div>
              );
            }

            return (
              <div
                key={folder.id}
                className={`flex items-center rounded-lg border transition-colors ${
                  isActive
                    ? 'bg-amber-400/20 border-amber-400 text-amber-200'
                    : 'bg-slate-900/80 border-slate-700 text-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setActiveFolderFilter(folder.id);
                    setUploadFolderId(folder.id);
                  }}
                  title={folder.description || folder.name}
                  className="px-2.5 py-1.5 flex items-center gap-1.5 font-medium cursor-pointer"
                >
                  <Folder className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{folder.name}</span>
                  <span className="px-1.5 py-0.2 rounded bg-slate-950/70 text-[10px] font-mono text-slate-300">
                    {count}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingFolderId(folder.id);
                    setEditingFolderName(folder.name);
                    setEditingFolderDesc(folder.description || '');
                    setConfirmDeleteFolderId(null);
                  }}
                  title="Zmień nazwę katalogu"
                  className="p-1.5 text-slate-400 hover:text-amber-300 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteFolderId(folder.id);
                    setDeleteFolderSoundsToo(false);
                    setEditingFolderId(null);
                  }}
                  title="Usuń katalog"
                  className="pr-2 pl-1 py-1.5 text-slate-400 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Custom Uploads & Audio Trimmer Component */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Upload Form + Audio Trimmer (5 cols) */}
        <div className="lg:col-span-5 bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-700/60">
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Wgraj i Przytnij Dźwięk
              </h3>
            </div>
            <span className="text-[11px] text-slate-400 font-mono">MP3 / WAV / OGG / M4A / FLAC</span>
          </div>

          <form onSubmit={handleUploadSubmit} className="space-y-3 text-xs">
            <div>
              <label className="block text-slate-300 mb-1">Zapisz do katalogu</label>
              <div className="flex items-center gap-2">
                <select
                  value={uploadFolderId}
                  onChange={(e) => setUploadFolderId(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-amber-400"
                >
                  <option value="">Bez katalogu (ogólne własne)</option>
                  {bellFolders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setShowNewFolderForm(true)}
                  title="Utwórz nowy katalog"
                  className="px-2.5 py-1.5 rounded bg-slate-700 hover:bg-slate-600 text-amber-300 font-semibold cursor-pointer shrink-0 flex items-center gap-1"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>Nowy</span>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-slate-300 mb-1">Plik audio ze szkoły (max 25 MB)</label>
              <input
                ref={uploadFileInputRef}
                type="file"
                accept=".mp3,.wav,.ogg,.m4a,.flac"
                onChange={handleFileChange}
                className="w-full text-slate-400 text-xs file:mr-2 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-xs file:bg-slate-700 file:text-slate-200 hover:file:bg-slate-600 file:cursor-pointer"
              />
            </div>

            {/* Interactive Audio Trimmer Panel */}
            {fileData && (
              <div className="p-3.5 rounded-xl bg-slate-900/90 border border-amber-500/35 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-amber-300 font-bold">
                    <Scissors className="w-3.5 h-3.5" />
                    <span>Przycinanie dzwonka przed zapisem</span>
                  </div>
                  {trimTotalDuration > 0 && (
                    <span className="font-mono text-[11px] text-slate-300">
                      Wybrano:{' '}
                      <strong className="text-amber-300">
                        {Math.max(0, trimEnd - trimStart).toFixed(2)}s
                      </strong>{' '}
                      / {trimTotalDuration.toFixed(2)}s
                    </span>
                  )}
                </div>

                {isDecodingAudio ? (
                  <div className="py-4 text-center text-[11px] text-slate-400">
                    Analizowanie przebiegu fali dźwiękowej...
                  </div>
                ) : waveformPeaks.length > 0 && trimTotalDuration > 0 ? (
                  <>
                    {/* Live Current Time & Marked Range Readout */}
                    <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px]">
                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-block w-2 h-2 rounded-full ${
                            trimPreviewMode !== null ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'
                          }`}
                        />
                        <span className="text-slate-400">Aktualny czas:</span>
                        <span className="font-mono font-bold text-emerald-300 text-xs">
                          {formatAudioTime(trimPlayheadSec)}
                        </span>
                        <span className="font-mono text-slate-500">
                          / {formatAudioTime(trimTotalDuration)}
                        </span>
                      </div>

                      <div className="font-mono text-[10px] text-slate-300">
                        Wycinek:{' '}
                        <span className="text-amber-300 font-semibold">
                          {formatAudioTime(trimStart)}
                        </span>
                        {' – '}
                        <span className="text-sky-300 font-semibold">
                          {formatAudioTime(trimEnd)}
                        </span>
                      </div>
                    </div>

                    {/* Draggable Waveform Visualization */}
                    <div className="space-y-1">
                      <div
                        ref={waveformContainerRef}
                        onPointerDown={handleWaveformPointerDown}
                        onPointerMove={handleWaveformPointerMove}
                        onPointerUp={handleWaveformPointerUp}
                        onPointerCancel={handleWaveformPointerUp}
                        className="relative h-16 bg-slate-950 border border-slate-800 rounded-lg px-1.5 py-2 flex items-center gap-[2px] cursor-ew-resize select-none touch-none overflow-hidden"
                        title="Kliknij lub przeciągnij po fali, aby przewinąć odsłuch"
                      >
                        {waveformPeaks.map((peak, idx) => {
                          const barSec = ((idx + 0.5) / waveformPeaks.length) * trimTotalDuration;
                          const inRange = barSec >= trimStart && barSec <= trimEnd;
                          return (
                            <div
                              key={idx}
                              className={`flex-1 rounded-full transition-colors pointer-events-none ${
                                inRange ? 'bg-amber-400' : 'bg-slate-700/45'
                              }`}
                              style={{ height: `${Math.round(peak * 100)}%` }}
                            />
                          );
                        })}

                        {/* Cut Start Marker Line */}
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-amber-300/80 pointer-events-none"
                          style={{
                            left: `${Math.max(0, Math.min(100, (trimStart / trimTotalDuration) * 100))}%`,
                          }}
                        />

                        {/* Cut End Marker Line */}
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-sky-400/80 pointer-events-none"
                          style={{
                            left: `${Math.max(0, Math.min(100, (trimEnd / trimTotalDuration) * 100))}%`,
                          }}
                        />

                        {/* Live Scrub / Playback Playhead */}
                        <div
                          className="absolute top-0 bottom-0 w-0.5 bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)] pointer-events-none"
                          style={{
                            left: `${Math.max(0, Math.min(100, (trimPlayheadSec / trimTotalDuration) * 100))}%`,
                          }}
                        >
                          <div className="w-2.5 h-2.5 -ml-[4px] -mt-0.5 rounded-full bg-emerald-400 border border-slate-950" />
                        </div>
                      </div>

                      {/* Playback Scrub Slider */}
                      <div className="flex items-center gap-2 text-[10px] text-slate-400">
                        <span className="shrink-0">Przewijanie:</span>
                        <input
                          type="range"
                          min={0}
                          max={trimTotalDuration}
                          step={0.01}
                          value={Math.min(trimTotalDuration, trimPlayheadSec)}
                          onPointerDown={() => {
                            isScrubbingWaveformRef.current = true;
                          }}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            handleSeekTrimAudio(val, false);
                          }}
                          onPointerUp={(e) => {
                            isScrubbingWaveformRef.current = false;
                            const val = parseFloat(e.currentTarget.value);
                            handleSeekTrimAudio(val, true);
                          }}
                          onPointerCancel={() => {
                            isScrubbingWaveformRef.current = false;
                          }}
                          aria-label="Przewijanie pozycji odtwarzania"
                          className="flex-1 accent-emerald-400 cursor-pointer h-1.5"
                        />
                      </div>
                    </div>

                    {/* Transport & Live Start/End Cut Here Buttons */}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={handleToggleFullPreview}
                        className={`px-3 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 cursor-pointer transition-colors ${
                          trimPreviewMode === 'full'
                            ? 'bg-rose-500 hover:bg-rose-400 text-white'
                            : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                        }`}
                      >
                        {trimPreviewMode === 'full' ? (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            <span>Pauza</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>Odsłuchaj (od pozycji)</span>
                          </>
                        )}
                      </button>

                      {!isStartCutMarked ? (
                        <button
                          type="button"
                          onClick={handleMarkStartCutHere}
                          className="px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
                          title="Ustaw początek przycięcia w aktualnym momencie odsłuchu"
                        >
                          <Scissors className="w-3.5 h-3.5" />
                          <span>Start cut here</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={handleMarkEndCutHere}
                            className="px-3 py-1.5 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm animate-pulse"
                            title="Ustaw koniec przycięcia w aktualnym momencie odsłuchu"
                          >
                            <Scissors className="w-3.5 h-3.5" />
                            <span>End cut here</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleMarkStartCutHere}
                            title="Przenieś początek w bieżące miejsce"
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={handleToggleTrimPreview}
                        disabled={trimEnd - trimStart < 0.3}
                        className={`ml-auto px-3 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-40 ${
                          trimPreviewMode === 'clip'
                            ? 'bg-rose-500 hover:bg-rose-400 text-white'
                            : 'bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300'
                        }`}
                      >
                        {trimPreviewMode === 'clip' ? (
                          <>
                            <Square className="w-3 h-3" />
                            <span>Zatrzymaj wycinek</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3 fill-current" />
                            <span>Odsłuchaj wycinek</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Quick Duration Presets */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] pt-1 border-t border-slate-800/80">
                      <span className="text-slate-400 mr-1">Szybko:</span>
                      <button
                        type="button"
                        onClick={() => {
                          setTrimStart(0);
                          setTrimEnd(trimTotalDuration);
                          setIsStartCutMarked(false);
                        }}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                      >
                        Cały plik
                      </button>
                      {[5, 8, 12, 15].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => {
                            const nextEnd = Math.min(trimTotalDuration, Math.round((trimStart + sec) * 100) / 100);
                            setTrimEnd(Math.max(Math.min(trimTotalDuration, Math.round((trimStart + 0.5) * 100) / 100), nextEnd));
                            setIsStartCutMarked(false);
                          }}
                          className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 cursor-pointer"
                        >
                          +{sec}s
                        </button>
                      ))}
                    </div>

                    {/* Precision Range & Numeric Controls */}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="flex items-center justify-between text-[11px] text-slate-300 mb-1">
                          <span>Początek (Od):</span>
                          <span className="font-mono text-amber-300">{trimStart.toFixed(2)}s</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={Math.round(Math.max(0, trimEnd - 0.3) * 100) / 100}
                          step={0.01}
                          value={trimStart}
                          onChange={(e) => {
                            const val = Math.round(parseFloat(e.target.value) * 100) / 100;
                            setTrimStart(Math.min(val, Math.round(Math.max(0, trimEnd - 0.3) * 100) / 100));
                          }}
                          className="w-full accent-amber-400 cursor-pointer"
                        />
                        <input
                          type="number"
                          min={0}
                          max={Math.round(Math.max(0, trimEnd - 0.3) * 100) / 100}
                          step="any"
                          value={Number(trimStart.toFixed(2))}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            if (Number.isFinite(val)) {
                              setTrimStart(
                                Math.round(Math.max(0, Math.min(val, Math.max(0, trimEnd - 0.3))) * 100) / 100
                              );
                            }
                          }}
                          className="mt-1 w-full px-2 py-1 bg-slate-950 border border-slate-700 rounded text-slate-200 font-mono text-[11px]"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between text-[11px] text-slate-300 mb-1">
                          <span>Koniec (Do):</span>
                          <span className="font-mono text-sky-300">{trimEnd.toFixed(2)}s</span>
                        </div>
                        <input
                          type="range"
                          min={Math.round(Math.min(trimTotalDuration, trimStart + 0.3) * 100) / 100}
                          max={trimTotalDuration}
                          step={0.01}
                          value={trimEnd}
                          onChange={(e) => {
                            const val = Math.round(parseFloat(e.target.value) * 100) / 100;
                            setTrimEnd(
                              Math.max(val, Math.round(Math.min(trimTotalDuration, trimStart + 0.3) * 100) / 100)
                            );
                          }}
                          className="w-full accent-sky-400 cursor-pointer"
                        />
                        <input
                          type="number"
                          min={Math.round(Math.min(trimTotalDuration, trimStart + 0.3) * 100) / 100}
                          max={trimTotalDuration}
                          step="any"
                          value={Number(trimEnd.toFixed(2))}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            if (Number.isFinite(val)) {
                              setTrimEnd(
                                Math.round(Math.min(trimTotalDuration, Math.max(val, trimStart + 0.3)) * 100) / 100
                              );
                            }
                          }}
                          className="mt-1 w-full px-2 py-1 bg-slate-950 border border-slate-700 rounded text-slate-200 font-mono text-[11px]"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={trimFadeOut}
                          onChange={(e) => setTrimFadeOut(e.target.checked)}
                          className="w-3.5 h-3.5 rounded bg-slate-950 border-slate-700 text-amber-400"
                        />
                        <span>Wyciszenie na końcu (Fade-out 1s)</span>
                      </label>
                    </div>
                  </>
                ) : (
                  <div className="space-y-2 text-[11px] text-slate-400">
                    {trimDecodeNote && <p className="text-amber-300/90">{trimDecodeNote}</p>}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-slate-300 mb-0.5">Od (sekundy, opcj.)</label>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={trimStart}
                          onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value) || 0))}
                          className="w-full px-2 py-1 bg-slate-950 border border-slate-700 rounded text-slate-200 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-300 mb-0.5">Do (sekundy, 0 = bez cięcia)</label>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={trimEnd}
                          onChange={(e) => setTrimEnd(Math.max(0, Number(e.target.value) || 0))}
                          className="w-full px-2 py-1 bg-slate-950 border border-slate-700 rounded text-slate-200 font-mono"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-slate-300 mb-1">Nazwa dzwonka</label>
              <input
                type="text"
                required
                value={uploadName}
                onChange={(e) => setUploadName(e.target.value)}
                placeholder="np. Dzwonek Świąteczny - Last Christmas"
                className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="block text-slate-300 mb-1">Opis / Zastosowanie</label>
              <input
                type="text"
                value={uploadDesc}
                onChange={(e) => setUploadDesc(e.target.value)}
                placeholder="np. Krótki motyw na okres świąteczny"
                className="w-full px-3 py-1.5 bg-slate-900 border border-slate-700 rounded text-slate-200 focus:outline-none focus:border-amber-400"
              />
            </div>

            <button
              type="submit"
              disabled={!fileData || !uploadName.trim() || isUploading}
              className="w-full py-2 px-4 rounded-lg bg-amber-400 hover:bg-amber-300 active:bg-amber-500 text-slate-950 font-semibold text-xs transition-colors cursor-pointer disabled:opacity-40 flex items-center justify-center gap-1.5 shadow-sm"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{isUploading ? 'Przetwarzanie i zapisywanie...' : 'Zapisz Dźwięk w Radiowęźle'}</span>
            </button>

            {uploadMsg && (
              <div
                className={`p-2 rounded border text-center font-mono ${
                  uploadMsg.type === 'error'
                    ? 'bg-rose-950/60 border-rose-800 text-rose-200'
                    : 'bg-slate-900 border-emerald-800 text-emerald-300'
                }`}
              >
                {uploadMsg.text}
              </div>
            )}
          </form>
        </div>

        {/* Custom Uploads List (7 cols) */}
        <div className="lg:col-span-7 min-w-0 bg-slate-800/80 border border-slate-700/80 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-700/60">
            <div className="flex items-center gap-2">
              <FileAudio className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                {activeFolderFilter === '__all__'
                  ? `Własne i Zsynchronizowane Dźwięki (${filteredCustomSounds.length})`
                  : activeFolderFilter === '__uncategorized__'
                  ? `Dźwięki bez katalogu (${filteredCustomSounds.length})`
                  : `Katalog: ${folderById.get(activeFolderFilter)?.name || ''} (${filteredCustomSounds.length})`}
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                  config.audioNormalizationEnabled !== false
                    ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
                    : 'bg-slate-900 border-slate-700 text-slate-400'
                }`}
                title="Normalizacja głośności EBU R128 przy wgrywaniu, pobieraniu z WWW i przed odtwarzaniem"
              >
                {config.audioNormalizationEnabled !== false
                  ? `Auto-norm: ${config.audioNormalizationTargetLufs ?? -14} LUFS`
                  : 'Normalizacja wył.'}
              </span>
              <button
                type="button"
                disabled={isNormalizingAll || custom.length === 0}
                onClick={() => handleNormalizeAllSounds(true)}
                title="Wyrównaj poziom głośności wszystkich dzwonków do docelowej wartości LUFS"
                className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-emerald-300 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-40 flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${isNormalizingAll ? 'animate-spin' : ''}`} />
                <span>{isNormalizingAll ? 'Wyrównywanie...' : 'Wyrównaj głośność'}</span>
              </button>
            </div>
          </div>

          {normFeedbackMsg && (
            <div
              className={`p-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                normFeedbackMsg.type === 'error'
                  ? 'bg-rose-950/50 border-rose-800 text-rose-200'
                  : 'bg-emerald-950/50 border-emerald-800 text-emerald-200'
              }`}
            >
              <span>{normFeedbackMsg.text}</span>
              <button
                type="button"
                onClick={() => setNormFeedbackMsg(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {filteredCustomSounds.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400 bg-slate-900/40 border border-slate-800 rounded-lg">
              {custom.length === 0
                ? 'Brak własnych plików audio. Możesz pobrać dźwięki z katalogu WWW powyżej lub wgrać plik po lewej stronie.'
                : 'Brak dźwięków w wybranym katalogu. Możesz wgrać nowy dźwięk po lewej lub przenieść istniejące z innych katalogów.'}
            </div>
          ) : (
            <div className="space-y-2 max-h-[30rem] overflow-y-auto pr-1">
              {filteredCustomSounds.map((sound) => {
                const isPlaying = activePlayingId === sound.id;
                const soundFolder = sound.folderId ? folderById.get(sound.folderId) : undefined;
                return (
                  <div
                    key={sound.id}
                    className="p-3 rounded-lg bg-slate-900/70 border border-slate-700/60 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => handleTogglePlay(sound)}
                        className={`p-2 rounded-lg cursor-pointer shrink-0 ${
                          isPlaying
                            ? 'bg-rose-500 text-white'
                            : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                        }`}
                      >
                        {isPlaying ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-white flex flex-wrap items-center gap-1.5">
                          <span className="truncate">{sound.name}</span>
                          {soundFolder && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/70 text-amber-300 text-[10px] font-medium flex items-center gap-1">
                              <Folder className="w-2.5 h-2.5" />
                              {soundFolder.name}
                            </span>
                          )}
                          {sound.syncedFromRemote && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-950/70 border border-sky-800 text-sky-300 text-[10px] font-normal">
                              Katalog WWW
                            </span>
                          )}
                          {typeof sound.durationSeconds === 'number' && sound.durationSeconds > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400 text-[10px] font-mono">
                              {sound.durationSeconds.toFixed(1)}s
                            </span>
                          )}
                          {sound.isNormalized ? (
                            <span
                              title={
                                typeof sound.originalLufs === 'number'
                                  ? `Wyrównano z ${sound.originalLufs.toFixed(1)} LUFS do ${sound.normalizedLufs ?? -14} LUFS`
                                  : `Znormalizowano do ${sound.normalizedLufs ?? -14} LUFS`
                              }
                              className="px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-[10px] font-mono"
                            >
                              {sound.normalizedLufs ?? -14} LUFS
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={normalizingSoundId === sound.id}
                              onClick={() => handleNormalizeSingleSound(sound.id)}
                              title="Wyrównaj głośność tego pliku teraz (wyrówna się również automatycznie przed pierwszym odtworzeniem)"
                              className="px-1.5 py-0.5 rounded bg-amber-950/60 hover:bg-amber-900/60 border border-amber-700/80 text-amber-300 text-[10px] font-medium cursor-pointer disabled:opacity-50"
                            >
                              {normalizingSoundId === sound.id ? 'Wyrównywanie...' : 'Wyrównaj głośność'}
                            </button>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {sound.description}
                          {sound.remoteFilename ? ` · ${sound.remoteFilename}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <select
                        value={sound.folderId && folderById.has(sound.folderId) ? sound.folderId : ''}
                        disabled={movingSoundId === sound.id}
                        onChange={(e) => handleMoveSoundToFolder(sound.id, e.target.value)}
                        title="Przypisz do katalogu"
                        className="px-2 py-1 bg-slate-950 border border-slate-700 rounded text-[11px] text-slate-300 max-w-[140px] cursor-pointer disabled:opacity-50"
                      >
                        <option value="">Bez katalogu</option>
                        {bellFolders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </select>

                      {confirmDeleteSoundId === sound.id ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={async () => {
                              setConfirmDeleteSoundId(null);
                              await onDeleteCustomSound(sound.id);
                            }}
                            className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold cursor-pointer"
                          >
                            Usuń
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSoundId(null)}
                            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] cursor-pointer"
                          >
                            Anuluj
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSoundId(sound.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-950/40 rounded transition-colors cursor-pointer shrink-0"
                          title="Usuń plik"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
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
