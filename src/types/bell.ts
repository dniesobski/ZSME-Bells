export type BellType =
  | 'lesson_start'
  | 'lesson_end'
  | 'warning'
  | 'manual'
  | 'emergency'
  | 'alarm_trigger'
  | 'alarm_cancel'
  | 'radio_start'
  | 'radio_stop'
  | 'amplifier_on'
  | 'amplifier_off'
  | 'bell_draw'
  | 'file_add'
  | 'file_delete'
  | 'user_login'
  | 'user_logout'
  | 'user_action'
  | 'settings_change';

export type AlarmButtonId = 'alarm_1' | 'alarm_2' | 'alarm_3' | 'alarm_cancel';
export type AlarmButtonColor = 'rose' | 'amber' | 'violet' | 'sky' | 'emerald';
export type RpiDisplayTarget = 'auto' | 'gpio_fb1' | 'hdmi_fb0' | 'lcd35_show';
export type RpiLcd35Rotation = 0 | 90 | 180 | 270;
export type RpiRenderBackend = 'x11' | 'fbdev';
export type RpiHardwareModel = 'auto' | 'rpi1_bplus' | 'rpi2_plus';

export interface AlarmButtonConfig {
  id: AlarmButtonId;
  action: 'trigger' | 'cancel';
  enabled: boolean;
  label: string;
  shortLabel: string;
  description: string;
  tvBannerText: string;
  color: AlarmButtonColor;
  soundId: string;
  volumePercent: number;
  loopSound: boolean;
  loopPauseSeconds: number;
  confirmRequired: boolean;
}

export interface AlarmSystemConfig {
  buttons: AlarmButtonConfig[];
  rpiApiKey: string;
  controllerHostUrl?: string;
  showBannerOnTv: boolean;
  pauseSchoolBellsDuringAlarm: boolean;
  rpiDisplayTarget?: RpiDisplayTarget;
  rpiLcd35Rotation?: RpiLcd35Rotation;
  rpiRenderBackend?: RpiRenderBackend;
  rpiHardwareModel?: RpiHardwareModel;
}

export interface ActiveAlarmState {
  active: boolean;
  buttonId: AlarmButtonId | null;
  label: string | null;
  shortLabel: string | null;
  description: string | null;
  tvBannerText: string | null;
  color: AlarmButtonColor;
  soundId: string | null;
  soundName: string | null;
  triggeredAt: string | null;
  triggeredBy: string | null;
  isPlayingAudio: boolean;
  loopSound: boolean;
}

export interface RadioStation {
  id: string;
  name: string;
  streamUrl: string;
  genre: string;
  description?: string;
}

export interface BellItem {
  id: string;
  lessonNumber: number;
  name: string; // np. "Lekcja 1"
  startTime: string; // "08:00"
  endTime: string; // "08:45"
  warningMinutesBefore: number; // np. 1 (dzwonek przywoławczy 1 min przed końcem przerwy)
  startSoundId: string;
  endSoundId: string;
  warningSoundId?: string;
  enabled: boolean;
  playRadioOnBreak?: boolean; // czy włączać radio na przerwie po tej lekcji
  radioStationId?: string; // opcjonalna stacja dla tej konkretnej przerwy
}

export interface ScheduleProfile {
  id: string;
  name: string; // "Standardowy (45 min)", "Skrócone lekcje (30 min)", "Egzaminacyjny"
  description: string;
  isDefault?: boolean;
  lessonDurationMinutes: number;
  items: BellItem[];
}

export interface WeekDayScheduleMapping {
  // 1 = Poniedziałek, 2 = Wtorek, ..., 5 = Piątek, 6 = Sobota, 0 = Niedziela
  [dayOfWeek: number]: string; // profileId or '__silent__'
}

export interface BellFolder {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
}

export interface SoundTrack {
  id: string;
  name: string;
  category: 'preset' | 'custom';
  description: string;
  musicalKey: string;
  durationSeconds: number;
  tags: string[];
  filename?: string;
  isCustom?: boolean;
  fileUrl?: string;
  audioData?: string; // base64 if custom
  remoteUrl?: string;
  remoteFilename?: string;
  syncedFromRemote?: boolean;
  sizeBytes?: number;
  folderId?: string | null;
  isNormalized?: boolean;
  normalizedLufs?: number;
  originalLufs?: number;
  normalizedAt?: string;
}

export interface RemoteBellFile {
  filename: string;
  name: string;
  url: string;
  sizeLabel?: string;
  modifiedAt?: string;
  ext: string;
  alreadyOnController: boolean;
  localSoundId?: string;
}

export interface RemoteBellScanResult {
  directoryUrl: string;
  scannedAt: string;
  files: RemoteBellFile[];
  staleLocalSynced: {
    id: string;
    name: string;
    filename: string;
    remoteFilename?: string;
  }[];
}

export interface BellRandomizerConfig {
  enabled: boolean;
  drawDayOfWeek: number; // 0 = Niedziela, 1 = Poniedziałek ... 6 = Sobota
  drawTime: string; // "18:00"
  activeDays: number[]; // e.g. [1,2,3,4,5] lub [1,2,3,4,5,6]
  sourceMode: 'all_custom' | 'all_sounds' | 'selected_ids' | 'folder';
  sourceFolderId?: string | null;
  selectedSoundIds: string[];
  avoidRepeatsInWeek: boolean;
  noRepeatWeeks: number; // 4, 8, 12 lub inna liczba tygodni bez powtórzeń (1..52)
  applyToWarningBell: boolean;
  lastDrawnAt: string | null;
  lastAutoDrawMarker?: string | null;
  weekAssignments: Record<string, Record<number, string>>;
}

export interface SchoolHoliday {
  id: string;
  name: string; // "Ferie zimowe", "Święto Niepodległości"
  startDate: string; // "2026-11-11"
  endDate: string; // "2026-11-11"
  type: 'holiday' | 'special_schedule' | 'silent_day';
  overrideProfileId?: string;
}

export interface VolumeRule {
  id: string;
  name: string;
  timeFrom: string; // "07:30"
  timeTo: string; // "09:00"
  volumePercent: number; // 60
}

export interface BellHistoryEntry {
  id: string;
  timestamp: string; // ISO
  timeStr: string; // "08:00:00"
  bellType: BellType;
  title: string;
  soundName: string;
  status: 'played_linux' | 'simulated' | 'error';
  details?: string;
  username?: string;
}

export interface AppConfig {
  schoolName: string;
  schoolSubtitle: string;
  activeProfileId: string;
  schedules: ScheduleProfile[];
  weekMapping: WeekDayScheduleMapping;
  weekMappingVersion?: number;
  defaultStartSoundId: string;
  defaultEndSoundId: string;
  defaultWarningSoundId: string;
  warningBellEnabled: boolean;
  defaultWarningMinutes: number;
  holidays: SchoolHoliday[];
  masterVolume: number; // 0 - 100
  volumeSchedule: VolumeRule[];
  audioEngine: 'auto' | 'mpv' | 'paplay' | 'aplay' | 'ffplay';
  audioDevice: string; // default or hw:0,0
  muteUntil?: string | null; // ISO string for temporary mute
  soundFadeInMs: number;
  audioNormalizationEnabled?: boolean;
  audioNormalizationTargetLufs?: number;
  playWarningOnBreakEnd: boolean;
  // Radio internetowe na przerwach
  radioEnabled: boolean;
  radioStations: RadioStation[];
  defaultRadioStationId: string;
  radioVolume: number; // 0 - 100
  radioStartDelaySeconds: number; // opóźnienie po dzwonku na przerwę
  radioStopBeforeBellSeconds: number; // wyłączenie przed dzwonkiem na lekcję
  // Sterowanie zasilaniem wzmacniacza (np. /dev/tty1: 1 = włącz, 0 = wyłącz)
  amplifierControlEnabled?: boolean;
  amplifierDevicePath?: string;
  amplifierAppendNewline?: boolean;
  amplifierRespectHolidays?: boolean;
  amplifierSchedule?: AmplifierRule[];
  // Personalizacja publicznego ekranu TV
  tvDisplay?: TvDisplayConfig;
  // Pokaz slajdów na ekranie TV (zdjęcia, PDF, URL, komunikaty)
  tvSlideshow?: TvSlideshowConfig;
  // Katalog internetowy dzwonków, foldery własne i losowanie dzienne
  remoteBellsUrl?: string;
  bellFolders?: BellFolder[];
  bellRandomizer?: BellRandomizerConfig;
  // System 3 sygnałów alarmowych + odwołanie oraz panel dotykowy Raspberry Pi
  alarmConfig?: AlarmSystemConfig;
}

export type TvSlideType = 'image' | 'pdf' | 'url' | 'announcement';
export type TvDisplayMode = 'bells_only' | 'interleaved' | 'slides_with_bar' | 'slides_only';
export type TvShowDuring = 'always' | 'breaks_only' | 'outside_lessons';
export type TvSlideFitMode = 'contain' | 'cover';
export type TvAnnouncementTheme = 'amber' | 'emerald' | 'sky' | 'rose' | 'slate';

export interface TvSlideItem {
  id: string;
  title: string;
  type: TvSlideType;
  enabled: boolean;
  durationSeconds: number; // Dla PDF: czas jednej strony (łącznie = durationSeconds * pageCount)
  publishStart?: string | null; // YYYY-MM-DDTHH:mm (opcjonalnie)
  publishEnd?: string | null; // YYYY-MM-DDTHH:mm (opcjonalnie)
  mediaFilename?: string;
  mediaUrl?: string;
  pageCount?: number; // Dla PDF
  url?: string; // Dla type === 'url'
  fitMode?: TvSlideFitMode;
  textTitle?: string; // Dla type === 'announcement'
  textBody?: string;
  textTheme?: TvAnnouncementTheme;
  createdAt?: string;
}

export type TvOffHoursMode = 'bells' | 'file' | 'url';

export interface TvOffHoursFallback {
  mode: TvOffHoursMode;
  mediaType?: 'image' | 'pdf';
  mediaFilename?: string;
  mediaUrl?: string;
  pageCount?: number;
  pageDurationSeconds?: number;
  fitMode?: TvSlideFitMode;
  url?: string;
  showClockBar?: boolean;
  title?: string;
}

export interface TvSpecialSchedule {
  id: string;
  name: string; // np. "Dzień wywiadówek"
  enabled: boolean; // przełącznik Wł./Wył. pozwalający zachować i użyć ponownie później
  startAt: string; // YYYY-MM-DDTHH:mm
  endAt: string; // YYYY-MM-DDTHH:mm
  displayMode?: Exclude<TvDisplayMode, 'bells_only'>; // domyślnie 'slides_with_bar'
  slides: TvSlideItem[];
  createdAt?: string;
  updatedAt?: string;
}

export interface TvSlideshowConfig {
  enabled: boolean;
  displayMode: TvDisplayMode;
  bellsDurationSeconds: number;
  showDuring: TvShowDuring;
  activeHoursEnabled?: boolean;
  activeDays?: number[]; // 0 = Niedziela, 1 = Poniedziałek ... 6 = Sobota
  activeFromTime?: string; // "HH:mm"
  activeToTime?: string; // "HH:mm"
  offHoursFallback?: TvOffHoursFallback;
  showClockBarOnSlides: boolean;
  showSlideProgress: boolean;
  showSlideTitle?: boolean;
  transition: 'fade' | 'none';
  pinnedSlideId?: string | null;
  updatedAt?: string;
  slides: TvSlideItem[];
  specialSchedules?: TvSpecialSchedule[];
}

export type TvDateFormat = 'full' | 'short' | 'numeric';
export type TvSlideBarPosition = 'bottom' | 'top';
export type TvSlideBarScale = 'compact' | 'normal' | 'large';
export type TvWeatherIconType = 'sun' | 'partly_cloudy' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm';

export interface TvWeatherData {
  city: string;
  temperatureC: number;
  apparentTemperatureC?: number;
  weatherCode: number;
  iconType: TvWeatherIconType;
  conditionLabel: string;
  windSpeedKmh?: number;
  updatedAt: string;
}

export interface TvDisplayConfig {
  headerTitle: string;
  headerSubtitlePrefix: string;
  nextBellTitle: string;
  radioBlockTitle: string;
  scheduleStripTitle: string;
  footerModeText: string;
  announcementText: string;
  showHeader: boolean;
  showDate: boolean;
  dateFormat?: TvDateFormat;
  showClockSeconds: boolean;
  showProgressBar: boolean;
  showNextBellBlock: boolean;
  showRadioBlock: boolean;
  showScheduleStrip: boolean;
  // Kompaktowy pasek pod slajdami
  slideBarPosition?: TvSlideBarPosition;
  slideBarScale?: TvSlideBarScale;
  slideBarShowSchoolName?: boolean;
  slideBarShowDate?: boolean;
  slideBarShowClock?: boolean;
  slideBarShowBellStatus?: boolean;
  slideBarShowWeather?: boolean;
  slideBarCustomText?: string;
  // Pogoda na ekranie TV (Open-Meteo)
  weatherEnabled?: boolean;
  weatherCity?: string;
  weatherLatitude?: number | null;
  weatherLongitude?: number | null;
  weatherShowWind?: boolean;
  backgroundColor: string;
  panelColor: string;
  textColor: string;
  mutedTextColor: string;
  accentColor: string;
  lessonColor: string;
  breakColor: string;
}

export interface AmplifierRule {
  id: string;
  name: string;
  enabled: boolean;
  daysOfWeek: number[]; // 1 = Pn .. 6 = Sb, 0 = Nd
  powerOnTime: string; // "07:45" -> wysyła 1
  powerOffTime: string; // "15:30" -> wysyła 0
}

export interface AmplifierStatus {
  enabled: boolean;
  devicePath: string;
  powerState: 'on' | 'off' | 'unknown';
  mode: 'auto' | 'manual';
  lastSignal: '1' | '0' | null;
  lastUpdatedAt: string | null;
  lastResult: string | null;
  hardwareAvailable: boolean;
}

export interface DetectedSerialPort {
  path: string;
  name: string;
  description: string;
  kind: 'usb_serial' | 'usb_acm' | 'serial_uart' | 'by_id';
  byIdPath?: string | null;
  writable: boolean;
}

export interface RadioPlaybackStatus {
  isPlaying: boolean;
  stationId: string | null;
  stationName: string | null;
  streamUrl: string | null;
  mode: 'auto_break' | 'manual' | 'none';
  startedAt?: string | null;
  tool?: string;
}

export type TelemetryRange = '60s' | '5m' | '1h' | '12h' | '24h' | '3d' | '7d' | '14d';

export interface SystemMetricsPoint {
  timestamp: string;
  timeLabel: string;
  cpuPercent: number;
  ramPercent: number;
  ramUsedMb: number;
  ramTotalMb: number;
  loadAvg1m: number;
  cpuCores: number;
  cpuTempC: number | null;
  cpuTempSource?: string | null;
}

export interface SystemMetricsResponse {
  range: TelemetryRange;
  history: SystemMetricsPoint[];
  current: SystemMetricsPoint | null;
  meta?: {
    resolutionLabel: string;
    spanLabel: string;
    sampleCount: number;
    oldestTimestamp?: string | null;
  };
}

export interface SystemStatus {
  serverTime: string; // ISO
  currentTimeStr: string; // "09:42:15"
  currentDayOfWeek: number; // 1-7
  currentDateStr: string; // "2026-11-03"
  isWeekend: boolean;
  isHoliday: boolean;
  holidayName?: string;
  isMuted: boolean;
  activeProfileName: string;
  activeProfileId: string;
  currentPeriod: {
    type: 'lesson' | 'break' | 'before_school' | 'after_school';
    label: string; // "Lekcja 2", "Przerwa obiadowa"
    timeRange: string; // "08:55 - 09:40"
    remainingSeconds: number;
    totalSeconds: number;
    progressPercent: number;
  };
  nextBell: {
    timeStr: string;
    type: BellType;
    label: string;
    secondsRemaining: number;
    soundName: string;
  } | null;
  radioStatus: RadioPlaybackStatus;
  amplifierStatus?: AmplifierStatus;
  telemetry?: SystemMetricsPoint;
  detectedAudioTool: string;
  platform: string;
  uptimeSeconds: number;
  dailyRandomBell?: {
    enabled: boolean;
    soundId: string | null;
    soundName: string | null;
    weekKey: string;
    dayOfWeek: number;
  } | null;
  activeAlarm?: ActiveAlarmState | null;
}

export type PermissionKey =
  | 'dashboard_view'
  | 'manual_bell'
  | 'schedules_edit'
  | 'radio_control'
  | 'sounds_manage'
  | 'calendar_edit'
  | 'volume_edit'
  | 'tv_show_edit'
  | 'logs_view'
  | 'debian_view'
  | 'terminal_access'
  | 'users_manage';

export interface TerminalStatusInfo {
  isRootProcess: boolean;
  shadowReadable: boolean;
  rootHasPassword: boolean;
  shadowReason: 'ok' | 'unreadable' | 'no_password_set' | 'no_shadow_file';
  unlocked: boolean;
  expiresAt: number | null;
  cwd: string;
  hostname: string;
  osName: string;
  activeUser: string;
  activeJobId: string | null;
}

export interface PermissionGroup {
  id: string;
  name: string;
  description: string;
  isSystem?: boolean;
  permissions: PermissionKey[];
}

export interface UserAccountPublic {
  id: string;
  username: string;
  displayName: string;
  groupId: string;
  groupName?: string;
  active: boolean;
  mustChangePassword: boolean;
  createdAt: string;
}

export interface AuthStatus {
  authenticated: boolean;
  userId: string | null;
  username: string | null;
  displayName: string | null;
  groupId: string | null;
  groupName: string | null;
  permissions: PermissionKey[];
  mustChangePassword: boolean;
}

export interface TvPublicData {
  schoolName: string;
  schoolSubtitle: string;
  activeProfile: ScheduleProfile;
  radioEnabled: boolean;
  radioStations: Pick<RadioStation, 'id' | 'name' | 'genre'>[];
  defaultRadioStationId: string;
  tvDisplay?: TvDisplayConfig;
  tvSlideshow?: TvSlideshowConfig;
  weather?: TvWeatherData | null;
  serverTime?: string;
  activeAlarm?: ActiveAlarmState | null;
}

export interface DebianGitConfig {
  repoUrl: string;
  branch: string;
  updatedAt: string;
}

export interface DebianUpdateCheckResult {
  checkedAt: string;
  appVersion: string;
  osName: string;
  nodeVersion: string;
  isRoot: boolean;
  git: {
    available: boolean;
    hasRemote: boolean;
    repoUrl: string | null;
    branch: string | null;
    currentCommit: string | null;
    remoteCommit: string | null;
    commitsBehind: number;
    latestMessage: string | null;
    updateAvailable: boolean;
    note: string;
  };
  apt: {
    available: boolean;
    upgradableCount: number;
    upgradablePackages: string[];
    note: string;
  };
}

export interface DebianUpdateJobStatus {
  state: 'idle' | 'running' | 'completed' | 'error';
  target: 'all' | 'app' | 'system' | null;
  startedAt: string | null;
  finishedAt: string | null;
  logs: string[];
  restartScheduled: boolean;
  error?: string;
}
