import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { ChildProcess, exec, execFile, execFileSync, execSync, spawn } from 'child_process';
import { promisify } from 'util';
import dns from 'node:dns/promises';
import net from 'node:net';

const execFileAsync = promisify(execFile);
import {
  DEFAULT_ALARM_CONFIG,
  DEFAULT_BELL_RANDOMIZER_CONFIG,
  DEFAULT_REMOTE_BELLS_URL,
  DEFAULT_TV_DISPLAY_CONFIG,
  DEFAULT_TV_SLIDESHOW_CONFIG,
  INITIAL_CONFIG,
} from './src/data/defaultConfig';
import { PRESET_SOUNDS, getPresetWavBytes } from './src/utils/wavGenerator';
import {
  buildLcd35DriverScript,
  buildRpiInstallScript,
  buildRpiPythonApp,
  normalizeLcd35Rotation,
} from './src/utils/rpiAlarmScripts';
import {
  ActiveAlarmState,
  AlarmButtonColor,
  AlarmButtonConfig,
  AlarmButtonId,
  AlarmSystemConfig,
  AmplifierRule,
  AmplifierStatus,
  AppConfig,
  AuthStatus,
  BellFolder,
  BellHistoryEntry,
  BellItem,
  BellRandomizerConfig,
  BellType,
  DebianGitConfig,
  DebianUpdateCheckResult,
  DebianUpdateJobStatus,
  DetectedSerialPort,
  PermissionGroup,
  PermissionKey,
  RadioPlaybackStatus,
  RadioStation,
  RemoteBellFile,
  RemoteBellScanResult,
  RpiDisplayTarget,
  RpiLcd35Rotation,
  RpiHardwareModel,
  RpiRenderBackend,
  SoundTrack,
  SystemMetricsPoint,
  SystemMetricsResponse,
  SystemStatus,
  TelemetryRange,
  TerminalStatusInfo,
  TvAnnouncementTheme,
  TvDateFormat,
  TvDisplayConfig,
  TvDisplayMode,
  TvOffHoursFallback,
  TvOffHoursMode,
  TvPublicData,
  TvShowDuring,
  TvSlideBarPosition,
  TvSlideBarScale,
  TvSlideFitMode,
  TvWeatherData,
  TvWeatherIconType,
  TvSlideItem,
  TvSlideType,
  TvSlideshowConfig,
  TvSpecialSchedule,
  UserAccountPublic,
} from './src/types/bell';
import { ALL_PERMISSION_KEYS } from './src/utils/permissions';

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const isProduction = process.env.NODE_ENV === 'production';

// Support JSON payload up to 50MB for audio and PDF/image slideshow uploads
app.use(express.json({ limit: '50mb' }));

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SOUNDS_DIR = path.resolve(DATA_DIR, 'sounds');
const TV_MEDIA_DIR = path.resolve(DATA_DIR, 'tv_media');
const CONFIG_FILE = path.resolve(DATA_DIR, 'config.json');
const HISTORY_FILE = path.resolve(DATA_DIR, 'history.json');
const CUSTOM_SOUNDS_FILE = path.resolve(DATA_DIR, 'custom_sounds.json');
const AUTH_FILE = path.resolve(DATA_DIR, 'auth.json');
const GIT_CONFIG_FILE = path.resolve(DATA_DIR, 'git_repo.json');
const TELEMETRY_FILE = path.resolve(DATA_DIR, 'telemetry.json');
const PRESETS_NORM_MARKER_FILE = path.resolve(SOUNDS_DIR, '.presets_norm.json');

// Ensure data directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(SOUNDS_DIR)) {
  fs.mkdirSync(SOUNDS_DIR, { recursive: true });
}
if (!fs.existsSync(TV_MEDIA_DIR)) {
  fs.mkdirSync(TV_MEDIA_DIR, { recursive: true });
}

// Ensure preset WAV files are written to disk for Linux audio players
console.log('[ZSMEBellController] Sprawdzanie i generowanie plików WAV dla Debiana...');
for (const preset of PRESET_SOUNDS) {
  const wavPath = path.join(SOUNDS_DIR, `${preset.id}.wav`);
  if (!fs.existsSync(wavPath)) {
    try {
      const bytes = getPresetWavBytes(preset.id);
      fs.writeFileSync(wavPath, Buffer.from(bytes));
      console.log(`[ZSMEBellController] Wygenerowano dźwięk: ${preset.id}.wav`);
    } catch (err) {
      console.error(`Błąd generowania dźwięku ${preset.id}:`, err);
    }
  }
}

// Serve audio and TV slideshow media files statically (ensure un-normalized files are normalized before first browser play)
app.use('/sounds', async (req: Request, _res: Response, next: NextFunction) => {
  try {
    if (isAudioNormalizationEnabled() && hasFfmpegTools()) {
      const cleanName = decodeURIComponent(path.basename(req.path || ''));
      if (cleanName) {
        const targetLufs = getAudioNormalizationTargetLufs();
        const customMatch = customSounds.find(
          (s) => s.filename && path.basename(s.filename).toLowerCase() === cleanName.toLowerCase()
        );
        if (customMatch && (!customMatch.isNormalized || customMatch.normalizedLufs !== targetLufs)) {
          await normalizeInPlaceCustomSoundAsync(customMatch.id, false);
        } else if (PRESET_SOUNDS.some((p) => `${p.id}.wav`.toLowerCase() === cleanName.toLowerCase())) {
          await ensurePresetSoundsNormalizedAsync(false);
        }
      }
    }
  } catch {
    // Non-fatal fallback: serve existing audio file
  }
  next();
});
app.use(
  '/sounds',
  express.static(SOUNDS_DIR, {
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-cache');
    },
  })
);
app.use(
  '/tv-media',
  express.static(TV_MEDIA_DIR, {
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  })
);
app.use('/tv-media', (_req, res) => {
  res.status(404).json({ error: 'Plik multimedialny nie istnieje.' });
});

// Load or initialize config
let config: AppConfig = INITIAL_CONFIG;
if (fs.existsSync(CONFIG_FILE)) {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    config = { ...INITIAL_CONFIG, ...parsed };
    if (!config.radioStations || config.radioStations.length === 0) {
      config.radioStations = INITIAL_CONFIG.radioStations;
    }
    if (!config.amplifierDevicePath) {
      config.amplifierDevicePath = INITIAL_CONFIG.amplifierDevicePath;
    }
    if (!Array.isArray(config.amplifierSchedule)) {
      config.amplifierSchedule = INITIAL_CONFIG.amplifierSchedule;
    }
    config.tvDisplay = {
      ...DEFAULT_TV_DISPLAY_CONFIG,
      ...(parsed.tvDisplay && typeof parsed.tvDisplay === 'object' ? parsed.tvDisplay : {}),
    };
    config.tvSlideshow = {
      ...DEFAULT_TV_SLIDESHOW_CONFIG,
      ...(parsed.tvSlideshow && typeof parsed.tvSlideshow === 'object' ? parsed.tvSlideshow : {}),
      slides: Array.isArray(parsed.tvSlideshow?.slides) ? parsed.tvSlideshow.slides : [],
      specialSchedules: Array.isArray(parsed.tvSlideshow?.specialSchedules)
        ? parsed.tvSlideshow.specialSchedules
        : [],
    };
    config.remoteBellsUrl =
      typeof parsed.remoteBellsUrl === 'string' && parsed.remoteBellsUrl.trim()
        ? parsed.remoteBellsUrl.trim()
        : DEFAULT_REMOTE_BELLS_URL;
    config.bellFolders = Array.isArray(parsed.bellFolders)
      ? parsed.bellFolders
          .filter(
            (f: unknown): f is BellFolder =>
              Boolean(f) &&
              typeof f === 'object' &&
              typeof (f as BellFolder).id === 'string' &&
              typeof (f as BellFolder).name === 'string' &&
              (f as BellFolder).name.trim().length > 0
          )
          .map((f: BellFolder) => ({
            id: f.id.trim(),
            name: f.name.trim().slice(0, 80),
            description: typeof f.description === 'string' ? f.description.trim().slice(0, 200) : '',
            createdAt: typeof f.createdAt === 'string' ? f.createdAt : new Date().toISOString(),
          }))
      : [];
    config.bellRandomizer = {
      ...DEFAULT_BELL_RANDOMIZER_CONFIG,
      ...(parsed.bellRandomizer && typeof parsed.bellRandomizer === 'object' ? parsed.bellRandomizer : {}),
      sourceFolderId:
        typeof parsed.bellRandomizer?.sourceFolderId === 'string' && parsed.bellRandomizer.sourceFolderId.trim()
          ? parsed.bellRandomizer.sourceFolderId.trim()
          : null,
      activeDays: Array.isArray(parsed.bellRandomizer?.activeDays)
        ? parsed.bellRandomizer.activeDays
        : DEFAULT_BELL_RANDOMIZER_CONFIG.activeDays,
      selectedSoundIds: Array.isArray(parsed.bellRandomizer?.selectedSoundIds)
        ? parsed.bellRandomizer.selectedSoundIds
        : DEFAULT_BELL_RANDOMIZER_CONFIG.selectedSoundIds,
      weekAssignments:
        parsed.bellRandomizer?.weekAssignments &&
        typeof parsed.bellRandomizer.weekAssignments === 'object' &&
        !Array.isArray(parsed.bellRandomizer.weekAssignments)
          ? parsed.bellRandomizer.weekAssignments
          : {},
    };
    // Migrate pre-Saturday weekMapping so Sunday stays silent while Saturday is configurable/active
    if (typeof parsed.weekMappingVersion !== 'number') {
      config.weekMapping = {
        ...INITIAL_CONFIG.weekMapping,
        ...(parsed.weekMapping || {}),
        0: '__silent__',
      };
      config.weekMappingVersion = 2;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    }
  } catch (e) {
    console.error('Błąd odczytu config.json, używam domyślnej konfiguracji:', e);
  }
} else {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

function generateRpiAlarmToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

function normalizeAlarmConfigOnBoot(raw: unknown): { value: AlarmSystemConfig; changed: boolean } {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  let changed = !raw || typeof raw !== 'object';
  const rawKey = typeof src.rpiApiKey === 'string' ? src.rpiApiKey.trim() : '';
  const rpiApiKey = /^[a-zA-Z0-9_-]{16,128}$/.test(rawKey) ? rawKey : generateRpiAlarmToken();
  if (rpiApiKey !== rawKey) changed = true;

  const validColors: AlarmButtonColor[] = ['rose', 'amber', 'violet', 'sky', 'emerald'];
  const incomingButtons = Array.isArray(src.buttons) ? src.buttons : [];
  const buttons: AlarmButtonConfig[] = DEFAULT_ALARM_CONFIG.buttons.map((defBtn) => {
    const found = incomingButtons.find(
      (b) => b && typeof b === 'object' && (b as Record<string, unknown>).id === defBtn.id
    ) as Record<string, unknown> | undefined;
    if (!found) {
      changed = true;
      return { ...defBtn };
    }
    const color = validColors.includes(found.color as AlarmButtonColor)
      ? (found.color as AlarmButtonColor)
      : defBtn.color;
    const volNum = Number(found.volumePercent);
    const pauseNum = Number(found.loopPauseSeconds);
    return {
      id: defBtn.id,
      action: defBtn.action,
      enabled: typeof found.enabled === 'boolean' ? found.enabled : defBtn.enabled,
      label: typeof found.label === 'string' && found.label.trim() ? found.label.trim().slice(0, 80) : defBtn.label,
      shortLabel:
        typeof found.shortLabel === 'string' && found.shortLabel.trim()
          ? found.shortLabel.trim().slice(0, 24)
          : defBtn.shortLabel,
      description:
        typeof found.description === 'string' ? found.description.trim().slice(0, 140) : defBtn.description,
      tvBannerText:
        typeof found.tvBannerText === 'string' && found.tvBannerText.trim()
          ? found.tvBannerText.trim().slice(0, 220)
          : defBtn.tvBannerText,
      color,
      soundId:
        typeof found.soundId === 'string' && found.soundId.trim() ? found.soundId.trim().slice(0, 120) : defBtn.soundId,
      volumePercent: Number.isFinite(volNum) ? Math.min(100, Math.max(10, Math.round(volNum))) : defBtn.volumePercent,
      loopSound: typeof found.loopSound === 'boolean' ? found.loopSound : defBtn.loopSound,
      loopPauseSeconds: Number.isFinite(pauseNum)
        ? Math.min(15, Math.max(0, Math.round(pauseNum)))
        : defBtn.loopPauseSeconds,
      confirmRequired:
        typeof found.confirmRequired === 'boolean' ? found.confirmRequired : defBtn.confirmRequired,
    };
  });

  const validDisplayTargets: RpiDisplayTarget[] = ['auto', 'gpio_fb1', 'hdmi_fb0', 'lcd35_show'];
  const rpiDisplayTarget: RpiDisplayTarget = validDisplayTargets.includes(
    src.rpiDisplayTarget as RpiDisplayTarget
  )
    ? (src.rpiDisplayTarget as RpiDisplayTarget)
    : 'auto';
  const rpiLcd35Rotation: RpiLcd35Rotation = normalizeLcd35Rotation(src.rpiLcd35Rotation);
  const validRenderBackends: RpiRenderBackend[] = ['x11', 'fbdev'];
  const rpiRenderBackend: RpiRenderBackend = validRenderBackends.includes(
    src.rpiRenderBackend as RpiRenderBackend
  )
    ? (src.rpiRenderBackend as RpiRenderBackend)
    : 'x11';
  const validHardwareModels: RpiHardwareModel[] = ['auto', 'rpi1_bplus', 'rpi2_plus'];
  const rpiHardwareModel: RpiHardwareModel = validHardwareModels.includes(
    src.rpiHardwareModel as RpiHardwareModel
  )
    ? (src.rpiHardwareModel as RpiHardwareModel)
    : 'auto';

  return {
    changed,
    value: {
      buttons,
      rpiApiKey,
      controllerHostUrl:
        typeof src.controllerHostUrl === 'string' ? src.controllerHostUrl.trim().slice(0, 300) : '',
      showBannerOnTv: typeof src.showBannerOnTv === 'boolean' ? src.showBannerOnTv : true,
      pauseSchoolBellsDuringAlarm:
        typeof src.pauseSchoolBellsDuringAlarm === 'boolean' ? src.pauseSchoolBellsDuringAlarm : true,
      rpiDisplayTarget,
      rpiLcd35Rotation,
      rpiRenderBackend,
      rpiHardwareModel,
    },
  };
}

{
  const normAlarm = normalizeAlarmConfigOnBoot(config.alarmConfig);
  config.alarmConfig = normAlarm.value;
  if (normAlarm.changed) {
    try {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    } catch {}
  }
}

// Load custom sounds
let customSounds: SoundTrack[] = [];
if (fs.existsSync(CUSTOM_SOUNDS_FILE)) {
  try {
    customSounds = JSON.parse(fs.readFileSync(CUSTOM_SOUNDS_FILE, 'utf-8'));
  } catch {
    customSounds = [];
  }
}

// Load history
let history: BellHistoryEntry[] = [];
if (fs.existsSync(HISTORY_FILE)) {
  try {
    history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
  } catch {
    history = [];
  }
}

const MAX_HISTORY_ENTRIES = 2000;

function formatLocalTimeHMS(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

function saveHistory() {
  try {
    if (history.length > MAX_HISTORY_ENTRIES) {
      history = history.slice(0, MAX_HISTORY_ENTRIES);
    }
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
  } catch (err) {
    console.error('Błąd zapisu historii:', err);
  }
}

function appendHistoryEvent(params: {
  idPrefix?: string;
  timestamp?: Date;
  bellType: BellType;
  title: string;
  soundName: string;
  status?: 'played_linux' | 'simulated' | 'error';
  details?: string;
  username?: string;
}): void {
  const now = params.timestamp || new Date();
  history.unshift({
    id: `${params.idPrefix || 'evt'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now.toISOString(),
    timeStr: formatLocalTimeHMS(now),
    bellType: params.bellType,
    title: params.title,
    soundName: params.soundName,
    status: params.status || 'simulated',
    details: params.details,
    username: params.username || 'System',
  });
  saveHistory();
}

// ==================== AUTHENTICATION, GROUPS & RBAC ====================
interface UserAccountRecord {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string; // salt:scryptHex
  groupId: string;
  active: boolean;
  mustChangePassword: boolean;
  tokenVersion: number;
  createdAt: string;
}

interface AuthStore {
  sessionSecret: string;
  groups: PermissionGroup[];
  users: UserAccountRecord[];
  migratedTerminalPerm?: boolean;
  migratedTvShowPerm?: boolean;
}

interface AuthenticatedContext {
  user: UserAccountRecord;
  group: PermissionGroup;
  permissions: PermissionKey[];
}

interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedContext;
}

const SESSION_COOKIE_NAME = 'harmonia_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function createDefaultGroups(): PermissionGroup[] {
  return [
    {
      id: 'grp_admin',
      name: 'Administratorzy',
      description: 'Pełny dostęp do całego systemu, harmonogramów, radia oraz zarządzania użytkownikami i grupami.',
      isSystem: true,
      permissions: [...ALL_PERMISSION_KEYS],
    },
    {
      id: 'grp_radiowezel',
      name: 'Obsługa Radiowęzła',
      description: 'Zarządzanie stacjami radiowymi, puszczanie muzyki, dodawanie melodii i dzwonek ręczny.',
      isSystem: false,
      permissions: ['dashboard_view', 'manual_bell', 'radio_control', 'sounds_manage', 'logs_view'],
    },
    {
      id: 'grp_sekretariat',
      name: 'Sekretariat / Dyrekcja',
      description: 'Edycja harmonogramów lekcji, kalendarza dni wolnych, pokazu TV, wyciszenie i podgląd dziennika.',
      isSystem: false,
      permissions: ['dashboard_view', 'manual_bell', 'schedules_edit', 'calendar_edit', 'tv_show_edit', 'logs_view'],
    },
  ];
}

function createInitialAuthStore(): AuthStore {
  return {
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    groups: createDefaultGroups(),
    users: [
      {
        id: 'usr_admin',
        username: 'admin',
        displayName: 'Administrator',
        passwordHash: hashPassword('admin'),
        groupId: 'grp_admin',
        active: true,
        mustChangePassword: true,
        tokenVersion: 1,
        createdAt: new Date().toISOString(),
      },
    ],
  };
}

let authStore: AuthStore;
if (fs.existsSync(AUTH_FILE)) {
  try {
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8'));
    if (Array.isArray(raw.users) && Array.isArray(raw.groups)) {
      authStore = {
        sessionSecret: raw.sessionSecret || crypto.randomBytes(32).toString('hex'),
        groups: raw.groups.length > 0 ? raw.groups : createDefaultGroups(),
        users: raw.users,
        migratedTerminalPerm: Boolean(raw.migratedTerminalPerm),
        migratedTvShowPerm: Boolean(raw.migratedTvShowPerm),
      };
      let authDirty = false;
      if (!authStore.migratedTerminalPerm) {
        const adminGrp = authStore.groups.find((g) => g.id === 'grp_admin');
        if (
          adminGrp &&
          adminGrp.permissions.includes('debian_view') &&
          adminGrp.permissions.includes('users_manage') &&
          !adminGrp.permissions.includes('terminal_access')
        ) {
          adminGrp.permissions.push('terminal_access');
        }
        authStore.migratedTerminalPerm = true;
        authDirty = true;
      }
      if (!authStore.migratedTvShowPerm) {
        for (const grp of authStore.groups) {
          if (
            (grp.id === 'grp_admin' ||
              grp.permissions.includes('volume_edit') ||
              grp.permissions.includes('users_manage')) &&
            !grp.permissions.includes('tv_show_edit')
          ) {
            grp.permissions.push('tv_show_edit');
          }
        }
        authStore.migratedTvShowPerm = true;
        authDirty = true;
      }
      if (authDirty) {
        fs.writeFileSync(AUTH_FILE, JSON.stringify(authStore, null, 2));
      }
    } else {
      // Migrate legacy single-admin auth.json seamlessly
      authStore = {
        sessionSecret: raw.sessionSecret || crypto.randomBytes(32).toString('hex'),
        groups: createDefaultGroups(),
        users: [
          {
            id: 'usr_admin',
            username: raw.username || 'admin',
            displayName: 'Administrator',
            passwordHash: raw.passwordHash || hashPassword('admin'),
            groupId: 'grp_admin',
            active: true,
            mustChangePassword: Boolean(raw.mustChangePassword),
            tokenVersion: typeof raw.tokenVersion === 'number' ? raw.tokenVersion : 1,
            createdAt: new Date().toISOString(),
          },
        ],
      };
      fs.writeFileSync(AUTH_FILE, JSON.stringify(authStore, null, 2));
    }
  } catch {
    authStore = createInitialAuthStore();
    fs.writeFileSync(AUTH_FILE, JSON.stringify(authStore, null, 2));
  }
} else {
  authStore = createInitialAuthStore();
  fs.writeFileSync(AUTH_FILE, JSON.stringify(authStore, null, 2));
}

function saveAuthStore() {
  fs.writeFileSync(AUTH_FILE, JSON.stringify(authStore, null, 2));
}

function sanitizePermissions(raw: unknown): PermissionKey[] {
  if (!Array.isArray(raw)) return [];
  const validSet = new Set<string>(ALL_PERMISSION_KEYS);
  const unique = new Set<PermissionKey>();
  for (const item of raw) {
    if (typeof item === 'string' && validSet.has(item)) {
      unique.add(item as PermissionKey);
    }
  }
  return Array.from(unique);
}

function resolveUserContext(user: UserAccountRecord): AuthenticatedContext {
  const group =
    authStore.groups.find((g) => g.id === user.groupId) ||
    ({
      id: user.groupId,
      name: 'Brak grupy',
      description: '',
      permissions: [],
    } as PermissionGroup);
  return {
    user,
    group,
    permissions: sanitizePermissions(group.permissions),
  };
}

function toPublicUser(user: UserAccountRecord): UserAccountPublic {
  const group = authStore.groups.find((g) => g.id === user.groupId);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    groupId: user.groupId,
    groupName: group ? group.name : 'Nieznana grupa',
    active: user.active,
    mustChangePassword: user.mustChangePassword,
    createdAt: user.createdAt,
  };
}

function buildAuthStatus(ctx: AuthenticatedContext | null): AuthStatus {
  const defaultAdmin = authStore.users.find((u) => u.username === 'admin' || u.id === 'usr_admin');
  if (!ctx) {
    return {
      authenticated: false,
      userId: null,
      username: null,
      displayName: null,
      groupId: null,
      groupName: null,
      permissions: [],
      mustChangePassword: Boolean(defaultAdmin?.mustChangePassword),
    };
  }
  return {
    authenticated: true,
    userId: ctx.user.id,
    username: ctx.user.username,
    displayName: ctx.user.displayName,
    groupId: ctx.group.id,
    groupName: ctx.group.name,
    permissions: ctx.permissions,
    mustChangePassword: ctx.user.mustChangePassword,
  };
}

function createSessionToken(user: UserAccountRecord): string {
  const payload = {
    uid: user.id,
    v: user.tokenVersion,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', authStore.sessionSecret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string | undefined): AuthenticatedContext | null {
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', authStore.sessionSecret)
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (typeof payload.exp !== 'number' || payload.exp < Date.now() || typeof payload.uid !== 'string') {
      return null;
    }
    const user = authStore.users.find((u) => u.id === payload.uid);
    if (!user || !user.active || payload.v !== user.tokenVersion) {
      return null;
    }
    return resolveUserContext(user);
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function extractRequestToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME];
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'Max-Age=0',
    isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax',
  ];
  res.setHeader('Set-Cookie', parts.join('; '));
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const ctx = verifySessionToken(extractRequestToken(req));
  if (!ctx) {
    return res.status(401).json({ error: 'Wymagane zalogowanie do panelu administratora' });
  }
  req.auth = ctx;
  next();
}

function requireAnyPermission(allowed: PermissionKey[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const ctx = verifySessionToken(extractRequestToken(req));
    if (!ctx) {
      return res.status(401).json({ error: 'Wymagane zalogowanie do panelu administratora' });
    }
    req.auth = ctx;
    const ok = allowed.some((p) => ctx.permissions.includes(p));
    if (!ok) {
      return res.status(403).json({ error: 'Brak wymaganych uprawnień do wykonania tej operacji' });
    }
    next();
  };
}

function getRequestActor(req: Request, fallback: string = 'System'): string {
  const authReq = req as AuthenticatedRequest;
  if (authReq.auth?.user?.username) {
    return authReq.auth.user.username;
  }
  const ctx = verifySessionToken(extractRequestToken(req));
  return ctx?.user?.username || fallback;
}

function countActiveUsersWithPermission(perm: PermissionKey): number {
  return authStore.users.filter((u) => {
    if (!u.active) return false;
    const grp = authStore.groups.find((g) => g.id === u.groupId);
    return Boolean(grp && grp.permissions.includes(perm));
  }).length;
}

// Detect installed Linux audio player
function detectLinuxAudioPlayer(): string {
  const tools = ['mpv', 'paplay', 'aplay', 'ffplay', 'mpg123'];
  for (const tool of tools) {
    try {
      execSync(`which ${tool} 2>/dev/null`);
      return tool;
    } catch {
      // not found
    }
  }
  return 'simulation_mode';
}

const detectedAudioTool = detectLinuxAudioPlayer();
console.log(`[ZSMEBellController] Wykryty silnik audio Linux: ${detectedAudioTool}`);

function resolveSoundFilePath(soundId: string): string | null {
  let filePath = path.resolve(SOUNDS_DIR, `${path.basename(soundId)}.wav`);
  if (!filePath.startsWith(SOUNDS_DIR + path.sep) || !fs.existsSync(filePath)) {
    const custom = customSounds.find((s) => s.id === soundId);
    if (custom && custom.filename) {
      const candidate = path.resolve(SOUNDS_DIR, path.basename(custom.filename));
      if (candidate.startsWith(SOUNDS_DIR + path.sep)) {
        filePath = candidate;
      }
    }
  }
  if (!fs.existsSync(filePath)) {
    filePath = path.join(SOUNDS_DIR, `${PRESET_SOUNDS[0].id}.wav`);
  }
  return fs.existsSync(filePath) ? filePath : null;
}

// Audio playback on Linux
async function playSoundOnLinux(
  soundId: string,
  volumePercent: number = 80
): Promise<{ success: boolean; tool: string; error?: string }> {
  try {
    await ensureSoundNormalizedBeforePlay(soundId);
  } catch (normErr: any) {
    console.warn(`[ZSMEBellController - AudioNorm] Pominięto normalizację przed odtwarzaniem ${soundId}:`, normErr?.message || normErr);
  }

  return new Promise((resolve) => {
    const filePath = resolveSoundFilePath(soundId);
    if (!filePath) {
      return resolve({ success: false, tool: 'none', error: 'Brak pliku audio' });
    }

    const tool = config.audioEngine !== 'auto' ? config.audioEngine : detectedAudioTool;

    if (tool === 'simulation_mode' || process.platform === 'win32' || process.platform === 'darwin') {
      console.log(`[ZSMEBellController - Audio Simulation] Odtwarzanie dźwięku: ${filePath} (Głośność: ${volumePercent}%)`);
      return resolve({ success: true, tool: 'simulation_mode' });
    }

    let cmd = '';
    const volFloat = Math.max(0.1, Math.min(1.0, volumePercent / 100));

    if (tool === 'mpv') {
      cmd = `mpv --no-video --volume=${Math.round(volFloat * 100)} "${filePath}" >/dev/null 2>&1`;
    } else if (tool === 'paplay') {
      const paVol = Math.round(volFloat * 65536);
      cmd = `paplay --volume=${paVol} "${filePath}" >/dev/null 2>&1`;
    } else if (tool === 'aplay') {
      const dev = config.audioDevice && config.audioDevice !== 'default' ? `-D ${config.audioDevice}` : '';
      cmd = `aplay -q ${dev} "${filePath}" >/dev/null 2>&1`;
    } else if (tool === 'ffplay') {
      cmd = `ffplay -nodisp -autoexit -volume ${Math.round(volFloat * 100)} "${filePath}" >/dev/null 2>&1`;
    } else {
      cmd = `play -v ${volFloat} "${filePath}" >/dev/null 2>&1`;
    }

    exec(cmd, (error) => {
      if (error) {
        console.warn(`[ZSMEBellController] Odtwarzacz ${tool} zwrócił kod wyjścia:`, error.message);
        resolve({ success: false, tool, error: error.message });
      } else {
        resolve({ success: true, tool });
      }
    });
  });
}

// ==================== EMERGENCY ALARM & RPI TOUCH PANEL ENGINE ====================
let activeAlarmState: ActiveAlarmState | null = null;
let alarmProcess: ChildProcess | null = null;
let alarmLoopTimer: NodeJS.Timeout | null = null;
let alarmPlaybackEpoch = 0;

function getAlarmSystemConfig(): AlarmSystemConfig {
  const norm = normalizeAlarmConfigOnBoot(config.alarmConfig);
  config.alarmConfig = norm.value;
  return norm.value;
}

function stopAlarmAudioPlayback(): void {
  alarmPlaybackEpoch += 1;
  if (alarmLoopTimer) {
    clearTimeout(alarmLoopTimer);
    alarmLoopTimer = null;
  }
  if (alarmProcess) {
    const proc = alarmProcess;
    alarmProcess = null;
    try {
      proc.kill('SIGTERM');
      setTimeout(() => {
        try {
          if (!proc.killed) {
            proc.kill('SIGKILL');
          }
        } catch {}
      }, 400);
    } catch {}
  }
}

function spawnAlarmAudioOnce(
  filePath: string,
  volumePercent: number
): { proc: ChildProcess | null; tool: string; simulated: boolean } {
  const tool = config.audioEngine !== 'auto' ? config.audioEngine : detectedAudioTool;
  if (tool === 'simulation_mode' || process.platform === 'win32' || process.platform === 'darwin') {
    return { proc: null, tool: 'simulation_mode', simulated: true };
  }

  const volPct = Math.max(10, Math.min(100, Math.round(volumePercent)));
  const volFloat = Math.max(0.1, Math.min(1.0, volPct / 100));

  let bin = tool;
  let args: string[] = [];
  if (tool === 'mpv') {
    bin = 'mpv';
    args = ['--no-video', '--really-quiet', `--volume=${volPct}`, filePath];
  } else if (tool === 'paplay') {
    bin = 'paplay';
    args = [`--volume=${Math.round(volFloat * 65536)}`, filePath];
  } else if (tool === 'aplay') {
    bin = 'aplay';
    args =
      config.audioDevice && config.audioDevice !== 'default'
        ? ['-q', '-D', config.audioDevice, filePath]
        : ['-q', filePath];
  } else if (tool === 'ffplay') {
    bin = 'ffplay';
    args = ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-volume', String(volPct), filePath];
  } else if (tool === 'mpg123') {
    bin = 'mpg123';
    args = ['-q', '-f', String(Math.round(volFloat * 32768)), filePath];
  } else {
    bin = 'play';
    args = ['-q', '-v', String(volFloat), filePath];
  }

  const proc = spawn(bin, args, { stdio: 'ignore' });
  return { proc, tool, simulated: false };
}

function startAlarmAudioPlayback(
  soundId: string,
  volumePercent: number,
  loopSound: boolean,
  loopPauseSeconds: number,
  onFinishedSingle?: () => void
): { success: boolean; tool: string; error?: string } {
  stopAlarmAudioPlayback();
  const filePath = resolveSoundFilePath(soundId);
  if (!filePath) {
    return { success: false, tool: 'none', error: 'Brak pliku audio alarmu' };
  }

  const epoch = alarmPlaybackEpoch;
  const pauseMs = Math.max(150, Math.round(loopPauseSeconds * 1000));

  const launchOnce = (): { success: boolean; tool: string; error?: string } => {
    if (epoch !== alarmPlaybackEpoch) {
      return { success: true, tool: 'cancelled' };
    }
    try {
      const { proc, tool, simulated } = spawnAlarmAudioOnce(filePath, volumePercent);
      if (simulated || !proc) {
        console.log(
          `[ZSMEBellController - Alarm Simulation] Odtwarzanie alarmu: ${filePath} (Głośność: ${volumePercent}%, pętla: ${loopSound})`
        );
        if (!loopSound) {
          alarmLoopTimer = setTimeout(() => {
            if (epoch === alarmPlaybackEpoch && onFinishedSingle) {
              onFinishedSingle();
            }
          }, 3200);
        }
        return { success: true, tool: 'simulation_mode' };
      }

      alarmProcess = proc;
      proc.on('error', (err) => {
        console.error('[ZSMEBellController - Alarm Audio Error]', err.message);
        if (alarmProcess === proc) {
          alarmProcess = null;
        }
      });
      proc.on('exit', () => {
        if (alarmProcess === proc) {
          alarmProcess = null;
        }
        if (epoch !== alarmPlaybackEpoch) return;
        if (loopSound && activeAlarmState?.active) {
          alarmLoopTimer = setTimeout(() => {
            if (epoch === alarmPlaybackEpoch && activeAlarmState?.active) {
              launchOnce();
            }
          }, pauseMs);
        } else if (onFinishedSingle) {
          onFinishedSingle();
        }
      });

      return { success: true, tool };
    } catch (err: any) {
      return { success: false, tool: 'error', error: err?.message || 'Błąd uruchomienia audio' };
    }
  };

  return launchOnce();
}

function triggerAlarmByButton(
  buttonId: AlarmButtonId,
  actorName: string,
  sourceLabel: string
): {
  ok: boolean;
  error?: string;
  action: 'trigger' | 'cancel';
  activeAlarm: ActiveAlarmState | null;
  tool: string;
  button: AlarmButtonConfig | null;
} {
  const alarmCfg = getAlarmSystemConfig();
  const btn = alarmCfg.buttons.find((b) => b.id === buttonId);
  if (!btn) {
    return {
      ok: false,
      error: `Nieznany przycisk alarmowy: ${buttonId}`,
      action: 'trigger',
      activeAlarm: activeAlarmState,
      tool: 'none',
      button: null,
    };
  }
  if (!btn.enabled) {
    return {
      ok: false,
      error: `Przycisk "${btn.label}" jest wyłączony w konfiguracji.`,
      action: btn.action,
      activeAlarm: activeAlarmState,
      tool: 'none',
      button: btn,
    };
  }

  if (btn.action === 'cancel') {
    return cancelActiveAlarm(actorName, sourceLabel, btn);
  }

  // Stop radio immediately during emergency alarm
  if (radioStatus.isPlaying) {
    stopRadioStream(`Sygnał alarmowy: ${btn.label}`, true, actorName);
  }

  // Power on PA amplifier if controlled by server
  if (config.amplifierControlEnabled) {
    try {
      writeAmplifierSignal(
        '1',
        'manual',
        `Alarm krytyczny: ${btn.label}`,
        undefined,
        undefined,
        actorName
      );
    } catch {}
  }

  const now = new Date();
  const soundName = findSoundNameById(btn.soundId);

  activeAlarmState = {
    active: true,
    buttonId: btn.id,
    label: btn.label,
    shortLabel: btn.shortLabel,
    description: btn.description,
    tvBannerText: btn.tvBannerText || btn.label,
    color: btn.color,
    soundId: btn.soundId,
    soundName,
    triggeredAt: now.toISOString(),
    triggeredBy: `${actorName} (${sourceLabel})`,
    isPlayingAudio: true,
    loopSound: btn.loopSound,
  };

  const playbackRes = startAlarmAudioPlayback(
    btn.soundId,
    btn.volumePercent,
    btn.loopSound,
    btn.loopPauseSeconds,
    () => {
      if (activeAlarmState && activeAlarmState.buttonId === btn.id) {
        activeAlarmState = { ...activeAlarmState, isPlayingAudio: false };
      }
    }
  );

  if (!playbackRes.success && activeAlarmState) {
    activeAlarmState = { ...activeAlarmState, isPlayingAudio: false };
  }

  appendHistoryEvent({
    idPrefix: 'alm',
    timestamp: now,
    bellType: 'alarm_trigger',
    title: `ALARM: ${btn.label}`,
    soundName,
    status: playbackRes.success ? (playbackRes.tool === 'simulation_mode' ? 'simulated' : 'played_linux') : 'error',
    details: `Źródło: ${sourceLabel} · Głośność: ${btn.volumePercent}% · Pętla: ${btn.loopSound ? 'TAK' : 'NIE'} · Silnik: ${playbackRes.tool}`,
    username: actorName,
  });

  return {
    ok: playbackRes.success,
    error: playbackRes.error,
    action: 'trigger',
    activeAlarm: activeAlarmState,
    tool: playbackRes.tool,
    button: btn,
  };
}

function cancelActiveAlarm(
  actorName: string,
  sourceLabel: string,
  cancelBtnOverride?: AlarmButtonConfig
): {
  ok: boolean;
  error?: string;
  action: 'cancel';
  activeAlarm: ActiveAlarmState | null;
  tool: string;
  button: AlarmButtonConfig | null;
} {
  const alarmCfg = getAlarmSystemConfig();
  const cancelBtn =
    cancelBtnOverride ||
    alarmCfg.buttons.find((b) => b.action === 'cancel') ||
    DEFAULT_ALARM_CONFIG.buttons[3];

  const prevLabel = activeAlarmState?.label || null;

  stopAlarmAudioPlayback();
  activeAlarmState = null;

  let playRes: { success: boolean; tool: string; error?: string } = {
    success: true,
    tool: 'none',
  };

  if (cancelBtn.enabled && cancelBtn.soundId) {
    playRes = startAlarmAudioPlayback(cancelBtn.soundId, cancelBtn.volumePercent, false, 0);
  }

  const now = new Date();
  appendHistoryEvent({
    idPrefix: 'alm_clr',
    timestamp: now,
    bellType: 'alarm_cancel',
    title: prevLabel ? `ODWOŁANIE ALARMU: ${prevLabel}` : `Odwołanie alarmu (${cancelBtn.label})`,
    soundName: cancelBtn.soundId ? findSoundNameById(cancelBtn.soundId) : 'Cisza',
    status: playRes.success ? (playRes.tool === 'simulation_mode' ? 'simulated' : 'played_linux') : 'error',
    details: `Źródło: ${sourceLabel} · Zatrzymano syrenę alarmową${prevLabel ? ` (${prevLabel})` : ''}`,
    username: actorName,
  });

  return {
    ok: playRes.success,
    error: playRes.error,
    action: 'cancel',
    activeAlarm: null,
    tool: playRes.tool,
    button: cancelBtn,
  };
}

// ==================== INTERNET RADIO STREAM ENGINE ====================
let radioProcess: ChildProcess | null = null;
let radioStatus: RadioPlaybackStatus = {
  isPlaying: false,
  stationId: null,
  stationName: null,
  streamUrl: null,
  mode: 'none',
  startedAt: null,
  tool: undefined,
};
let activeBreakRadioKey: string | null = null;
let manuallyStoppedBreakKey: string | null = null;

function detectRadioPlayer(): string {
  const tools = ['mpv', 'ffplay', 'mpg123'];
  for (const tool of tools) {
    try {
      execSync(`which ${tool} 2>/dev/null`);
      return tool;
    } catch {
      // not found
    }
  }
  return 'simulation_mode';
}

const detectedRadioTool = detectRadioPlayer();

function logRadioEvent(
  type: 'radio_start' | 'radio_stop',
  title: string,
  stationName: string,
  status: 'played_linux' | 'simulated' | 'error',
  details: string,
  username: string = 'System'
) {
  appendHistoryEvent({
    idPrefix: 'radio',
    bellType: type,
    title,
    soundName: stationName,
    status,
    details,
    username,
  });
}

function stopRadioStream(reason?: string, logStop: boolean = true, actorName: string = 'System'): void {
  const wasPlaying = radioStatus.isPlaying;
  const prevStationName = radioStatus.stationName || 'Radio internetowe';
  const prevMode = radioStatus.mode;
  const prevTool = radioStatus.tool;

  if (radioProcess) {
    try {
      radioProcess.kill('SIGTERM');
      setTimeout(() => {
        if (radioProcess && !radioProcess.killed) {
          try {
            radioProcess.kill('SIGKILL');
          } catch {}
        }
      }, 800);
    } catch {}
    radioProcess = null;
  }

  radioStatus = {
    isPlaying: false,
    stationId: null,
    stationName: null,
    streamUrl: null,
    mode: 'none',
    startedAt: null,
    tool: undefined,
  };

  if (wasPlaying && logStop) {
    console.log(`[ZSMEBellController - Radio] Zatrzymano: ${prevStationName} (${reason || 'stop'})`);
    logRadioEvent(
      'radio_stop',
      prevMode === 'auto_break' ? 'Zakończenie radia na przerwie' : 'Zatrzymanie radia',
      prevStationName,
      prevTool === 'simulation_mode' ? 'simulated' : 'played_linux',
      reason || 'Zatrzymano odtwarzanie strumienia',
      actorName
    );
  }
}

function startRadioStream(
  station: RadioStation,
  mode: 'auto_break' | 'manual',
  volumePercent?: number,
  actorName: string = 'System'
): { success: boolean; tool: string; error?: string } {
  // Stop any existing stream quietly before starting new one
  if (radioStatus.isPlaying) {
    stopRadioStream('Zmiana stacji', false, actorName);
  }

  const vol = Math.max(5, Math.min(100, volumePercent ?? config.radioVolume ?? 45));
  const tool =
    config.audioEngine === 'mpv' || config.audioEngine === 'ffplay'
      ? config.audioEngine
      : detectedRadioTool;

  if (tool === 'simulation_mode' || process.platform === 'win32' || process.platform === 'darwin') {
    console.log(`[ZSMEBellController - Radio Simulation] Start strumienia: ${station.name} (${station.streamUrl}) Głośność: ${vol}%`);
    radioStatus = {
      isPlaying: true,
      stationId: station.id,
      stationName: station.name,
      streamUrl: station.streamUrl,
      mode,
      startedAt: new Date().toISOString(),
      tool: 'simulation_mode',
    };
    logRadioEvent(
      'radio_start',
      mode === 'auto_break' ? 'Radio na przerwie (auto)' : 'Radio uruchomione ręcznie',
      station.name,
      'simulated',
      `Głośność: ${vol}%, Tryb: symulacja Web/Linux`,
      actorName
    );
    return { success: true, tool: 'simulation_mode' };
  }

  try {
    let args: string[] = [];
    if (tool === 'mpv') {
      args = [
        '--no-video',
        '--no-terminal',
        `--volume=${vol}`,
        '--network-timeout=10',
        station.streamUrl,
      ];
    } else if (tool === 'ffplay') {
      args = ['-nodisp', '-loglevel', 'quiet', '-volume', String(vol), station.streamUrl];
    } else {
      args = ['-q', station.streamUrl];
    }

    const child = spawn(tool, args, { stdio: 'ignore', detached: false });
    radioProcess = child;

    child.on('exit', (code) => {
      if (radioProcess === child) {
        radioProcess = null;
        if (radioStatus.isPlaying) {
          radioStatus = {
            isPlaying: false,
            stationId: null,
            stationName: null,
            streamUrl: null,
            mode: 'none',
            startedAt: null,
            tool: undefined,
          };
        }
      }
      if (code && code !== 0 && code !== 143) {
        console.warn(`[ZSMEBellController - Radio] Proces ${tool} zakończony kodem ${code}`);
      }
    });

    child.on('error', (err) => {
      console.error(`[ZSMEBellController - Radio] Błąd uruchomienia ${tool}:`, err.message);
      if (radioProcess === child) {
        radioProcess = null;
      }
      stopRadioStream(`Błąd: ${err.message}`, false);
    });

    radioStatus = {
      isPlaying: true,
      stationId: station.id,
      stationName: station.name,
      streamUrl: station.streamUrl,
      mode,
      startedAt: new Date().toISOString(),
      tool,
    };

    console.log(`[ZSMEBellController - Radio] Odtwarzanie (${tool}): ${station.name} -> ${station.streamUrl} (${vol}%)`);
    logRadioEvent(
      'radio_start',
      mode === 'auto_break' ? 'Radio na przerwie (auto)' : 'Radio uruchomione ręcznie',
      station.name,
      'played_linux',
      `Głośność: ${vol}%, Silnik: ${tool}`,
      actorName
    );

    return { success: true, tool };
  } catch (err: any) {
    return { success: false, tool, error: err.message };
  }
}

// Active Profile Resolver for current moment
function getActiveProfileForNow(now: Date): {
  profile: any;
  isHoliday: boolean;
  isNonWorkingDay: boolean;
  holidayName?: string;
} {
  const dateStr = now.toISOString().split('T')[0];
  const dayOfWeek = now.getDay(); // 0 = Sun, 1 = Mon ... 6 = Sat

  // Check holiday
  const holiday = config.holidays.find((h) => dateStr >= h.startDate && dateStr <= h.endDate);
  if (holiday) {
    if (holiday.type === 'special_schedule' && holiday.overrideProfileId) {
      const override = config.schedules.find((s) => s.id === holiday.overrideProfileId);
      if (override) {
        return { profile: override, isHoliday: false, isNonWorkingDay: false, holidayName: holiday.name };
      }
    }
    return { profile: null, isHoliday: true, isNonWorkingDay: false, holidayName: holiday.name };
  }

  // Weekday mapping (1 = Pn .. 6 = Sb, 0 = Nd; '__silent__' disables bells for that day)
  const mappedProfileId = config.weekMapping[dayOfWeek];
  if (mappedProfileId === '__silent__') {
    return { profile: null, isHoliday: false, isNonWorkingDay: true };
  }

  const profileId = mappedProfileId || config.activeProfileId;
  const profile = config.schedules.find((s) => s.id === profileId) || config.schedules[0];
  return { profile, isHoliday: false, isNonWorkingDay: false };
}

// Compute current system status for dashboard
function computeSystemStatus(): SystemStatus {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const currentTimeStr = `${hours}:${minutes}:${seconds}`;
  const currentDateStr = now.toISOString().split('T')[0];
  const dayOfWeek = now.getDay(); // 0 is Sunday, 1 is Monday ... 6 is Saturday

  const isMuted = config.muteUntil ? new Date(config.muteUntil) > now : false;
  const { profile, isHoliday, isNonWorkingDay, holidayName } = getActiveProfileForNow(now);
  const isWeekend = isNonWorkingDay;

  const activeProfile = profile || config.schedules.find((s) => s.id === config.activeProfileId) || config.schedules[0];

  // Evaluate current period and next bell
  const nowMinutes = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;

  let currentPeriod: SystemStatus['currentPeriod'] = {
    type: 'before_school',
    label: 'Przed lekcjami',
    timeRange: 'Przed 08:00',
    remainingSeconds: 0,
    totalSeconds: 0,
    progressPercent: 0,
  };

  let nextBell: SystemStatus['nextBell'] = null;

  if (activeProfile && activeProfile.items && activeProfile.items.length > 0) {
    const sortedItems: BellItem[] = [...activeProfile.items]
      .filter((i) => i.enabled)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));

    if (sortedItems.length > 0) {
      const firstItem = sortedItems[0];
      const lastItem = sortedItems[sortedItems.length - 1];

      const [firstH, firstM] = firstItem.startTime.split(':').map(Number);
      const firstStartMin = firstH * 60 + firstM;

      const [lastH, lastM] = lastItem.endTime.split(':').map(Number);
      const lastEndMin = lastH * 60 + lastM;

      if (nowMinutes < firstStartMin) {
        const remainingSec = Math.max(0, Math.round((firstStartMin - nowMinutes) * 60));
        currentPeriod = {
          type: 'before_school',
          label: 'Przed rozpoczęciem zajęć',
          timeRange: `Do ${firstItem.startTime}`,
          remainingSeconds: remainingSec,
          totalSeconds: 3600,
          progressPercent: Math.min(100, Math.round((1 - remainingSec / 3600) * 100)),
        };

        const { soundName } = resolveEffectiveBellSound('start', firstItem.startSoundId, config.defaultStartSoundId, now);
        nextBell = {
          timeStr: firstItem.startTime,
          type: 'lesson_start',
          label: `Rozpoczęcie: ${firstItem.name}`,
          secondsRemaining: remainingSec,
          soundName,
        };
      } else if (nowMinutes >= lastEndMin) {
        currentPeriod = {
          type: 'after_school',
          label: 'Koniec zajęć na dziś',
          timeRange: `Po ${lastItem.endTime}`,
          remainingSeconds: 0,
          totalSeconds: 0,
          progressPercent: 100,
        };
      } else {
        // Iterate through items
        let matched = false;
        for (let i = 0; i < sortedItems.length; i++) {
          const item = sortedItems[i];
          const [sH, sM] = item.startTime.split(':').map(Number);
          const [eH, eM] = item.endTime.split(':').map(Number);
          const startMin = sH * 60 + sM;
          const endMin = eH * 60 + eM;

          if (nowMinutes >= startMin && nowMinutes < endMin) {
            // We are IN this lesson!
            const totalSec = (endMin - startMin) * 60;
            const remainingSec = Math.max(0, Math.round((endMin - nowMinutes) * 60));
            const progress = Math.min(100, Math.round(((totalSec - remainingSec) / totalSec) * 100));

            currentPeriod = {
              type: 'lesson',
              label: item.name,
              timeRange: `${item.startTime} - ${item.endTime}`,
              remainingSeconds: remainingSec,
              totalSeconds: totalSec,
              progressPercent: progress,
            };

            const { soundName: endSoundName } = resolveEffectiveBellSound(
              'end',
              item.endSoundId,
              config.defaultEndSoundId,
              now
            );
            nextBell = {
              timeStr: item.endTime,
              type: 'lesson_end',
              label: `Koniec: ${item.name}`,
              secondsRemaining: remainingSec,
              soundName: endSoundName,
            };
            matched = true;
            break;
          }

          // Check if we are in break between this item and next item
          if (i < sortedItems.length - 1) {
            const nextItem = sortedItems[i + 1];
            const [nextSH, nextSM] = nextItem.startTime.split(':').map(Number);
            const nextStartMin = nextSH * 60 + nextSM;

            if (nowMinutes >= endMin && nowMinutes < nextStartMin) {
              const breakTotalSec = (nextStartMin - endMin) * 60;
              const breakRemSec = Math.max(0, Math.round((nextStartMin - nowMinutes) * 60));
              const breakProgress = Math.min(100, Math.round(((breakTotalSec - breakRemSec) / breakTotalSec) * 100));

              // Check if warning bell occurs soon
              const warnMinutes = nextItem.warningMinutesBefore ?? 1;
              const warnTimeMin = nextStartMin - warnMinutes;

              let nextBellType: BellType = 'lesson_start';
              let nextBellTimeStr = nextItem.startTime;
              let nextBellLabel = `Koniec przerwy: ${nextItem.name}`;
              let nextBellSeconds = breakRemSec;
              let nextBellSound = resolveEffectiveBellSound(
                'start',
                nextItem.startSoundId,
                config.defaultStartSoundId,
                now
              ).soundName;

              if (config.warningBellEnabled && warnMinutes > 0 && nowMinutes < warnTimeMin) {
                const warnRemSec = Math.max(0, Math.round((warnTimeMin - nowMinutes) * 60));
                nextBellType = 'warning';
                const warnH = Math.floor(warnTimeMin / 60);
                const warnM = Math.floor(warnTimeMin % 60);
                nextBellTimeStr = `${String(warnH).padStart(2, '0')}:${String(warnM).padStart(2, '0')}`;
                nextBellLabel = `Dzwonek przywoławczy (1 min)`;
                nextBellSeconds = warnRemSec;
                nextBellSound = resolveEffectiveBellSound(
                  'warning',
                  nextItem.warningSoundId,
                  config.defaultWarningSoundId,
                  now
                ).soundName;
              }

              currentPeriod = {
                type: 'break',
                label: `Przerwa (${Math.round(breakTotalSec / 60)} min)`,
                timeRange: `${item.endTime} - ${nextItem.startTime}`,
                remainingSeconds: breakRemSec,
                totalSeconds: breakTotalSec,
                progressPercent: breakProgress,
              };

              nextBell = {
                timeStr: nextBellTimeStr,
                type: nextBellType,
                label: nextBellLabel,
                secondsRemaining: nextBellSeconds,
                soundName: nextBellSound,
              };
              matched = true;
              break;
            }
          }
        }
      }
    }
  }

  return {
    serverTime: now.toISOString(),
    currentTimeStr,
    currentDayOfWeek: dayOfWeek === 0 ? 7 : dayOfWeek, // 1 = Pn, 7 = Nd
    currentDateStr,
    isWeekend,
    isHoliday,
    holidayName,
    isMuted,
    activeProfileName: activeProfile ? activeProfile.name : 'Domyślny',
    activeProfileId: activeProfile ? activeProfile.id : 'standard_45min',
    currentPeriod,
    nextBell,
    radioStatus,
    amplifierStatus: getAmplifierStatus(),
    telemetry: latestSystemMetric || undefined,
    detectedAudioTool,
    platform: process.platform,
    uptimeSeconds: Math.floor(process.uptime()),
    dailyRandomBell: getDailyRandomBellStatus(now),
    activeAlarm: activeAlarmState,
  };
}

// Compute volume based on volume schedule
function getCurrentVolume(): number {
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  for (const rule of config.volumeSchedule) {
    if (timeStr >= rule.timeFrom && timeStr <= rule.timeTo) {
      return rule.volumePercent;
    }
  }
  return config.masterVolume;
}

/* ==================== BELL RANDOMIZER (WEEKLY DRAW / DAILY BELL) ==================== */
const RANDOMIZER_DAY_NAMES: Record<number, string> = {
  1: 'Poniedziałek',
  2: 'Wtorek',
  3: 'Środa',
  4: 'Czwartek',
  5: 'Piątek',
  6: 'Sobota',
  0: 'Niedziela',
};

function formatLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getWeekMondayDateStr(d: Date): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0);
  const offsetToMonday = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - offsetToMonday);
  return formatLocalDateStr(copy);
}

function getNextWeekMondayDateStr(d: Date): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0);
  const offsetToMonday = (copy.getDay() + 6) % 7;
  copy.setDate(copy.getDate() - offsetToMonday + 7);
  return formatLocalDateStr(copy);
}

function parseLocalDateStr(dateStr: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

function addWeeksToMondayStr(mondayStr: string, offsetWeeks: number): string {
  const parsed = parseLocalDateStr(mondayStr);
  if (!parsed) return mondayStr;
  parsed.setDate(parsed.getDate() + offsetWeeks * 7);
  return formatLocalDateStr(parsed);
}

function diffWeeksBetween(wkA: string, wkB: string): number {
  const a = parseLocalDateStr(wkA);
  const b = parseLocalDateStr(wkB);
  if (!a || !b) return 999;
  return Math.round((b.getTime() - a.getTime()) / (7 * 24 * 60 * 60 * 1000));
}

function getNoRepeatWeeks(randCfg: Partial<BellRandomizerConfig> | undefined): number {
  const raw = Number(randCfg?.noRepeatWeeks);
  if (!Number.isFinite(raw)) return 4;
  return Math.min(52, Math.max(1, Math.round(raw)));
}

function getAllAvailableTracks(): SoundTrack[] {
  const presets: SoundTrack[] = PRESET_SOUNDS.map((p) => ({
    id: p.id,
    name: p.name,
    category: 'preset',
    description: p.description,
    musicalKey: p.musicalKey,
    durationSeconds: p.durationSeconds,
    tags: p.tags,
    filename: `${p.id}.wav`,
    fileUrl: `/sounds/${p.id}.wav`,
  }));
  return [...presets, ...customSounds];
}

function soundExistsById(soundId: string | undefined | null): boolean {
  if (!soundId) return false;
  return (
    PRESET_SOUNDS.some((p) => p.id === soundId) ||
    customSounds.some((s) => s.id === soundId)
  );
}

function findSoundNameById(soundId: string | undefined | null): string {
  if (!soundId) return 'Dzwonek';
  const preset = PRESET_SOUNDS.find((p) => p.id === soundId);
  if (preset) return preset.name;
  const custom = customSounds.find((s) => s.id === soundId);
  if (custom) return custom.name;
  return soundId;
}

function getBellFolders(): BellFolder[] {
  return Array.isArray(config.bellFolders) ? config.bellFolders : [];
}

function resolveValidBellFolderId(rawFolderId: unknown): string | null {
  if (typeof rawFolderId !== 'string') return null;
  const trimmed = rawFolderId.trim();
  if (!trimmed || trimmed === '__uncategorized__' || trimmed === '__all__') return null;
  const exists = getBellFolders().some((f) => f.id === trimmed);
  return exists ? trimmed : null;
}

function findBellFolderNameById(folderId?: string | null): string {
  if (!folderId || folderId === '__uncategorized__') return 'Bez katalogu';
  return getBellFolders().find((f) => f.id === folderId)?.name || 'Nieznany katalog';
}

function sanitizeBellFolders(raw: unknown): BellFolder[] | null {
  if (!Array.isArray(raw)) return null;
  const seenIds = new Set<string>();
  const result: BellFolder[] = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 80) : '';
    if (!name) continue;
    const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
    const safeId = rawId && /^[a-zA-Z0-9_-]{2,80}$/.test(rawId)
      ? rawId
      : `folder_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    if (seenIds.has(safeId)) continue;
    seenIds.add(safeId);
    result.push({
      id: safeId,
      name,
      description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 200) : '',
      createdAt: typeof obj.createdAt === 'string' && obj.createdAt.trim() ? obj.createdAt : new Date().toISOString(),
    });
  }
  return result;
}

function getAudioCodecArgs(targetExt: string): string[] {
  switch (targetExt.toLowerCase()) {
    case '.wav':
      return ['-c:a', 'pcm_s16le'];
    case '.ogg':
      return ['-c:a', 'libvorbis', '-q:a', '4'];
    case '.m4a':
      return ['-c:a', 'aac', '-b:a', '192k'];
    case '.aac':
      return ['-c:a', 'aac', '-b:a', '192k', '-f', 'adts'];
    case '.flac':
      return ['-c:a', 'flac'];
    case '.mp3':
    default:
      return ['-c:a', 'libmp3lame', '-q:a', '2'];
  }
}

let cachedHasFfmpeg: boolean | null = null;
function hasFfmpegTools(): boolean {
  if (cachedHasFfmpeg !== null) return cachedHasFfmpeg;
  try {
    execFileSync('ffmpeg', ['-version'], { timeout: 4000, stdio: 'pipe' });
    execFileSync('ffprobe', ['-version'], { timeout: 4000, stdio: 'pipe' });
    cachedHasFfmpeg = true;
  } catch {
    cachedHasFfmpeg = false;
  }
  return cachedHasFfmpeg;
}

function isAudioNormalizationEnabled(): boolean {
  return config.audioNormalizationEnabled !== false;
}

function getAudioNormalizationTargetLufs(): number {
  const raw = Number(config.audioNormalizationTargetLufs);
  if (!Number.isFinite(raw)) return -14;
  return Math.max(-24, Math.min(-8, Math.round(raw)));
}

async function probeAudioDurationSecondsAsync(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 10000, encoding: 'utf-8' }
    );
    const val = parseFloat(String(stdout).trim());
    if (Number.isFinite(val) && val > 0) {
      return Math.round(val * 100) / 100;
    }
  } catch {}
  return 0;
}

async function probeAudioSampleRateAsync(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=sample_rate',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { timeout: 8000, encoding: 'utf-8' }
    );
    const rate = parseInt(String(stdout).trim(), 10);
    if (Number.isFinite(rate) && rate >= 22050 && rate <= 48000) {
      return rate;
    }
    if (Number.isFinite(rate) && rate > 48000) {
      return 48000;
    }
  } catch {}
  return 44100;
}

interface LoudnormStats {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
  inputI: number;
  inputTp: number;
}

async function measureLoudnormPass1Async(
  inputPath: string,
  targetLufs: number
): Promise<LoudnormStats | null> {
  try {
    const result = await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-i',
        inputPath,
        '-vn',
        '-af',
        `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:print_format=json`,
        '-f',
        'null',
        '-',
      ],
      { timeout: 45000, encoding: 'utf-8', maxBuffer: 4 * 1024 * 1024 }
    );
    const stderr = String(result.stderr || '');
    const match = stderr.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    const inputI = parseFloat(parsed.input_i);
    const inputTp = parseFloat(parsed.input_tp);
    const inputLra = parseFloat(parsed.input_lra);
    const inputThresh = parseFloat(parsed.input_thresh);
    const targetOffset = parseFloat(parsed.target_offset);
    if (
      !Number.isFinite(inputI) ||
      !Number.isFinite(inputTp) ||
      !Number.isFinite(inputLra) ||
      !Number.isFinite(inputThresh) ||
      !Number.isFinite(targetOffset) ||
      inputI <= -60
    ) {
      return null;
    }
    return {
      input_i: String(parsed.input_i),
      input_tp: String(parsed.input_tp),
      input_lra: String(parsed.input_lra),
      input_thresh: String(parsed.input_thresh),
      target_offset: String(parsed.target_offset),
      inputI,
      inputTp,
    };
  } catch {
    return null;
  }
}

async function measureMaxVolumeDbAsync(inputPath: string): Promise<number | null> {
  try {
    const result = await execFileAsync(
      'ffmpeg',
      ['-hide_banner', '-i', inputPath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
      { timeout: 20000, encoding: 'utf-8', maxBuffer: 2 * 1024 * 1024 }
    );
    const match = String(result.stderr || '').match(/max_volume:\s*([-+]?\d+(?:\.\d+)?)\s*dB/i);
    if (!match) return null;
    const val = parseFloat(match[1]);
    return Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

async function normalizeAndProcessAudioFileAsync(options: {
  inputPath: string;
  outputPath: string;
  targetExt: string;
  targetLufs: number;
  normalize: boolean;
  trimStartSec?: number;
  trimEndSec?: number;
  fadeOut?: boolean;
}): Promise<{
  normalized: boolean;
  skippedReencode: boolean;
  originalLufs?: number;
  normalizedLufs?: number;
}> {
  const {
    inputPath,
    outputPath,
    targetExt,
    targetLufs,
    normalize,
    trimStartSec,
    trimEndSec,
    fadeOut = false,
  } = options;

  const hasTrim =
    typeof trimStartSec === 'number' &&
    typeof trimEndSec === 'number' &&
    Number.isFinite(trimStartSec) &&
    Number.isFinite(trimEndSec) &&
    trimEndSec > trimStartSec;

  if (!hasFfmpegTools()) {
    if (inputPath !== outputPath) {
      fs.copyFileSync(inputPath, outputPath);
    }
    return { normalized: false, skippedReencode: true };
  }

  let workingInputPath = inputPath;
  let tmpTrimWavPath: string | null = null;

  try {
    let trimmedDurationSec = 0;
    if (hasTrim) {
      trimmedDurationSec = Math.max(0.3, trimEndSec! - trimStartSec!);
      if (!normalize) {
        const args: string[] = [
          '-y',
          '-ss',
          trimStartSec!.toFixed(3),
          '-to',
          trimEndSec!.toFixed(3),
          '-i',
          inputPath,
          '-vn',
        ];
        if (fadeOut && trimmedDurationSec >= 1.5) {
          const fadeDuration = Math.min(1.0, trimmedDurationSec * 0.35);
          const fadeStart = Math.max(0, trimmedDurationSec - fadeDuration);
          args.push('-af', `afade=t=out:st=${fadeStart.toFixed(3)}:d=${fadeDuration.toFixed(3)}`);
        }
        args.push(...getAudioCodecArgs(targetExt), outputPath);
        await execFileAsync('ffmpeg', args, { timeout: 45000 });
        return { normalized: false, skippedReencode: false };
      }

      // Trim cleanly into lossless PCM WAV first so EBU R128 Pass 1 measures only the trimmed clip
      tmpTrimWavPath = `${outputPath}.tmp_trim_${crypto.randomBytes(3).toString('hex')}.wav`;
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          trimStartSec!.toFixed(3),
          '-to',
          trimEndSec!.toFixed(3),
          '-i',
          inputPath,
          '-vn',
          '-c:a',
          'pcm_s16le',
          tmpTrimWavPath,
        ],
        { timeout: 45000 }
      );
      workingInputPath = tmpTrimWavPath;
      trimmedDurationSec = (await probeAudioDurationSecondsAsync(workingInputPath)) || trimmedDurationSec;
    }

    if (!normalize) {
      if (inputPath !== outputPath) {
        fs.copyFileSync(inputPath, outputPath);
      }
      return { normalized: false, skippedReencode: true };
    }

    const sampleRate = await probeAudioSampleRateAsync(workingInputPath);
    const stats = await measureLoudnormPass1Async(workingInputPath, targetLufs);

    const fadeFilter =
      hasTrim && fadeOut && trimmedDurationSec >= 1.5
        ? (() => {
            const fadeDuration = Math.min(1.0, trimmedDurationSec * 0.35);
            const fadeStart = Math.max(0, trimmedDurationSec - fadeDuration);
            return `afade=t=out:st=${fadeStart.toFixed(3)}:d=${fadeDuration.toFixed(3)}`;
          })()
        : null;

    if (stats) {
      const originalLufs = Math.round(stats.inputI * 10) / 10;
      const alreadyCloseEnough =
        !hasTrim &&
        !fadeFilter &&
        Math.abs(stats.inputI - targetLufs) <= 0.45 &&
        stats.inputTp <= -1.0;

      if (alreadyCloseEnough) {
        if (workingInputPath !== outputPath) {
          fs.copyFileSync(workingInputPath, outputPath);
        }
        return {
          normalized: true,
          skippedReencode: true,
          originalLufs,
          normalizedLufs: originalLufs,
        };
      }

      const loudnormFilter =
        `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:` +
        `measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:` +
        `measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:` +
        `offset=${stats.target_offset}:linear=true`;

      const fullFilter = fadeFilter ? `${loudnormFilter},${fadeFilter}` : loudnormFilter;
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          workingInputPath,
          '-vn',
          '-af',
          fullFilter,
          '-ar',
          String(sampleRate),
          ...getAudioCodecArgs(targetExt),
          outputPath,
        ],
        { timeout: 60000 }
      );

      return {
        normalized: true,
        skippedReencode: false,
        originalLufs,
        normalizedLufs: targetLufs,
      };
    }

    // Fallback for ultra-short clips (<1s) where gated LUFS returns -inf
    const maxVolDb = await measureMaxVolumeDbAsync(workingInputPath);
    let fallbackFilter = `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`;
    if (maxVolDb !== null && maxVolDb > -60) {
      const gainDb = Math.max(-20, Math.min(20, -1.5 - maxVolDb));
      fallbackFilter = `volume=${gainDb.toFixed(2)}dB`;
    }
    const combinedFallback = fadeFilter ? `${fallbackFilter},${fadeFilter}` : fallbackFilter;
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        workingInputPath,
        '-vn',
        '-af',
        combinedFallback,
        '-ar',
        String(sampleRate),
        ...getAudioCodecArgs(targetExt),
        outputPath,
      ],
      { timeout: 60000 }
    );

    return {
      normalized: true,
      skippedReencode: false,
      normalizedLufs: targetLufs,
    };
  } finally {
    if (tmpTrimWavPath && fs.existsSync(tmpTrimWavPath)) {
      try {
        fs.unlinkSync(tmpTrimWavPath);
      } catch {}
    }
  }
}

const normalizationInFlight = new Map<string, Promise<boolean>>();
let presetNormalizationPromise: Promise<void> | null = null;
let batchNormalizationPromise: Promise<{
  total: number;
  normalizedCount: number;
  skippedCount: number;
  failedCount: number;
  targetLufs: number;
}> | null = null;

async function normalizeInPlaceCustomSoundAsync(soundId: string, force: boolean = false): Promise<boolean> {
  if (!hasFfmpegTools()) return false;
  const existingJob = normalizationInFlight.get(soundId);
  if (existingJob) {
    return existingJob;
  }

  const job = (async (): Promise<boolean> => {
    const idx = customSounds.findIndex((s) => s.id === soundId);
    if (idx === -1) return false;
    const sound = customSounds[idx];
    const targetLufs = getAudioNormalizationTargetLufs();

    if (!force && sound.isNormalized && sound.normalizedLufs === targetLufs) {
      return false;
    }
    if (!sound.filename) return false;

    const filePath = path.resolve(SOUNDS_DIR, path.basename(sound.filename));
    if (!filePath.startsWith(SOUNDS_DIR + path.sep) || !fs.existsSync(filePath)) {
      return false;
    }

    const ext = path.extname(filePath).toLowerCase() || '.mp3';
    const tmpOutPath = path.resolve(
      SOUNDS_DIR,
      `.tmp_norm_${sound.id}_${crypto.randomBytes(3).toString('hex')}${ext}`
    );

    try {
      const outcome = await normalizeAndProcessAudioFileAsync({
        inputPath: filePath,
        outputPath: tmpOutPath,
        targetExt: ext,
        targetLufs,
        normalize: true,
      });

      if (!outcome.normalized) {
        return false;
      }

      if (!outcome.skippedReencode && fs.existsSync(tmpOutPath)) {
        fs.renameSync(tmpOutPath, filePath);
      }

      const freshIdx = customSounds.findIndex((s) => s.id === soundId);
      if (freshIdx !== -1) {
        const freshSound = customSounds[freshIdx];
        const freshDuration = (await probeAudioDurationSecondsAsync(filePath)) || freshSound.durationSeconds;
        const freshSize = fs.existsSync(filePath) ? fs.statSync(filePath).size : freshSound.sizeBytes;
        customSounds[freshIdx] = {
          ...freshSound,
          durationSeconds: freshDuration,
          sizeBytes: freshSize,
          isNormalized: true,
          normalizedLufs: targetLufs,
          originalLufs:
            typeof freshSound.originalLufs === 'number' ? freshSound.originalLufs : outcome.originalLufs,
          normalizedAt: new Date().toISOString(),
        };
        fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
      }
      return !outcome.skippedReencode;
    } catch (err: any) {
      console.warn(`[ZSMEBellController - AudioNorm] Błąd normalizacji ${sound.name}:`, err?.message || err);
      return false;
    } finally {
      if (fs.existsSync(tmpOutPath)) {
        try {
          fs.unlinkSync(tmpOutPath);
        } catch {}
      }
    }
  })().finally(() => {
    normalizationInFlight.delete(soundId);
  });

  normalizationInFlight.set(soundId, job);
  return job;
}

async function ensurePresetSoundsNormalizedAsync(force: boolean = false): Promise<void> {
  if (presetNormalizationPromise) {
    return presetNormalizationPromise;
  }

  presetNormalizationPromise = (async () => {
    const enabled = isAudioNormalizationEnabled();
    const targetLufs = getAudioNormalizationTargetLufs();

    let currentMarker: { targetLufs?: number } | null = null;
    if (fs.existsSync(PRESETS_NORM_MARKER_FILE)) {
      try {
        currentMarker = JSON.parse(fs.readFileSync(PRESETS_NORM_MARKER_FILE, 'utf-8'));
      } catch {}
    }

    if (!enabled) {
      if (currentMarker) {
        for (const preset of PRESET_SOUNDS) {
          const wavPath = path.join(SOUNDS_DIR, `${preset.id}.wav`);
          try {
            fs.writeFileSync(wavPath, Buffer.from(getPresetWavBytes(preset.id)));
          } catch {}
        }
        try {
          fs.unlinkSync(PRESETS_NORM_MARKER_FILE);
        } catch {}
      }
      return;
    }

    if (!hasFfmpegTools()) return;

    const allPresetFilesExist = PRESET_SOUNDS.every((p) =>
      fs.existsSync(path.join(SOUNDS_DIR, `${p.id}.wav`))
    );
    if (!force && currentMarker?.targetLufs === targetLufs && allPresetFilesExist) {
      return;
    }

    for (const preset of PRESET_SOUNDS) {
      const wavPath = path.join(SOUNDS_DIR, `${preset.id}.wav`);
      const tmpSrc = path.join(SOUNDS_DIR, `.tmp_preset_src_${preset.id}.wav`);
      const tmpOut = path.join(SOUNDS_DIR, `.tmp_preset_norm_${preset.id}.wav`);
      try {
        fs.writeFileSync(tmpSrc, Buffer.from(getPresetWavBytes(preset.id)));
        const outcome = await normalizeAndProcessAudioFileAsync({
          inputPath: tmpSrc,
          outputPath: tmpOut,
          targetExt: '.wav',
          targetLufs,
          normalize: true,
        });
        if (outcome.normalized && fs.existsSync(tmpOut)) {
          fs.renameSync(tmpOut, wavPath);
        } else if (!fs.existsSync(wavPath)) {
          fs.renameSync(tmpSrc, wavPath);
        }
      } catch (err: any) {
        console.warn(`[ZSMEBellController - AudioNorm] Błąd normalizacji presetu ${preset.id}:`, err?.message || err);
      } finally {
        for (const tmp of [tmpSrc, tmpOut]) {
          if (fs.existsSync(tmp)) {
            try {
              fs.unlinkSync(tmp);
            } catch {}
          }
        }
      }
    }

    try {
      fs.writeFileSync(
        PRESETS_NORM_MARKER_FILE,
        JSON.stringify({ targetLufs, updatedAt: new Date().toISOString() }, null, 2)
      );
    } catch {}
  })().finally(() => {
    presetNormalizationPromise = null;
  });

  return presetNormalizationPromise;
}

async function ensureSoundNormalizedBeforePlay(soundId: string): Promise<void> {
  if (!isAudioNormalizationEnabled() || !hasFfmpegTools() || !soundId) return;
  if (PRESET_SOUNDS.some((p) => p.id === soundId)) {
    await ensurePresetSoundsNormalizedAsync(false);
    return;
  }
  const custom = customSounds.find((s) => s.id === soundId);
  if (custom) {
    const targetLufs = getAudioNormalizationTargetLufs();
    if (!custom.isNormalized || custom.normalizedLufs !== targetLufs) {
      await normalizeInPlaceCustomSoundAsync(custom.id, false);
    }
  }
}

async function normalizeAllSoundsBatchAsync(force: boolean = false): Promise<{
  total: number;
  normalizedCount: number;
  skippedCount: number;
  failedCount: number;
  targetLufs: number;
}> {
  if (batchNormalizationPromise) {
    return batchNormalizationPromise;
  }

  batchNormalizationPromise = (async () => {
    const targetLufs = getAudioNormalizationTargetLufs();
    if (!hasFfmpegTools()) {
      return {
        total: PRESET_SOUNDS.length + customSounds.length,
        normalizedCount: 0,
        skippedCount: PRESET_SOUNDS.length + customSounds.length,
        failedCount: 0,
        targetLufs,
      };
    }

    await ensurePresetSoundsNormalizedAsync(force);

    let normalizedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const ids = customSounds.map((s) => s.id);

    for (const id of ids) {
      const sound = customSounds.find((s) => s.id === id);
      if (!sound) continue;
      if (!force && sound.isNormalized && sound.normalizedLufs === targetLufs) {
        skippedCount++;
        continue;
      }
      const changed = await normalizeInPlaceCustomSoundAsync(id, force);
      const updated = customSounds.find((s) => s.id === id);
      if (updated?.isNormalized && updated.normalizedLufs === targetLufs) {
        if (changed) normalizedCount++;
        else skippedCount++;
      } else {
        failedCount++;
      }
    }

    return {
      total: PRESET_SOUNDS.length + ids.length,
      normalizedCount,
      skippedCount,
      failedCount,
      targetLufs,
    };
  })().finally(() => {
    batchNormalizationPromise = null;
  });

  return batchNormalizationPromise;
}

async function runStartupAudioNormalization(): Promise<void> {
  if (!hasFfmpegTools()) {
    console.log('[ZSMEBellController - AudioNorm] Brak FFmpeg/FFprobe — normalizacja głośności pominięta.');
    return;
  }
  try {
    if (isAudioNormalizationEnabled()) {
      const res = await normalizeAllSoundsBatchAsync(false);
      if (res.normalizedCount > 0) {
        console.log(
          `[ZSMEBellController - AudioNorm] Wyrównano głośność ${res.normalizedCount} plików do ${res.targetLufs} LUFS.`
        );
      }
    } else {
      await ensurePresetSoundsNormalizedAsync(false);
    }
  } catch (err: any) {
    console.warn('[ZSMEBellController - AudioNorm] Błąd normalizacji startowej:', err?.message || err);
  }
}

function getBellRandomizerConfig(): BellRandomizerConfig {
  const raw = config.bellRandomizer;
  return {
    ...DEFAULT_BELL_RANDOMIZER_CONFIG,
    ...(raw || {}),
    sourceFolderId:
      typeof raw?.sourceFolderId === 'string' && raw.sourceFolderId.trim()
        ? raw.sourceFolderId.trim()
        : null,
    noRepeatWeeks: getNoRepeatWeeks(raw),
    activeDays:
      Array.isArray(raw?.activeDays) && raw.activeDays.length > 0
        ? raw.activeDays
        : DEFAULT_BELL_RANDOMIZER_CONFIG.activeDays,
    selectedSoundIds: Array.isArray(raw?.selectedSoundIds) ? raw.selectedSoundIds : [],
    weekAssignments:
      raw?.weekAssignments && typeof raw.weekAssignments === 'object' ? raw.weekAssignments : {},
  };
}

function getSoundPoolForRandomizer(randCfg: BellRandomizerConfig): SoundTrack[] {
  const allTracks = getAllAvailableTracks();
  if (randCfg.sourceMode === 'folder') {
    const folderId = randCfg.sourceFolderId;
    if (!folderId) return [];
    if (folderId === '__uncategorized__') {
      return customSounds.filter((s) => Boolean(s.id) && !s.folderId);
    }
    return customSounds.filter((s) => Boolean(s.id) && s.folderId === folderId);
  }
  if (randCfg.sourceMode === 'all_custom') {
    const customOnly = customSounds.filter((s) => Boolean(s.id));
    if (customOnly.length > 0) return customOnly;
    return allTracks;
  }
  if (randCfg.sourceMode === 'selected_ids') {
    const selectedSet = new Set(randCfg.selectedSoundIds || []);
    const selected = allTracks.filter((s) => selectedSet.has(s.id));
    if (selected.length > 0) return selected;
    return allTracks;
  }
  return allTracks;
}

function pickSoundWithNoRepeatWindow(
  pool: SoundTrack[],
  randCfg: BellRandomizerConfig,
  targetWeekKey: string,
  allAssignments: Record<string, Record<number, string>>,
  usedInTargetWeek: Set<string>,
  lastPickedSoundId?: string | null,
  excludeSoundId?: string | null
): SoundTrack {
  const baseCandidates =
    excludeSoundId && pool.some((s) => s.id !== excludeSoundId)
      ? pool.filter((s) => s.id !== excludeSoundId)
      : pool;

  if (!randCfg.avoidRepeatsInWeek || baseCandidates.length <= 1) {
    return baseCandidates[crypto.randomInt(0, baseCandidates.length)];
  }

  const noRepeatWeeks = getNoRepeatWeeks(randCfg);
  const usageMap = new Map<string, { count: number; minWeekDist: number }>();

  if (noRepeatWeeks > 1) {
    for (const [wk, dayMap] of Object.entries(allAssignments || {})) {
      if (wk === targetWeekKey || !dayMap) continue;
      const dist = Math.abs(diffWeeksBetween(targetWeekKey, wk));
      if (dist < 1 || dist >= noRepeatWeeks) continue;
      for (const sid of Object.values(dayMap)) {
        if (!sid) continue;
        const prev = usageMap.get(sid);
        usageMap.set(sid, {
          count: (prev?.count || 0) + 1,
          minWeekDist: prev ? Math.min(prev.minWeekDist, dist) : dist,
        });
      }
    }
  }

  const notUsedThisWeek = baseCandidates.filter((s) => !usedInTargetWeek.has(s.id));
  const stage1 = notUsedThisWeek.length > 0 ? notUsedThisWeek : baseCandidates;

  let minWindowCount = Infinity;
  for (const s of stage1) {
    const c = usageMap.get(s.id)?.count ?? 0;
    if (c < minWindowCount) minWindowCount = c;
  }
  const stage2 = stage1.filter((s) => (usageMap.get(s.id)?.count ?? 0) === minWindowCount);

  let maxDist = -1;
  for (const s of stage2) {
    const d = usageMap.get(s.id)?.minWeekDist ?? 9999;
    if (d > maxDist) maxDist = d;
  }
  const stage3 = stage2.filter((s) => (usageMap.get(s.id)?.minWeekDist ?? 9999) === maxDist);

  const stage4 =
    lastPickedSoundId && stage3.some((s) => s.id !== lastPickedSoundId)
      ? stage3.filter((s) => s.id !== lastPickedSoundId)
      : stage3;

  return stage4[crypto.randomInt(0, stage4.length)];
}

function drawWeekAssignments(
  randCfg: BellRandomizerConfig,
  existingMap?: Record<number, string>,
  targetWeekKey?: string,
  allAssignments?: Record<string, Record<number, string>>
): Record<number, string> {
  const pool = getSoundPoolForRandomizer(randCfg);
  if (pool.length === 0) return {};

  const order = [1, 2, 3, 4, 5, 6, 0];
  const sortedDays = [...new Set(randCfg.activeDays)]
    .filter((d) => d >= 0 && d <= 6)
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));

  const effectiveWeekKey = targetWeekKey || getWeekMondayDateStr(new Date());
  const assignmentsContext = allAssignments || randCfg.weekAssignments || {};

  const result: Record<number, string> = {};
  const usedInTargetWeek = new Set<string>();

  for (const day of sortedDays) {
    if (existingMap && existingMap[day] && soundExistsById(existingMap[day])) {
      result[day] = existingMap[day];
      usedInTargetWeek.add(existingMap[day]);
    }
  }

  let lastPickedSoundId: string | null = null;
  const prevWeekKey = addWeeksToMondayStr(effectiveWeekKey, -1);
  const prevWeekMap = assignmentsContext[prevWeekKey];
  if (prevWeekMap) {
    for (let i = sortedDays.length - 1; i >= 0; i--) {
      const prevSid = prevWeekMap[sortedDays[i]];
      if (prevSid) {
        lastPickedSoundId = prevSid;
        break;
      }
    }
  }

  for (const day of sortedDays) {
    if (result[day]) {
      lastPickedSoundId = result[day];
      continue;
    }

    const picked = pickSoundWithNoRepeatWindow(
      pool,
      randCfg,
      effectiveWeekKey,
      assignmentsContext,
      usedInTargetWeek,
      lastPickedSoundId
    );
    result[day] = picked.id;
    usedInTargetWeek.add(picked.id);
    lastPickedSoundId = picked.id;
  }
  return result;
}

function drawCycleAssignments(
  randCfg: BellRandomizerConfig,
  startMondayKey: string,
  weeksCount: number
): {
  workingAssignments: Record<string, Record<number, string>>;
  drawnWeekKeys: string[];
} {
  const safeWeeks = Math.min(52, Math.max(1, Math.round(weeksCount)));
  const workingAssignments: Record<string, Record<number, string>> = {
    ...(randCfg.weekAssignments || {}),
  };
  const drawnWeekKeys: string[] = [];

  for (let i = 0; i < safeWeeks; i++) {
    const wkKey = addWeeksToMondayStr(startMondayKey, i);
    delete workingAssignments[wkKey];
    drawnWeekKeys.push(wkKey);
  }

  for (const wkKey of drawnWeekKeys) {
    const weekMap = drawWeekAssignments(randCfg, undefined, wkKey, workingAssignments);
    workingAssignments[wkKey] = weekMap;
  }

  return { workingAssignments, drawnWeekKeys };
}

function pruneOldWeekAssignments(
  assignments: Record<string, Record<number, string>>,
  referenceCurrentMonday: string,
  noRepeatWeeks: number = 4
): Record<string, Record<number, string>> {
  const keepPastWeeks = Math.max(noRepeatWeeks + 2, 6);
  const next: Record<string, Record<number, string>> = {};
  for (const k of Object.keys(assignments)) {
    const diff = diffWeeksBetween(referenceCurrentMonday, k);
    if (diff >= -keepPastWeeks && diff <= 60) {
      next[k] = assignments[k];
    }
  }
  return next;
}

function sanitizeBellRandomizerConfig(raw: unknown): BellRandomizerConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const base = getBellRandomizerConfig();

  const drawDayOfWeek =
    typeof src.drawDayOfWeek === 'number' && Number.isInteger(src.drawDayOfWeek) && src.drawDayOfWeek >= 0 && src.drawDayOfWeek <= 6
      ? src.drawDayOfWeek
      : base.drawDayOfWeek;

  const drawTimeRaw = typeof src.drawTime === 'string' ? src.drawTime.trim() : base.drawTime;
  const drawTime = /^\d{2}:\d{2}$/.test(drawTimeRaw) ? drawTimeRaw : base.drawTime;

  const activeDays = Array.isArray(src.activeDays)
    ? [...new Set(src.activeDays.filter((d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6))]
    : base.activeDays;

  const sourceMode =
    src.sourceMode === 'all_custom' ||
    src.sourceMode === 'all_sounds' ||
    src.sourceMode === 'selected_ids' ||
    src.sourceMode === 'folder'
      ? src.sourceMode
      : base.sourceMode;

  let sourceFolderId: string | null = base.sourceFolderId ?? null;
  if ('sourceFolderId' in src) {
    if (src.sourceFolderId === null || src.sourceFolderId === '') {
      sourceFolderId = null;
    } else if (typeof src.sourceFolderId === 'string') {
      const candidate = src.sourceFolderId.trim();
      if (candidate === '__uncategorized__' || getBellFolders().some((f) => f.id === candidate)) {
        sourceFolderId = candidate;
      } else {
        sourceFolderId = null;
      }
    }
  }

  const selectedSoundIds = Array.isArray(src.selectedSoundIds)
    ? src.selectedSoundIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 500)
    : base.selectedSoundIds;

  const noRepeatWeeksRaw = Number(src.noRepeatWeeks);
  const noRepeatWeeks = Number.isFinite(noRepeatWeeksRaw)
    ? Math.min(52, Math.max(1, Math.round(noRepeatWeeksRaw)))
    : getNoRepeatWeeks(base);

  const weekAssignments: Record<string, Record<number, string>> = {};
  if (src.weekAssignments && typeof src.weekAssignments === 'object' && !Array.isArray(src.weekAssignments)) {
    for (const [wk, dayMap] of Object.entries(src.weekAssignments as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(wk)) continue;
      if (!dayMap || typeof dayMap !== 'object' || Array.isArray(dayMap)) continue;
      const cleanMap: Record<number, string> = {};
      for (const [dayKey, soundId] of Object.entries(dayMap as Record<string, unknown>)) {
        const dayNum = Number(dayKey);
        if (Number.isInteger(dayNum) && dayNum >= 0 && dayNum <= 6 && typeof soundId === 'string' && soundId.trim()) {
          cleanMap[dayNum] = soundId.trim();
        }
      }
      weekAssignments[wk] = cleanMap;
    }
  } else {
    Object.assign(weekAssignments, base.weekAssignments);
  }

  return {
    enabled: 'enabled' in src ? Boolean(src.enabled) : base.enabled,
    drawDayOfWeek,
    drawTime,
    activeDays: activeDays.length > 0 ? activeDays : [1, 2, 3, 4, 5],
    sourceMode,
    sourceFolderId,
    selectedSoundIds,
    avoidRepeatsInWeek: 'avoidRepeatsInWeek' in src ? Boolean(src.avoidRepeatsInWeek) : base.avoidRepeatsInWeek,
    noRepeatWeeks,
    applyToWarningBell: 'applyToWarningBell' in src ? Boolean(src.applyToWarningBell) : base.applyToWarningBell,
    lastDrawnAt:
      typeof src.lastDrawnAt === 'string' ? src.lastDrawnAt : src.lastDrawnAt === null ? null : base.lastDrawnAt,
    lastAutoDrawMarker:
      typeof src.lastAutoDrawMarker === 'string'
        ? src.lastAutoDrawMarker
        : src.lastAutoDrawMarker === null
        ? null
        : base.lastAutoDrawMarker,
    weekAssignments,
  };
}

function cleanupInvalidRandomizerAssignments(): boolean {
  const randCfg = getBellRandomizerConfig();
  let changed = false;

  const filteredSelected = randCfg.selectedSoundIds.filter((id) => soundExistsById(id));
  if (filteredSelected.length !== randCfg.selectedSoundIds.length) {
    randCfg.selectedSoundIds = filteredSelected;
    changed = true;
  }

  for (const [wk, dayMap] of Object.entries(randCfg.weekAssignments)) {
    for (const [dayStr, soundId] of Object.entries(dayMap)) {
      if (!soundExistsById(soundId)) {
        delete dayMap[Number(dayStr)];
        changed = true;
      }
    }
    if (Object.keys(dayMap).length === 0) {
      delete randCfg.weekAssignments[wk];
      changed = true;
    }
  }

  if (changed) {
    config.bellRandomizer = randCfg;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  }
  return changed;
}

function resolveEffectiveBellSound(
  kind: 'start' | 'end' | 'warning',
  itemSoundId: string | undefined,
  fallbackSoundId: string,
  now: Date = new Date()
): { soundId: string; soundName: string; isRandomized: boolean } {
  const randCfg = getBellRandomizerConfig();
  const dayOfWeek = now.getDay();

  if (
    randCfg.enabled &&
    randCfg.activeDays.includes(dayOfWeek) &&
    (kind !== 'warning' || randCfg.applyToWarningBell)
  ) {
    const weekKey = getWeekMondayDateStr(now);
    const drawnId = randCfg.weekAssignments[weekKey]?.[dayOfWeek];
    if (drawnId && soundExistsById(drawnId)) {
      return {
        soundId: drawnId,
        soundName: findSoundNameById(drawnId),
        isRandomized: true,
      };
    }
  }

  const normalId = itemSoundId || fallbackSoundId;
  return {
    soundId: normalId,
    soundName: findSoundNameById(normalId),
    isRandomized: false,
  };
}

function getDailyRandomBellStatus(now: Date = new Date()): SystemStatus['dailyRandomBell'] {
  const randCfg = getBellRandomizerConfig();
  if (!randCfg.enabled) return null;
  const weekKey = getWeekMondayDateStr(now);
  const dayOfWeek = now.getDay();
  const soundId = randCfg.weekAssignments[weekKey]?.[dayOfWeek] || null;
  const validId = soundId && soundExistsById(soundId) ? soundId : null;
  return {
    enabled: true,
    soundId: validId,
    soundName: validId ? findSoundNameById(validId) : null,
    weekKey,
    dayOfWeek,
  };
}

let lastRandomizerCheckMinute = '';
function evaluateBellRandomizer(now: Date, forceCheck: boolean = false): void {
  const randCfg = getBellRandomizerConfig();
  if (!randCfg.enabled) return;

  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const nowHHMM = `${hh}:${mm}`;
  const minuteKey = `${formatLocalDateStr(now)}_${nowHHMM}`;
  if (!forceCheck && lastRandomizerCheckMinute === minuteKey) return;
  lastRandomizerCheckMinute = minuteKey;

  const currentWeekKey = getWeekMondayDateStr(now);
  const nextWeekKey = getNextWeekMondayDateStr(now);
  let changed = false;

  // 1. Ensure current week has valid assignments for all configured activeDays
  const existingCurrent = randCfg.weekAssignments[currentWeekKey] || {};
  const needsCurrentFill = randCfg.activeDays.some(
    (d) => !existingCurrent[d] || !soundExistsById(existingCurrent[d])
  );
  if (needsCurrentFill) {
    const filled = drawWeekAssignments(randCfg, existingCurrent, currentWeekKey, randCfg.weekAssignments);
    randCfg.weekAssignments = {
      ...randCfg.weekAssignments,
      [currentWeekKey]: filled,
    };
    randCfg.lastDrawnAt = now.toISOString();
    changed = true;
    const summary = Object.entries(filled)
      .map(([d, sid]) => `${RANDOMIZER_DAY_NAMES[Number(d)] || d}: ${findSoundNameById(sid)}`)
      .join(', ');
    appendHistoryEvent({
      idPrefix: 'draw',
      timestamp: now,
      bellType: 'bell_draw',
      title: `Wylosowano dzwonki na bieżący tydzień (${currentWeekKey})`,
      soundName: `${Object.keys(filled).length} dni`,
      status: 'simulated',
      details: summary,
      username: 'System',
    });
  }

  // 2. Scheduled weekly draw (e.g. Sunday evening draws for upcoming week without repeating last N weeks)
  const drawDay = randCfg.drawDayOfWeek;
  const drawTime = randCfg.drawTime || '18:00';
  if (now.getDay() === drawDay && nowHHMM >= drawTime) {
    const targetWeekKey = drawDay === 0 ? nextWeekKey : currentWeekKey;
    const marker = `${formatLocalDateStr(now)}_${targetWeekKey}`;
    const alreadyDrawnThisRun = randCfg.lastAutoDrawMarker === marker;
    const existingTarget = randCfg.weekAssignments[targetWeekKey] || {};
    const targetComplete = randCfg.activeDays.every(
      (d) => Boolean(existingTarget[d] && soundExistsById(existingTarget[d]))
    );

    if (!alreadyDrawnThisRun && !targetComplete) {
      const freshDraw = drawWeekAssignments(randCfg, undefined, targetWeekKey, randCfg.weekAssignments);
      randCfg.weekAssignments = {
        ...randCfg.weekAssignments,
        [targetWeekKey]: freshDraw,
      };
      randCfg.lastDrawnAt = now.toISOString();
      randCfg.lastAutoDrawMarker = marker;
      changed = true;
      const summary = Object.entries(freshDraw)
        .map(([d, sid]) => `${RANDOMIZER_DAY_NAMES[Number(d)] || d}: ${findSoundNameById(sid)}`)
        .join(', ');
      appendHistoryEvent({
        idPrefix: 'draw',
        timestamp: now,
        bellType: 'bell_draw',
        title:
          drawDay === 0
            ? `Niedzielne losowanie dzwonków na tydzień od ${targetWeekKey}`
            : `Automatyczne losowanie dzwonków na tydzień od ${targetWeekKey}`,
        soundName: `${Object.keys(freshDraw).length} dni`,
        status: 'simulated',
        details: summary,
        username: 'System',
      });
    }
  }

  if (changed) {
    randCfg.weekAssignments = pruneOldWeekAssignments(
      randCfg.weekAssignments,
      currentWeekKey,
      getNoRepeatWeeks(randCfg)
    );
    config.bellRandomizer = randCfg;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  }
}

// Background scheduler interval - runs every second
let lastTriggeredMinute = '';

// Break-time radio automation handler (runs every second)
function handleBreakRadioTick(now: Date) {
  if (activeAlarmState?.active && getAlarmSystemConfig().pauseSchoolBellsDuringAlarm) {
    if (radioStatus.isPlaying) {
      stopRadioStream('Wstrzymano na czas alarmu');
    }
    return;
  }

  // Never interrupt a manually started broadcast unless system is muted
  if (config.muteUntil && new Date(config.muteUntil) > now) {
    if (radioStatus.isPlaying) {
      stopRadioStream('System wyciszony');
    }
    return;
  }

  if (radioStatus.isPlaying && radioStatus.mode === 'manual') {
    return;
  }

  const { profile, isHoliday, isNonWorkingDay } = getActiveProfileForNow(now);

  if (!config.radioEnabled || isNonWorkingDay || isHoliday || !profile) {
    if (radioStatus.isPlaying && radioStatus.mode === 'auto_break') {
      stopRadioStream('Poza czasem przerw szkolnych');
    }
    activeBreakRadioKey = null;
    return;
  }

  const sortedItems: BellItem[] = [...(profile.items || [])]
    .filter((i: BellItem) => i.enabled)
    .sort((a: BellItem, b: BellItem) => a.startTime.localeCompare(b.startTime));

  const nowTotalSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const startDelay = Math.max(0, config.radioStartDelaySeconds ?? 5);
  const stopBefore = Math.max(0, config.radioStopBeforeBellSeconds ?? 3);

  let matchedBreakKey: string | null = null;
  let matchedStationId: string | null = null;
  let shouldBePlayingNow = false;

  for (let i = 0; i < sortedItems.length - 1; i++) {
    const curr = sortedItems[i];
    const next = sortedItems[i + 1];
    const [eH, eM] = curr.endTime.split(':').map(Number);
    const [nH, nM] = next.startTime.split(':').map(Number);

    const breakStartSec = eH * 3600 + eM * 60;
    const nextLessonStartSec = nH * 3600 + nM * 60;

    if (nowTotalSec >= breakStartSec && nowTotalSec < nextLessonStartSec) {
      const warnMin = config.warningBellEnabled ? (next.warningMinutesBefore ?? 0) : 0;
      const targetBellSec = warnMin > 0 ? nextLessonStartSec - warnMin * 60 : nextLessonStartSec;
      const playWindowStart = breakStartSec + startDelay;
      const playWindowEnd = targetBellSec - stopBefore;

      if (curr.playRadioOnBreak && playWindowEnd > playWindowStart) {
        matchedBreakKey = `${now.toISOString().split('T')[0]}_${curr.id}`;
        matchedStationId = curr.radioStationId || config.defaultRadioStationId;
        if (nowTotalSec >= playWindowStart && nowTotalSec < playWindowEnd) {
          shouldBePlayingNow = true;
        }
      }
      break;
    }
  }

  if (shouldBePlayingNow && matchedBreakKey && matchedStationId) {
    // Do not auto-restart if the operator manually stopped it during this same break
    if (manuallyStoppedBreakKey === matchedBreakKey) {
      return;
    }
    const station =
      config.radioStations?.find((s) => s.id === matchedStationId) || config.radioStations?.[0];
    if (station && (!radioStatus.isPlaying || radioStatus.stationId !== station.id)) {
      activeBreakRadioKey = matchedBreakKey;
      startRadioStream(station, 'auto_break', config.radioVolume);
    }
  } else {
    if (radioStatus.isPlaying && radioStatus.mode === 'auto_break') {
      stopRadioStream('Koniec przerwy / zbliża się dzwonek');
    }
    if (!matchedBreakKey) {
      activeBreakRadioKey = null;
    }
  }
}

/* ===================== AMPLIFIER CONTROLLER (/dev/tty* 1/0) ===================== */
let amplifierRuntime: Omit<AmplifierStatus, 'enabled' | 'devicePath' | 'hardwareAvailable'> = {
  powerState: 'unknown',
  mode: 'auto',
  lastSignal: null,
  lastUpdatedAt: null,
  lastResult: null,
};
let amplifierManualOverrideWindowKey: string | null = null;
let amplifierLastAutoWindowKey: string | null = null;

function validateAmplifierDevicePath(
  rawPath: unknown
): { ok: true; devicePath: string } | { ok: false; error: string } {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'Ścieżka urządzenia wzmacniacza musi być tekstem (np. /dev/tty1).' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 128) {
    return { ok: false, error: 'Podaj ścieżkę urządzenia sterownika (np. /dev/tty1).' };
  }
  if (/\s/.test(trimmed) || trimmed.includes('..') || !trimmed.startsWith('/dev/')) {
    return {
      ok: false,
      error: 'Ścieżka sterownika musi wskazywać urządzenie w katalogu /dev/ (np. /dev/tty1, /dev/ttyUSB0, /dev/ttyS0).',
    };
  }
  const normalized = path.posix.normalize(trimmed);
  if (
    normalized !== trimmed ||
    !/^\/dev\/(tty[a-zA-Z0-9_-]*|serial\/by-(?:id|path)\/[a-zA-Z0-9._:-]+|pts\/\d+|cu\.[a-zA-Z0-9._-]+|gpiochip\d+|spidev\d+\.\d+|hidraw\d+|usblp\d+|relay[a-zA-Z0-9_-]*|ampl?[a-zA-Z0-9_-]*)$/.test(
      normalized
    )
  ) {
    return {
      ok: false,
      error: 'Dozwolone są wyłącznie urządzenia znakowe/szeregowe w /dev/ (np. /dev/tty1, /dev/ttyS0, /dev/ttyUSB0, /dev/ttyACM0).',
    };
  }
  return { ok: true, devicePath: normalized };
}

function isAmplifierHardwarePresent(devicePath: string): boolean {
  try {
    const validated = validateAmplifierDevicePath(devicePath);
    if (!validated.ok) return false;
    if (!fs.existsSync(validated.devicePath)) return false;
    const stat = fs.statSync(validated.devicePath);
    return stat.isCharacterDevice() || stat.isFIFO();
  } catch {
    return false;
  }
}

function getAmplifierStatus(): AmplifierStatus {
  const devicePath = config.amplifierDevicePath || '/dev/tty1';
  return {
    enabled: Boolean(config.amplifierControlEnabled),
    devicePath,
    powerState: amplifierRuntime.powerState,
    mode: amplifierRuntime.mode,
    lastSignal: amplifierRuntime.lastSignal,
    lastUpdatedAt: amplifierRuntime.lastUpdatedAt,
    lastResult: amplifierRuntime.lastResult,
    hardwareAvailable: isAmplifierHardwarePresent(devicePath),
  };
}

function isDeviceWritable(devPath: string): boolean {
  try {
    fs.accessSync(devPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readSysfsSerialMeta(devName: string): string | null {
  const candidateFiles = [
    `/sys/class/tty/${devName}/device/../product`,
    `/sys/class/tty/${devName}/device/../../product`,
    `/sys/class/tty/${devName}/device/../interface`,
  ];
  let product: string | null = null;
  for (const filePath of candidateFiles) {
    try {
      if (fs.existsSync(filePath)) {
        const val = fs.readFileSync(filePath, 'utf-8').trim();
        if (val) {
          product = val;
          break;
        }
      }
    } catch {}
  }

  let manufacturer: string | null = null;
  for (const mfgPath of [
    `/sys/class/tty/${devName}/device/../manufacturer`,
    `/sys/class/tty/${devName}/device/../../manufacturer`,
  ]) {
    try {
      if (fs.existsSync(mfgPath)) {
        const val = fs.readFileSync(mfgPath, 'utf-8').trim();
        if (val) {
          manufacturer = val;
          break;
        }
      }
    } catch {}
  }

  if (manufacturer && product && !product.toLowerCase().includes(manufacturer.toLowerCase())) {
    return `${manufacturer} ${product}`;
  }
  return product || manufacturer || null;
}

function parseProcSerialActivePorts(): Set<string> {
  const active = new Set<string>();
  try {
    if (fs.existsSync('/proc/tty/driver/serial')) {
      const content = fs.readFileSync('/proc/tty/driver/serial', 'utf-8');
      for (const line of content.split('\n')) {
        const match = line.match(/^(\d+):\s+uart:([^\s]+)/);
        if (match && match[2] && match[2].toLowerCase() !== 'unknown') {
          active.add(`ttyS${match[1]}`);
        }
      }
    }
  } catch {}
  return active;
}

function detectSystemSerialPorts(): DetectedSerialPort[] {
  const ports: DetectedSerialPort[] = [];
  const byIdMap = new Map<string, { byIdPath: string; label: string }>();

  // 1. Inspect /dev/serial/by-id/* symlinks for human-readable USB serial adapters
  try {
    const byIdDir = '/dev/serial/by-id';
    if (fs.existsSync(byIdDir)) {
      for (const entry of fs.readdirSync(byIdDir)) {
        const byIdPath = `${byIdDir}/${entry}`;
        const validatedById = validateAmplifierDevicePath(byIdPath);
        if (!validatedById.ok) continue;
        try {
          const resolved = fs.realpathSync(validatedById.devicePath);
          if (!resolved.startsWith('/dev/')) continue;
          const cleanLabel = entry
            .replace(/^usb-/, '')
            .replace(/-if\d+(?:-port\d+)?$/, '')
            .replace(/_/g, ' ')
            .trim();
          if (!byIdMap.has(resolved)) {
            byIdMap.set(resolved, {
              byIdPath: validatedById.devicePath,
              label: cleanLabel || entry,
            });
          }
        } catch {}
      }
    }
  } catch {}

  const activeProcSerial = parseProcSerialActivePorts();

  // 2. Scan /dev for active serial / USB-serial / UART character devices
  try {
    if (fs.existsSync('/dev')) {
      for (const entry of fs.readdirSync('/dev')) {
        let kind: DetectedSerialPort['kind'] | null = null;
        let baseDesc = '';

        if (/^ttyUSB\d+$/.test(entry) || /^ttyXRUSB\d+$/.test(entry) || /^ttyMXUSB\d+$/.test(entry)) {
          kind = 'usb_serial';
          baseDesc = 'Adapter USB-Serial';
        } else if (/^ttyACM\d+$/.test(entry)) {
          kind = 'usb_acm';
          baseDesc = 'Urządzenie USB CDC/ACM';
        } else if (/^ttyAMA\d+$/.test(entry) || /^ttyTHS\d+$/.test(entry) || /^ttymxc\d+$/.test(entry) || /^ttyO\d+$/.test(entry)) {
          kind = 'serial_uart';
          baseDesc = 'Wbudowany port UART';
        } else if (/^ttyS\d+$/.test(entry)) {
          const hasSysDevice = fs.existsSync(`/sys/class/tty/${entry}/device`);
          if (!hasSysDevice && !activeProcSerial.has(entry)) {
            continue;
          }
          kind = 'serial_uart';
          baseDesc = 'Port szeregowy RS-232';
        } else if (/^cu\.[a-zA-Z0-9._-]+$/.test(entry) && !entry.includes('Bluetooth')) {
          kind = 'serial_uart';
          baseDesc = 'Port szeregowy';
        }

        if (!kind) continue;

        const devPath = `/dev/${entry}`;
        const validated = validateAmplifierDevicePath(devPath);
        if (!validated.ok) continue;

        try {
          const stat = fs.statSync(validated.devicePath);
          if (!stat.isCharacterDevice()) continue;
        } catch {
          continue;
        }

        const byIdInfo = byIdMap.get(validated.devicePath);
        const sysMeta = readSysfsSerialMeta(entry);
        const detail = sysMeta || byIdInfo?.label || null;
        const description = detail ? `${baseDesc} (${detail})` : baseDesc;

        ports.push({
          path: validated.devicePath,
          name: entry,
          description,
          kind,
          byIdPath: byIdInfo?.byIdPath || null,
          writable: isDeviceWritable(validated.devicePath),
        });
      }
    }
  } catch {}

  const kindOrder: Record<DetectedSerialPort['kind'], number> = {
    usb_serial: 0,
    usb_acm: 1,
    by_id: 2,
    serial_uart: 3,
  };

  ports.sort((a, b) => {
    const orderDiff = kindOrder[a.kind] - kindOrder[b.kind];
    if (orderDiff !== 0) return orderDiff;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });

  return ports;
}

function writeAmplifierSignal(
  signal: '1' | '0',
  mode: 'auto' | 'manual',
  reason: string,
  overrideDevicePath?: string,
  overrideAppendNewline?: boolean,
  actorName?: string
): { success: boolean; status: 'played_linux' | 'simulated' | 'error'; message: string } {
  const targetPathRaw = overrideDevicePath ?? config.amplifierDevicePath ?? '/dev/tty1';
  const validated = validateAmplifierDevicePath(targetPathRaw);
  if (!validated.ok) {
    amplifierRuntime = {
      ...amplifierRuntime,
      mode,
      lastUpdatedAt: new Date().toISOString(),
      lastResult: validated.error,
    };
    return { success: false, status: 'error', message: validated.error };
  }

  const devicePath = validated.devicePath;
  const appendNewline =
    typeof overrideAppendNewline === 'boolean'
      ? overrideAppendNewline
      : Boolean(config.amplifierAppendNewline);
  const payload = appendNewline ? `${signal}\n` : signal;

  let writeStatus: 'played_linux' | 'simulated' | 'error' = 'simulated';
  let resultMsg = '';

  try {
    if (!fs.existsSync(devicePath)) {
      writeStatus = 'simulated';
      resultMsg = `Symulacja: wysłano "${signal}" (urządzenie ${devicePath} nie istnieje w tym środowisku)`;
    } else {
      const stat = fs.statSync(devicePath);
      if (stat.isDirectory() || stat.isBlockDevice() || (!stat.isCharacterDevice() && !stat.isFIFO())) {
        writeStatus = 'error';
        resultMsg = `Ścieżka ${devicePath} nie jest urządzeniem znakowym/szeregowym (chr/FIFO).`;
      } else {
        let fd: number | null = null;
        try {
          fd = fs.openSync(devicePath, fs.constants.O_WRONLY | fs.constants.O_NOCTTY | fs.constants.O_NONBLOCK);
        } catch (openErr: any) {
          if (openErr?.code === 'ENXIO') {
            fd = fs.openSync(devicePath, fs.constants.O_WRONLY | fs.constants.O_NOCTTY);
          } else {
            throw openErr;
          }
        }
        try {
          fs.writeSync(fd, payload, null, 'utf-8');
        } finally {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {}
          }
        }
        writeStatus = 'played_linux';
        resultMsg = `Wysłano sygnał "${signal}" do ${devicePath}`;
      }
    }
  } catch (err: any) {
    writeStatus = 'error';
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      resultMsg = `Brak uprawnień zapisu do ${devicePath} (dodaj użytkownika do grupy tty/dialout lub uruchom jako root).`;
    } else {
      resultMsg = `Błąd zapisu do ${devicePath}: ${err?.message || 'nieznany błąd'}`;
    }
  }

  const now = new Date();
  if (writeStatus !== 'error') {
    amplifierRuntime = {
      powerState: signal === '1' ? 'on' : 'off',
      mode,
      lastSignal: signal,
      lastUpdatedAt: now.toISOString(),
      lastResult: resultMsg,
    };
  } else {
    amplifierRuntime = {
      ...amplifierRuntime,
      mode,
      lastUpdatedAt: now.toISOString(),
      lastResult: resultMsg,
    };
  }

  appendHistoryEvent({
    idPrefix: 'amp',
    timestamp: now,
    bellType: signal === '1' ? 'amplifier_on' : 'amplifier_off',
    title: signal === '1' ? `Wzmacniacz WŁĄCZONY (sygnał 1)` : `Wzmacniacz WYŁĄCZONY (sygnał 0)`,
    soundName: devicePath,
    status: writeStatus,
    details: `${reason}. ${resultMsg}`,
    username: actorName || (mode === 'auto' ? 'System' : 'Operator'),
  });

  return {
    success: writeStatus !== 'error',
    status: writeStatus,
    message: resultMsg,
  };
}

function evaluateAmplifierWindowForNow(now: Date): {
  shouldBeOn: boolean;
  windowKey: string;
  reason: string;
} {
  const dateKey = now.toISOString().split('T')[0];
  const dayOfWeek = now.getDay();

  if (config.amplifierRespectHolidays !== false) {
    const { isHoliday, isNonWorkingDay, holidayName } = getActiveProfileForNow(now);
    if (isHoliday) {
      return {
        shouldBeOn: false,
        windowKey: `${dateKey}_HOLIDAY`,
        reason: `Dzień wolny (${holidayName || 'Święto'})`,
      };
    }
    if (isNonWorkingDay) {
      return {
        shouldBeOn: false,
        windowKey: `${dateKey}_NONWORKING`,
        reason: 'Dzień bez zajęć w planie tygodnia',
      };
    }
  }

  const rules: AmplifierRule[] = (config.amplifierSchedule || []).filter(
    (r) => r.enabled && Array.isArray(r.daysOfWeek) && r.daysOfWeek.includes(dayOfWeek)
  );

  const nowTotalMin = now.getHours() * 60 + now.getMinutes();

  for (const rule of rules) {
    const [onH, onM] = (rule.powerOnTime || '').split(':').map(Number);
    const [offH, offM] = (rule.powerOffTime || '').split(':').map(Number);
    if (Number.isNaN(onH) || Number.isNaN(onM) || Number.isNaN(offH) || Number.isNaN(offM)) {
      continue;
    }
    const onMin = onH * 60 + onM;
    const offMin = offH * 60 + offM;
    if (onMin === offMin) continue;

    const isActive =
      onMin < offMin
        ? nowTotalMin >= onMin && nowTotalMin < offMin
        : nowTotalMin >= onMin || nowTotalMin < offMin;

    if (isActive) {
      return {
        shouldBeOn: true,
        windowKey: `${dateKey}_ON_${rule.id}_${rule.powerOnTime}_${rule.powerOffTime}`,
        reason: `Harmonogram wzmacniacza: ${rule.name} (${rule.powerOnTime}–${rule.powerOffTime})`,
      };
    }
  }

  return {
    shouldBeOn: false,
    windowKey: `${dateKey}_OFF`,
    reason: 'Poza godzinami pracy wzmacniacza',
  };
}

function handleAmplifierScheduleTick(now: Date) {
  if (!config.amplifierControlEnabled) return;

  const evalResult = evaluateAmplifierWindowForNow(now);

  // If operator manually changed state inside this exact window, do not override until window transitions
  if (amplifierManualOverrideWindowKey === evalResult.windowKey) {
    return;
  }

  // Window transitioned away from manual override
  if (amplifierManualOverrideWindowKey && amplifierManualOverrideWindowKey !== evalResult.windowKey) {
    amplifierManualOverrideWindowKey = null;
  }

  const targetPowerState = evalResult.shouldBeOn ? 'on' : 'off';
  const targetSignal: '1' | '0' = evalResult.shouldBeOn ? '1' : '0';

  if (
    amplifierLastAutoWindowKey === evalResult.windowKey &&
    amplifierRuntime.powerState === targetPowerState
  ) {
    return;
  }

  // Avoid repeatedly sending '0' on boot if no rule was ever active yet and powerState is unknown,
  // unless transitioning or explicitly inside/exiting a rule window — sending '0' once on boot when
  // outside schedule ensures amp starts safely OFF!
  amplifierLastAutoWindowKey = evalResult.windowKey;
  if (amplifierRuntime.powerState !== targetPowerState) {
    writeAmplifierSignal(targetSignal, 'auto', evalResult.reason);
  }
}

/* ===================== DEBIAN CPU, RAM & TEMPERATURE TELEMETRY SAMPLER ===================== */
const MAX_REALTIME_POINTS = 300; // 5 min @ 1s
const MAX_MINUTE_BUCKETS = 1440; // 24 h @ 1 min
const MAX_QUARTER_HOUR_BUCKETS = 1344; // 14 dni @ 15 min

interface TelemetryBucketSample {
  bucketStartMs: number;
  count: number;
  cpuSum: number;
  ramPercentSum: number;
  ramUsedMbSum: number;
  ramTotalMbLast: number;
  loadAvg1mSum: number;
  cpuCores: number;
  cpuTempSum: number;
  cpuTempCount: number;
  cpuTempSource: string | null;
}

interface PersistedTelemetryStore {
  version: number;
  realtimeHistory: SystemMetricsPoint[];
  minuteBuckets: TelemetryBucketSample[];
  quarterHourBuckets: TelemetryBucketSample[];
}

let systemMetricsHistory: SystemMetricsPoint[] = [];
let minuteTelemetryBuckets: TelemetryBucketSample[] = [];
let quarterHourTelemetryBuckets: TelemetryBucketSample[] = [];
let lastSavedMinuteStartMs = 0;

function loadPersistedTelemetry() {
  if (!fs.existsSync(TELEMETRY_FILE)) return;
  try {
    const raw = fs.readFileSync(TELEMETRY_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PersistedTelemetryStore>;
    const nowMs = Date.now();
    if (Array.isArray(parsed.realtimeHistory)) {
      const minRtMs = nowMs - 5 * 60 * 1000;
      systemMetricsHistory = parsed.realtimeHistory
        .filter((p) => p && typeof p.timestamp === 'string' && new Date(p.timestamp).getTime() >= minRtMs)
        .slice(-MAX_REALTIME_POINTS);
    }
    if (Array.isArray(parsed.minuteBuckets)) {
      const minMinuteMs = nowMs - 24 * 60 * 60 * 1000;
      minuteTelemetryBuckets = parsed.minuteBuckets
        .filter((b) => b && typeof b.bucketStartMs === 'number' && b.count > 0 && b.bucketStartMs >= minMinuteMs)
        .slice(-MAX_MINUTE_BUCKETS);
    }
    if (Array.isArray(parsed.quarterHourBuckets)) {
      const minQtrMs = nowMs - 14 * 24 * 60 * 60 * 1000;
      quarterHourTelemetryBuckets = parsed.quarterHourBuckets
        .filter((b) => b && typeof b.bucketStartMs === 'number' && b.count > 0 && b.bucketStartMs >= minQtrMs)
        .slice(-MAX_QUARTER_HOUR_BUCKETS);
    }
  } catch (err) {
    console.error('Błąd odczytu historii telemetrii:', err);
  }
}

function savePersistedTelemetry() {
  try {
    const payload: PersistedTelemetryStore = {
      version: 1,
      realtimeHistory: systemMetricsHistory.slice(-MAX_REALTIME_POINTS),
      minuteBuckets: minuteTelemetryBuckets.slice(-MAX_MINUTE_BUCKETS),
      quarterHourBuckets: quarterHourTelemetryBuckets.slice(-MAX_QUARTER_HOUR_BUCKETS),
    };
    fs.writeFileSync(TELEMETRY_FILE, JSON.stringify(payload));
  } catch (err) {
    console.error('Błąd zapisu historii telemetrii:', err);
  }
}

loadPersistedTelemetry();

let latestSystemMetric: SystemMetricsPoint | null =
  systemMetricsHistory[systemMetricsHistory.length - 1] || null;
let prevCpuTotals: { idle: number; total: number } | null = null;
let latestCpuTemp: { tempC: number | null; source: string | null } = {
  tempC: null,
  source: null,
};
let isRefreshingCpuTemp = false;
let lastCpuTempPollMs = 0;

function scoreTempCandidate(chipName: string, labelName: string): number {
  const chip = chipName.toLowerCase();
  const label = labelName.toLowerCase();
  let score = 0;

  if (
    chip.includes('coretemp') ||
    chip.includes('k10temp') ||
    chip.includes('zenpower') ||
    chip.includes('fam15h') ||
    chip.includes('cpu_thermal') ||
    chip.includes('cpu-thermal') ||
    chip.includes('soc_thermal') ||
    chip.includes('x86_pkg_temp')
  ) {
    score += 120;
  } else if (
    chip.includes('acpitz') ||
    chip.includes('thinkpad') ||
    chip.includes('dell') ||
    chip.includes('asus') ||
    chip.includes('it87') ||
    chip.includes('nct')
  ) {
    score += 40;
  } else if (
    chip.includes('nvme') ||
    chip.includes('iwlwifi') ||
    chip.includes('amdgpu') ||
    chip.includes('radeon') ||
    chip.includes('nouveau') ||
    chip.includes('drivetemp') ||
    chip.includes('spd')
  ) {
    score -= 80;
  }

  if (
    label.includes('package id') ||
    label === 'tctl' ||
    label === 'tdie' ||
    label.includes('cpu') ||
    label.includes('x86_pkg_temp')
  ) {
    score += 70;
  } else if (label.startsWith('core 0') || label.includes('peci') || label === 'soc') {
    score += 45;
  } else if (label.startsWith('core') || label === 'temp1') {
    score += 25;
  } else if (label.includes('composite') || label.includes('sensor') || label.includes('gpu') || label.includes('edge')) {
    score -= 40;
  }

  return score;
}

function parseSensorsJsonOutput(rawJson: string): { tempC: number; source: string } | null {
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return null;

    let best: { score: number; tempC: number; source: string } | null = null;

    for (const [chipName, chipData] of Object.entries(parsed)) {
      if (!chipData || typeof chipData !== 'object') continue;
      for (const [featureName, featureData] of Object.entries(chipData as Record<string, unknown>)) {
        if (featureName === 'Adapter' || !featureData || typeof featureData !== 'object') continue;
        for (const [metricKey, metricVal] of Object.entries(featureData as Record<string, unknown>)) {
          if (!/^temp\d*_input$/i.test(metricKey)) continue;
          const tempVal = typeof metricVal === 'number' ? metricVal : Number(metricVal);
          if (!Number.isFinite(tempVal) || tempVal <= -40 || tempVal >= 150) continue;

          const score = scoreTempCandidate(chipName, featureName);
          if (score < 0) continue;

          const rounded = Number(tempVal.toFixed(1));
          const shortChip = chipName.split('-')[0] || chipName;
          const source = `sensors (${shortChip}: ${featureName})`;
          if (!best || score > best.score) {
            best = { score, tempC: rounded, source };
          }
        }
      }
    }

    return best ? { tempC: best.tempC, source: best.source } : null;
  } catch {
    return null;
  }
}

function parseSensorsTextOutput(rawText: string): { tempC: number; source: string } | null {
  try {
    const lines = rawText.split('\n');
    let currentChip = '';
    let best: { score: number; tempC: number; source: string } | null = null;

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line.trim()) {
        currentChip = '';
        continue;
      }
      if (!currentChip && !line.includes(':') && !line.startsWith(' ')) {
        currentChip = line.trim();
        continue;
      }
      if (line.startsWith('Adapter:')) continue;

      const tempMatch = line.match(/^([^:]+):\s*([+-]?\d+(?:\.\d+)?)\s*°?\s*C/i);
      if (tempMatch && currentChip) {
        const label = tempMatch[1].trim();
        const tempVal = parseFloat(tempMatch[2]);
        if (!Number.isFinite(tempVal) || tempVal <= -40 || tempVal >= 150) continue;

        const score = scoreTempCandidate(currentChip, label);
        if (score < 0) continue;

        const shortChip = currentChip.split('-')[0] || currentChip;
        const rounded = Number(tempVal.toFixed(1));
        const source = `sensors (${shortChip}: ${label})`;
        if (!best || score > best.score) {
          best = { score, tempC: rounded, source };
        }
      }
    }

    return best ? { tempC: best.tempC, source: best.source } : null;
  } catch {
    return null;
  }
}

function readLinuxSysfsCpuTemp(): { tempC: number; source: string } | null {
  let best: { score: number; tempC: number; source: string } | null = null;

  try {
    const hwmonRoot = '/sys/class/hwmon';
    if (fs.existsSync(hwmonRoot)) {
      const hwdirs = fs.readdirSync(hwmonRoot);
      for (const dir of hwdirs) {
        const dirPath = path.join(hwmonRoot, dir);
        let chipName = dir;
        try {
          const namePath = path.join(dirPath, 'name');
          if (fs.existsSync(namePath)) {
            chipName = fs.readFileSync(namePath, 'utf-8').trim();
          }
          const entries = fs.readdirSync(dirPath);
          for (const entry of entries) {
            const inputMatch = entry.match(/^temp(\d+)_input$/);
            if (!inputMatch) continue;
            const idx = inputMatch[1];
            const rawMilli = fs.readFileSync(path.join(dirPath, entry), 'utf-8').trim();
            const milliVal = parseInt(rawMilli, 10);
            if (!Number.isFinite(milliVal)) continue;
            const tempC = Number((milliVal / 1000).toFixed(1));
            if (tempC <= -40 || tempC >= 150) continue;

            let label = `temp${idx}`;
            const labelPath = path.join(dirPath, `temp${idx}_label`);
            if (fs.existsSync(labelPath)) {
              label = fs.readFileSync(labelPath, 'utf-8').trim() || label;
            }
            const score = scoreTempCandidate(chipName, label);
            if (score < 0) continue;
            if (!best || score > best.score) {
              best = { score, tempC, source: `sysfs (${chipName}: ${label})` };
            }
          }
        } catch {}
      }
    }
  } catch {}

  try {
    const thermalRoot = '/sys/class/thermal';
    if (fs.existsSync(thermalRoot)) {
      const zones = fs.readdirSync(thermalRoot).filter((z) => z.startsWith('thermal_zone'));
      for (const zone of zones) {
        try {
          const zonePath = path.join(thermalRoot, zone);
          const tempPath = path.join(zonePath, 'temp');
          if (!fs.existsSync(tempPath)) continue;
          const rawMilli = fs.readFileSync(tempPath, 'utf-8').trim();
          const milliVal = parseInt(rawMilli, 10);
          if (!Number.isFinite(milliVal)) continue;
          const tempC = Number((milliVal / 1000).toFixed(1));
          if (tempC <= -40 || tempC >= 150) continue;

          let zoneType = zone;
          const typePath = path.join(zonePath, 'type');
          if (fs.existsSync(typePath)) {
            zoneType = fs.readFileSync(typePath, 'utf-8').trim() || zone;
          }
          const score = scoreTempCandidate(zoneType, zoneType);
          if (score < 0) continue;
          if (!best || score > best.score) {
            best = { score, tempC, source: `thermal (${zoneType})` };
          }
        } catch {}
      }
    }
  } catch {}

  return best ? { tempC: best.tempC, source: best.source } : null;
}

async function refreshCpuTemperature(): Promise<void> {
  if (isRefreshingCpuTemp) return;
  const nowMs = Date.now();
  if (nowMs - lastCpuTempPollMs < 1800) return;

  isRefreshingCpuTemp = true;
  lastCpuTempPollMs = nowMs;

  try {
    const jsonRes = await new Promise<{ ok: boolean; stdout: string }>((resolve) => {
      execFile('sensors', ['-j'], { timeout: 2000, maxBuffer: 512 * 1024 }, (err, stdout) => {
        resolve({ ok: !err && Boolean(stdout), stdout: stdout || '' });
      });
    });

    if (jsonRes.ok) {
      const parsed = parseSensorsJsonOutput(jsonRes.stdout);
      if (parsed) {
        latestCpuTemp = { tempC: parsed.tempC, source: parsed.source };
        return;
      }
    }

    const textRes = await new Promise<{ ok: boolean; stdout: string }>((resolve) => {
      execFile('sensors', [], { timeout: 2000, maxBuffer: 512 * 1024 }, (err, stdout) => {
        resolve({ ok: !err && Boolean(stdout), stdout: stdout || '' });
      });
    });

    if (textRes.ok) {
      const parsed = parseSensorsTextOutput(textRes.stdout);
      if (parsed) {
        latestCpuTemp = { tempC: parsed.tempC, source: parsed.source };
        return;
      }
    }

    const sysfsTemp = readLinuxSysfsCpuTemp();
    if (sysfsTemp) {
      latestCpuTemp = { tempC: sysfsTemp.tempC, source: sysfsTemp.source };
      return;
    }

    latestCpuTemp = { tempC: null, source: null };
  } finally {
    isRefreshingCpuTemp = false;
  }
}

function readCpuTotals(): { idle: number; total: number; cores: number } {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total, cores: cpus.length || 1 };
}

function readLinuxMemoryMb(): { usedMb: number; totalMb: number; percent: number } {
  try {
    if (fs.existsSync('/proc/meminfo')) {
      const meminfo = fs.readFileSync('/proc/meminfo', 'utf-8');
      const totalMatch = meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m);
      const availMatch = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (totalMatch && availMatch) {
        const totalKb = parseInt(totalMatch[1], 10);
        const availKb = parseInt(availMatch[1], 10);
        if (totalKb > 0) {
          const usedKb = Math.max(0, totalKb - availKb);
          const totalMb = Math.round(totalKb / 1024);
          const usedMb = Math.round(usedKb / 1024);
          const percent = Number(((usedKb / totalKb) * 100).toFixed(1));
          return { usedMb, totalMb, percent };
        }
      }
    }
  } catch {}

  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  return {
    usedMb: Math.round(usedBytes / (1024 * 1024)),
    totalMb: Math.round(totalBytes / (1024 * 1024)),
    percent: totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0,
  };
}

function formatTelemetryLabel(tsMs: number, mode: 'hms' | 'hm' | 'dhm'): string {
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (mode === 'hm') {
    return `${hh}:${mm}`;
  }
  if (mode === 'dhm') {
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}.${mo} ${hh}:${mm}`;
  }
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function accumulateTelemetryBucket(
  buckets: TelemetryBucketSample[],
  bucketSizeMs: number,
  maxBuckets: number,
  point: SystemMetricsPoint,
  nowMs: number
): void {
  const bucketStartMs = Math.floor(nowMs / bucketSizeMs) * bucketSizeMs;
  const last = buckets[buckets.length - 1];
  const hasTemp = typeof point.cpuTempC === 'number' && Number.isFinite(point.cpuTempC);

  if (last && last.bucketStartMs === bucketStartMs) {
    last.count += 1;
    last.cpuSum += point.cpuPercent;
    last.ramPercentSum += point.ramPercent;
    last.ramUsedMbSum += point.ramUsedMb;
    last.ramTotalMbLast = point.ramTotalMb;
    last.loadAvg1mSum += point.loadAvg1m;
    last.cpuCores = point.cpuCores;
    if (hasTemp) {
      last.cpuTempSum += point.cpuTempC as number;
      last.cpuTempCount += 1;
      if (point.cpuTempSource) last.cpuTempSource = point.cpuTempSource;
    }
    return;
  }

  buckets.push({
    bucketStartMs,
    count: 1,
    cpuSum: point.cpuPercent,
    ramPercentSum: point.ramPercent,
    ramUsedMbSum: point.ramUsedMb,
    ramTotalMbLast: point.ramTotalMb,
    loadAvg1mSum: point.loadAvg1m,
    cpuCores: point.cpuCores,
    cpuTempSum: hasTemp ? (point.cpuTempC as number) : 0,
    cpuTempCount: hasTemp ? 1 : 0,
    cpuTempSource: point.cpuTempSource || null,
  });

  if (buckets.length > maxBuckets) {
    buckets.splice(0, buckets.length - maxBuckets);
  }
}

function aggregateTelemetryBuckets(
  buckets: TelemetryBucketSample[],
  startMs: number,
  groupSizeMs: number,
  labelMode: 'hm' | 'dhm'
): SystemMetricsPoint[] {
  const grouped = new Map<number, TelemetryBucketSample>();
  for (const b of buckets) {
    if (b.bucketStartMs < startMs || b.count <= 0) continue;
    const gKey = Math.floor(b.bucketStartMs / groupSizeMs) * groupSizeMs;
    const existing = grouped.get(gKey);
    if (!existing) {
      grouped.set(gKey, { ...b, bucketStartMs: gKey });
    } else {
      existing.count += b.count;
      existing.cpuSum += b.cpuSum;
      existing.ramPercentSum += b.ramPercentSum;
      existing.ramUsedMbSum += b.ramUsedMbSum;
      existing.ramTotalMbLast = b.ramTotalMbLast;
      existing.loadAvg1mSum += b.loadAvg1mSum;
      existing.cpuCores = b.cpuCores;
      existing.cpuTempSum += b.cpuTempSum;
      existing.cpuTempCount += b.cpuTempCount;
      if (b.cpuTempSource) existing.cpuTempSource = b.cpuTempSource;
    }
  }

  return Array.from(grouped.values())
    .sort((a, b) => a.bucketStartMs - b.bucketStartMs)
    .map((g) => ({
      timestamp: new Date(g.bucketStartMs).toISOString(),
      timeLabel: formatTelemetryLabel(g.bucketStartMs, labelMode),
      cpuPercent: Number((g.cpuSum / g.count).toFixed(1)),
      ramPercent: Number((g.ramPercentSum / g.count).toFixed(1)),
      ramUsedMb: Math.round(g.ramUsedMbSum / g.count),
      ramTotalMb: g.ramTotalMbLast,
      loadAvg1m: Number((g.loadAvg1mSum / g.count).toFixed(2)),
      cpuCores: g.cpuCores,
      cpuTempC: g.cpuTempCount > 0 ? Number((g.cpuTempSum / g.cpuTempCount).toFixed(1)) : null,
      cpuTempSource: g.cpuTempSource,
    }));
}

function buildTelemetryResponse(rawRange: unknown): SystemMetricsResponse {
  const validRanges: TelemetryRange[] = ['60s', '5m', '1h', '12h', '24h', '3d', '7d', '14d'];
  const range: TelemetryRange = validRanges.includes(rawRange as TelemetryRange)
    ? (rawRange as TelemetryRange)
    : '60s';
  const nowMs = Date.now();

  let points: SystemMetricsPoint[] = [];
  let resolutionLabel = '1 s';
  let spanLabel = 'ostatnie 60 sekund';

  if (range === '60s') {
    const startMs = nowMs - 65 * 1000;
    points = systemMetricsHistory
      .filter((p) => new Date(p.timestamp).getTime() >= startMs)
      .slice(-60);
    if (points.length === 0 && systemMetricsHistory.length > 0) {
      points = systemMetricsHistory.slice(-60);
    }
    resolutionLabel = '1 s';
    spanLabel = 'ostatnie 60 sekund';
  } else if (range === '5m') {
    const startMs = nowMs - 5 * 60 * 1000;
    const grouped = new Map<number, TelemetryBucketSample>();
    for (const p of systemMetricsHistory) {
      const ts = new Date(p.timestamp).getTime();
      if (!Number.isFinite(ts) || ts < startMs) continue;
      const bucketKey = Math.floor(ts / 5000) * 5000;
      const hasTemp = typeof p.cpuTempC === 'number' && Number.isFinite(p.cpuTempC);
      const ex = grouped.get(bucketKey);
      if (!ex) {
        grouped.set(bucketKey, {
          bucketStartMs: bucketKey,
          count: 1,
          cpuSum: p.cpuPercent,
          ramPercentSum: p.ramPercent,
          ramUsedMbSum: p.ramUsedMb,
          ramTotalMbLast: p.ramTotalMb,
          loadAvg1mSum: p.loadAvg1m,
          cpuCores: p.cpuCores,
          cpuTempSum: hasTemp ? (p.cpuTempC as number) : 0,
          cpuTempCount: hasTemp ? 1 : 0,
          cpuTempSource: p.cpuTempSource || null,
        });
      } else {
        ex.count += 1;
        ex.cpuSum += p.cpuPercent;
        ex.ramPercentSum += p.ramPercent;
        ex.ramUsedMbSum += p.ramUsedMb;
        ex.ramTotalMbLast = p.ramTotalMb;
        ex.loadAvg1mSum += p.loadAvg1m;
        if (hasTemp) {
          ex.cpuTempSum += p.cpuTempC as number;
          ex.cpuTempCount += 1;
          if (p.cpuTempSource) ex.cpuTempSource = p.cpuTempSource;
        }
      }
    }
    points = Array.from(grouped.values())
      .sort((a, b) => a.bucketStartMs - b.bucketStartMs)
      .map((g) => ({
        timestamp: new Date(g.bucketStartMs).toISOString(),
        timeLabel: formatTelemetryLabel(g.bucketStartMs, 'hms'),
        cpuPercent: Number((g.cpuSum / g.count).toFixed(1)),
        ramPercent: Number((g.ramPercentSum / g.count).toFixed(1)),
        ramUsedMb: Math.round(g.ramUsedMbSum / g.count),
        ramTotalMb: g.ramTotalMbLast,
        loadAvg1m: Number((g.loadAvg1mSum / g.count).toFixed(2)),
        cpuCores: g.cpuCores,
        cpuTempC: g.cpuTempCount > 0 ? Number((g.cpuTempSum / g.cpuTempCount).toFixed(1)) : null,
        cpuTempSource: g.cpuTempSource,
      }));
    resolutionLabel = '5 s (średnia)';
    spanLabel = 'ostatnie 5 minut';
  } else if (range === '1h') {
    points = aggregateTelemetryBuckets(minuteTelemetryBuckets, nowMs - 60 * 60 * 1000, 60 * 1000, 'hm');
    resolutionLabel = '1 min (średnia)';
    spanLabel = 'ostatnia 1 godzina';
  } else if (range === '12h') {
    points = aggregateTelemetryBuckets(minuteTelemetryBuckets, nowMs - 12 * 60 * 60 * 1000, 5 * 60 * 1000, 'hm');
    resolutionLabel = '5 min (średnia)';
    spanLabel = 'ostatnie 12 godzin';
  } else if (range === '24h') {
    points = aggregateTelemetryBuckets(minuteTelemetryBuckets, nowMs - 24 * 60 * 60 * 1000, 10 * 60 * 1000, 'dhm');
    resolutionLabel = '10 min (średnia)';
    spanLabel = 'ostatnie 24 godziny';
  } else if (range === '3d') {
    points = aggregateTelemetryBuckets(quarterHourTelemetryBuckets, nowMs - 3 * 24 * 60 * 60 * 1000, 30 * 60 * 1000, 'dhm');
    resolutionLabel = '30 min (średnia)';
    spanLabel = 'ostatnie 3 dni';
  } else if (range === '7d') {
    points = aggregateTelemetryBuckets(quarterHourTelemetryBuckets, nowMs - 7 * 24 * 60 * 60 * 1000, 60 * 60 * 1000, 'dhm');
    resolutionLabel = '1 godz. (średnia)';
    spanLabel = 'ostatni 1 tydzień';
  } else {
    points = aggregateTelemetryBuckets(quarterHourTelemetryBuckets, nowMs - 14 * 24 * 60 * 60 * 1000, 2 * 60 * 60 * 1000, 'dhm');
    resolutionLabel = '2 godz. (średnia)';
    spanLabel = 'ostatnie 2 tygodnie';
  }

  return {
    range,
    history: points,
    current: latestSystemMetric,
    meta: {
      resolutionLabel,
      spanLabel,
      sampleCount: points.length,
      oldestTimestamp: points.length > 0 ? points[0].timestamp : null,
    },
  };
}

function sampleSystemTelemetry(now: Date = new Date()): SystemMetricsPoint {
  const currCpu = readCpuTotals();
  let cpuPercent = 0;

  if (prevCpuTotals) {
    const idleDelta = currCpu.idle - prevCpuTotals.idle;
    const totalDelta = currCpu.total - prevCpuTotals.total;
    if (totalDelta > 0) {
      cpuPercent = Number((Math.max(0, Math.min(100, (1 - idleDelta / totalDelta) * 100))).toFixed(1));
    }
  } else {
    const load1m = os.loadavg()[0] || 0;
    cpuPercent = Number(Math.min(100, (load1m / currCpu.cores) * 100).toFixed(1));
  }
  prevCpuTotals = { idle: currCpu.idle, total: currCpu.total };

  const mem = readLinuxMemoryMb();
  const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));
  const nowMs = now.getTime();
  const timeLabel = formatTelemetryLabel(nowMs, 'hms');

  const point: SystemMetricsPoint = {
    timestamp: now.toISOString(),
    timeLabel,
    cpuPercent,
    ramPercent: mem.percent,
    ramUsedMb: mem.usedMb,
    ramTotalMb: mem.totalMb,
    loadAvg1m,
    cpuCores: currCpu.cores,
    cpuTempC: latestCpuTemp.tempC,
    cpuTempSource: latestCpuTemp.source,
  };

  latestSystemMetric = point;
  systemMetricsHistory.push(point);
  if (systemMetricsHistory.length > MAX_REALTIME_POINTS) {
    systemMetricsHistory.splice(0, systemMetricsHistory.length - MAX_REALTIME_POINTS);
  }

  accumulateTelemetryBucket(minuteTelemetryBuckets, 60 * 1000, MAX_MINUTE_BUCKETS, point, nowMs);
  accumulateTelemetryBucket(quarterHourTelemetryBuckets, 15 * 60 * 1000, MAX_QUARTER_HOUR_BUCKETS, point, nowMs);

  const currentMinuteStart = Math.floor(nowMs / 60000) * 60000;
  if (lastSavedMinuteStartMs === 0) {
    lastSavedMinuteStartMs = currentMinuteStart;
    savePersistedTelemetry();
  } else if (currentMinuteStart !== lastSavedMinuteStartMs) {
    lastSavedMinuteStartMs = currentMinuteStart;
    savePersistedTelemetry();
  }

  return point;
}

// Initial boot sample (prime sensor reading asynchronously, fallback synchronously from sysfs)
const initialSysfsTemp = readLinuxSysfsCpuTemp();
if (initialSysfsTemp) {
  latestCpuTemp = { tempC: initialSysfsTemp.tempC, source: initialSysfsTemp.source };
}
sampleSystemTelemetry(new Date());
void refreshCpuTemperature();
evaluateBellRandomizer(new Date(), true);

setInterval(async () => {
  const now = new Date();
  const currentSec = now.getSeconds();

  // Refresh CPU temperature via sensors / sysfs non-blockingly and sample metrics every second
  void refreshCpuTemperature();
  sampleSystemTelemetry(now);

  // Check amplifier power schedule every second
  handleAmplifierScheduleTick(now);

  // Check break-time radio every second
  handleBreakRadioTick(now);

  // Check weekly/daily bell randomizer schedule
  evaluateBellRandomizer(now);

  // Only trigger bells on second 00 of each minute
  if (currentSec !== 0) return;

  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const timeKey = `${hours}:${minutes}`;

  if (lastTriggeredMinute === timeKey) return;
  lastTriggeredMinute = timeKey;

  if (activeAlarmState?.active && getAlarmSystemConfig().pauseSchoolBellsDuringAlarm) {
    return; // Pause regular lesson bells while an emergency alarm is active
  }

  if (config.muteUntil && new Date(config.muteUntil) > now) {
    return; // System is temporarily muted
  }

  const { profile, isHoliday, isNonWorkingDay } = getActiveProfileForNow(now);
  if (isHoliday || isNonWorkingDay || !profile) return; // Silent on holiday or non-working day

  const items: BellItem[] = (profile.items || []).filter((i: BellItem) => i.enabled);
  const currentVolume = getCurrentVolume();

  for (const item of items) {
    // 1. Check start bell
    if (item.startTime === timeKey) {
      if (radioStatus.isPlaying && radioStatus.mode === 'auto_break') {
        stopRadioStream('Dzwonek na lekcję');
      }
      const resolvedStart = resolveEffectiveBellSound('start', item.startSoundId, config.defaultStartSoundId, now);
      console.log(`[ZSMEBellController] DZWONEK START: ${item.name} o ${timeKey} (${resolvedStart.soundName})`);
      const res = await playSoundOnLinux(resolvedStart.soundId, currentVolume);

      appendHistoryEvent({
        idPrefix: 'bell',
        timestamp: now,
        bellType: 'lesson_start',
        title: `Rozpoczęcie: ${item.name}`,
        soundName: resolvedStart.soundName,
        status: res.success ? (res.tool === 'simulation_mode' ? 'simulated' : 'played_linux') : 'error',
        details:
          res.error ||
          `Głośność: ${currentVolume}%, Silnik: ${res.tool}${resolvedStart.isRandomized ? ' (wylosowany na dzień)' : ''}`,
        username: 'System',
      });
    }

    // 2. Check end bell
    if (item.endTime === timeKey) {
      const resolvedEnd = resolveEffectiveBellSound('end', item.endSoundId, config.defaultEndSoundId, now);
      console.log(`[ZSMEBellController] DZWONEK KONIEC: ${item.name} o ${timeKey} (${resolvedEnd.soundName})`);
      const res = await playSoundOnLinux(resolvedEnd.soundId, currentVolume);

      appendHistoryEvent({
        idPrefix: 'bell',
        timestamp: now,
        bellType: 'lesson_end',
        title: `Koniec: ${item.name}`,
        soundName: resolvedEnd.soundName,
        status: res.success ? (res.tool === 'simulation_mode' ? 'simulated' : 'played_linux') : 'error',
        details:
          res.error ||
          `Głośność: ${currentVolume}%, Silnik: ${res.tool}${resolvedEnd.isRandomized ? ' (wylosowany na dzień)' : ''}`,
        username: 'System',
      });
    }

    // 3. Check warning pre-bell
    if (config.warningBellEnabled && item.warningMinutesBefore > 0) {
      const [startH, startM] = item.startTime.split(':').map(Number);
      const startTotal = startH * 60 + startM;
      const warnTotal = startTotal - item.warningMinutesBefore;
      if (warnTotal >= 0) {
        const warnH = String(Math.floor(warnTotal / 60)).padStart(2, '0');
        const warnM = String(warnTotal % 60).padStart(2, '0');
        const warnKey = `${warnH}:${warnM}`;

        if (warnKey === timeKey) {
          if (radioStatus.isPlaying && radioStatus.mode === 'auto_break') {
            stopRadioStream('Dzwonek przywoławczy');
          }
          const resolvedWarn = resolveEffectiveBellSound(
            'warning',
            item.warningSoundId,
            config.defaultWarningSoundId,
            now
          );
          console.log(`[ZSMEBellController] DZWONEK PRZYWOŁAWCZY przed: ${item.name} o ${timeKey}`);
          const res = await playSoundOnLinux(resolvedWarn.soundId, Math.max(50, currentVolume - 10));

          appendHistoryEvent({
            idPrefix: 'bell',
            timestamp: now,
            bellType: 'warning',
            title: `Przywoławczy (1 min): ${item.name}`,
            soundName: resolvedWarn.soundName,
            status: res.success ? (res.tool === 'simulation_mode' ? 'simulated' : 'played_linux') : 'error',
            details:
              res.error ||
              `Głośność: ${currentVolume - 10}%, Silnik: ${res.tool}${resolvedWarn.isRandomized ? ' (wylosowany na dzień)' : ''}`,
            username: 'System',
          });
        }
      }
    }
  }
}, 1000);

/* =========================== REST API ROUTES =========================== */

// 0. Public Auth & TV Display Routes
app.get('/api/auth/me', (req: Request, res: Response) => {
  const ctx = verifySessionToken(extractRequestToken(req));
  res.json(buildAuthStatus(ctx));
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ success: false, error: 'Podaj login i hasło' });
  }

  const trimmedUser = username.trim();
  const user = authStore.users.find((u) => u.username.toLowerCase() === trimmedUser.toLowerCase());
  if (!user || !verifyPassword(password, user.passwordHash)) {
    appendHistoryEvent({
      idPrefix: 'login_err',
      bellType: 'user_login',
      title: 'Nieudana próba logowania',
      soundName: 'Autoryzacja WWW',
      status: 'error',
      details: `Nieprawidłowy login lub hasło (IP: ${req.ip || 'lokalne'})`,
      username: trimmedUser || '(nieznany)',
    });
    return res.status(401).json({ success: false, error: 'Nieprawidłowy login lub hasło' });
  }

  if (!user.active) {
    appendHistoryEvent({
      idPrefix: 'login_blk',
      bellType: 'user_login',
      title: 'Próba logowania na zablokowane konto',
      soundName: 'Autoryzacja WWW',
      status: 'error',
      details: `Konto zablokowane (IP: ${req.ip || 'lokalne'})`,
      username: user.username,
    });
    return res.status(403).json({ success: false, error: 'To konto użytkownika zostało zablokowane przez administratora' });
  }

  const ctx = resolveUserContext(user);
  const token = createSessionToken(user);
  setSessionCookie(req, res, token);

  appendHistoryEvent({
    idPrefix: 'login',
    bellType: 'user_login',
    title: 'Zalogowano do panelu sterowania',
    soundName: ctx.group?.name || 'Użytkownik',
    status: 'simulated',
    details: `Logowanie pomyślne (${user.displayName})`,
    username: user.username,
  });

  res.json({
    success: true,
    ...buildAuthStatus(ctx),
    token,
  });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const ctx = verifySessionToken(extractRequestToken(req));
  clearSessionCookie(req, res);
  if (ctx?.user) {
    appendHistoryEvent({
      idPrefix: 'logout',
      bellType: 'user_logout',
      title: 'Wylogowano z panelu sterowania',
      soundName: ctx.group?.name || 'Użytkownik',
      status: 'simulated',
      details: `Zakończenie sesji (${ctx.user.displayName})`,
      username: ctx.user.username,
    });
  }
  res.json({ success: true });
});

app.post('/api/auth/change-credentials', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const ctx = req.auth!;
  const { currentPassword, newUsername, newDisplayName, newPassword } = req.body || {};

  if (typeof currentPassword !== 'string' || !verifyPassword(currentPassword, ctx.user.passwordHash)) {
    return res.status(403).json({ success: false, error: 'Obecne hasło jest nieprawidłowe' });
  }

  const cleanUser = typeof newUsername === 'string' ? newUsername.trim() : '';
  if (cleanUser.length < 3) {
    return res.status(400).json({ success: false, error: 'Login musi mieć co najmniej 3 znaki' });
  }

  const duplicate = authStore.users.find(
    (u) => u.id !== ctx.user.id && u.username.toLowerCase() === cleanUser.toLowerCase()
  );
  if (duplicate) {
    return res.status(409).json({ success: false, error: 'Podany login jest już zajęty przez innego użytkownika' });
  }

  const prevUsername = ctx.user.username;
  const passwordChanged = Boolean(newPassword !== undefined && newPassword !== '');

  if (newPassword !== undefined && newPassword !== '') {
    if (typeof newPassword !== 'string' || newPassword.length < 4) {
      return res.status(400).json({ success: false, error: 'Nowe hasło musi mieć co najmniej 4 znaki' });
    }
    ctx.user.passwordHash = hashPassword(newPassword);
    ctx.user.mustChangePassword = false;
  } else if (ctx.user.mustChangePassword) {
    return res.status(400).json({
      success: false,
      error: 'Przy pierwszym logowaniu ustaw nowe hasło (min. 4 znaki)',
    });
  }

  ctx.user.username = cleanUser;
  if (typeof newDisplayName === 'string' && newDisplayName.trim().length > 0) {
    ctx.user.displayName = newDisplayName.trim();
  }
  ctx.user.tokenVersion += 1;
  saveAuthStore();

  const updatedCtx = resolveUserContext(ctx.user);
  const token = createSessionToken(ctx.user);
  setSessionCookie(req, res, token);

  appendHistoryEvent({
    idPrefix: 'cred',
    bellType: 'user_action',
    title: 'Zmiana własnych danych logowania',
    soundName: ctx.user.username,
    status: 'simulated',
    details: `${prevUsername !== ctx.user.username ? `Nowy login: ${ctx.user.username}` : 'Login bez zmian'}${passwordChanged ? ', zmieniono hasło' : ''}`,
    username: ctx.user.username,
  });

  res.json({
    success: true,
    ...buildAuthStatus(updatedCtx),
    token,
    message: 'Dane logowania zostały zaktualizowane',
  });
});

// 0b. RBAC Admin Routes (Groups & Users Management - requires users_manage)
app.get('/api/admin/rbac', requireAnyPermission(['users_manage']), (_req: Request, res: Response) => {
  res.json({
    groups: authStore.groups,
    users: authStore.users.map(toPublicUser),
  });
});

app.post('/api/admin/groups', requireAnyPermission(['users_manage']), (req: Request, res: Response) => {
  const { name, description = '', permissions } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (cleanName.length < 2) {
    return res.status(400).json({ success: false, error: 'Nazwa grupy musi mieć co najmniej 2 znaki' });
  }

  const duplicate = authStore.groups.find((g) => g.name.toLowerCase() === cleanName.toLowerCase());
  if (duplicate) {
    return res.status(409).json({ success: false, error: 'Grupa o tej nazwie już istnieje' });
  }

  const newGroup: PermissionGroup = {
    id: `grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    description: typeof description === 'string' ? description.trim() : '',
    isSystem: false,
    permissions: sanitizePermissions(permissions),
  };

  authStore.groups.push(newGroup);
  saveAuthStore();

  appendHistoryEvent({
    idPrefix: 'rbac_grp_add',
    bellType: 'user_action',
    title: `Utworzono grupę uprawnień: ${newGroup.name}`,
    soundName: `${newGroup.permissions.length} uprawnień`,
    status: 'simulated',
    details: newGroup.description || 'Nowa grupa RBAC',
    username: getRequestActor(req),
  });

  res.json({ success: true, group: newGroup });
});

app.put('/api/admin/groups/:id', requireAnyPermission(['users_manage']), (req: Request, res: Response) => {
  const { id } = req.params;
  const group = authStore.groups.find((g) => g.id === id);
  if (!group) {
    return res.status(404).json({ success: false, error: 'Nie znaleziono grupy' });
  }

  const { name, description, permissions } = req.body || {};
  if (typeof name === 'string') {
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      return res.status(400).json({ success: false, error: 'Nazwa grupy musi mieć co najmniej 2 znaki' });
    }
    const duplicate = authStore.groups.find(
      (g) => g.id !== id && g.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      return res.status(409).json({ success: false, error: 'Inna grupa ma już taką nazwę' });
    }
    group.name = cleanName;
  }

  if (typeof description === 'string') {
    group.description = description.trim();
  }

  if (permissions !== undefined) {
    let nextPerms = sanitizePermissions(permissions);
    if (group.id === 'grp_admin' && !nextPerms.includes('users_manage')) {
      nextPerms = ['users_manage', ...nextPerms];
    }
    // Check we do not remove users_manage from the only active admin group
    const prevHadManage = group.permissions.includes('users_manage');
    const nextHasManage = nextPerms.includes('users_manage');
    if (prevHadManage && !nextHasManage) {
      const otherAdmins = authStore.users.filter((u) => {
        if (!u.active || u.groupId === group.id) return false;
        const g = authStore.groups.find((gr) => gr.id === u.groupId);
        return Boolean(g && g.permissions.includes('users_manage'));
      });
      if (otherAdmins.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'Nie można odebrać uprawnienia zarządzania użytkownikami ostatniej aktywnej grupie administratorów',
        });
      }
    }
    group.permissions = nextPerms;
  }

  saveAuthStore();
  appendHistoryEvent({
    idPrefix: 'rbac_grp_upd',
    bellType: 'user_action',
    title: `Zmodyfikowano grupę uprawnień: ${group.name}`,
    soundName: `${group.permissions.length} uprawnień`,
    status: 'simulated',
    details: group.description || 'Aktualizacja uprawnień grupy',
    username: getRequestActor(req),
  });
  res.json({ success: true, group });
});

app.delete('/api/admin/groups/:id', requireAnyPermission(['users_manage']), (req: Request, res: Response) => {
  const { id } = req.params;
  const idx = authStore.groups.findIndex((g) => g.id === id);
  if (idx === -1) {
    return res.status(404).json({ success: false, error: 'Nie znaleziono grupy' });
  }
  const group = authStore.groups[idx];
  if (group.isSystem) {
    return res.status(400).json({ success: false, error: 'Nie można usunąć wbudowanej grupy systemowej' });
  }

  const assignedCount = authStore.users.filter((u) => u.groupId === id).length;
  if (assignedCount > 0) {
    return res.status(400).json({
      success: false,
      error: `Nie można usunąć grupy, ponieważ przypisano do niej użytkowników (${assignedCount}). Najpierw przenieś ich do innej grupy.`,
    });
  }

  authStore.groups.splice(idx, 1);
  saveAuthStore();
  appendHistoryEvent({
    idPrefix: 'rbac_grp_del',
    bellType: 'user_action',
    title: `Usunięto grupę uprawnień: ${group.name}`,
    soundName: group.id,
    status: 'simulated',
    details: 'Usunięto grupę z systemu RBAC',
    username: getRequestActor(req),
  });
  res.json({ success: true });
});

app.post('/api/admin/users', requireAnyPermission(['users_manage']), (req: Request, res: Response) => {
  const { username, displayName = '', password, groupId, active = true, mustChangePassword = false } = req.body || {};
  const cleanUser = typeof username === 'string' ? username.trim() : '';
  if (cleanUser.length < 3) {
    return res.status(400).json({ success: false, error: 'Login użytkownika musi mieć co najmniej 3 znaki' });
  }
  if (typeof password !== 'string' || password.length < 4) {
    return res.status(400).json({ success: false, error: 'Hasło użytkownika musi mieć co najmniej 4 znaki' });
  }

  const group = authStore.groups.find((g) => g.id === groupId);
  if (!group) {
    return res.status(400).json({ success: false, error: 'Wybrana grupa uprawnień nie istnieje' });
  }

  const duplicate = authStore.users.find((u) => u.username.toLowerCase() === cleanUser.toLowerCase());
  if (duplicate) {
    return res.status(409).json({ success: false, error: 'Użytkownik o takim loginie już istnieje' });
  }

  const newUser: UserAccountRecord = {
    id: `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    username: cleanUser,
    displayName: typeof displayName === 'string' && displayName.trim() ? displayName.trim() : cleanUser,
    passwordHash: hashPassword(password),
    groupId: group.id,
    active: Boolean(active),
    mustChangePassword: Boolean(mustChangePassword),
    tokenVersion: 1,
    createdAt: new Date().toISOString(),
  };

  authStore.users.push(newUser);
  saveAuthStore();
  appendHistoryEvent({
    idPrefix: 'rbac_usr_add',
    bellType: 'user_action',
    title: `Dodano konto użytkownika: ${newUser.username}`,
    soundName: group.name,
    status: 'simulated',
    details: `Nazwa: ${newUser.displayName}, Grupa: ${group.name}, Aktywne: ${newUser.active ? 'tak' : 'nie'}`,
    username: getRequestActor(req),
  });
  res.json({ success: true, user: toPublicUser(newUser) });
});

app.put('/api/admin/users/:id', requireAnyPermission(['users_manage']), (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const user = authStore.users.find((u) => u.id === id);
  if (!user) {
    return res.status(404).json({ success: false, error: 'Nie znaleziono użytkownika' });
  }

  const { username, displayName, groupId, active, password, mustChangePassword } = req.body || {};

  if (typeof username === 'string') {
    const cleanUser = username.trim();
    if (cleanUser.length < 3) {
      return res.status(400).json({ success: false, error: 'Login musi mieć co najmniej 3 znaki' });
    }
    const dup = authStore.users.find(
      (u) => u.id !== id && u.username.toLowerCase() === cleanUser.toLowerCase()
    );
    if (dup) {
      return res.status(409).json({ success: false, error: 'Ten login jest już używany' });
    }
    user.username = cleanUser;
  }

  if (typeof displayName === 'string' && displayName.trim()) {
    user.displayName = displayName.trim();
  }

  if (typeof groupId === 'string') {
    const targetGroup = authStore.groups.find((g) => g.id === groupId);
    if (!targetGroup) {
      return res.status(400).json({ success: false, error: 'Wybrana grupa uprawnień nie istnieje' });
    }
    if (req.auth?.user.id === user.id && !targetGroup.permissions.includes('users_manage')) {
      return res.status(400).json({
        success: false,
        error: 'Nie możesz przenieść własnego konta do grupy bez uprawnień zarządzania użytkownikami',
      });
    }
    const currGrp = authStore.groups.find((g) => g.id === user.groupId);
    if (
      user.active &&
      currGrp?.permissions.includes('users_manage') &&
      !targetGroup.permissions.includes('users_manage') &&
      countActiveUsersWithPermission('users_manage') <= 1
    ) {
      return res.status(400).json({
        success: false,
        error: 'W systemie musi pozostać co najmniej jeden aktywny administrator użytkowników',
      });
    }
    user.groupId = targetGroup.id;
  }

  if (typeof active === 'boolean') {
    if (!active && req.auth?.user.id === user.id) {
      return res.status(400).json({ success: false, error: 'Nie możesz zablokować własnego aktywnego konta' });
    }
    const grp = authStore.groups.find((g) => g.id === user.groupId);
    if (!active && user.active && grp?.permissions.includes('users_manage') && countActiveUsersWithPermission('users_manage') <= 1) {
      return res.status(400).json({
        success: false,
        error: 'Nie można zablokować ostatniego administratora w systemie',
      });
    }
    if (user.active && !active) {
      user.tokenVersion += 1;
    }
    user.active = active;
  }

  if (typeof password === 'string' && password.length > 0) {
    if (password.length < 4) {
      return res.status(400).json({ success: false, error: 'Hasło musi mieć co najmniej 4 znaki' });
    }
    user.passwordHash = hashPassword(password);
    user.tokenVersion += 1;
  }

  if (typeof mustChangePassword === 'boolean') {
    user.mustChangePassword = mustChangePassword;
  }

  saveAuthStore();
  const updatedGroupName = authStore.groups.find((g) => g.id === user.groupId)?.name || user.groupId;
  appendHistoryEvent({
    idPrefix: 'rbac_usr_upd',
    bellType: 'user_action',
    title: `Zaktualizowano konto użytkownika: ${user.username}`,
    soundName: updatedGroupName,
    status: 'simulated',
    details: `Grupa: ${updatedGroupName}, Status: ${user.active ? 'aktywne' : 'zablokowane'}${typeof password === 'string' && password.length > 0 ? ', zresetowano hasło' : ''}`,
    username: getRequestActor(req),
  });
  res.json({ success: true, user: toPublicUser(user) });
});

app.delete('/api/admin/users/:id', requireAnyPermission(['users_manage']), (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  if (req.auth?.user.id === id) {
    return res.status(400).json({ success: false, error: 'Nie możesz usunąć aktualnie zalogowanego konta' });
  }
  const idx = authStore.users.findIndex((u) => u.id === id);
  if (idx === -1) {
    return res.status(404).json({ success: false, error: 'Nie znaleziono użytkownika' });
  }

  const target = authStore.users[idx];
  const grp = authStore.groups.find((g) => g.id === target.groupId);
  if (target.active && grp?.permissions.includes('users_manage') && countActiveUsersWithPermission('users_manage') <= 1) {
    return res.status(400).json({
      success: false,
      error: 'Nie można usunąć ostatniego administratora w systemie',
    });
  }

  authStore.users.splice(idx, 1);
  saveAuthStore();
  appendHistoryEvent({
    idPrefix: 'rbac_usr_del',
    bellType: 'user_action',
    title: `Usunięto konto użytkownika: ${target.username}`,
    soundName: grp?.name || target.groupId,
    status: 'simulated',
    details: `Usunięty użytkownik: ${target.displayName} (${target.username})`,
    username: getRequestActor(req),
  });
  res.json({ success: true });
});

const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
let weatherCache: {
  key: string;
  fetchedAtMs: number;
  data: TvWeatherData;
} | null = null;
let weatherInFlight: Promise<TvWeatherData | null> | null = null;

function mapWmoWeatherCode(code: number): { iconType: TvWeatherIconType; label: string } {
  if (code === 0) return { iconType: 'sun', label: 'Bezchmurnie' };
  if (code === 1 || code === 2) return { iconType: 'partly_cloudy', label: 'Lekkie zachmurzenie' };
  if (code === 3) return { iconType: 'cloud', label: 'Pochmurno' };
  if (code === 45 || code === 48) return { iconType: 'fog', label: 'Mgła' };
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    return { iconType: 'rain', label: code >= 63 || code >= 81 ? 'Opady deszczu' : 'Lekki deszcz / mżawka' };
  }
  if ([71, 73, 75, 77, 85, 86].includes(code)) {
    return { iconType: 'snow', label: 'Opady śniegu' };
  }
  if ([95, 96, 99].includes(code)) {
    return { iconType: 'storm', label: 'Burza' };
  }
  return { iconType: 'cloud', label: 'Zmienna pogoda' };
}

async function geocodeCityOpenMeteo(
  query: string
): Promise<{ name: string; admin1?: string; country?: string; latitude: number; longitude: number }[]> {
  const clean = query.trim().slice(0, 80);
  if (clean.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
    clean
  )}&count=6&language=pl&format=json`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!resp.ok) return [];
  const json = (await resp.json()) as {
    results?: Array<{
      name?: string;
      admin1?: string;
      country?: string;
      latitude?: number;
      longitude?: number;
    }>;
  };
  if (!Array.isArray(json.results)) return [];
  return json.results
    .filter(
      (r) =>
        typeof r.name === 'string' &&
        typeof r.latitude === 'number' &&
        typeof r.longitude === 'number'
    )
    .map((r) => ({
      name: r.name as string,
      admin1: typeof r.admin1 === 'string' ? r.admin1 : undefined,
      country: typeof r.country === 'string' ? r.country : undefined,
      latitude: r.latitude as number,
      longitude: r.longitude as number,
    }));
}

async function fetchWeatherOpenMeteo(
  cityName: string,
  lat: number,
  lon: number
): Promise<TvWeatherData | null> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(
    lat.toFixed(4)
  )}&longitude=${encodeURIComponent(
    lon.toFixed(4)
  )}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&timezone=auto`;

  const resp = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!resp.ok) return null;
  const json = (await resp.json()) as {
    current?: {
      temperature_2m?: number;
      apparent_temperature?: number;
      weather_code?: number;
      wind_speed_10m?: number;
    };
  };
  const current = json.current;
  if (!current || typeof current.temperature_2m !== 'number') return null;

  const wmoCode = typeof current.weather_code === 'number' ? current.weather_code : 3;
  const mapped = mapWmoWeatherCode(wmoCode);

  return {
    city: cityName,
    temperatureC: Math.round(current.temperature_2m * 10) / 10,
    apparentTemperatureC:
      typeof current.apparent_temperature === 'number'
        ? Math.round(current.apparent_temperature * 10) / 10
        : undefined,
    weatherCode: wmoCode,
    iconType: mapped.iconType,
    conditionLabel: mapped.label,
    windSpeedKmh:
      typeof current.wind_speed_10m === 'number' ? Math.round(current.wind_speed_10m) : undefined,
    updatedAt: new Date().toISOString(),
  };
}

async function getWeatherForTvDisplay(tvDisplay: TvDisplayConfig): Promise<TvWeatherData | null> {
  if (!tvDisplay.weatherEnabled) return null;
  const city = (tvDisplay.weatherCity || DEFAULT_TV_DISPLAY_CONFIG.weatherCity || 'Warszawa').trim();
  let lat = typeof tvDisplay.weatherLatitude === 'number' ? tvDisplay.weatherLatitude : null;
  let lon = typeof tvDisplay.weatherLongitude === 'number' ? tvDisplay.weatherLongitude : null;

  const cacheKey = `${city.toLowerCase()}|${lat !== null ? lat.toFixed(3) : 'auto'}|${
    lon !== null ? lon.toFixed(3) : 'auto'
  }`;
  const nowMs = Date.now();

  if (weatherCache && weatherCache.key === cacheKey && nowMs - weatherCache.fetchedAtMs < WEATHER_CACHE_TTL_MS) {
    return weatherCache.data;
  }

  const runRefresh = async (): Promise<TvWeatherData | null> => {
    try {
      if (lat === null || lon === null) {
        const found = await geocodeCityOpenMeteo(city);
        if (found.length === 0) return null;
        lat = found[0].latitude;
        lon = found[0].longitude;
      }
      const data = await fetchWeatherOpenMeteo(city, lat, lon);
      if (data) {
        weatherCache = { key: cacheKey, fetchedAtMs: Date.now(), data };
      }
      return data;
    } catch {
      return weatherCache && weatherCache.key === cacheKey ? weatherCache.data : null;
    } finally {
      weatherInFlight = null;
    }
  };

  if (!weatherInFlight) {
    weatherInFlight = runRefresh();
  }

  // If stale cache matches same city/coords, return stale immediately while refresh runs in background
  if (weatherCache && weatherCache.key === cacheKey) {
    return weatherCache.data;
  }

  // Cold cache: wait briefly so initial TV load doesn't block if school has no external internet
  return Promise.race([
    weatherInFlight,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
  ]);
}

app.get(
  '/api/tv-weather/search',
  requireAnyPermission(['volume_edit', 'schedules_edit', 'tv_show_edit', 'users_manage']),
  async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length < 2) {
        return res.status(400).json({ error: 'Wpisz co najmniej 2 znaki nazwy miejscowości.' });
      }
      const results = await geocodeCityOpenMeteo(q);
      res.json({ results });
    } catch {
      res.status(502).json({ error: 'Nie udało się pobrać listy miejscowości z serwisu pogodowego.' });
    }
  }
);

app.get(
  '/api/tv-weather/preview',
  requireAnyPermission(['volume_edit', 'schedules_edit', 'tv_show_edit', 'users_manage']),
  async (req: Request, res: Response) => {
    try {
      const city = sanitizeTvText(req.query.city, 'Warszawa', 80) || 'Warszawa';
      const lat = Number(req.query.lat);
      const lon = Number(req.query.lon);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
        return res.status(400).json({ error: 'Nieprawidłowe współrzędne geograficzne.' });
      }
      const weather = await fetchWeatherOpenMeteo(city, lat, lon);
      if (!weather) {
        return res.status(502).json({ error: 'Brak odpowiedzi z serwisu pogodowego.' });
      }
      res.json({ weather });
    } catch {
      res.status(502).json({ error: 'Nie udało się pobrać aktualnej pogody.' });
    }
  }
);

// Public read-only status & TV display data (no auth required for /tv kiosk screens)
app.get('/api/status', (_req: Request, res: Response) => {
  res.json(computeSystemStatus());
});

app.get('/api/tv-data', async (_req: Request, res: Response) => {
  const now = new Date();
  const { profile } = getActiveProfileForNow(now);
  const activeProfile =
    profile || config.schedules.find((s) => s.id === config.activeProfileId) || config.schedules[0];

  const mergedTvDisplay: TvDisplayConfig = {
    ...DEFAULT_TV_DISPLAY_CONFIG,
    ...(config.tvDisplay || {}),
  };

  const weather = await getWeatherForTvDisplay(mergedTvDisplay);

  const payload: TvPublicData = {
    schoolName: config.schoolName,
    schoolSubtitle: config.schoolSubtitle,
    activeProfile,
    radioEnabled: config.radioEnabled,
    radioStations: (config.radioStations || []).map((s) => ({
      id: s.id,
      name: s.name,
      genre: s.genre,
    })),
    defaultRadioStationId: config.defaultRadioStationId,
    tvDisplay: mergedTvDisplay,
    tvSlideshow: {
      ...DEFAULT_TV_SLIDESHOW_CONFIG,
      ...(config.tvSlideshow || {}),
      slides: Array.isArray(config.tvSlideshow?.slides) ? config.tvSlideshow.slides : [],
      specialSchedules: Array.isArray(config.tvSlideshow?.specialSchedules)
        ? config.tvSlideshow.specialSchedules
        : [],
    },
    weather,
    serverTime: now.toISOString(),
    activeAlarm: getAlarmSystemConfig().showBannerOnTv ? activeAlarmState : null,
  };
  res.json(payload);
});

function sanitizeHexColor(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function sanitizeTvText(val: unknown, fallback: string, maxLen: number = 140): string {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replace(/[\r\n\t]+/g, ' ').trim();
  return cleaned.slice(0, maxLen);
}

function sanitizeTvDisplayConfig(raw: unknown): TvDisplayConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const base = {
    ...DEFAULT_TV_DISPLAY_CONFIG,
    ...(config.tvDisplay || {}),
  };

  const validDateFormats: TvDateFormat[] = ['full', 'short', 'numeric'];
  const validBarPositions: TvSlideBarPosition[] = ['bottom', 'top'];
  const validBarScales: TvSlideBarScale[] = ['compact', 'normal', 'large'];

  const rawLat = src.weatherLatitude;
  const rawLon = src.weatherLongitude;
  const parsedLat =
    rawLat === null || rawLat === undefined || rawLat === ''
      ? null
      : typeof rawLat === 'number' || typeof rawLat === 'string'
      ? Number(rawLat)
      : NaN;
  const parsedLon =
    rawLon === null || rawLon === undefined || rawLon === ''
      ? null
      : typeof rawLon === 'number' || typeof rawLon === 'string'
      ? Number(rawLon)
      : NaN;

  const weatherLatitude =
    parsedLat !== null && Number.isFinite(parsedLat) && parsedLat >= -90 && parsedLat <= 90
      ? Math.round(parsedLat * 10000) / 10000
      : null;
  const weatherLongitude =
    parsedLon !== null && Number.isFinite(parsedLon) && parsedLon >= -180 && parsedLon <= 180
      ? Math.round(parsedLon * 10000) / 10000
      : null;

  return {
    headerTitle:
      'headerTitle' in src
        ? sanitizeTvText(src.headerTitle, base.headerTitle, 140) || DEFAULT_TV_DISPLAY_CONFIG.headerTitle
        : base.headerTitle,
    headerSubtitlePrefix:
      'headerSubtitlePrefix' in src
        ? sanitizeTvText(src.headerSubtitlePrefix, base.headerSubtitlePrefix, 80)
        : base.headerSubtitlePrefix,
    nextBellTitle:
      'nextBellTitle' in src
        ? sanitizeTvText(src.nextBellTitle, base.nextBellTitle, 80) || DEFAULT_TV_DISPLAY_CONFIG.nextBellTitle
        : base.nextBellTitle,
    radioBlockTitle:
      'radioBlockTitle' in src
        ? sanitizeTvText(src.radioBlockTitle, base.radioBlockTitle, 80) || DEFAULT_TV_DISPLAY_CONFIG.radioBlockTitle
        : base.radioBlockTitle,
    scheduleStripTitle:
      'scheduleStripTitle' in src
        ? sanitizeTvText(src.scheduleStripTitle, base.scheduleStripTitle, 100) || DEFAULT_TV_DISPLAY_CONFIG.scheduleStripTitle
        : base.scheduleStripTitle,
    footerModeText:
      'footerModeText' in src
        ? sanitizeTvText(src.footerModeText, base.footerModeText, 120)
        : base.footerModeText,
    announcementText:
      'announcementText' in src
        ? sanitizeTvText(src.announcementText, '', 260)
        : base.announcementText,
    showHeader: 'showHeader' in src ? Boolean(src.showHeader) : base.showHeader,
    showDate: 'showDate' in src ? Boolean(src.showDate) : base.showDate,
    dateFormat:
      'dateFormat' in src && validDateFormats.includes(src.dateFormat as TvDateFormat)
        ? (src.dateFormat as TvDateFormat)
        : base.dateFormat || 'full',
    showClockSeconds: 'showClockSeconds' in src ? Boolean(src.showClockSeconds) : base.showClockSeconds,
    showProgressBar: 'showProgressBar' in src ? Boolean(src.showProgressBar) : base.showProgressBar,
    showNextBellBlock: 'showNextBellBlock' in src ? Boolean(src.showNextBellBlock) : base.showNextBellBlock,
    showRadioBlock: 'showRadioBlock' in src ? Boolean(src.showRadioBlock) : base.showRadioBlock,
    showScheduleStrip: 'showScheduleStrip' in src ? Boolean(src.showScheduleStrip) : base.showScheduleStrip,
    slideBarPosition:
      'slideBarPosition' in src && validBarPositions.includes(src.slideBarPosition as TvSlideBarPosition)
        ? (src.slideBarPosition as TvSlideBarPosition)
        : base.slideBarPosition || 'bottom',
    slideBarScale:
      'slideBarScale' in src && validBarScales.includes(src.slideBarScale as TvSlideBarScale)
        ? (src.slideBarScale as TvSlideBarScale)
        : base.slideBarScale || 'normal',
    slideBarShowSchoolName:
      'slideBarShowSchoolName' in src ? Boolean(src.slideBarShowSchoolName) : base.slideBarShowSchoolName ?? true,
    slideBarShowDate:
      'slideBarShowDate' in src ? Boolean(src.slideBarShowDate) : base.slideBarShowDate ?? true,
    slideBarShowClock:
      'slideBarShowClock' in src ? Boolean(src.slideBarShowClock) : base.slideBarShowClock ?? true,
    slideBarShowBellStatus:
      'slideBarShowBellStatus' in src ? Boolean(src.slideBarShowBellStatus) : base.slideBarShowBellStatus ?? true,
    slideBarShowWeather:
      'slideBarShowWeather' in src ? Boolean(src.slideBarShowWeather) : base.slideBarShowWeather ?? true,
    slideBarCustomText:
      'slideBarCustomText' in src
        ? sanitizeTvText(src.slideBarCustomText, '', 180)
        : base.slideBarCustomText || '',
    weatherEnabled: 'weatherEnabled' in src ? Boolean(src.weatherEnabled) : Boolean(base.weatherEnabled),
    weatherCity:
      'weatherCity' in src
        ? sanitizeTvText(src.weatherCity, base.weatherCity || 'Warszawa', 80) || 'Warszawa'
        : base.weatherCity || 'Warszawa',
    weatherLatitude: 'weatherLatitude' in src ? weatherLatitude : base.weatherLatitude ?? null,
    weatherLongitude: 'weatherLongitude' in src ? weatherLongitude : base.weatherLongitude ?? null,
    weatherShowWind:
      'weatherShowWind' in src ? Boolean(src.weatherShowWind) : base.weatherShowWind ?? true,
    backgroundColor: sanitizeHexColor(src.backgroundColor, base.backgroundColor),
    panelColor: sanitizeHexColor(src.panelColor, base.panelColor),
    textColor: sanitizeHexColor(src.textColor, base.textColor),
    mutedTextColor: sanitizeHexColor(src.mutedTextColor, base.mutedTextColor),
    accentColor: sanitizeHexColor(src.accentColor, base.accentColor),
    lessonColor: sanitizeHexColor(src.lessonColor, base.lessonColor),
    breakColor: sanitizeHexColor(src.breakColor, base.breakColor),
  };
}

// 2. Config API (Protected + Section-level RBAC verification)
app.get('/api/config', requireAuth, (_req: Request, res: Response) => {
  res.json(config);
});

const CONFIG_KEY_PERMISSIONS: Record<string, PermissionKey[]> = {
  schoolName: ['schedules_edit', 'debian_view', 'users_manage'],
  schoolSubtitle: ['schedules_edit', 'debian_view', 'users_manage'],
  activeProfileId: ['schedules_edit'],
  schedules: ['schedules_edit', 'radio_control'],
  weekMapping: ['schedules_edit', 'calendar_edit'],
  weekMappingVersion: ['schedules_edit', 'calendar_edit'],
  warningBellEnabled: ['schedules_edit'],
  defaultWarningMinutes: ['schedules_edit'],
  playWarningOnBreakEnd: ['schedules_edit'],
  defaultStartSoundId: ['sounds_manage', 'schedules_edit'],
  defaultEndSoundId: ['sounds_manage', 'schedules_edit'],
  defaultWarningSoundId: ['sounds_manage', 'schedules_edit'],
  holidays: ['calendar_edit'],
  masterVolume: ['volume_edit'],
  volumeSchedule: ['volume_edit'],
  audioEngine: ['volume_edit'],
  audioDevice: ['volume_edit'],
  soundFadeInMs: ['volume_edit'],
  audioNormalizationEnabled: ['volume_edit', 'sounds_manage'],
  audioNormalizationTargetLufs: ['volume_edit', 'sounds_manage'],
  muteUntil: ['manual_bell'],
  radioEnabled: ['radio_control'],
  radioStations: ['radio_control'],
  defaultRadioStationId: ['radio_control'],
  radioVolume: ['radio_control'],
  radioStartDelaySeconds: ['radio_control'],
  radioStopBeforeBellSeconds: ['radio_control'],
  amplifierControlEnabled: ['volume_edit', 'schedules_edit'],
  amplifierDevicePath: ['volume_edit'],
  amplifierAppendNewline: ['volume_edit'],
  amplifierRespectHolidays: ['schedules_edit', 'volume_edit'],
  amplifierSchedule: ['schedules_edit', 'volume_edit'],
  tvDisplay: ['volume_edit', 'schedules_edit', 'users_manage'],
  tvSlideshow: ['tv_show_edit', 'volume_edit', 'schedules_edit', 'users_manage'],
  remoteBellsUrl: ['sounds_manage', 'schedules_edit'],
  bellFolders: ['sounds_manage', 'schedules_edit'],
  bellRandomizer: ['sounds_manage', 'schedules_edit'],
  alarmConfig: ['manual_bell', 'schedules_edit'],
};

function sanitizeSlideDateTime(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    return trimmed.slice(0, 16);
  }
  return null;
}

function validateHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function collectTvMediaFilenames(show?: TvSlideshowConfig | null): Set<string> {
  const files = new Set<string>();
  if (!show) return files;
  for (const s of Array.isArray(show.slides) ? show.slides : []) {
    if (s?.mediaFilename) files.add(path.basename(s.mediaFilename));
  }
  if (show.offHoursFallback?.mediaFilename) {
    files.add(path.basename(show.offHoursFallback.mediaFilename));
  }
  for (const sch of Array.isArray(show.specialSchedules) ? show.specialSchedules : []) {
    for (const s of Array.isArray(sch?.slides) ? sch.slides : []) {
      if (s?.mediaFilename) files.add(path.basename(s.mediaFilename));
    }
  }
  return files;
}

function sanitizeTvSlideshowConfig(raw: unknown): { ok: true; value: TvSlideshowConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Nieprawidłowy format konfiguracji pokazu TV.' };
  }
  const src = raw as Record<string, unknown>;
  const validDisplayModes: TvDisplayMode[] = ['bells_only', 'interleaved', 'slides_with_bar', 'slides_only'];
  const validSpecialModes: Exclude<TvDisplayMode, 'bells_only'>[] = [
    'slides_with_bar',
    'slides_only',
    'interleaved',
  ];
  const validShowDuring: TvShowDuring[] = ['always', 'breaks_only', 'outside_lessons'];
  const validTypes: TvSlideType[] = ['image', 'pdf', 'url', 'announcement'];
  const validFits: TvSlideFitMode[] = ['contain', 'cover'];
  const validThemes: TvAnnouncementTheme[] = ['amber', 'emerald', 'sky', 'rose', 'slate'];

  const displayMode = validDisplayModes.includes(src.displayMode as TvDisplayMode)
    ? (src.displayMode as TvDisplayMode)
    : DEFAULT_TV_SLIDESHOW_CONFIG.displayMode;
  const showDuring = validShowDuring.includes(src.showDuring as TvShowDuring)
    ? (src.showDuring as TvShowDuring)
    : DEFAULT_TV_SLIDESHOW_CONFIG.showDuring;

  const bellsDurationNum = Number(src.bellsDurationSeconds);
  const bellsDurationSeconds = Number.isFinite(bellsDurationNum)
    ? Math.min(600, Math.max(3, Math.round(bellsDurationNum)))
    : DEFAULT_TV_SLIDESHOW_CONFIG.bellsDurationSeconds;

  const sanitizeSlidesList = (
    rawList: unknown[],
    idPrefix: string
  ): { ok: true; slides: TvSlideItem[] } | { ok: false; error: string } => {
    const out: TvSlideItem[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const s = item as Record<string, unknown>;
      const type = validTypes.includes(s.type as TvSlideType) ? (s.type as TvSlideType) : null;
      if (!type) continue;

      const id =
        typeof s.id === 'string' && /^[a-zA-Z0-9_-]{3,80}$/.test(s.id.trim())
          ? s.id.trim()
          : `${idPrefix}_${Date.now()}_${i}`;
      const title = sanitizeTvText(s.title, `Slajd ${i + 1}`, 140) || `Slajd ${i + 1}`;
      const durationNum = Number(s.durationSeconds);
      const durationSeconds = Number.isFinite(durationNum)
        ? Math.min(3600, Math.max(2, Math.round(durationNum)))
        : 10;

      const publishStart = sanitizeSlideDateTime(s.publishStart);
      const publishEnd = sanitizeSlideDateTime(s.publishEnd);
      const fitMode = validFits.includes(s.fitMode as TvSlideFitMode) ? (s.fitMode as TvSlideFitMode) : 'contain';

      const cleanSlide: TvSlideItem = {
        id,
        title,
        type,
        enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
        durationSeconds,
        publishStart,
        publishEnd,
        fitMode,
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
      };

      if (type === 'image' || type === 'pdf') {
        const safeBase =
          typeof s.mediaFilename === 'string'
            ? path.basename(s.mediaFilename.trim())
            : typeof s.mediaUrl === 'string'
            ? path.basename(s.mediaUrl.trim())
            : '';
        if (!safeBase || !/^[a-zA-Z0-9._-]+$/.test(safeBase)) {
          return { ok: false, error: `Slajd „${title}” nie ma prawidłowego pliku multimedialnego.` };
        }
        cleanSlide.mediaFilename = safeBase;
        cleanSlide.mediaUrl = `/tv-media/${safeBase}`;
        if (type === 'pdf') {
          const pagesNum = Number(s.pageCount);
          cleanSlide.pageCount = Number.isFinite(pagesNum) ? Math.min(500, Math.max(1, Math.round(pagesNum))) : 1;
        }
      } else if (type === 'url') {
        const validUrl = validateHttpUrl(s.url);
        if (!validUrl) {
          return {
            ok: false,
            error: `Slajd „${title}” ma nieprawidłowy adres URL (wymagany protokół http:// lub https://).`,
          };
        }
        cleanSlide.url = validUrl;
      } else if (type === 'announcement') {
        cleanSlide.textTitle = sanitizeTvText(s.textTitle, title, 160) || title;
        cleanSlide.textBody =
          typeof s.textBody === 'string' ? s.textBody.trim().slice(0, 1200) : '';
        cleanSlide.textTheme = validThemes.includes(s.textTheme as TvAnnouncementTheme)
          ? (s.textTheme as TvAnnouncementTheme)
          : 'amber';
      }

      out.push(cleanSlide);
    }
    return { ok: true, slides: out };
  };

  const rawSlides = Array.isArray(src.slides) ? src.slides.slice(0, 200) : [];
  const mainSlidesRes = sanitizeSlidesList(rawSlides, 'slide');
  if (!mainSlidesRes.ok) {
    return mainSlidesRes;
  }
  const sanitizedSlides = mainSlidesRes.slides;

  const rawSpecials = Array.isArray(src.specialSchedules) ? src.specialSchedules.slice(0, 50) : [];
  const sanitizedSpecialSchedules: TvSpecialSchedule[] = [];
  for (let idx = 0; idx < rawSpecials.length; idx++) {
    const rawItem = rawSpecials[idx];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const sp = rawItem as Record<string, unknown>;
    const spId =
      typeof sp.id === 'string' && /^[a-zA-Z0-9_-]{3,80}$/.test(sp.id.trim())
        ? sp.id.trim()
        : `special_${Date.now()}_${idx}`;
    const spName =
      sanitizeTvText(sp.name, `Harmonogram specjalny ${idx + 1}`, 120) ||
      `Harmonogram specjalny ${idx + 1}`;
    const startAt = sanitizeSlideDateTime(sp.startAt);
    const endAt = sanitizeSlideDateTime(sp.endAt);
    if (!startAt || !endAt) {
      return {
        ok: false,
        error: `Harmonogram specjalny „${spName}” musi mieć ustawioną datę i godzinę „od” oraz „do”.`,
      };
    }
    if (endAt <= startAt) {
      return {
        ok: false,
        error: `Harmonogram specjalny „${spName}”: czas zakończenia musi być późniejszy niż rozpoczęcia.`,
      };
    }
    const spMode = validSpecialModes.includes(sp.displayMode as Exclude<TvDisplayMode, 'bells_only'>)
      ? (sp.displayMode as Exclude<TvDisplayMode, 'bells_only'>)
      : 'slides_with_bar';
    const rawSpSlides = Array.isArray(sp.slides) ? sp.slides.slice(0, 100) : [];
    const spSlidesRes = sanitizeSlidesList(rawSpSlides, 'sp_slide');
    if (!spSlidesRes.ok) {
      return spSlidesRes;
    }

    sanitizedSpecialSchedules.push({
      id: spId,
      name: spName,
      enabled: typeof sp.enabled === 'boolean' ? sp.enabled : true,
      startAt,
      endAt,
      displayMode: spMode,
      slides: spSlidesRes.slides,
      createdAt: typeof sp.createdAt === 'string' ? sp.createdAt : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  const allSlideIds = new Set<string>([
    ...sanitizedSlides.map((sl) => sl.id),
    ...sanitizedSpecialSchedules.flatMap((sch) => sch.slides.map((sl) => sl.id)),
  ]);
  const pinnedRaw = typeof src.pinnedSlideId === 'string' ? src.pinnedSlideId.trim() : null;
  const pinnedSlideId = pinnedRaw && allSlideIds.has(pinnedRaw) ? pinnedRaw : null;

  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
  const activeHoursEnabled = Boolean(src.activeHoursEnabled);
  const validDaySet = new Set<number>([0, 1, 2, 3, 4, 5, 6]);
  const dayOrder = [1, 2, 3, 4, 5, 6, 0];
  let activeDays: number[] = [...(DEFAULT_TV_SLIDESHOW_CONFIG.activeDays || [1, 2, 3, 4, 5, 6, 0])];
  if (Array.isArray(src.activeDays)) {
    const picked = new Set<number>();
    for (const d of src.activeDays) {
      const n = Number(d);
      if (Number.isInteger(n) && validDaySet.has(n)) {
        picked.add(n);
      }
    }
    activeDays = dayOrder.filter((d) => picked.has(d));
  }
  const activeFromTime =
    typeof src.activeFromTime === 'string' && timeRegex.test(src.activeFromTime.trim())
      ? src.activeFromTime.trim()
      : DEFAULT_TV_SLIDESHOW_CONFIG.activeFromTime || '07:00';
  const activeToTime =
    typeof src.activeToTime === 'string' && timeRegex.test(src.activeToTime.trim())
      ? src.activeToTime.trim()
      : DEFAULT_TV_SLIDESHOW_CONFIG.activeToTime || '18:00';

  const validOffModes: TvOffHoursMode[] = ['bells', 'file', 'url'];
  const rawOff =
    src.offHoursFallback && typeof src.offHoursFallback === 'object' && !Array.isArray(src.offHoursFallback)
      ? (src.offHoursFallback as Record<string, unknown>)
      : {};
  const offMode: TvOffHoursMode = validOffModes.includes(rawOff.mode as TvOffHoursMode)
    ? (rawOff.mode as TvOffHoursMode)
    : 'bells';
  const offPageDurNum = Number(rawOff.pageDurationSeconds);
  const offHoursFallback: TvOffHoursFallback = {
    mode: offMode,
    fitMode: validFits.includes(rawOff.fitMode as TvSlideFitMode)
      ? (rawOff.fitMode as TvSlideFitMode)
      : 'contain',
    pageDurationSeconds: Number.isFinite(offPageDurNum)
      ? Math.min(3600, Math.max(2, Math.round(offPageDurNum)))
      : 15,
    showClockBar: typeof rawOff.showClockBar === 'boolean' ? rawOff.showClockBar : true,
    title: sanitizeTvText(rawOff.title, 'Ekran po godzinach', 140) || 'Ekran po godzinach',
  };

  if (offMode === 'file') {
    const safeBase =
      typeof rawOff.mediaFilename === 'string'
        ? path.basename(rawOff.mediaFilename.trim())
        : typeof rawOff.mediaUrl === 'string'
        ? path.basename(rawOff.mediaUrl.trim())
        : '';
    if (safeBase && /^[a-zA-Z0-9._-]+$/.test(safeBase)) {
      const mType = rawOff.mediaType === 'pdf' || safeBase.toLowerCase().endsWith('.pdf') ? 'pdf' : 'image';
      offHoursFallback.mediaType = mType;
      offHoursFallback.mediaFilename = safeBase;
      offHoursFallback.mediaUrl = `/tv-media/${safeBase}`;
      if (mType === 'pdf') {
        const pNum = Number(rawOff.pageCount);
        offHoursFallback.pageCount = Number.isFinite(pNum) ? Math.min(500, Math.max(1, Math.round(pNum))) : 1;
      }
    }
  } else if (offMode === 'url') {
    const rawOffUrl = typeof rawOff.url === 'string' ? rawOff.url.trim() : '';
    if (rawOffUrl) {
      const validOffUrl = validateHttpUrl(rawOffUrl);
      if (!validOffUrl) {
        return {
          ok: false,
          error: 'Adres URL dla ekranu po godzinach musi zaczynać się od http:// lub https://.',
        };
      }
      offHoursFallback.url = validOffUrl;
    }
  }

  return {
    ok: true,
    value: {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
      displayMode,
      bellsDurationSeconds,
      showDuring,
      activeHoursEnabled,
      activeDays,
      activeFromTime,
      activeToTime,
      offHoursFallback,
      showClockBarOnSlides:
        typeof src.showClockBarOnSlides === 'boolean'
          ? src.showClockBarOnSlides
          : DEFAULT_TV_SLIDESHOW_CONFIG.showClockBarOnSlides,
      showSlideProgress:
        typeof src.showSlideProgress === 'boolean'
          ? src.showSlideProgress
          : DEFAULT_TV_SLIDESHOW_CONFIG.showSlideProgress,
      showSlideTitle:
        typeof src.showSlideTitle === 'boolean'
          ? src.showSlideTitle
          : typeof src.showSlideProgress === 'boolean'
          ? src.showSlideProgress
          : DEFAULT_TV_SLIDESHOW_CONFIG.showSlideTitle ?? true,
      transition: src.transition === 'none' ? 'none' : 'fade',
      pinnedSlideId,
      updatedAt: new Date().toISOString(),
      slides: sanitizedSlides,
      specialSchedules: sanitizedSpecialSchedules,
    },
  };
}

app.post('/api/config', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const ctx = req.auth!;
    const incoming = (req.body || {}) as Record<string, unknown>;

    for (const [key, nextVal] of Object.entries(incoming)) {
      const prevVal = (config as unknown as Record<string, unknown>)[key];
      if (JSON.stringify(prevVal) === JSON.stringify(nextVal)) {
        continue;
      }
      const allowedPerms = CONFIG_KEY_PERMISSIONS[key];
      if (allowedPerms && !allowedPerms.some((p) => ctx.permissions.includes(p))) {
        return res.status(403).json({
          success: false,
          error: `Brak uprawnień do modyfikacji sekcji konfiguracji (${key})`,
        });
      }
    }

    if ('amplifierDevicePath' in incoming && incoming.amplifierDevicePath !== undefined) {
      const validated = validateAmplifierDevicePath(incoming.amplifierDevicePath);
      if (!validated.ok) {
        return res.status(400).json({ success: false, error: validated.error });
      }
      incoming.amplifierDevicePath = validated.devicePath;
    }

    if ('amplifierSchedule' in incoming && incoming.amplifierSchedule !== undefined) {
      if (!Array.isArray(incoming.amplifierSchedule)) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy format harmonogramu wzmacniacza.' });
      }
    }

    if ('tvDisplay' in incoming && incoming.tvDisplay !== undefined) {
      const sanitizedTv = sanitizeTvDisplayConfig(incoming.tvDisplay);
      if (!sanitizedTv) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy format ustawień ekranu TV.' });
      }
      incoming.tvDisplay = sanitizedTv;
    }

    if ('remoteBellsUrl' in incoming && incoming.remoteBellsUrl !== undefined) {
      if (typeof incoming.remoteBellsUrl !== 'string' || !/^https?:\/\//i.test(incoming.remoteBellsUrl.trim())) {
        return res.status(400).json({ success: false, error: 'Adres katalogu dzwonków musi zaczynać się od http:// lub https://.' });
      }
      incoming.remoteBellsUrl = incoming.remoteBellsUrl.trim().slice(0, 500);
    }

    if ('bellFolders' in incoming && incoming.bellFolders !== undefined) {
      const sanitizedFolders = sanitizeBellFolders(incoming.bellFolders);
      if (!sanitizedFolders) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy format katalogów dzwonków.' });
      }
      incoming.bellFolders = sanitizedFolders;
    }

    if ('bellRandomizer' in incoming && incoming.bellRandomizer !== undefined) {
      const sanitizedRand = sanitizeBellRandomizerConfig(incoming.bellRandomizer);
      if (!sanitizedRand) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy format konfiguracji losowania dzwonków.' });
      }
      incoming.bellRandomizer = sanitizedRand;
    }

    if ('alarmConfig' in incoming && incoming.alarmConfig !== undefined) {
      const currentAlarmCfg = getAlarmSystemConfig();
      const rawAlarm = incoming.alarmConfig;
      if (!rawAlarm || typeof rawAlarm !== 'object' || Array.isArray(rawAlarm)) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy format konfiguracji alarmów.' });
      }
      const norm = normalizeAlarmConfigOnBoot({
        ...(rawAlarm as Record<string, unknown>),
        rpiApiKey: currentAlarmCfg.rpiApiKey,
      });
      incoming.alarmConfig = norm.value;
    }

    let removedMediaFiles: string[] = [];
    if ('tvSlideshow' in incoming && incoming.tvSlideshow !== undefined) {
      const sanitizedShow = sanitizeTvSlideshowConfig(incoming.tvSlideshow);
      if (!sanitizedShow.ok) {
        return res.status(400).json({ success: false, error: sanitizedShow.error });
      }
      const prevFiles = collectTvMediaFilenames(config.tvSlideshow);
      const nextFiles = collectTvMediaFilenames(sanitizedShow.value);
      removedMediaFiles = Array.from(prevFiles).filter((f) => !nextFiles.has(f));
      incoming.tvSlideshow = sanitizedShow.value;
    }

    if ('audioNormalizationEnabled' in incoming && incoming.audioNormalizationEnabled !== undefined) {
      incoming.audioNormalizationEnabled = Boolean(incoming.audioNormalizationEnabled);
    }

    if ('audioNormalizationTargetLufs' in incoming && incoming.audioNormalizationTargetLufs !== undefined) {
      const rawLufs = Number(incoming.audioNormalizationTargetLufs);
      if (!Number.isFinite(rawLufs)) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy docelowy poziom głośności (LUFS).' });
      }
      incoming.audioNormalizationTargetLufs = Math.max(-24, Math.min(-8, Math.round(rawLufs)));
    }

    const prevConfigSnapshot = { ...config };
    const changedKeys: string[] = [];
    for (const [key, nextVal] of Object.entries(incoming)) {
      const prevVal = (prevConfigSnapshot as unknown as Record<string, unknown>)[key];
      if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
        changedKeys.push(key);
      }
    }

    config = { ...config, ...incoming } as AppConfig;
    // Allow immediate schedule re-evaluation if amplifier config/schedule changed
    amplifierLastAutoWindowKey = null;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

    if (
      changedKeys.includes('audioNormalizationEnabled') ||
      changedKeys.includes('audioNormalizationTargetLufs')
    ) {
      void runStartupAudioNormalization();
    }

    const actorUsername = ctx.user?.username || 'Operator';

    // Delete orphaned TV slideshow media files safely inside TV_MEDIA_DIR
    for (const filename of removedMediaFiles) {
      const target = path.resolve(TV_MEDIA_DIR, path.basename(filename));
      if (target.startsWith(TV_MEDIA_DIR + path.sep) && fs.existsSync(target)) {
        try {
          fs.unlinkSync(target);
          appendHistoryEvent({
            idPrefix: 'tv_del',
            bellType: 'file_delete',
            title: 'Usunięto nieużywany plik pokazu TV',
            soundName: path.basename(filename),
            status: 'simulated',
            details: 'Plik usunięty automatycznie po wycofaniu ze slajdów / ekranu po godzinach',
            username: actorUsername,
          });
        } catch {}
      }
    }

    if (changedKeys.length > 0) {
      const sectionLabels: Record<string, string> = {
        schoolName: 'Nazwa szkoły',
        schoolSubtitle: 'Podtytuł szkoły',
        activeProfileId: 'Aktywny profil dzwonków',
        schedules: 'Harmonogramy lekcji i dzwonki',
        weekMapping: 'Przypisanie dni tygodnia',
        defaultStartSoundId: 'Domyślny dzwonek na lekcję',
        defaultEndSoundId: 'Domyślny dzwonek na przerwę',
        defaultWarningSoundId: 'Domyślny dzwonek przywoławczy',
        warningBellEnabled: 'Dzwonek przywoławczy',
        defaultWarningMinutes: 'Czas dzwonka przywoławczego',
        playWarningOnBreakEnd: 'Przywoławczy przed końcem przerwy',
        holidays: 'Kalendarz i dni wolne',
        masterVolume: 'Głośność główna',
        volumeSchedule: 'Harmonogram głośności',
        audioEngine: 'Silnik audio Linux',
        audioDevice: 'Wyjście dźwiękowe',
        soundFadeInMs: 'Narastanie dźwięku',
        audioNormalizationEnabled: 'Normalizacja głośności dzwonków',
        audioNormalizationTargetLufs: 'Docelowy poziom LUFS',
        radioEnabled: 'Radio na przerwach',
        radioStations: 'Lista stacji radiowych',
        defaultRadioStationId: 'Domyślna stacja radiowa',
        radioVolume: 'Głośność radia',
        radioStartDelaySeconds: 'Opóźnienie startu radia',
        radioStopBeforeBellSeconds: 'Zatrzymanie radia przed dzwonkiem',
        amplifierControlEnabled: 'Sterownik wzmacniacza',
        amplifierDevicePath: 'Port wzmacniacza',
        amplifierAppendNewline: 'Format sygnału wzmacniacza',
        amplifierRespectHolidays: 'Wzmacniacz w dni wolne',
        amplifierSchedule: 'Harmonogram wzmacniacza',
        tvDisplay: 'Wygląd ekranu TV',
        tvSlideshow: 'Pokaz slajdów TV',
        remoteBellsUrl: 'Adres katalogu dzwonków WWW',
        bellFolders: 'Katalogi dzwonków',
        bellRandomizer: 'Ustawienia losowania dzwonków',
        alarmConfig: 'Alarmy i Panel dotykowy RPi',
      };
      const uniqueSections = Array.from(
        new Set(
          changedKeys
            .filter((k) => k !== 'weekMappingVersion')
            .map((k) => sectionLabels[k] || k)
        )
      );
      if (uniqueSections.length > 0) {
        const extraDetails: string[] = [];
        if (changedKeys.includes('activeProfileId')) {
          const prof = config.schedules.find((s) => s.id === config.activeProfileId);
          if (prof) extraDetails.push(`Profil: ${prof.name}`);
        }
        if (changedKeys.includes('defaultStartSoundId')) {
          extraDetails.push(`Na lekcję: ${findSoundNameById(config.defaultStartSoundId)}`);
        }
        if (changedKeys.includes('defaultEndSoundId')) {
          extraDetails.push(`Na przerwę: ${findSoundNameById(config.defaultEndSoundId)}`);
        }
        if (changedKeys.includes('defaultWarningSoundId')) {
          extraDetails.push(`Przywoławczy: ${findSoundNameById(config.defaultWarningSoundId)}`);
        }
        if (changedKeys.includes('masterVolume')) {
          extraDetails.push(`Głośność: ${config.masterVolume}%`);
        }
        if (changedKeys.includes('tvSlideshow')) {
          const spCount = config.tvSlideshow?.specialSchedules?.length ?? 0;
          extraDetails.push(
            `Slajdy: ${config.tvSlideshow?.slides?.length ?? 0}${spCount > 0 ? `, harmonogramy specjalne: ${spCount}` : ''}`
          );
        }
        appendHistoryEvent({
          idPrefix: 'cfg',
          bellType: 'settings_change',
          title: `Zmiana ustawień: ${uniqueSections.slice(0, 3).join(', ')}${uniqueSections.length > 3 ? ` (+${uniqueSections.length - 3})` : ''}`,
          soundName: `${uniqueSections.length} sekcj${uniqueSections.length === 1 ? 'a' : 'e/i'}`,
          status: 'simulated',
          details:
            extraDetails.length > 0
              ? `${uniqueSections.join(', ')} | ${extraDetails.join(' · ')}`
              : `Zmienione obszary: ${uniqueSections.join(', ')}`,
          username: actorUsername,
        });
      }
    }

    if ('bellRandomizer' in incoming) {
      evaluateBellRandomizer(new Date(), true);
    }
    res.json({ success: true, message: 'Konfiguracja zapisana pomyślnie' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Manual bell trigger (Protected)
app.post('/api/trigger-bell', requireAnyPermission(['manual_bell']), async (req: Request, res: Response) => {
  const { soundId, type = 'manual', title = 'Dzwonek ręczny', customVolume } = req.body;
  const vol = typeof customVolume === 'number' ? customVolume : getCurrentVolume();
  const soundObj = PRESET_SOUNDS.find((p) => p.id === soundId) || customSounds.find((s) => s.id === soundId);
  const soundName = soundObj ? soundObj.name : soundId;

  const result = await playSoundOnLinux(soundId, vol);

  appendHistoryEvent({
    idPrefix: 'bell',
    bellType: type as BellType,
    title,
    soundName,
    status: result.success ? (result.tool === 'simulation_mode' ? 'simulated' : 'played_linux') : 'error',
    details: result.error || `Ręczne wyzwolenie. Głośność: ${vol}%, Silnik: ${result.tool}`,
    username: getRequestActor(req),
  });

  res.json({
    success: result.success,
    tool: result.tool,
    error: result.error,
    message: `Wyzwolono dzwonek: ${soundName}`,
  });
});

// 3b. Emergency Alarms & Raspberry Pi 2 Touch Kiosk API
function extractAlarmPanelToken(req: Request): string {
  const headerTok = typeof req.headers['x-alarm-token'] === 'string' ? req.headers['x-alarm-token'].trim() : '';
  if (headerTok) return headerTok;
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const queryTok = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  return queryTok;
}

function verifyAlarmPanelToken(req: Request): boolean {
  const incoming = extractAlarmPanelToken(req);
  const expected = getAlarmSystemConfig().rpiApiKey;
  if (!incoming || !expected) return false;
  const a = crypto.createHash('sha256').update(incoming).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function resolveAlarmPanelCaller(
  req: Request,
  requireManualPermissionForSession: boolean
): { ok: true; actor: string; defaultSource: string } | { ok: false; status: number; error: string } {
  if (verifyAlarmPanelToken(req)) {
    return { ok: true, actor: 'Panel RPi', defaultSource: 'Panel Dotykowy RPi' };
  }
  const ctx = verifySessionToken(extractRequestToken(req));
  if (!ctx) {
    return { ok: false, status: 401, error: 'Wymagany klucz panelu RPi lub aktywna sesja operatora.' };
  }
  if (requireManualPermissionForSession && !ctx.permissions.includes('manual_bell')) {
    return { ok: false, status: 403, error: 'Brak uprawnień do wyzwalania i odwoływania alarmów.' };
  }
  return {
    ok: true,
    actor: ctx.user.username,
    defaultSource: 'Panel WWW',
  };
}

app.get('/api/alarm-panel/state', (req: Request, res: Response) => {
  const caller = resolveAlarmPanelCaller(req, false);
  if (!caller.ok) {
    return res.status(caller.status).json({ error: caller.error });
  }
  const now = new Date();
  const alarmCfg = getAlarmSystemConfig();
  res.json({
    schoolName: config.schoolName,
    schoolSubtitle: config.schoolSubtitle,
    serverTime: now.toISOString(),
    currentTimeStr: formatLocalTimeHMS(now),
    activeAlarm: activeAlarmState,
    buttons: alarmCfg.buttons.map((b) => ({
      ...b,
      soundName: findSoundNameById(b.soundId),
    })),
  });
});

function resolveSafeControllerOrigin(req: Request, configuredUrl?: string): string {
  const tryParseOrigin = (raw: string): string | null => {
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (parsed.username || parsed.password) return null;
      const host = parsed.host;
      if (!/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::\d{1,5})?$/.test(host)) return null;
      return `${parsed.protocol}//${host}`;
    } catch {
      return null;
    }
  };

  if (configuredUrl && configuredUrl.trim()) {
    const parsed = tryParseOrigin(configuredUrl);
    if (parsed) return parsed;
  }

  const forwardedProtoRaw = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
    : '';
  const proto = forwardedProtoRaw === 'https' || req.secure ? 'https' : 'http';
  const rawHostHeader =
    (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
    (typeof req.headers.host === 'string' && req.headers.host) ||
    '';
  const firstHost = rawHostHeader.split(',')[0].trim();
  const fromHeader = firstHost ? tryParseOrigin(`${proto}://${firstHost}`) : null;
  if (fromHeader) return fromHeader;
  return `http://127.0.0.1:${Number(PORT) || 3000}`;
}

function resolveRpiScriptParams(req: Request) {
  const alarmCfg = getAlarmSystemConfig();
  const validTargets: RpiDisplayTarget[] = ['auto', 'gpio_fb1', 'hdmi_fb0', 'lcd35_show'];
  const validBackends: RpiRenderBackend[] = ['x11', 'fbdev'];
  const validModels: RpiHardwareModel[] = ['auto', 'rpi1_bplus', 'rpi2_plus'];
  const validRotations: RpiLcd35Rotation[] = [0, 90, 180, 270];

  const qDisplay = typeof req.query.display === 'string' ? req.query.display.trim() : '';
  const qBackend = typeof req.query.backend === 'string' ? req.query.backend.trim() : '';
  const qModel = typeof req.query.model === 'string' ? req.query.model.trim() : '';
  const qRotateRaw = typeof req.query.rotate === 'string' ? req.query.rotate.trim() : '';
  const qRotateNum = qRotateRaw ? Number(qRotateRaw) : NaN;

  const displayTarget: RpiDisplayTarget = validTargets.includes(qDisplay as RpiDisplayTarget)
    ? (qDisplay as RpiDisplayTarget)
    : alarmCfg.rpiDisplayTarget || 'auto';
  const renderBackend: RpiRenderBackend = validBackends.includes(qBackend as RpiRenderBackend)
    ? (qBackend as RpiRenderBackend)
    : alarmCfg.rpiRenderBackend || 'x11';
  const hardwareModel: RpiHardwareModel = validModels.includes(qModel as RpiHardwareModel)
    ? (qModel as RpiHardwareModel)
    : alarmCfg.rpiHardwareModel || 'auto';
  const lcd35Rotation: RpiLcd35Rotation = validRotations.includes(qRotateNum as RpiLcd35Rotation)
    ? (qRotateNum as RpiLcd35Rotation)
    : normalizeLcd35Rotation(alarmCfg.rpiLcd35Rotation);

  const controllerOrigin = resolveSafeControllerOrigin(req, alarmCfg.controllerHostUrl);
  return {
    controllerOrigin,
    token: alarmCfg.rpiApiKey,
    options: { displayTarget, renderBackend, hardwareModel, lcd35Rotation },
  };
}

app.get('/api/alarm-panel/scripts/install_rpi_alarm.sh', (req: Request, res: Response) => {
  const caller = resolveAlarmPanelCaller(req, false);
  if (!caller.ok) {
    return res.status(caller.status).type('text/plain; charset=utf-8').send(`# ${caller.error}\n`);
  }
  const { controllerOrigin, token, options } = resolveRpiScriptParams(req);
  const content = buildRpiInstallScript(controllerOrigin, token, options);
  res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="install_rpi_alarm.sh"');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(content);
});

app.get('/api/alarm-panel/scripts/install_lcd35_show.sh', (req: Request, res: Response) => {
  const caller = resolveAlarmPanelCaller(req, false);
  if (!caller.ok) {
    return res.status(caller.status).type('text/plain; charset=utf-8').send(`# ${caller.error}\n`);
  }
  const { options } = resolveRpiScriptParams(req);
  const qMode = typeof req.query.mode === 'string' ? req.query.mode.trim() : '';
  const validModes: ('install' | 'rotate' | 'hdmi')[] = ['install', 'rotate', 'hdmi'];
  const defaultMode: 'install' | 'rotate' | 'hdmi' = validModes.includes(
    qMode as 'install' | 'rotate' | 'hdmi'
  )
    ? (qMode as 'install' | 'rotate' | 'hdmi')
    : 'install';
  const content = buildLcd35DriverScript({
    defaultRotate: options.lcd35Rotation,
    defaultMode,
  });
  res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="install_lcd35_show.sh"');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(content);
});

app.get('/api/alarm-panel/scripts/rpi_alarm_panel.py', (req: Request, res: Response) => {
  const caller = resolveAlarmPanelCaller(req, false);
  if (!caller.ok) {
    return res.status(caller.status).type('text/plain; charset=utf-8').send(`# ${caller.error}\n`);
  }
  const { controllerOrigin, token, options } = resolveRpiScriptParams(req);
  const content = buildRpiPythonApp(controllerOrigin, token, options);
  res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="rpi_alarm_panel.py"');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(content);
});

app.post('/api/alarm-panel/trigger', async (req: Request, res: Response) => {
  const caller = resolveAlarmPanelCaller(req, true);
  if (!caller.ok) {
    return res.status(caller.status).json({ success: false, error: caller.error });
  }
  const rawBtnId = typeof req.body?.buttonId === 'string' ? req.body.buttonId.trim() : '';
  const validIds: AlarmButtonId[] = ['alarm_1', 'alarm_2', 'alarm_3', 'alarm_cancel'];
  if (!validIds.includes(rawBtnId as AlarmButtonId)) {
    return res.status(400).json({ success: false, error: 'Nieprawidłowy identyfikator przycisku alarmowego.' });
  }
  const alarmBtn = getAlarmSystemConfig().buttons.find((b) => b.id === rawBtnId);
  if (alarmBtn?.enabled && alarmBtn.soundId) {
    await ensureSoundNormalizedBeforePlay(alarmBtn.soundId).catch(() => {});
  }
  const sourceRaw = typeof req.body?.source === 'string' ? req.body.source.trim().slice(0, 60) : '';
  const sourceLabel = sourceRaw || caller.defaultSource;
  const result = triggerAlarmByButton(rawBtnId as AlarmButtonId, caller.actor, sourceLabel);
  if (!result.button) {
    return res.status(404).json({ success: false, error: result.error });
  }
  if (!result.button.enabled) {
    return res.status(400).json({ success: false, error: result.error });
  }
  res.json({
    success: result.ok,
    action: result.action,
    activeAlarm: result.activeAlarm,
    tool: result.tool,
    error: result.error,
    message:
      result.action === 'cancel'
        ? `Wykonano: ${result.button.label}`
        : `Uruchomiono sygnał alarmowy: ${result.button.label}`,
  });
});

app.post('/api/alarm-panel/cancel', (req: Request, res: Response) => {
  const caller = resolveAlarmPanelCaller(req, true);
  if (!caller.ok) {
    return res.status(caller.status).json({ success: false, error: caller.error });
  }
  const sourceRaw = typeof req.body?.source === 'string' ? req.body.source.trim().slice(0, 60) : '';
  const result = cancelActiveAlarm(caller.actor, sourceRaw || caller.defaultSource);
  res.json({
    success: result.ok,
    action: 'cancel',
    activeAlarm: null,
    tool: result.tool,
    error: result.error,
    message: 'Alarm został odwołany i wyciszony.',
  });
});

app.post('/api/alarms/trigger', requireAnyPermission(['manual_bell']), async (req: Request, res: Response) => {
  const rawBtnId = typeof req.body?.buttonId === 'string' ? req.body.buttonId.trim() : '';
  const validIds: AlarmButtonId[] = ['alarm_1', 'alarm_2', 'alarm_3', 'alarm_cancel'];
  if (!validIds.includes(rawBtnId as AlarmButtonId)) {
    return res.status(400).json({ success: false, error: 'Nieprawidłowy identyfikator przycisku alarmowego.' });
  }
  const alarmBtn = getAlarmSystemConfig().buttons.find((b) => b.id === rawBtnId);
  if (alarmBtn?.enabled && alarmBtn.soundId) {
    await ensureSoundNormalizedBeforePlay(alarmBtn.soundId).catch(() => {});
  }
  const actor = getRequestActor(req, 'Operator');
  const result = triggerAlarmByButton(rawBtnId as AlarmButtonId, actor, 'Panel WWW');
  if (!result.button || !result.button.enabled) {
    return res.status(400).json({ success: false, error: result.error || 'Przycisk niedostępny.' });
  }
  res.json({
    success: result.ok,
    action: result.action,
    activeAlarm: result.activeAlarm,
    tool: result.tool,
    error: result.error,
    message:
      result.action === 'cancel'
        ? `Wykonano: ${result.button.label}`
        : `Uruchomiono alarm: ${result.button.label}`,
  });
});

app.post('/api/alarms/cancel', requireAnyPermission(['manual_bell']), (req: Request, res: Response) => {
  const actor = getRequestActor(req, 'Operator');
  const result = cancelActiveAlarm(actor, 'Panel WWW');
  res.json({
    success: result.ok,
    action: 'cancel',
    activeAlarm: null,
    tool: result.tool,
    error: result.error,
    message: 'Alarm został odwołany.',
  });
});

app.post(
  '/api/alarms/regenerate-key',
  requireAnyPermission(['manual_bell', 'schedules_edit']),
  (req: Request, res: Response) => {
    const alarmCfg = getAlarmSystemConfig();
    const nextKey = generateRpiAlarmToken();
    config.alarmConfig = {
      ...alarmCfg,
      rpiApiKey: nextKey,
    };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

    appendHistoryEvent({
      idPrefix: 'alm_key',
      bellType: 'settings_change',
      title: 'Wygenerowano nowy klucz API dla panelu RPi',
      soundName: 'Panel Dotykowy Raspberry Pi',
      status: 'simulated',
      details: 'Poprzedni klucz dostępowy panelu dotykowego RPi został unieważniony',
      username: getRequestActor(req, 'Operator'),
    });

    res.json({
      success: true,
      rpiApiKey: nextKey,
    });
  }
);

// 4. Test speaker audio output (Protected)
app.post('/api/test-audio', requireAnyPermission(['manual_bell', 'volume_edit']), async (req: Request, res: Response) => {
  const { soundId = 'marimba_sunshine', volume = 75 } = req.body;
  const result = await playSoundOnLinux(soundId, volume);
  res.json({
    success: result.success,
    tool: result.tool,
    error: result.error,
    message: result.success
      ? 'Dźwięk testowy został wysłany do karty dźwiękowej Linux'
      : `Błąd odtwarzania: ${result.error}`,
  });
});

// 5. Sound tracks catalogue (Protected)
app.get('/api/sounds', requireAuth, (_req: Request, res: Response) => {
  const presets: SoundTrack[] = PRESET_SOUNDS.map((p) => ({
    id: p.id,
    name: p.name,
    category: 'preset',
    description: p.description,
    musicalKey: p.musicalKey,
    durationSeconds: p.durationSeconds,
    tags: p.tags,
    filename: `${p.id}.wav`,
    fileUrl: `/sounds/${p.id}.wav`,
  }));

  res.json({
    presets,
    custom: customSounds,
    folders: getBellFolders(),
  });
});

// 5a. Custom Bell Folders CRUD & Sound Assignment (Protected)
app.get('/api/sounds/folders', requireAuth, (_req: Request, res: Response) => {
  res.json({ success: true, folders: getBellFolders() });
});

app.post('/api/sounds/folders', requireAnyPermission(['sounds_manage']), (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 200) : '';
    if (!name) {
      return res.status(400).json({ success: false, error: 'Podaj nazwę katalogu dzwonków.' });
    }
    const folders = [...getBellFolders()];
    if (folders.some((f) => f.name.toLowerCase() === name.toLowerCase())) {
      return res.status(400).json({ success: false, error: `Katalog o nazwie "${name}" już istnieje.` });
    }
    const newFolder: BellFolder = {
      id: `folder_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      name,
      description,
      createdAt: new Date().toISOString(),
    };
    folders.push(newFolder);
    config.bellFolders = folders;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

    appendHistoryEvent({
      idPrefix: 'fld_add',
      bellType: 'settings_change',
      title: `Dodano katalog dzwonków: ${name}`,
      soundName: name,
      status: 'simulated',
      details: description || 'Nowy katalog własnych dzwonków',
      username: getRequestActor(req),
    });

    res.json({ success: true, folder: newFolder, folders });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Błąd tworzenia katalogu.' });
  }
});

app.patch('/api/sounds/folders/:id', requireAnyPermission(['sounds_manage']), (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const folders = [...getBellFolders()];
    const idx = folders.findIndex((f) => f.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Nie znaleziono katalogu.' });
    }
    const nextName =
      typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : folders[idx].name;
    if (!nextName) {
      return res.status(400).json({ success: false, error: 'Nazwa katalogu nie może być pusta.' });
    }
    if (folders.some((f, i) => i !== idx && f.name.toLowerCase() === nextName.toLowerCase())) {
      return res.status(400).json({ success: false, error: `Katalog o nazwie "${nextName}" już istnieje.` });
    }
    const nextDesc =
      typeof req.body?.description === 'string'
        ? req.body.description.trim().slice(0, 200)
        : folders[idx].description || '';

    const prevName = folders[idx].name;
    folders[idx] = {
      ...folders[idx],
      name: nextName,
      description: nextDesc,
    };
    config.bellFolders = folders;
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

    appendHistoryEvent({
      idPrefix: 'fld_upd',
      bellType: 'settings_change',
      title: `Zmieniono katalog dzwonków: ${nextName}`,
      soundName: nextName,
      status: 'simulated',
      details: prevName !== nextName ? `${prevName} → ${nextName}` : 'Zaktualizowano opis katalogu',
      username: getRequestActor(req),
    });

    res.json({ success: true, folder: folders[idx], folders });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Błąd edycji katalogu.' });
  }
});

app.delete('/api/sounds/folders/:id', requireAnyPermission(['sounds_manage']), (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const folders = [...getBellFolders()];
    const idx = folders.findIndex((f) => f.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Nie znaleziono katalogu.' });
    }
    const targetFolder = folders[idx];
    const deleteSounds = req.body?.deleteSounds === true || req.query?.deleteSounds === 'true';

    folders.splice(idx, 1);
    config.bellFolders = folders;

    let affectedCount = 0;
    if (deleteSounds) {
      const kept: SoundTrack[] = [];
      for (const s of customSounds) {
        if (s.folderId === id) {
          affectedCount++;
          if (s.filename) {
            const p = path.resolve(SOUNDS_DIR, path.basename(s.filename));
            if (p.startsWith(SOUNDS_DIR + path.sep) && fs.existsSync(p)) {
              try {
                fs.unlinkSync(p);
              } catch {}
            }
          }
        } else {
          kept.push(s);
        }
      }
      customSounds = kept;
      fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
      cleanupInvalidRandomizerAssignments();
    } else {
      customSounds = customSounds.map((s) => {
        if (s.folderId === id) {
          affectedCount++;
          return { ...s, folderId: null };
        }
        return s;
      });
      if (affectedCount > 0) {
        fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
      }
    }

    if (config.bellRandomizer?.sourceFolderId === id) {
      config.bellRandomizer = {
        ...getBellRandomizerConfig(),
        sourceFolderId: null,
      };
    }

    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

    appendHistoryEvent({
      idPrefix: 'fld_del',
      bellType: deleteSounds ? 'file_delete' : 'settings_change',
      title: `Usunięto katalog dzwonków: ${targetFolder.name}`,
      soundName: targetFolder.name,
      status: 'simulated',
      details: deleteSounds
        ? `Usunięto również ${affectedCount} plików z katalogu`
        : `Przeniesiono ${affectedCount} plików do kategorii Bez katalogu`,
      username: getRequestActor(req),
    });

    res.json({ success: true, folders, affectedCount, deleteSounds });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Błąd usuwania katalogu.' });
  }
});

app.patch('/api/sounds/:id/folder', requireAnyPermission(['sounds_manage']), (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const idx = customSounds.findIndex((s) => s.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Nie znaleziono własnego dźwięku.' });
    }
    const rawFolderId = req.body?.folderId;
    let nextFolderId: string | null = null;
    if (typeof rawFolderId === 'string' && rawFolderId.trim() && rawFolderId.trim() !== '__uncategorized__') {
      const valid = resolveValidBellFolderId(rawFolderId);
      if (!valid) {
        return res.status(400).json({ success: false, error: 'Wybrany katalog nie istnieje.' });
      }
      nextFolderId = valid;
    }
    customSounds[idx] = {
      ...customSounds[idx],
      folderId: nextFolderId,
    };
    fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));

    appendHistoryEvent({
      idPrefix: 'snd_fld',
      bellType: 'user_action',
      title: `Przeniesiono dzwonek do katalogu: ${findBellFolderNameById(nextFolderId)}`,
      soundName: customSounds[idx].name,
      status: 'simulated',
      details: `Dźwięk: ${customSounds[idx].name} → Katalog: ${findBellFolderNameById(nextFolderId)}`,
      username: getRequestActor(req),
    });

    res.json({ success: true, sound: customSounds[idx] });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Błąd przypisania katalogu.' });
  }
});

// 6. Upload custom sound (Protected, supports bell folder & optional audio trimming)
const ALLOWED_UPLOAD_AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac']);
const MAX_UPLOAD_AUDIO_BYTES = 25 * 1024 * 1024;

app.post('/api/sounds/upload', requireAnyPermission(['sounds_manage']), async (req: Request, res: Response) => {
  let tmpInputPath: string | null = null;
  try {
    const {
      name,
      musicalKey = 'Własny',
      description = 'Własne nagranie szkolne',
      base64Data,
      filename,
      folderId,
      trimStartSeconds,
      trimEndSeconds,
      fadeOut = false,
    } = req.body || {};

    if (typeof name !== 'string' || !name.trim() || typeof base64Data !== 'string' || !base64Data.trim()) {
      return res.status(400).json({ error: 'Brak nazwy lub danych pliku' });
    }

    const cleanName = name.trim().slice(0, 120);
    const cleanDesc =
      typeof description === 'string' && description.trim()
        ? description.trim().slice(0, 250)
        : 'Własne nagranie szkolne';
    const cleanMusicalKey =
      typeof musicalKey === 'string' && musicalKey.trim() ? musicalKey.trim().slice(0, 60) : 'Własny';

    const rawExt = path.extname(typeof filename === 'string' ? filename : '.mp3').toLowerCase();
    const safeExt = ALLOWED_UPLOAD_AUDIO_EXTS.has(rawExt) ? rawExt : '.mp3';

    let resolvedFolderId: string | null = null;
    if (typeof folderId === 'string' && folderId.trim() && folderId.trim() !== '__uncategorized__') {
      resolvedFolderId = resolveValidBellFolderId(folderId);
      if (!resolvedFolderId) {
        return res.status(400).json({ error: 'Wybrany katalog dzwonków nie istnieje.' });
      }
    }

    // Remove data:...;base64, header if present (handles audio/mpeg, audio/x-wav, audio/mp4, etc.)
    const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0) {
      return res.status(400).json({ error: 'Przesłany plik audio jest pusty.' });
    }
    if (buffer.length > MAX_UPLOAD_AUDIO_BYTES) {
      return res.status(413).json({ error: 'Plik audio przekracza limit 25 MB.' });
    }

    const id = `custom_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const targetFileName = `${id}${safeExt}`;
    const targetPath = path.resolve(SOUNDS_DIR, targetFileName);
    if (!targetPath.startsWith(SOUNDS_DIR + path.sep)) {
      return res.status(400).json({ error: 'Nieprawidłowa ścieżka zapisu pliku.' });
    }

    tmpInputPath = path.resolve(SOUNDS_DIR, `.tmp_upload_${id}${safeExt}`);
    fs.writeFileSync(tmpInputPath, buffer);

    const probedInputDuration = await probeAudioDurationSecondsAsync(tmpInputPath);
    const hasTrimStart = trimStartSeconds !== undefined && trimStartSeconds !== null;
    const hasTrimEnd = trimEndSeconds !== undefined && trimEndSeconds !== null;
    const wantsTrim = hasTrimStart || hasTrimEnd || Boolean(fadeOut);

    let trimStartVal: number | undefined;
    let trimEndVal: number | undefined;
    let needsTrimReencode = false;
    let trimInfoText = '';

    if (wantsTrim) {
      const startSec = hasTrimStart ? Number(trimStartSeconds) : 0;
      const fallbackEnd = probedInputDuration > 0 ? probedInputDuration : 0;
      const endSec = hasTrimEnd ? Number(trimEndSeconds) : fallbackEnd;

      if (!Number.isFinite(startSec) || startSec < 0) {
        return res.status(400).json({ error: 'Nieprawidłowy czas początku przycięcia.' });
      }
      if (!Number.isFinite(endSec) || endSec <= startSec) {
        return res.status(400).json({ error: 'Czas końca przycięcia musi być większy od początku.' });
      }
      if (endSec - startSec < 0.3) {
        return res.status(400).json({ error: 'Przycięty fragment dzwonka musi trwać co najmniej 0.3 s.' });
      }
      const clampedEnd =
        probedInputDuration > 0 ? Math.min(endSec, probedInputDuration + 0.05) : endSec;

      needsTrimReencode =
        startSec > 0.05 ||
        (probedInputDuration > 0 && clampedEnd < probedInputDuration - 0.05) ||
        Boolean(fadeOut);

      if (needsTrimReencode) {
        trimStartVal = startSec;
        trimEndVal = clampedEnd;
        trimInfoText = ` | Przycięto: ${startSec.toFixed(2)}s–${clampedEnd.toFixed(2)}s${fadeOut ? ' (wyciszenie końca)' : ''}`;
      }
    }

    const shouldNormalize = isAudioNormalizationEnabled();
    const targetLufs = getAudioNormalizationTargetLufs();
    const normOutcome = await normalizeAndProcessAudioFileAsync({
      inputPath: tmpInputPath,
      outputPath: targetPath,
      targetExt: safeExt,
      targetLufs,
      normalize: shouldNormalize,
      trimStartSec: needsTrimReencode ? trimStartVal : undefined,
      trimEndSec: needsTrimReencode ? trimEndVal : undefined,
      fadeOut: needsTrimReencode ? Boolean(fadeOut) : false,
    });

    const finalDuration = (await probeAudioDurationSecondsAsync(targetPath)) || 4.0;
    const finalSizeBytes = fs.existsSync(targetPath) ? fs.statSync(targetPath).size : buffer.length;

    const normInfoText = normOutcome.normalized
      ? ` | Głośność: ${
          typeof normOutcome.originalLufs === 'number' ? `${normOutcome.originalLufs.toFixed(1)} → ` : ''
        }${normOutcome.normalizedLufs ?? targetLufs} LUFS`
      : '';

    const newSound: SoundTrack = {
      id,
      name: cleanName,
      category: 'custom',
      description: cleanDesc,
      musicalKey: cleanMusicalKey,
      durationSeconds: finalDuration,
      tags: [
        'własny',
        'plik szkolny',
        ...(trimInfoText ? ['przycięty'] : []),
        ...(normOutcome.normalized ? [`${targetLufs} LUFS`] : []),
      ],
      filename: targetFileName,
      fileUrl: `/sounds/${targetFileName}`,
      isCustom: true,
      sizeBytes: finalSizeBytes,
      folderId: resolvedFolderId,
      isNormalized: normOutcome.normalized,
      ...(normOutcome.normalized
        ? {
            normalizedLufs: normOutcome.normalizedLufs ?? targetLufs,
            originalLufs: normOutcome.originalLufs,
            normalizedAt: new Date().toISOString(),
          }
        : {}),
    };

    customSounds.push(newSound);
    fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));

    appendHistoryEvent({
      idPrefix: 'snd_add',
      bellType: 'file_add',
      title: `Dodano plik dźwiękowy: ${cleanName}`,
      soundName: filename ? path.basename(filename) : targetFileName,
      status: 'simulated',
      details: `Zapisano jako: ${targetFileName} (${Math.max(1, Math.round(finalSizeBytes / 1024))} KB, ${finalDuration.toFixed(1)}s) · Katalog: ${findBellFolderNameById(resolvedFolderId)}${trimInfoText}${normInfoText}`,
      username: getRequestActor(req),
    });

    res.json({ success: true, sound: newSound });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Błąd wgrywania pliku audio.' });
  } finally {
    if (tmpInputPath && fs.existsSync(tmpInputPath)) {
      try {
        fs.unlinkSync(tmpInputPath);
      } catch {}
    }
  }
});

// 6a. Batch / single loudness normalization endpoints (Protected)
app.post(
  '/api/sounds/normalize-all',
  requireAnyPermission(['sounds_manage', 'volume_edit']),
  async (req: Request, res: Response) => {
    try {
      if (!hasFfmpegTools()) {
        return res.status(503).json({
          success: false,
          error: 'Brak narzędzi ffmpeg/ffprobe w systemie — zainstaluj pakiet ffmpeg.',
        });
      }
      const force = Boolean(req.body?.force);
      const summary = await normalizeAllSoundsBatchAsync(force);
      if (summary.normalizedCount > 0) {
        appendHistoryEvent({
          idPrefix: 'norm_all',
          bellType: 'settings_change',
          title: `Wyrównano głośność ${summary.normalizedCount} dzwonków do ${summary.targetLufs} LUFS`,
          soundName: `${summary.total} plików w bazie`,
          status: 'simulated',
          details: `Znormalizowano: ${summary.normalizedCount}, już zgodne: ${summary.skippedCount}, błędy: ${summary.failedCount}`,
          username: getRequestActor(req),
        });
      }
      res.json({
        success: true,
        ...summary,
        custom: customSounds,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Nie udało się znormalizować dźwięków.',
      });
    }
  }
);

app.post(
  '/api/sounds/:id/normalize',
  requireAnyPermission(['sounds_manage', 'volume_edit']),
  async (req: Request, res: Response) => {
    try {
      if (!hasFfmpegTools()) {
        return res.status(503).json({
          success: false,
          error: 'Brak narzędzi ffmpeg/ffprobe w systemie.',
        });
      }
      const { id } = req.params;
      if (PRESET_SOUNDS.some((p) => p.id === id)) {
        await ensurePresetSoundsNormalizedAsync(true);
        return res.json({ success: true, normalized: true, targetLufs: getAudioNormalizationTargetLufs() });
      }
      const custom = customSounds.find((s) => s.id === id);
      if (!custom) {
        return res.status(404).json({ success: false, error: 'Nie znaleziono dźwięku.' });
      }
      const changed = await normalizeInPlaceCustomSoundAsync(id, true);
      const updated = customSounds.find((s) => s.id === id);
      res.json({
        success: true,
        changed,
        sound: updated,
        targetLufs: getAudioNormalizationTargetLufs(),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Błąd normalizacji dźwięku.' });
    }
  }
);

// 7. Delete custom sound (Protected)
app.delete('/api/sounds/:id', requireAnyPermission(['sounds_manage']), (req: Request, res: Response) => {
  const { id } = req.params;
  const idx = customSounds.findIndex((s) => s.id === id);
  if (idx !== -1) {
    const sound = customSounds[idx];
    if (sound.filename) {
      const p = path.resolve(SOUNDS_DIR, path.basename(sound.filename));
      if (p.startsWith(SOUNDS_DIR + path.sep) && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {}
      }
    }
    customSounds.splice(idx, 1);
    fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
    cleanupInvalidRandomizerAssignments();
    appendHistoryEvent({
      idPrefix: 'snd_del',
      bellType: 'file_delete',
      title: `Usunięto plik dźwiękowy: ${sound.name}`,
      soundName: sound.filename || sound.id,
      status: 'simulated',
      details: `ID dźwięku: ${sound.id}`,
      username: getRequestActor(req),
    });
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'Nie znaleziono pliku' });
});

// 7a. TV Slideshow Media Upload & Delete (Images & PDFs with magic-byte verification)
const ALLOWED_TV_MEDIA_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.pdf']);
const MAX_TV_MEDIA_BYTES = 35 * 1024 * 1024; // 35 MB decoded

function matchesTvMediaMagicBytes(ext: string, buf: Buffer): boolean {
  if (buf.length < 4) return false;
  if (ext === '.pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (ext === '.png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.gif') {
    const hdr = buf.subarray(0, 4).toString('ascii');
    return hdr === 'GIF8';
  }
  if (ext === '.webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

app.post('/api/tv-show/upload', requireAnyPermission(['tv_show_edit', 'volume_edit']), (req: Request, res: Response) => {
  try {
    const { base64Data, filename, pageCount } = req.body || {};
    if (typeof base64Data !== 'string' || typeof filename !== 'string' || !base64Data.trim()) {
      return res.status(400).json({ success: false, error: 'Brak danych pliku lub nazwy pliku.' });
    }

    const ext = path.extname(filename).toLowerCase();
    if (!ALLOWED_TV_MEDIA_EXTS.has(ext)) {
      return res.status(400).json({
        success: false,
        error: 'Nieobsługiwany format pliku. Dozwolone: JPG, PNG, WEBP, GIF oraz PDF.',
      });
    }

    const cleanBase64 = base64Data.replace(/^data:[^;]+;base64,/i, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0) {
      return res.status(400).json({ success: false, error: 'Przesłany plik jest pusty.' });
    }
    if (buffer.length > MAX_TV_MEDIA_BYTES) {
      return res.status(400).json({
        success: false,
        error: 'Plik przekracza maksymalny rozmiar 35 MB.',
      });
    }

    if (!matchesTvMediaMagicBytes(ext, buffer)) {
      return res.status(400).json({
        success: false,
        error: 'Zawartość pliku nie odpowiada wybranemu formatowi obrazu ani dokumentowi PDF.',
      });
    }

    const targetFilename = `tv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const targetPath = path.resolve(TV_MEDIA_DIR, targetFilename);
    if (!targetPath.startsWith(TV_MEDIA_DIR + path.sep)) {
      return res.status(400).json({ success: false, error: 'Nieprawidłowa ścieżka docelowa.' });
    }

    fs.writeFileSync(targetPath, buffer);

    const isPdf = ext === '.pdf';
    const parsedPages = Number(pageCount);
    const resolvedPageCount = isPdf
      ? Number.isFinite(parsedPages)
        ? Math.min(500, Math.max(1, Math.round(parsedPages)))
        : 1
      : undefined;

    appendHistoryEvent({
      idPrefix: 'tv_add',
      bellType: 'file_add',
      title: isPdf ? 'Dodano dokument PDF do pokazu TV' : 'Dodano grafikę do pokazu TV',
      soundName: path.basename(filename),
      status: 'simulated',
      details: `Plik serwera: ${targetFilename} (${Math.max(1, Math.round(buffer.length / 1024))} KB${isPdf && resolvedPageCount ? `, ${resolvedPageCount} str.` : ''})`,
      username: getRequestActor(req),
    });

    res.json({
      success: true,
      filename: targetFilename,
      mediaUrl: `/tv-media/${targetFilename}`,
      type: isPdf ? 'pdf' : 'image',
      sizeBytes: buffer.length,
      ...(isPdf ? { pageCount: resolvedPageCount } : {}),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Błąd zapisu pliku pokazu TV.' });
  }
});

app.delete('/api/tv-show/media/:filename', requireAnyPermission(['tv_show_edit', 'volume_edit']), (req: Request, res: Response) => {
  const safeBase = path.basename(req.params.filename || '');
  if (!safeBase || !/^[a-zA-Z0-9._-]+$/.test(safeBase)) {
    return res.status(400).json({ success: false, error: 'Nieprawidłowa nazwa pliku.' });
  }
  const stillUsed = collectTvMediaFilenames(config.tvSlideshow).has(safeBase);
  if (stillUsed) {
    return res.json({ success: true, skipped: true });
  }
  const targetPath = path.resolve(TV_MEDIA_DIR, safeBase);
  let deleted = false;
  if (targetPath.startsWith(TV_MEDIA_DIR + path.sep) && fs.existsSync(targetPath)) {
    try {
      fs.unlinkSync(targetPath);
      deleted = true;
    } catch {}
  }
  if (deleted) {
    appendHistoryEvent({
      idPrefix: 'tv_del',
      bellType: 'file_delete',
      title: 'Usunięto plik multimedialny pokazu TV',
      soundName: safeBase,
      status: 'simulated',
      details: 'Plik usunięty z katalogu pokazu TV',
      username: getRequestActor(req),
    });
  }
  res.json({ success: true });
});

app.post(
  '/api/tv-show/check-url',
  requireAnyPermission(['tv_show_edit', 'volume_edit']),
  async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const valid = validateHttpUrl(rawUrl);
    if (!valid) {
      return res.status(400).json({
        success: false,
        error: 'Podaj prawidłowy adres URL zaczynający się od http:// lub https://.',
      });
    }

    try {
      const { response, finalUrl } = await fetchWithSafeRedirects(valid, 5000, 3);
      void response.body?.cancel();

      const xfo = (response.headers.get('x-frame-options') || '').trim();
      const csp = response.headers.get('content-security-policy') || '';
      const faMatch = /(?:^|;)\s*frame-ancestors\s+([^;]+)/i.exec(csp);
      const frameAncestors = faMatch ? faMatch[1].trim() : '';

      let embeddable = true;
      let reason = '';

      if (xfo) {
        embeddable = false;
        reason = `Serwer docelowy blokuje osadzanie w ramce (nagłówek X-Frame-Options: ${xfo}). Przeglądarka na ekranie TV odmówi wyświetlenia tej strony.`;
      } else if (frameAncestors) {
        const tokens = frameAncestors.split(/\s+/).map((t) => t.toLowerCase());
        const allowsWildcard = tokens.includes('*');
        if (!allowsWildcard) {
          embeddable = false;
          reason = `Serwer docelowy ogranicza osadzanie polityką CSP (frame-ancestors ${frameAncestors}). Przeglądarka na ekranie TV zablokuje tę stronę.`;
        }
      } else if (response.status >= 400) {
        embeddable = false;
        reason = `Strona odpowiedziała błędem HTTP ${response.status}.`;
      }

      return res.json({
        success: true,
        checked: true,
        embeddable,
        status: response.status,
        finalUrl,
        xFrameOptions: xfo || undefined,
        frameAncestors: frameAncestors || undefined,
        reason: reason || 'Strona nie zgłasza nagłówków blokujących ramkę (iframe).',
      });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (
        msg.includes('Lokalne') ||
        msg.includes('Prywatne') ||
        msg.includes('wewnętrzne') ||
        msg.includes('lokalny')
      ) {
        return res.json({
          success: true,
          checked: false,
          embeddable: true,
          reason:
            'Adres wskazuje na sieć lokalną — automatyczna weryfikacja z serwera została pominięta; sprawdź podgląd bezpośrednio poniżej.',
        });
      }
      return res.json({
        success: true,
        checked: false,
        embeddable: false,
        reason: `Nie udało się połączyć z adresem docelowym (${msg || 'błąd sieci / limit czasu'}).`,
      });
    }
  }
);

// 7b. Remote Web Directory Browser, Downloader & Sync (Protected + SSRF/Path hardened)
const ALLOWED_REMOTE_AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac']);
const MAX_REMOTE_AUDIO_BYTES = 25 * 1024 * 1024;

function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.toLowerCase();
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return true;
    if (ip.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(ip.slice(7));
    }
    if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff')) {
      return true;
    }
    return false;
  }
  return true;
}

async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Podaj poprawny adres URL katalogu.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Nieprawidłowy format adresu URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Dozwolone są wyłącznie adresy http:// oraz https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Adres URL nie może zawierać wbudowanych danych logowania.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Lokalne i wewnętrzne adresy sieciowe są zablokowane.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Prywatne lub lokalne adresy IP są zablokowane.');
    }
    return parsed;
  }

  let resolved: { address: string; family: number }[];
  try {
    resolved = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Nie udało się rozpoznać nazwy domeny: ${host}`);
  }
  if (!resolved || resolved.length === 0) {
    throw new Error(`Brak rekordów DNS dla domeny: ${host}`);
  }
  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Domena wskazuje na adres lokalny lub prywatny, co jest zablokowane.');
    }
  }
  return parsed;
}

async function fetchWithSafeRedirects(
  urlStr: string,
  timeoutMs: number,
  maxRedirects: number = 3
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = urlStr;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safeUrl = await assertSafePublicHttpUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(safeUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'ZSMEBellController/1.0',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Serwer zwrócił przekierowanie (${response.status}) bez docelowego adresu.`);
        }
        currentUrl = new URL(location, safeUrl.toString()).toString();
        continue;
      }
      return { response, finalUrl: safeUrl.toString() };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Zbyt wiele przekierowań HTTP.');
}

function buildLocalRemoteFilename(remoteFilename: string): string {
  const baseOnly = path.basename(remoteFilename);
  const ext = path.extname(baseOnly).toLowerCase();
  const safeExt = ALLOWED_REMOTE_AUDIO_EXTS.has(ext) ? ext : '.mp3';
  const rawStem = baseOnly.slice(0, baseOnly.length - ext.length);
  const safeStem = rawStem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'bell';
  const shortHash = crypto.createHash('sha1').update(remoteFilename).digest('hex').slice(0, 6);
  return `remote_${safeStem}_${shortHash}${safeExt}`;
}

function formatRemoteFriendlyName(filename: string): string {
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  return stem.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || filename;
}

function parseRemoteBellsHtml(
  html: string,
  baseUrl: string
): Omit<RemoteBellFile, 'alreadyOnController' | 'localSoundId'>[] {
  const parsedBase = new URL(baseUrl);
  const results: Omit<RemoteBellFile, 'alreadyOnController' | 'localSoundId'>[] = [];
  const seenUrls = new Set<string>();

  const anchorRegex = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    const afterStart = match.index + match[0].length;
    const rawSlice = html.slice(afterStart, afterStart + 260);
    const stopIdx = rawSlice.search(/<a\b|<\/tr>|\r?\n/i);
    const trailingRaw = stopIdx >= 0 ? rawSlice.slice(0, stopIdx) : rawSlice;
    const trailingText = trailingRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!rawHref) continue;
    if (
      rawHref.startsWith('#') ||
      rawHref.startsWith('?') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('javascript:') ||
      rawHref.endsWith('/') ||
      rawHref === '..' ||
      rawHref === '../'
    ) {
      continue;
    }

    let resolved: URL;
    try {
      resolved = new URL(rawHref, parsedBase);
    } catch {
      continue;
    }

    if (resolved.hostname.toLowerCase() !== parsedBase.hostname.toLowerCase()) {
      continue;
    }

    const lastSeg = resolved.pathname.split('/').filter(Boolean).pop();
    if (!lastSeg) continue;

    let decodedFilename = lastSeg;
    try {
      decodedFilename = decodeURIComponent(lastSeg);
    } catch {}

    const ext = path.extname(decodedFilename).toLowerCase();
    if (!ALLOWED_REMOTE_AUDIO_EXTS.has(ext)) {
      continue;
    }

    const resolvedStr = resolved.toString();
    if (seenUrls.has(resolvedStr)) continue;
    seenUrls.add(resolvedStr);

    const dateMatch = trailingText.match(/\b(\d{4}-\d{2}-\d{2}|\d{2}-[A-Za-z]{3}-\d{4})\b/);
    const withoutDateAndTime = trailingText
      .replace(/\b\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?\b/g, ' ')
      .replace(/\b\d{2}-[A-Za-z]{3}-\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?\b/g, ' ')
      .replace(/\b\d{2}:\d{2}(?::\d{2})?\b/g, ' ');
    const sizeMatch = withoutDateAndTime.match(/\b(\d+(?:[.,]\d+)?\s*[KMG]i?B?|\d{4,})\b/i);

    results.push({
      filename: decodedFilename,
      name: formatRemoteFriendlyName(decodedFilename),
      url: resolvedStr,
      ext: ext.slice(1).toUpperCase(),
      sizeLabel: sizeMatch ? sizeMatch[1] : undefined,
      modifiedAt: dateMatch ? dateMatch[1] : undefined,
    });
  }

  return results.sort((a, b) => a.filename.localeCompare(b.filename, 'pl'));
}

function normalizeRemoteDirectoryUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  if (!parsed.pathname.endsWith('/') && !parsed.search && !parsed.hash) {
    const lastSeg = parsed.pathname.split('/').filter(Boolean).pop() || '';
    if (!lastSeg.includes('.')) {
      parsed.pathname = `${parsed.pathname}/`;
    }
  }
  return parsed.toString();
}

async function scanRemoteBellsDirectory(rawUrl: string): Promise<RemoteBellScanResult> {
  const normalizedInput = normalizeRemoteDirectoryUrl(rawUrl);
  const { response, finalUrl } = await fetchWithSafeRedirects(normalizedInput, 15000);
  if (!response.ok) {
    if (response.status === 403) {
      throw new Error(
        'Serwer zdalny zwrócił kod HTTP 403 (brak uprawnień do listowania katalogu – włącz autoindex np. Options +Indexes na serwerze WWW lub utwórz plik index.html / index.json).'
      );
    }
    throw new Error(`Serwer zdalny zwrócił kod HTTP ${response.status}.`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html') && !contentType.includes('text/plain') && !contentType.includes('application/json')) {
    throw new Error(`Podany adres nie zwraca listy katalogu (${contentType || 'nieznany typ'}).`);
  }

  const bodyText = await response.text();
  if (bodyText.length > 2 * 1024 * 1024) {
    throw new Error('Odpowiedź katalogu internetowego jest zbyt duża.');
  }

  let parsedFiles: Omit<RemoteBellFile, 'alreadyOnController' | 'localSoundId'>[] = [];
  if (contentType.includes('application/json')) {
    try {
      const json = JSON.parse(bodyText);
      const list = Array.isArray(json) ? json : Array.isArray(json?.files) ? json.files : [];
      for (const entry of list) {
        const fname = typeof entry === 'string' ? entry : typeof entry?.filename === 'string' ? entry.filename : entry?.name;
        if (typeof fname !== 'string') continue;
        const ext = path.extname(fname).toLowerCase();
        if (!ALLOWED_REMOTE_AUDIO_EXTS.has(ext)) continue;
        const absUrl = new URL(fname, finalUrl).toString();
        parsedFiles.push({
          filename: path.basename(fname),
          name: formatRemoteFriendlyName(path.basename(fname)),
          url: absUrl,
          ext: ext.slice(1).toUpperCase(),
          sizeLabel: typeof entry?.size === 'string' ? entry.size : undefined,
        });
      }
    } catch {
      parsedFiles = [];
    }
  } else {
    parsedFiles = parseRemoteBellsHtml(bodyText, finalUrl);
  }

  const remoteFilenameSet = new Set(parsedFiles.map((f) => f.filename.toLowerCase()));
  const files: RemoteBellFile[] = parsedFiles.map((f) => {
    const targetLocalFilename = buildLocalRemoteFilename(f.filename);
    const localMatch = customSounds.find(
      (s) =>
        s.remoteFilename?.toLowerCase() === f.filename.toLowerCase() ||
        s.remoteUrl === f.url ||
        s.filename?.toLowerCase() === targetLocalFilename.toLowerCase()
    );
    return {
      ...f,
      alreadyOnController: Boolean(localMatch),
      localSoundId: localMatch?.id,
    };
  });

  const staleLocalSynced = customSounds
    .filter((s) => {
      if (!s.syncedFromRemote) return false;
      const key = (s.remoteFilename || s.filename || '').toLowerCase();
      return !remoteFilenameSet.has(key);
    })
    .map((s) => ({
      id: s.id,
      name: s.name,
      filename: s.filename || '',
      remoteFilename: s.remoteFilename,
    }));

  return {
    directoryUrl: finalUrl,
    scannedAt: new Date().toISOString(),
    files,
    staleLocalSynced,
  };
}

async function downloadSingleRemoteBell(
  fileUrl: string,
  remoteFilenameInput?: string,
  folderId?: string | null
): Promise<{ status: 'added' | 'updated'; sound: SoundTrack }> {
  const safeUrlObj = await assertSafePublicHttpUrl(fileUrl);
  const rawName = remoteFilenameInput
    ? path.basename(remoteFilenameInput)
    : decodeURIComponent(safeUrlObj.pathname.split('/').filter(Boolean).pop() || 'bell.mp3');
  const ext = path.extname(rawName).toLowerCase();
  if (!ALLOWED_REMOTE_AUDIO_EXTS.has(ext)) {
    throw new Error(`Nieobsługiwane rozszerzenie pliku audio: ${rawName}`);
  }

  const { response } = await fetchWithSafeRedirects(safeUrlObj.toString(), 25000);
  if (!response.ok) {
    throw new Error(`Błąd pobierania ${rawName}: HTTP ${response.status}`);
  }
  const respContentType = (response.headers.get('content-type') || '').toLowerCase();
  if (respContentType.includes('text/html')) {
    throw new Error(`Plik ${rawName} zwrócił stronę HTML zamiast strumienia audio.`);
  }

  const contentLen = Number(response.headers.get('content-length') || 0);
  if (contentLen > MAX_REMOTE_AUDIO_BYTES) {
    throw new Error(`Plik ${rawName} przekracza limit 25 MB.`);
  }

  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.length === 0) {
    throw new Error(`Pobrany plik ${rawName} jest pusty.`);
  }
  if (buf.length > MAX_REMOTE_AUDIO_BYTES) {
    throw new Error(`Plik ${rawName} przekracza limit 25 MB.`);
  }

  const targetFileName = buildLocalRemoteFilename(rawName);
  const targetPath = path.resolve(SOUNDS_DIR, targetFileName);
  if (!targetPath.startsWith(SOUNDS_DIR + path.sep)) {
    throw new Error('Nieprawidłowa docelowa ścieżka pliku.');
  }

  const tmpDlPath = path.resolve(
    SOUNDS_DIR,
    `.tmp_remote_${crypto.randomBytes(4).toString('hex')}${ext}`
  );
  const shouldNormalize = isAudioNormalizationEnabled();
  const targetLufs = getAudioNormalizationTargetLufs();
  let normOutcome: {
    normalized: boolean;
    skippedReencode: boolean;
    originalLufs?: number;
    normalizedLufs?: number;
  } = { normalized: false, skippedReencode: true };

  try {
    fs.writeFileSync(tmpDlPath, buf);
    if (shouldNormalize && hasFfmpegTools()) {
      normOutcome = await normalizeAndProcessAudioFileAsync({
        inputPath: tmpDlPath,
        outputPath: targetPath,
        targetExt: ext,
        targetLufs,
        normalize: true,
      });
    } else {
      fs.copyFileSync(tmpDlPath, targetPath);
    }
  } finally {
    if (fs.existsSync(tmpDlPath)) {
      try {
        fs.unlinkSync(tmpDlPath);
      } catch {}
    }
  }

  const finalSizeBytes = fs.existsSync(targetPath) ? fs.statSync(targetPath).size : buf.length;
  const probedDuration = (await probeAudioDurationSecondsAsync(targetPath)) || 4.0;
  const validFolderId = resolveValidBellFolderId(folderId);

  const existingIdx = customSounds.findIndex(
    (s) =>
      s.remoteFilename?.toLowerCase() === rawName.toLowerCase() ||
      s.filename?.toLowerCase() === targetFileName.toLowerCase()
  );

  if (existingIdx !== -1) {
    const existing = customSounds[existingIdx];
    const updatedSound: SoundTrack = {
      ...existing,
      name: existing.name || formatRemoteFriendlyName(rawName),
      filename: targetFileName,
      fileUrl: `/sounds/${targetFileName}`,
      remoteUrl: safeUrlObj.toString(),
      remoteFilename: rawName,
      syncedFromRemote: true,
      sizeBytes: finalSizeBytes,
      durationSeconds: probedDuration,
      isNormalized: normOutcome.normalized,
      ...(normOutcome.normalized
        ? {
            normalizedLufs: normOutcome.normalizedLufs ?? targetLufs,
            originalLufs: normOutcome.originalLufs,
            normalizedAt: new Date().toISOString(),
          }
        : {}),
      ...(folderId !== undefined ? { folderId: validFolderId } : {}),
    };
    customSounds[existingIdx] = updatedSound;
    fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
    return { status: 'updated', sound: updatedSound };
  }

  const id = `remote_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const newSound: SoundTrack = {
    id,
    name: formatRemoteFriendlyName(rawName),
    category: 'custom',
    description: `Pobrany z katalogu WWW (${safeUrlObj.hostname})`,
    musicalKey: `Katalog WWW (${ext.slice(1).toUpperCase()})`,
    durationSeconds: probedDuration,
    tags: [
      'katalog WWW',
      ext.slice(1).toUpperCase(),
      ...(normOutcome.normalized ? [`${targetLufs} LUFS`] : []),
    ],
    filename: targetFileName,
    fileUrl: `/sounds/${targetFileName}`,
    isCustom: true,
    syncedFromRemote: true,
    remoteUrl: safeUrlObj.toString(),
    remoteFilename: rawName,
    sizeBytes: finalSizeBytes,
    folderId: validFolderId,
    isNormalized: normOutcome.normalized,
    ...(normOutcome.normalized
      ? {
          normalizedLufs: normOutcome.normalizedLufs ?? targetLufs,
          originalLufs: normOutcome.originalLufs,
          normalizedAt: new Date().toISOString(),
        }
      : {}),
  };
  customSounds.push(newSound);
  fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
  return { status: 'added', sound: newSound };
}

app.post('/api/sounds/remote/scan', requireAnyPermission(['sounds_manage']), async (req: Request, res: Response) => {
  try {
    const rawUrl =
      typeof req.body?.url === 'string' && req.body.url.trim()
        ? req.body.url.trim()
        : config.remoteBellsUrl || DEFAULT_REMOTE_BELLS_URL;

    const safeNormalized = normalizeRemoteDirectoryUrl(rawUrl);
    await assertSafePublicHttpUrl(safeNormalized);
    if (config.remoteBellsUrl !== safeNormalized) {
      config.remoteBellsUrl = safeNormalized;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    }

    const result = await scanRemoteBellsDirectory(safeNormalized);
    if (config.remoteBellsUrl !== result.directoryUrl) {
      config.remoteBellsUrl = result.directoryUrl;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    }
    res.json({ success: true, result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message || 'Nie udało się odczytać katalogu internetowego.' });
  }
});

app.get('/api/sounds/remote/preview', requireAnyPermission(['sounds_manage']), async (req: Request, res: Response) => {
  try {
    const rawUrl = typeof req.query?.url === 'string' ? req.query.url : '';
    const safeUrl = await assertSafePublicHttpUrl(rawUrl);
    const ext = path.extname(safeUrl.pathname).toLowerCase();
    if (!ALLOWED_REMOTE_AUDIO_EXTS.has(ext)) {
      return res.status(400).json({ error: 'Nieobsługiwany typ pliku audio.' });
    }
    const { response } = await fetchWithSafeRedirects(safeUrl.toString(), 15000);
    if (!response.ok) {
      return res.status(502).json({ error: `Błąd pobierania podglądu: HTTP ${response.status}` });
    }
    const contentLen = Number(response.headers.get('content-length') || 0);
    if (contentLen > MAX_REMOTE_AUDIO_BYTES) {
      return res.status(413).json({ error: 'Plik przekracza limit 25 MB.' });
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > MAX_REMOTE_AUDIO_BYTES) {
      return res.status(413).json({ error: 'Plik przekracza limit 25 MB.' });
    }
    const mimeMap: Record<string, string> = {
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
      '.flac': 'audio/flac',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
    };
    res.setHeader('Content-Type', mimeMap[ext] || 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Nie udało się odsłuchać pliku zdalnego.' });
  }
});

app.post('/api/sounds/remote/download', requireAnyPermission(['sounds_manage']), async (req: Request, res: Response) => {
  try {
    const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
    if (rawFiles.length === 0) {
      return res.status(400).json({ success: false, error: 'Nie zaznaczono żadnego pliku do pobrania.' });
    }
    if (rawFiles.length > 200) {
      return res.status(400).json({ success: false, error: 'Jednorazowo można pobrać maksymalnie 200 plików.' });
    }

    let added = 0;
    let updated = 0;
    const downloadedNames: string[] = [];
    const failed: { filename: string; error: string }[] = [];

    const targetFolderId =
      req.body?.folderId !== undefined ? resolveValidBellFolderId(req.body.folderId) : undefined;

    for (const item of rawFiles) {
      const fileUrl = typeof item?.url === 'string' ? item.url : '';
      const filename = typeof item?.filename === 'string' ? item.filename : fileUrl;
      try {
        const outcome = await downloadSingleRemoteBell(fileUrl, filename, targetFolderId);
        if (outcome.status === 'added') added++;
        else updated++;
        downloadedNames.push(outcome.sound?.name || path.basename(filename));
      } catch (err: any) {
        failed.push({ filename: String(filename), error: err.message || 'Błąd pobierania' });
      }
    }

    if (added > 0 || updated > 0) {
      appendHistoryEvent({
        idPrefix: 'rem_dl',
        bellType: 'file_add',
        title: `Pobrano dzwonki z katalogu WWW (${added} nowych, ${updated} zaktualiz.)`,
        soundName: downloadedNames.slice(0, 3).join(', ') + (downloadedNames.length > 3 ? ` (+${downloadedNames.length - 3})` : ''),
        status: 'simulated',
        details: downloadedNames.join(', '),
        username: getRequestActor(req),
      });
    }

    const scanUrl =
      typeof req.body?.directoryUrl === 'string' && req.body.directoryUrl.trim()
        ? req.body.directoryUrl.trim()
        : config.remoteBellsUrl || DEFAULT_REMOTE_BELLS_URL;
    let scanResult: RemoteBellScanResult | null = null;
    try {
      scanResult = await scanRemoteBellsDirectory(scanUrl);
    } catch {}

    res.json({
      success: added > 0 || updated > 0 || failed.length === 0,
      added,
      updated,
      failed,
      scanResult,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Błąd pobierania dzwonków.' });
  }
});

app.post('/api/sounds/remote/sync', requireAnyPermission(['sounds_manage']), async (req: Request, res: Response) => {
  try {
    const rawUrl =
      typeof req.body?.directoryUrl === 'string' && req.body.directoryUrl.trim()
        ? req.body.directoryUrl.trim()
        : config.remoteBellsUrl || DEFAULT_REMOTE_BELLS_URL;
    const removeStale = req.body?.removeStale !== false;

    const safeNormalized = normalizeRemoteDirectoryUrl(rawUrl);
    await assertSafePublicHttpUrl(safeNormalized);
    if (config.remoteBellsUrl !== safeNormalized) {
      config.remoteBellsUrl = safeNormalized;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    }

    const initialScan = await scanRemoteBellsDirectory(safeNormalized);
    if (config.remoteBellsUrl !== initialScan.directoryUrl) {
      config.remoteBellsUrl = initialScan.directoryUrl;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    }

    let added = 0;
    let skippedExisting = 0;
    let removed = 0;
    const addedNames: string[] = [];
    const removedNames: string[] = [];
    const failed: { filename: string; error: string }[] = [];

    const targetFolderId =
      req.body?.folderId !== undefined ? resolveValidBellFolderId(req.body.folderId) : undefined;

    for (const file of initialScan.files) {
      if (file.alreadyOnController) {
        skippedExisting++;
        continue;
      }
      try {
        await downloadSingleRemoteBell(file.url, file.filename, targetFolderId);
        added++;
        addedNames.push(file.filename);
      } catch (err: any) {
        failed.push({ filename: file.filename, error: err.message || 'Błąd pobierania' });
      }
    }

    if (removeStale && initialScan.staleLocalSynced.length > 0) {
      const staleIds = new Set(initialScan.staleLocalSynced.map((s) => s.id));
      for (const stale of initialScan.staleLocalSynced) {
        removedNames.push(stale.name || stale.filename);
        if (stale.filename) {
          const p = path.resolve(SOUNDS_DIR, path.basename(stale.filename));
          if (p.startsWith(SOUNDS_DIR + path.sep) && fs.existsSync(p)) {
            try {
              fs.unlinkSync(p);
            } catch {}
          }
        }
      }
      const beforeCount = customSounds.length;
      customSounds = customSounds.filter((s) => !staleIds.has(s.id));
      removed = beforeCount - customSounds.length;
      fs.writeFileSync(CUSTOM_SOUNDS_FILE, JSON.stringify(customSounds, null, 2));
      cleanupInvalidRandomizerAssignments();
    }

    const actorUsername = getRequestActor(req);
    if (added > 0) {
      appendHistoryEvent({
        idPrefix: 'rem_sync_add',
        bellType: 'file_add',
        title: `Synchronizacja katalogu WWW: dodano ${added} plików`,
        soundName: addedNames.slice(0, 3).join(', ') + (addedNames.length > 3 ? ` (+${addedNames.length - 3})` : ''),
        status: 'simulated',
        details: addedNames.join(', '),
        username: actorUsername,
      });
    }
    if (removed > 0) {
      appendHistoryEvent({
        idPrefix: 'rem_sync_del',
        bellType: 'file_delete',
        title: `Synchronizacja katalogu WWW: usunięto ${removed} nieaktualnych plików`,
        soundName: removedNames.slice(0, 3).join(', ') + (removedNames.length > 3 ? ` (+${removedNames.length - 3})` : ''),
        status: 'simulated',
        details: removedNames.join(', '),
        username: actorUsername,
      });
    }

    const updatedScan = await scanRemoteBellsDirectory(initialScan.directoryUrl);

    res.json({
      success: true,
      added,
      skippedExisting,
      removed,
      failed,
      result: updatedScan,
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message || 'Błąd synchronizacji z katalogiem WWW.' });
  }
});

// 7c. Weekly / Multi-Week Bell Randomizer Draw (Protected)
app.post(
  '/api/sounds/randomizer/draw',
  requireAnyPermission(['sounds_manage', 'schedules_edit']),
  (req: Request, res: Response) => {
    try {
      const randCfg = getBellRandomizerConfig();
      const rawScope = req.body?.scope;
      const scope: 'current' | 'next' | 'cycle' =
        rawScope === 'cycle' ? 'cycle' : rawScope === 'next' ? 'next' : 'current';
      const customWeekKey =
        typeof req.body?.weekKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.weekKey)
          ? req.body.weekKey
          : null;
      const singleDay =
        typeof req.body?.dayOfWeek === 'number' &&
        Number.isInteger(req.body.dayOfWeek) &&
        req.body.dayOfWeek >= 0 &&
        req.body.dayOfWeek <= 6
          ? req.body.dayOfWeek
          : null;

      const now = new Date();
      const currentWeekKey = getWeekMondayDateStr(now);
      const nextWeekKey = getNextWeekMondayDateStr(now);
      const noRepeatWeeks = getNoRepeatWeeks(randCfg);

      const pool = getSoundPoolForRandomizer(randCfg);
      if (pool.length === 0) {
        return res.status(400).json({
          success: false,
          error:
            randCfg.sourceMode === 'folder'
              ? !randCfg.sourceFolderId
                ? 'Wybierz konkretny katalog dzwonków w ustawieniach losowania.'
                : `Wybrany katalog dzwonków (${findBellFolderNameById(randCfg.sourceFolderId)}) jest pusty — dodaj lub przenieś do niego co najmniej jeden dźwięk.`
              : 'Brak dostępnych dzwonków w wybranej puli losowania.',
        });
      }

      const actorUsername = getRequestActor(req);

      if (scope === 'cycle' && singleDay === null) {
        const startMondayKey = req.body?.startFrom === 'next' ? nextWeekKey : currentWeekKey;
        const { workingAssignments, drawnWeekKeys } = drawCycleAssignments(
          randCfg,
          startMondayKey,
          noRepeatWeeks
        );
        randCfg.weekAssignments = pruneOldWeekAssignments(
          workingAssignments,
          currentWeekKey,
          noRepeatWeeks
        );
        randCfg.lastDrawnAt = now.toISOString();
        config.bellRandomizer = randCfg;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

        const totalSlots = drawnWeekKeys.reduce(
          (acc, wk) => acc + Object.keys(randCfg.weekAssignments[wk] || {}).length,
          0
        );
        const firstWeekSummary = Object.entries(randCfg.weekAssignments[drawnWeekKeys[0]] || {})
          .map(([d, sid]) => `${RANDOMIZER_DAY_NAMES[Number(d)] || d}: ${findSoundNameById(sid)}`)
          .join(', ');

        appendHistoryEvent({
          idPrefix: 'draw',
          timestamp: now,
          bellType: 'bell_draw',
          title: `Wylosowano harmonogram na ${noRepeatWeeks} tyg. bez powtórzeń (od ${startMondayKey})`,
          soundName: `${drawnWeekKeys.length} tyg. (${totalSlots} dni)`,
          status: 'simulated',
          details: `Pierwszy tydzień (${drawnWeekKeys[0]}): ${firstWeekSummary}`,
          username: actorUsername,
        });

        return res.json({
          success: true,
          scope: 'cycle',
          weeksCount: drawnWeekKeys.length,
          drawnWeekKeys,
          targetWeekKey: startMondayKey,
          bellRandomizer: randCfg,
        });
      }

      const targetWeekKey = customWeekKey || (scope === 'next' ? nextWeekKey : currentWeekKey);

      if (singleDay !== null) {
        const prevMap = { ...(randCfg.weekAssignments[targetWeekKey] || {}) };
        const usedOthersInWeek = new Set(
          Object.entries(prevMap)
            .filter(([d]) => Number(d) !== singleDay)
            .map(([, id]) => id)
        );
        const previousId = prevMap[singleDay] || null;
        const picked = pickSoundWithNoRepeatWindow(
          pool,
          randCfg,
          targetWeekKey,
          randCfg.weekAssignments,
          usedOthersInWeek,
          previousId,
          previousId
        );
        prevMap[singleDay] = picked.id;
        randCfg.weekAssignments = {
          ...randCfg.weekAssignments,
          [targetWeekKey]: prevMap,
        };
      } else {
        const freshMap = drawWeekAssignments(
          randCfg,
          undefined,
          targetWeekKey,
          randCfg.weekAssignments
        );
        randCfg.weekAssignments = {
          ...randCfg.weekAssignments,
          [targetWeekKey]: freshMap,
        };
      }

      randCfg.lastDrawnAt = now.toISOString();
      randCfg.weekAssignments = pruneOldWeekAssignments(
        randCfg.weekAssignments,
        currentWeekKey,
        noRepeatWeeks
      );
      config.bellRandomizer = randCfg;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

      const drawnMap = randCfg.weekAssignments[targetWeekKey] || {};
      const summary = Object.entries(drawnMap)
        .map(([d, sid]) => `${RANDOMIZER_DAY_NAMES[Number(d)] || d}: ${findSoundNameById(sid)}`)
        .join(', ');

      appendHistoryEvent({
        idPrefix: 'draw',
        timestamp: now,
        bellType: 'bell_draw',
        title:
          singleDay !== null
            ? `Przelosowano dzwonek na dzień: ${RANDOMIZER_DAY_NAMES[singleDay]} (${targetWeekKey})`
            : `Ręczne losowanie dzwonków (${scope === 'next' ? 'przyszły tydzień' : 'bieżący tydzień'} ${targetWeekKey})`,
        soundName:
          singleDay !== null
            ? findSoundNameById(drawnMap[singleDay])
            : `${Object.keys(drawnMap).length} dni`,
        status: 'simulated',
        details: summary,
        username: actorUsername,
      });

      res.json({
        success: true,
        scope,
        targetWeekKey,
        bellRandomizer: randCfg,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Błąd losowania dzwonków.' });
    }
  }
);

// 7d. Manual assignment / replacement of a drawn bell for a specific week and day (Protected)
app.post(
  '/api/sounds/randomizer/assign',
  requireAnyPermission(['sounds_manage', 'schedules_edit']),
  (req: Request, res: Response) => {
    try {
      const weekKey =
        typeof req.body?.weekKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.weekKey.trim())
          ? req.body.weekKey.trim()
          : '';
      const dayOfWeek = req.body?.dayOfWeek;
      const soundId =
        typeof req.body?.soundId === 'string' ? req.body.soundId.trim() : '';

      if (!weekKey) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy klucz tygodnia (YYYY-MM-DD).' });
      }
      if (
        typeof dayOfWeek !== 'number' ||
        !Number.isInteger(dayOfWeek) ||
        dayOfWeek < 0 ||
        dayOfWeek > 6
      ) {
        return res.status(400).json({ success: false, error: 'Nieprawidłowy dzień tygodnia (0-6).' });
      }
      if (!soundId || !soundExistsById(soundId)) {
        return res.status(400).json({ success: false, error: 'Wybrana melodia nie istnieje w bazie kontrolera.' });
      }

      const randCfg = getBellRandomizerConfig();
      const prevMap = { ...(randCfg.weekAssignments[weekKey] || {}) };
      const oldSoundId = prevMap[dayOfWeek];
      prevMap[dayOfWeek] = soundId;

      const now = new Date();
      const currentWeekKey = getWeekMondayDateStr(now);
      const noRepeatWeeks = getNoRepeatWeeks(randCfg);

      randCfg.weekAssignments = pruneOldWeekAssignments(
        {
          ...randCfg.weekAssignments,
          [weekKey]: prevMap,
        },
        currentWeekKey,
        noRepeatWeeks
      );
      config.bellRandomizer = randCfg;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

      const newSoundName = findSoundNameById(soundId);
      const oldSoundName = oldSoundId ? findSoundNameById(oldSoundId) : 'brak';

      appendHistoryEvent({
        idPrefix: 'assign',
        timestamp: now,
        bellType: 'bell_draw',
        title: `Zmiana dzwonka dnia: ${RANDOMIZER_DAY_NAMES[dayOfWeek] || dayOfWeek} (${weekKey})`,
        soundName: newSoundName,
        status: 'simulated',
        details: `${oldSoundName} → ${newSoundName}`,
        username: getRequestActor(req),
      });

      res.json({
        success: true,
        weekKey,
        dayOfWeek,
        soundId,
        soundName: newSoundName,
        bellRandomizer: randCfg,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Błąd podmiany melodii.' });
    }
  }
);

// 7e. Instant ON/OFF toggle between drawn daily bells and default schedule bells (Protected)
app.post(
  '/api/sounds/randomizer/toggle',
  requireAnyPermission(['sounds_manage', 'schedules_edit']),
  (req: Request, res: Response) => {
    try {
      if (typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({
          success: false,
          error: 'Wymagana wartość logiczna enabled (true/false).',
        });
      }

      const enabled = req.body.enabled;
      const now = new Date();
      const randCfg = getBellRandomizerConfig();
      randCfg.enabled = enabled;
      config.bellRandomizer = randCfg;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

      if (enabled) {
        evaluateBellRandomizer(now, true);
      }

      const updatedCfg = getBellRandomizerConfig();
      const dailyStatus = getDailyRandomBellStatus(now);

      appendHistoryEvent({
        idPrefix: 'toggle',
        timestamp: now,
        bellType: 'bell_draw',
        title: enabled
          ? 'Włączono wylosowane dzwonki na dzień'
          : 'Wyłączono wylosowane dzwonki (powrót do harmonogramu)',
        soundName: enabled
          ? dailyStatus?.soundName || 'Tryb wylosowanych aktywny'
          : 'Domyślne z harmonogramu',
        status: 'simulated',
        details: enabled
          ? dailyStatus?.soundName
            ? `Dzisiaj obowiązuje wylosowana melodia: ${dailyStatus.soundName}`
            : 'Aktywowano tryb dzwonków wylosowanych w wybrane dni tygodnia'
          : 'Dzwonki grają według ustawień domyślnych w harmonogramie lekcji',
        username: getRequestActor(req),
      });

      res.json({
        success: true,
        enabled: updatedCfg.enabled,
        bellRandomizer: updatedCfg,
        dailyRandomBell: dailyStatus,
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err.message || 'Błąd przełączania trybu wylosowanych dzwonków.',
      });
    }
  }
);

// 8. History log (Protected)
app.get('/api/history', requireAnyPermission(['logs_view', 'dashboard_view']), (_req: Request, res: Response) => {
  res.json(history);
});

app.post('/api/history/clear', requireAnyPermission(['logs_view']), (req: Request, res: Response) => {
  const actor = getRequestActor(req);
  history = [];
  saveHistory();
  appendHistoryEvent({
    idPrefix: 'hist_clr',
    bellType: 'user_action',
    title: 'Wyczyszczono dziennik zdarzeń',
    soundName: 'Dziennik',
    status: 'simulated',
    details: 'Poprzednie wpisy dziennika zostały usunięte przez operatora',
    username: actor,
  });
  res.json({ success: true });
});

// 9. Temporary mute toggle (Protected)
app.post('/api/set-mute', requireAnyPermission(['manual_bell']), (req: Request, res: Response) => {
  const { muteUntil } = req.body; // ISO string or null
  const actor = getRequestActor(req);
  config.muteUntil = muteUntil;
  if (muteUntil && radioStatus.isPlaying) {
    stopRadioStream('Wyciszenie systemu', true, actor);
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  appendHistoryEvent({
    idPrefix: 'mute',
    bellType: 'settings_change',
    title: muteUntil ? 'Włączono tryb cichy (wyciszenie dzwonków)' : 'Wyłączono tryb cichy (wznowiono dzwonki)',
    soundName: 'Tryb cichy',
    status: 'simulated',
    details: muteUntil ? `Wyciszenie aktywne do: ${muteUntil}` : 'Dzwonki automatyczne ponownie aktywne',
    username: actor,
  });
  res.json({ success: true, muteUntil: config.muteUntil });
});

// 9b. Internet Radio Control Endpoints (Protected)
app.post('/api/radio/play', requireAnyPermission(['radio_control']), (req: Request, res: Response) => {
  const { stationId, volume } = req.body;
  const station =
    config.radioStations?.find((s) => s.id === stationId) ||
    config.radioStations?.find((s) => s.id === config.defaultRadioStationId) ||
    config.radioStations?.[0];

  if (!station) {
    return res.status(404).json({ success: false, error: 'Brak skonfigurowanej stacji radiowej' });
  }

  manuallyStoppedBreakKey = null;
  const result = startRadioStream(
    station,
    'manual',
    typeof volume === 'number' ? volume : config.radioVolume,
    getRequestActor(req)
  );
  res.json({
    success: result.success,
    tool: result.tool,
    error: result.error,
    radioStatus,
    message: result.success ? `Uruchomiono stację: ${station.name}` : `Błąd: ${result.error}`,
  });
});

app.post('/api/radio/stop', requireAnyPermission(['radio_control']), (req: Request, res: Response) => {
  if (activeBreakRadioKey) {
    manuallyStoppedBreakKey = activeBreakRadioKey;
  }
  stopRadioStream('Zatrzymano ręcznie przez operatora', true, getRequestActor(req));
  res.json({ success: true, radioStatus });
});

app.post('/api/radio/check-stream', requireAnyPermission(['radio_control']), async (req: Request, res: Response) => {
  const { streamUrl } = req.body;
  if (!streamUrl || typeof streamUrl !== 'string') {
    return res.status(400).json({ ok: false, error: 'Brak adresu URL strumienia' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);

  try {
    const response = await fetch(streamUrl, {
      method: 'GET',
      headers: { 'Icy-MetaData': '1', 'User-Agent': 'ZSMEBellController/1.0 (Debian 13)' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const contentType = response.headers.get('content-type') || 'nieznany';
    const icyName = response.headers.get('icy-name') || response.headers.get('ice-name') || null;
    const icyBr = response.headers.get('icy-br') || null;

    // Close stream body immediately so we don't keep downloading
    try {
      await response.body?.cancel();
    } catch {}

    res.json({
      ok: response.ok,
      status: response.status,
      contentType,
      icyName,
      bitrate: icyBr,
    });
  } catch (err: any) {
    clearTimeout(timeout);
    res.json({
      ok: false,
      error: err.name === 'AbortError' ? 'Przekroczono czas oczekiwania (4.5s)' : err.message,
    });
  }
});

// 10. List Linux audio cards/sinks (Protected)
app.get('/api/audio-devices', requireAnyPermission(['volume_edit', 'debian_view', 'manual_bell']), (_req: Request, res: Response) => {
  let devices: { id: string; name: string }[] = [{ id: 'default', name: 'Domyślne wyjście systemowe (Pulse/ALSA default)' }];

  try {
    const aplayOut = execSync('aplay -l 2>/dev/null', { encoding: 'utf-8' });
    const lines = aplayOut.split('\n');
    lines.forEach((line) => {
      const match = line.match(/card (\d+): ([^,]+), device (\d+): ([^\[]+)/);
      if (match) {
        devices.push({
          id: `hw:${match[1]},${match[3]}`,
          name: `ALSA Karta ${match[1]}: ${match[2].trim()} (${match[4].trim()})`,
        });
      }
    });
  } catch {
    // not available on some environments
  }

  res.json({
    current: config.audioDevice,
    engine: config.audioEngine,
    detectedTool: detectedAudioTool,
    devices,
  });
});

// 10a. List detected Linux serial ports for Amplifier Controller (Protected)
app.get(
  '/api/amplifier/ports',
  requireAnyPermission(['volume_edit', 'schedules_edit', 'manual_bell']),
  (_req: Request, res: Response) => {
    const ports = detectSystemSerialPorts();
    res.json({
      ports,
      currentPath: config.amplifierDevicePath || '/dev/tty1',
      scannedAt: new Date().toISOString(),
    });
  }
);

// 10b. Amplifier Power Controller (1 = ON, 0 = OFF, auto = clear manual override) (Protected)
app.post(
  '/api/amplifier/control',
  requireAnyPermission(['volume_edit', 'schedules_edit', 'manual_bell']),
  (req: Request, res: Response) => {
    const { action, devicePath, appendNewline } = req.body || {};

    if (devicePath !== undefined) {
      const validated = validateAmplifierDevicePath(devicePath);
      if (!validated.ok) {
        return res.status(400).json({ success: false, error: validated.error });
      }
    }

    if (action === 'auto') {
      amplifierManualOverrideWindowKey = null;
      amplifierLastAutoWindowKey = null;
      if (config.amplifierControlEnabled) {
        handleAmplifierScheduleTick(new Date());
      }
      appendHistoryEvent({
        idPrefix: 'amp_auto',
        bellType: 'user_action',
        title: 'Przywrócono automatyczny harmonogram wzmacniacza',
        soundName: config.amplifierDevicePath || '/dev/tty1',
        status: 'simulated',
        details: 'Usunięto ręczne wymuszenie stanu wzmacniacza',
        username: getRequestActor(req),
      });
      return res.json({
        success: true,
        message: 'Przywrócono automatyczny harmonogram pracy wzmacniacza.',
        amplifierStatus: getAmplifierStatus(),
      });
    }

    if (action !== 'on' && action !== 'off') {
      return res.status(400).json({
        success: false,
        error: 'Nieprawidłowa akcja sterownika wzmacniacza (użyj on, off lub auto).',
      });
    }

    const signal: '1' | '0' = action === 'on' ? '1' : '0';
    const currentEval = evaluateAmplifierWindowForNow(new Date());
    amplifierManualOverrideWindowKey = currentEval.windowKey;

    const result = writeAmplifierSignal(
      signal,
      'manual',
      action === 'on' ? 'Ręczne uruchomienie wzmacniacza' : 'Ręczne wyłączenie wzmacniacza',
      typeof devicePath === 'string' ? devicePath : undefined,
      typeof appendNewline === 'boolean' ? appendNewline : undefined,
      getRequestActor(req)
    );

    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.message,
        amplifierStatus: getAmplifierStatus(),
      });
    }

    res.json({
      success: true,
      status: result.status,
      message: result.message,
      amplifierStatus: getAmplifierStatus(),
    });
  }
);

// 10c. Real-time & historical Debian CPU, Temperature & RAM telemetry (Protected)
app.get('/api/system-metrics', requireAnyPermission(['dashboard_view']), (req: Request, res: Response) => {
  res.json(buildTelemetryResponse(req.query?.range));
});

// 11. Debian 13 configuration exporter (Protected)
app.get('/api/debian/systemd', requireAnyPermission(['debian_view']), (_req: Request, res: Response) => {
  const systemdService = `[Unit]
Description=ZSMEBellController - System Bezstresowych Dzwonkow Szkolnych
After=network.target sound.target pulseaudio.service
Wants=sound.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/harmonia-bell
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
Environment=NODE_ENV=production
Environment=PORT=3000

[Install]
WantedBy=multi-user.target
`;
  res.type('text/plain').send(systemdService);
});

app.get('/api/debian/install-script', requireAnyPermission(['debian_view']), (_req: Request, res: Response) => {
  const bashScript = `#!/usr/bin/env bash
# ==============================================================================
# ZSMEBellController - Skrypt instalacyjny dla Linux Debian 13 (Trixie)
# Automatyczna instalacja Node.js, bibliotek audio i uslugi systemd
# ==============================================================================
set -e

echo "=== [1/5] Aktualizacja repozytoriow Debian 13 i instalacja zaleznosci ==="
apt-get update
apt-get install -y curl wget git alsa-utils mpv pulseaudio ffmpeg libasound2-dev

echo "=== [2/5] Instalacja srodowiska Node.js LTS (22+) ==="
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v
npm -v

echo "=== [3/5] Tworzenie katalogu aplikacji /opt/harmonia-bell ==="
mkdir -p /opt/harmonia-bell
cd /opt/harmonia-bell

echo "Instalacja pakietow npm i budowanie aplikacji..."
npm install --no-audit --no-fund
npm run build

echo "=== [4/5] Konfiguracja autostartu systemd ==="
cat << 'EOF' > /etc/systemd/system/harmonia-bell.service
[Unit]
Description=ZSMEBellController - System Bezstresowych Dzwonkow Szkolnych
After=network.target sound.target pulseaudio.service
Wants=sound.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/harmonia-bell
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
Environment=NODE_ENV=production
Environment=PORT=3000

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable harmonia-bell.service
systemctl restart harmonia-bell.service

echo "=== [5/5] Sukces! ZSMEBellController dziala pod adresem: ==="
IP=$(hostname -I | awk '{print $1}')
echo "http://$IP:3000"
echo "Status uslugi: systemctl status harmonia-bell"
`;
  res.type('text/x-shellscript').send(bashScript);
});

// 12. Debian 13 Update Check, Git Repository Config & Automatic Updater (Protected)
let lastDebianUpdateCheck: DebianUpdateCheckResult | null = null;
let debianUpdateJob: DebianUpdateJobStatus = {
  state: 'idle',
  target: null,
  startedAt: null,
  finishedAt: null,
  logs: [],
  restartScheduled: false,
};

function runShellAsync(
  command: string,
  timeoutMs: number = 30000
): Promise<{ ok: boolean; stdout: string; stderr: string; errorMessage: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    exec(
      command,
      { cwd: process.cwd(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const timedOut = Boolean((error as any)?.killed && (error as any)?.signal === 'SIGTERM');
        const errorMessage = timedOut
          ? `Przekroczono limit czasu (${Math.round(timeoutMs / 1000)} s).`
          : error?.message || '';
        resolve({
          ok: !error,
          stdout: (stdout || '').trim(),
          stderr: (stderr || '').trim(),
          errorMessage,
          timedOut,
        });
      }
    );
  });
}

function runStreamingUpdateCommand(
  file: string,
  args: string[],
  timeoutMs: number = 600000
): Promise<{ ok: boolean; code: number | null; timedOut: boolean; tailOutput: string; errorMessage: string }> {
  return new Promise((resolve) => {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: 'true',
      npm_config_progress: 'false',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_omit: '',
    };
    delete childEnv.NODE_ENV;

    const child = spawn(file, args, {
      cwd: process.cwd(),
      shell: false,
      env: childEnv,
    });

    const tailLines: string[] = [];
    let settled = false;
    let timedOut = false;

    const pushLine = (line: string) => {
      const cleaned = stripAnsiEscapeCodes(line).replace(/\r/g, '').trim();
      if (!cleaned) return;
      const truncated = cleaned.length > 260 ? `${cleaned.slice(0, 260)}...` : cleaned;
      tailLines.push(truncated);
      if (tailLines.length > 50) tailLines.shift();
      appendUpdateLog(truncated);
    };

    let stdoutBuf = '';
    let stderrBuf = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf-8');
      const parts = stdoutBuf.split('\n');
      stdoutBuf = parts.pop() ?? '';
      for (const part of parts) pushLine(part);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf-8');
      const parts = stderrBuf.split('\n');
      stderrBuf = parts.pop() ?? '';
      for (const part of parts) pushLine(part);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!settled) child.kill('SIGKILL');
      }, 5000);
    }, timeoutMs);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        code: null,
        timedOut: false,
        tailOutput: tailLines.join('\n'),
        errorMessage: err.message,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stdoutBuf) pushLine(stdoutBuf);
      if (stderrBuf) pushLine(stderrBuf);
      const ok = !timedOut && code === 0;
      const errorMessage = timedOut
        ? `Przekroczono limit czasu (${Math.round(timeoutMs / 1000)} s) — sprawdź połączenie z internetem lub zasoby RAM/CPU.`
        : code !== 0
        ? `Kod wyjścia: ${code ?? 'nieznany'}`
        : '';
      resolve({
        ok,
        code,
        timedOut,
        tailOutput: tailLines.join('\n'),
        errorMessage,
      });
    });
  });
}

function getFileSha256IfExists(relPath: string): string | null {
  try {
    const absPath = path.resolve(process.cwd(), relPath);
    if (!fs.existsSync(absPath)) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
  } catch {
    return null;
  }
}

function runCommandFile(
  file: string,
  args: string[],
  timeoutMs: number = 30000,
  envOverrides?: Record<string, string>
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd: process.cwd(),
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(envOverrides || {}) },
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: (stdout || '').trim(),
          stderr: (stderr || '').trim(),
        });
      }
    );
  });
}
function runGitCommand(
  args: string[],
  timeoutMs: number = 30000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return runCommandFile('git', ['-c', `safe.directory=${process.cwd()}`, ...args], timeoutMs);
}

const DEFAULT_GIT_REPO_URL = 'https://github.com/dniesobski/ZSME-Bells.git';
const DEFAULT_GIT_BRANCH = 'main';

function loadDebianGitConfig(): DebianGitConfig | null {
  try {
    if (!fs.existsSync(GIT_CONFIG_FILE)) {
      return {
        repoUrl: DEFAULT_GIT_REPO_URL,
        branch: DEFAULT_GIT_BRANCH,
        updatedAt: new Date(0).toISOString(),
      };
    }
    const parsed = JSON.parse(fs.readFileSync(GIT_CONFIG_FILE, 'utf-8'));
    if (parsed?.disconnected === true) {
      return null;
    }
    if (typeof parsed?.repoUrl === 'string' && parsed.repoUrl.trim()) {
      return {
        repoUrl: parsed.repoUrl.trim(),
        branch: typeof parsed.branch === 'string' && parsed.branch.trim() ? parsed.branch.trim() : DEFAULT_GIT_BRANCH,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
    }
  } catch {}
  return {
    repoUrl: DEFAULT_GIT_REPO_URL,
    branch: DEFAULT_GIT_BRANCH,
    updatedAt: new Date(0).toISOString(),
  };
}

function saveDebianGitConfig(cfg: DebianGitConfig | null) {
  if (!cfg) {
    fs.writeFileSync(
      GIT_CONFIG_FILE,
      JSON.stringify({ disconnected: true, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8'
    );
    return;
  }
  fs.writeFileSync(GIT_CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf-8');
}

function isDisallowedGitHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return true;
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function validateGitRepoInput(
  rawUrl: unknown,
  rawBranch: unknown
): { ok: true; repoUrl: string; branch: string | null } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Podaj poprawny adres URL repozytorium Git.' };
  }
  let repoUrl = rawUrl.trim();
  if (!repoUrl || repoUrl.length > 500) {
    return { ok: false, error: 'Adres URL repozytorium jest wymagany (maks. 500 znaków).' };
  }
  if (repoUrl.startsWith('-') || /[\s"'`$;|&<>\\]/.test(repoUrl)) {
    return { ok: false, error: 'Adres repozytorium zawiera niedozwolone znaki.' };
  }

  // Allow GitHub shorthand like "dniesobski/ZSME-Bells"
  if (/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repoUrl) && !repoUrl.includes('..')) {
    const cleanRepo = repoUrl.endsWith('.git') ? repoUrl : `${repoUrl}.git`;
    repoUrl = `https://github.com/${cleanRepo}`;
  }

  const scpMatch = repoUrl.match(/^git@([a-zA-Z0-9.-]+):([a-zA-Z0-9._\/-]+)$/);
  if (scpMatch) {
    const [, host, repoPath] = scpMatch;
    if (isDisallowedGitHost(host) || repoPath.includes('..') || repoPath.startsWith('/')) {
      return { ok: false, error: 'Podany host lub ścieżka SSH repozytorium jest niedozwolona.' };
    }
  } else {
    let parsed: URL;
    try {
      parsed = new URL(repoUrl);
    } catch {
      return {
        ok: false,
        error: 'Nieprawidłowy format URL. Użyj adresu HTTPS (np. https://github.com/dniesobski/ZSME-Bells.git) lub ścieżki użytkownik/repozytorium.',
      };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'ssh:') {
      return { ok: false, error: 'Obsługiwane są wyłącznie protokoły HTTPS, HTTP oraz SSH.' };
    }
    if (isDisallowedGitHost(parsed.hostname)) {
      return {
        ok: false,
        error: 'Adresy lokalne i prywatne (localhost, 127.0.0.1, sieci wewnętrzne) są zablokowane ze względów bezpieczeństwa.',
      };
    }
    if (!parsed.pathname || parsed.pathname === '/' || parsed.pathname.includes('..')) {
      return { ok: false, error: 'Adres URL musi wskazywać konkretne repozytorium (np. /dniesobski/ZSME-Bells.git).' };
    }
  }

  let branch: string | null = null;
  if (typeof rawBranch === 'string' && rawBranch.trim().length > 0) {
    const trimmedBranch = rawBranch.trim();
    if (
      !/^[a-zA-Z0-9._\/-]{1,100}$/.test(trimmedBranch) ||
      trimmedBranch.includes('..') ||
      trimmedBranch.startsWith('-') ||
      trimmedBranch.startsWith('/') ||
      trimmedBranch.endsWith('/') ||
      trimmedBranch.endsWith('.lock')
    ) {
      return { ok: false, error: 'Nieprawidłowa nazwa gałęzi Git.' };
    }
    branch = trimmedBranch;
  }

  return { ok: true, repoUrl, branch };
}

function ensureDataExcludedFromGit() {
  try {
    const infoDir = path.resolve(process.cwd(), '.git', 'info');
    if (!fs.existsSync(infoDir)) {
      fs.mkdirSync(infoDir, { recursive: true });
    }
    const excludeFile = path.resolve(infoDir, 'exclude');
    const existing = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf-8') : '';
    const rawLines = existing.split(/\r?\n/);
    const hasBareData = rawLines.some((l) => l.trim() === 'data/');
    const hasRootData = rawLines.some((l) => l.trim() === '/data/');
    if (hasBareData) {
      const updated = rawLines
        .map((l) => (l.trim() === 'data/' ? '/data/' : l))
        .filter((l, idx, arr) => !(l.trim() === '/data/' && arr.findIndex((x) => x.trim() === '/data/') !== idx))
        .join('\n');
      fs.writeFileSync(excludeFile, updated.endsWith('\n') ? updated : `${updated}\n`, 'utf-8');
    } else if (!hasRootData) {
      const prefix = existing && !existing.endsWith('\n') ? '\n' : '';
      fs.appendFileSync(excludeFile, `${prefix}/data/\n`, 'utf-8');
    }
  } catch {}
}

function getDebianOsName(): string {
  try {
    if (fs.existsSync('/etc/os-release')) {
      const content = fs.readFileSync('/etc/os-release', 'utf-8');
      const match = content.match(/^PRETTY_NAME="?(.*?)"?$/m);
      if (match && match[1]) return match[1];
    }
  } catch {}
  return `${process.platform} (${process.arch})`;
}

function getAppVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg.version && pkg.version !== '0.0.0') return pkg.version;
    }
  } catch {}
  return '1.0.0 (Debian 13)';
}

async function hasAptPrivilege(): Promise<{ available: boolean; isRoot: boolean }> {
  const aptCheck = await runCommandFile('which', ['apt-get'], 3000);
  if (!aptCheck.ok) return { available: false, isRoot: false };
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  return { available: true, isRoot };
}

async function inspectGitUpdateStatus(savedConfig: DebianGitConfig | null): Promise<DebianUpdateCheckResult['git']> {
  const gitBin = await runCommandFile('git', ['--version'], 3000);
  if (!gitBin.ok) {
    return {
      available: false,
      hasRemote: false,
      repoUrl: savedConfig?.repoUrl || null,
      branch: savedConfig?.branch || null,
      currentCommit: null,
      remoteCommit: null,
      commitsBehind: 0,
      latestMessage: null,
      updateAvailable: false,
      note: 'Narzędzie Git nie jest zainstalowane w systemie Debian.',
    };
  }

  let gitInfo: DebianUpdateCheckResult['git'] = {
    available: false,
    hasRemote: false,
    repoUrl: savedConfig?.repoUrl || null,
    branch: savedConfig?.branch || null,
    currentCommit: null,
    remoteCommit: null,
    commitsBehind: 0,
    latestMessage: null,
    updateAvailable: false,
    note: savedConfig
      ? `Skonfigurowano link repozytorium (${savedConfig.repoUrl}), ale katalog nie jest jeszcze zainicjowany.`
      : 'Brak skonfigurowanego repozytorium Git. Wklej link do repozytorium powyżej, aby włączyć aktualizacje aplikacji.',
  };

  const gitInside = await runGitCommand(['rev-parse', '--is-inside-work-tree'], 4000);
  if (!gitInside.ok || gitInside.stdout !== 'true') {
    if (savedConfig?.repoUrl) {
      const symrefRes = await runGitCommand(['ls-remote', '--symref', savedConfig.repoUrl, 'HEAD'], 12000);
      if (symrefRes.ok) {
        const symMatch = symrefRes.stdout.match(/^ref:\s+refs\/heads\/([^\s]+)\s+HEAD/m);
        const detectedBranch = symMatch?.[1] || savedConfig.branch || DEFAULT_GIT_BRANCH;
        const headShaMatch = symrefRes.stdout.match(/^([0-9a-f]{7,40})\s+HEAD/m);
        const remoteCommit = headShaMatch ? headShaMatch[1].slice(0, 7) : null;
        return {
          available: true,
          hasRemote: true,
          repoUrl: savedConfig.repoUrl,
          branch: detectedBranch,
          currentCommit: null,
          remoteCommit,
          commitsBehind: 1,
          latestMessage: null,
          updateAvailable: true,
          note: `Połączono ze zdalnym repozytorium (${savedConfig.repoUrl}, gałąź ${detectedBranch}). Gotowe do pobrania i synchronizacji.`,
        };
      }
      return {
        available: true,
        hasRemote: true,
        repoUrl: savedConfig.repoUrl,
        branch: savedConfig.branch,
        currentCommit: null,
        remoteCommit: null,
        commitsBehind: 0,
        latestMessage: null,
        updateAvailable: false,
        note: `Nie udało się pobrać informacji ze zdalnego repozytorium (${savedConfig.repoUrl}): ${symrefRes.stderr || 'brak dostępu lub repozytorium nie istnieje'}`,
      };
    }
    return gitInfo;
  }

  const remoteListRes = await runGitCommand(['remote'], 4000);
  const remotes = remoteListRes.ok
    ? remoteListRes.stdout.split('\n').map((r) => r.trim()).filter(Boolean)
    : [];
  const remoteName = remotes.includes('origin') ? 'origin' : remotes[0] || null;
  const hasRemote = Boolean(remoteName);

  let repoUrl: string | null = savedConfig?.repoUrl || null;
  if (remoteName) {
    const urlRes = await runGitCommand(['remote', 'get-url', remoteName], 4000);
    if (urlRes.ok && urlRes.stdout) {
      repoUrl = urlRes.stdout;
    }
  }

  const headExistsRes = await runGitCommand(['rev-parse', '--verify', 'HEAD'], 4000);
  const headExists = headExistsRes.ok;

  let currentBranch: string | null = savedConfig?.branch || null;
  let currentCommit: string | null = null;
  if (headExists) {
    const branchRes = await runGitCommand(['rev-parse', '--abbrev-ref', 'HEAD'], 4000);
    const headRes = await runGitCommand(['rev-parse', '--short', 'HEAD'], 4000);
    if (branchRes.ok && branchRes.stdout && branchRes.stdout !== 'HEAD') {
      currentBranch = savedConfig?.branch || branchRes.stdout;
    }
    currentCommit = headRes.ok ? headRes.stdout : null;
  } else {
    const symRes = await runGitCommand(['symbolic-ref', '--short', 'HEAD'], 4000);
    if (symRes.ok && symRes.stdout) {
      currentBranch = savedConfig?.branch || symRes.stdout;
    }
  }

  gitInfo = {
    available: true,
    hasRemote,
    repoUrl,
    branch: currentBranch,
    currentCommit,
    remoteCommit: null,
    commitsBehind: 0,
    latestMessage: null,
    updateAvailable: false,
    note: hasRemote
      ? 'Połączono ze zdalnym repozytorium Git.'
      : 'Lokalne repozytorium bez skonfigurowanego zdalnego źródła (wklej link powyżej).',
  };

  if (hasRemote && remoteName) {
    const fetchArgs = currentBranch ? ['fetch', '--quiet', remoteName, currentBranch] : ['fetch', '--quiet'];
    const fetchRes = await runGitCommand(fetchArgs, 15000);
    if (fetchRes.ok) {
      const targetRef = currentBranch ? `${remoteName}/${currentBranch}` : '@{u}';
      const upstreamRes = await runGitCommand(['rev-parse', '--short', targetRef], 4000);
      const msgRes = await runGitCommand(['log', '-1', '--pretty=%s', targetRef], 4000);

      if (headExists && upstreamRes.ok) {
        const behindRes = await runGitCommand(['rev-list', '--count', `HEAD..${targetRef}`], 4000);
        const commitsBehind = behindRes.ok ? parseInt(behindRes.stdout, 10) || 0 : 0;

        gitInfo.remoteCommit = upstreamRes.stdout;
        gitInfo.commitsBehind = commitsBehind;
        gitInfo.latestMessage = msgRes.ok ? msgRes.stdout : null;
        gitInfo.updateAvailable = commitsBehind > 0;
        gitInfo.note =
          commitsBehind > 0
            ? `Dostępna nowa wersja aplikacji (${commitsBehind} nowych zmian).`
            : 'Aplikacja ZSMEBellController jest aktualna względem repozytorium.';
      } else if (!headExists && upstreamRes.ok) {
        gitInfo.remoteCommit = upstreamRes.stdout;
        gitInfo.commitsBehind = 1;
        gitInfo.latestMessage = msgRes.ok ? msgRes.stdout : null;
        gitInfo.updateAvailable = true;
        gitInfo.note = `Repozytorium połączone (gałąź ${currentBranch || 'main'}). Gotowe do pobrania i synchronizacji aplikacji.`;
      } else {
        gitInfo.note = `Połączono ze zdalnym repozytorium, ale nie znaleziono gałęzi śledzącej (${targetRef}).`;
      }
    } else {
      gitInfo.note = `Nie udało się pobrać informacji ze zdalnego repozytorium: ${fetchRes.stderr || 'brak połączenia'}`;
    }
  }

  return gitInfo;
}

function parseAptSimulateUpgradePackages(stdout: string): string[] {
  const packages: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^Inst\s+([^\s:]+)(?::[^\s]+)?\s+/i.exec(line);
    if (match && match[1]) {
      const pkg = match[1];
      if (!seen.has(pkg)) {
        seen.add(pkg);
        packages.push(pkg);
      }
    }
  }
  return packages;
}

async function performDebianUpdateCheck(options?: { checkApt?: boolean }): Promise<DebianUpdateCheckResult> {
  const checkApt = options?.checkApt !== false;
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const appVersion = getAppVersion();
  const osName = getDebianOsName();
  const savedGitConfig = loadDebianGitConfig();

  // 1. Check Git / Application repository
  const gitInfo = await inspectGitUpdateStatus(savedGitConfig);

  // 2. Check Debian APT packages
  let aptInfo: DebianUpdateCheckResult['apt'] = lastDebianUpdateCheck?.apt || {
    available: false,
    upgradableCount: 0,
    upgradablePackages: [],
    note: 'Menedżer pakietów APT nie jest dostępny w tym środowisku.',
  };

  if (checkApt) {
    aptInfo = {
      available: false,
      upgradableCount: 0,
      upgradablePackages: [],
      note: 'Menedżer pakietów APT nie jest dostępny w tym środowisku.',
    };
    const aptPriv = await hasAptPrivilege();
    if (aptPriv.available) {
      aptInfo.available = true;
      if (aptPriv.isRoot) {
        await runCommandFile('apt-get', ['update', '-qq'], 25000, { LC_ALL: 'C', LANG: 'C' });
      }
      const simRes = await runCommandFile('apt-get', ['-s', '-q', 'upgrade'], 15000, {
        LC_ALL: 'C',
        LANG: 'C',
      });
      if (simRes.ok) {
        const packages = parseAptSimulateUpgradePackages(simRes.stdout);
        aptInfo.upgradableCount = packages.length;
        aptInfo.upgradablePackages = packages.slice(0, 15);
        aptInfo.note = !aptPriv.isRoot
          ? `Wykryto ${packages.length} pakietów (odczyt bez uprawnień root — odświeżenie list wymaga uruchomienia usługi jako root).`
          : packages.length > 0
          ? `Dostępne aktualizacje pakietów Debian (${packages.length}).`
          : 'Wszystkie pakiety systemu Debian 13 są aktualne.';
      } else {
        aptInfo.note = !aptPriv.isRoot
          ? 'Brak uprawnień root do odświeżenia list APT.'
          : 'Nie udało się odczytać listy pakietów APT.';
      }
    }
  }

  const result: DebianUpdateCheckResult = {
    checkedAt: new Date().toISOString(),
    appVersion,
    osName,
    nodeVersion: process.version,
    isRoot,
    git: gitInfo,
    apt: aptInfo,
  };

  lastDebianUpdateCheck = result;
  return result;
}

function appendUpdateLog(msg: string) {
  const ts = new Date().toLocaleTimeString('pl-PL', { hour12: false });
  debianUpdateJob.logs.push(`[${ts}] ${msg}`);
  if (debianUpdateJob.logs.length > 150) {
    debianUpdateJob.logs = debianUpdateJob.logs.slice(-150);
  }
}

function backupUserDataDirectory(): string | null {
  if (!fs.existsSync(DATA_DIR)) return null;
  const backupDir = path.join(
    os.tmpdir(),
    `harmoniabell-data-backup-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  );
  fs.cpSync(DATA_DIR, backupDir, { recursive: true });
  return backupDir;
}

function restoreUserDataDirectory(backupDir: string | null): number {
  if (!backupDir || !fs.existsSync(backupDir)) return 0;
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.cpSync(backupDir, DATA_DIR, { recursive: true, force: true });
  const countFiles = (dir: string): number => {
    let total = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) total += countFiles(path.join(dir, entry.name));
      else total++;
    }
    return total;
  };
  return countFiles(backupDir);
}

async function startDebianUpdateJob(target: 'all' | 'app' | 'system') {
  debianUpdateJob = {
    state: 'running',
    target,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    logs: [],
    restartScheduled: false,
  };

  appendUpdateLog(`Rozpoczęto automatyczną aktualizację (tryb: ${target})...`);

  try {
    let appFilesChanged = false;

    if (target === 'all' || target === 'app') {
      appendUpdateLog('Sprawdzanie repozytorium aplikacji ZSMEBellController...');
      const savedGitConfig = loadDebianGitConfig();
      const gitInsidePre = await runGitCommand(['rev-parse', '--is-inside-work-tree'], 4000);
      if ((!gitInsidePre.ok || gitInsidePre.stdout !== 'true') && savedGitConfig?.repoUrl) {
        appendUpdateLog(`Inicjowanie lokalnego repozytorium dla źródła: ${savedGitConfig.repoUrl}...`);
        const initRes = await runGitCommand(['init'], 5000);
        if (!initRes.ok) {
          throw new Error(`Błąd inicjalizacji Git: ${initRes.stderr}`);
        }
        await runGitCommand(['symbolic-ref', 'HEAD', `refs/heads/${savedGitConfig.branch || DEFAULT_GIT_BRANCH}`], 4000);
        ensureDataExcludedFromGit();
        await runGitCommand(['remote', 'add', 'origin', savedGitConfig.repoUrl], 4000);
      }

      const check = await performDebianUpdateCheck({ checkApt: false });

      if (check.git.available && check.git.hasRemote) {
        const targetBranch = check.git.branch || 'main';
        const headExistsRes = await runGitCommand(['rev-parse', '--verify', 'HEAD'], 4000);
        const prevPkgHash = getFileSha256IfExists('package.json');
        const prevLockHash = getFileSha256IfExists('package-lock.json');

        if (!headExistsRes.ok) {
          ensureDataExcludedFromGit();
          let dataBackupDir: string | null = null;
          try {
            dataBackupDir = backupUserDataDirectory();
            if (dataBackupDir) {
              appendUpdateLog('Utworzono kopię zapasową konfiguracji i dźwięków (data/) przed synchronizacją.');
            }
            appendUpdateLog(`Pierwsza synchronizacja aplikacji z gałęzi ${targetBranch}...`);
            const fetchRes = await runGitCommand(['fetch', 'origin', targetBranch], 60000);
            if (!fetchRes.ok) {
              throw new Error(`Błąd pobierania repozytorium: ${fetchRes.stderr || fetchRes.stdout}`);
            }
            const checkoutRes = await runGitCommand(
              ['checkout', '-f', '-B', targetBranch, `origin/${targetBranch}`],
              60000
            );
            appendUpdateLog(checkoutRes.stdout || checkoutRes.stderr || 'Pobrano pliki aplikacji.');
            if (!checkoutRes.ok) {
              throw new Error(`Błąd synchronizacji gałęzi: ${checkoutRes.stderr || checkoutRes.stdout}`);
            }
            appFilesChanged = true;
          } finally {
            if (dataBackupDir) {
              const restoredCount = restoreUserDataDirectory(dataBackupDir);
              appendUpdateLog(`Przywrócono dane i konfigurację użytkownika z kopii zapasowej (${restoredCount} plików).`);
              try {
                fs.rmSync(dataBackupDir, { recursive: true, force: true });
              } catch {}
            }
          }
        } else if (check.git.updateAvailable) {
          ensureDataExcludedFromGit();
          let dataBackupDir: string | null = null;
          try {
            dataBackupDir = backupUserDataDirectory();
            if (dataBackupDir) {
              appendUpdateLog('Utworzono kopię zapasową danych i konfiguracji (data/) przed aktualizacją Git.');
            }

            const lsDataRes = await runGitCommand(['ls-files', '--', 'data'], 5000);
            if (lsDataRes.ok && lsDataRes.stdout) {
              const trackedDataFiles = lsDataRes.stdout
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean);
              if (trackedDataFiles.length > 0) {
                await runGitCommand(
                  ['update-index', '--no-assume-unchanged', '--no-skip-worktree', '--', ...trackedDataFiles],
                  5000
                );
              }
            }

            const dirtyRes = await runGitCommand(['status', '--porcelain', '--untracked-files=no'], 5000);
            const dirtyLines =
              dirtyRes.ok && dirtyRes.stdout
                ? dirtyRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
                : [];
            if (dirtyLines.length > 0) {
              appendUpdateLog(
                `Wykryto lokalne zmiany w plikach śledzonych przez Git (${dirtyLines.length}) — resetowanie przed pobraniem (ustawienia z data/ wrócą z kopii)...`
              );
            }

            const resetRes = await runGitCommand(['reset', '--hard', 'HEAD'], 15000);
            if (!resetRes.ok) {
              throw new Error(
                `Nie udało się przygotować repozytorium przed aktualizacją: ${resetRes.stderr || resetRes.stdout}`
              );
            }

            appendUpdateLog(`Pobieranie zmian z Git (${check.git.commitsBehind} nowych commitów)...`);
            let pull = await runGitCommand(['pull', '--ff-only', 'origin', targetBranch], 60000);
            if (
              !pull.ok &&
              /overwritten by merge|nadpisałoby|would be overwritten/i.test(`${pull.stderr}\n${pull.stdout}`)
            ) {
              appendUpdateLog(
                'Wykryto kolizję plików z aktualizacją Git — czyszczenie kolizji (kopia zapasowa data/ jest bezpieczna)...'
              );
              const combinedMsg = `${pull.stderr}\n${pull.stdout}`;
              const conflictPaths = combinedMsg
                .split(/\r?\n/)
                .filter((line) => /^\t\S+/.test(line))
                .map((line) => line.trim());
              if (dataBackupDir) {
                try {
                  fs.rmSync(DATA_DIR, { recursive: true, force: true });
                } catch {}
              }
              const cwdRoot = path.resolve(process.cwd());
              for (const relPath of conflictPaths) {
                if (relPath.startsWith('.git') || relPath === '.env' || relPath.includes('..')) continue;
                const absConflict = path.resolve(cwdRoot, relPath);
                if (absConflict.startsWith(cwdRoot + path.sep) && fs.existsSync(absConflict)) {
                  await runGitCommand(
                    ['update-index', '--no-assume-unchanged', '--no-skip-worktree', '--', relPath],
                    4000
                  );
                  try {
                    fs.rmSync(absConflict, { recursive: true, force: true });
                  } catch {}
                }
              }
              await runGitCommand(['reset', '--hard', 'HEAD'], 15000);
              pull = await runGitCommand(['pull', '--ff-only', 'origin', targetBranch], 60000);
            }

            appendUpdateLog(pull.stdout || pull.stderr || 'git pull zakończony.');
            if (!pull.ok) {
              throw new Error(`Błąd git pull: ${pull.stderr || pull.stdout}`);
            }
            appFilesChanged = true;
          } finally {
            if (dataBackupDir) {
              const restoredCount = restoreUserDataDirectory(dataBackupDir);
              appendUpdateLog(`Przywrócono dane i konfigurację użytkownika z kopii zapasowej (${restoredCount} plików).`);
              try {
                fs.rmSync(dataBackupDir, { recursive: true, force: true });
              } catch {}
            }
          }
        } else {
          appendUpdateLog('Kod aplikacji jest już w najnowszej wersji.');
        }

        const nextPkgHash = getFileSha256IfExists('package.json');
        const nextLockHash = getFileSha256IfExists('package-lock.json');
        const missingPkgDependencies = (() => {
          try {
            const pkgPath = path.resolve(process.cwd(), 'package.json');
            if (!fs.existsSync(pkgPath)) return ['package.json'];
            const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
            const deps = Object.keys(pkg?.dependencies || {});
            return deps.filter(
              (depName) => !fs.existsSync(path.resolve(process.cwd(), 'node_modules', ...depName.split('/')))
            );
          } catch {
            return [];
          }
        })();
        const missingCoreRuntime =
          missingPkgDependencies.length > 0 ||
          !fs.existsSync(path.resolve(process.cwd(), 'node_modules', 'tsx')) ||
          !fs.existsSync(path.resolve(process.cwd(), 'node_modules', 'vite'));
        const depsChanged =
          missingCoreRuntime || prevPkgHash !== nextPkgHash || prevLockHash !== nextLockHash;

        let didRunNpmInstall = false;
        if ((appFilesChanged && depsChanged) || missingCoreRuntime) {
          if (missingPkgDependencies.length > 0) {
            appendUpdateLog(
              `Wykryto brakujące pakiety w node_modules (${missingPkgDependencies.slice(0, 5).join(', ')}${missingPkgDependencies.length > 5 ? '...' : ''}) — uruchamiam npm install...`
            );
          } else {
            appendUpdateLog('Aktualizacja zależności npm (pełna synchronizacja pakietów)...');
          }
          const npmInst = await runStreamingUpdateCommand(
            'npm',
            ['install', '--no-audit', '--no-fund', '--legacy-peer-deps'],
            600000
          );
          didRunNpmInstall = true;
          if (!npmInst.ok) {
            const details = npmInst.errorMessage || npmInst.tailOutput || 'nieznany błąd';
            throw new Error(`Błąd npm install: ${details}`);
          }
          appendUpdateLog('Zależności npm zaktualizowane pomyślnie.');
        } else if (appFilesChanged) {
          appendUpdateLog('Pliki zależności (package.json) nie uległy zmianie — pomijam npm install.');
        }

        const distDir = path.resolve(process.cwd(), 'dist');
        const distBackupDir = path.join(
          os.tmpdir(),
          `zsmebell-dist-backup-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
        );
        let hasDistBackup = false;
        if (fs.existsSync(path.join(distDir, 'index.html'))) {
          try {
            fs.cpSync(distDir, distBackupDir, { recursive: true });
            hasDistBackup = true;
          } catch {}
        }

        try {
          appendUpdateLog('Przebudowywanie panelu produkcyjnego (npm run build)...');
          let buildRes = await runStreamingUpdateCommand('npm', ['run', 'build'], 300000);

          if (!buildRes.ok && !didRunNpmInstall) {
            appendUpdateLog(
              'Budowanie nie powiodło się — wykonuję naprawczą synchronizację pakietów (npm install) i ponawiam próbę...'
            );
            const repairInst = await runStreamingUpdateCommand(
              'npm',
              ['install', '--no-audit', '--no-fund', '--legacy-peer-deps'],
              600000
            );
            didRunNpmInstall = true;
            if (repairInst.ok) {
              buildRes = await runStreamingUpdateCommand('npm', ['run', 'build'], 300000);
            } else {
              appendUpdateLog(`Naprawczy npm install nie powiódł się: ${repairInst.errorMessage || 'błąd'}`);
            }
          }

          if (!buildRes.ok) {
            if (hasDistBackup && fs.existsSync(distBackupDir)) {
              try {
                fs.rmSync(distDir, { recursive: true, force: true });
                fs.cpSync(distBackupDir, distDir, { recursive: true });
                appendUpdateLog('Przywrócono poprzednią działającą wersję panelu (dist/) — strona WWW pozostaje aktywna.');
              } catch {}
            }
            const meaningfulLines = (buildRes.tailOutput || '')
              .split('\n')
              .filter((l) => l && !/^\s*at\s+/.test(l) && !/^\s*errors:\s*\[Getter\/Setter\]/.test(l) && l !== '}')
              .slice(-6)
              .join(' | ');
            const details = meaningfulLines || buildRes.errorMessage || 'nieznany błąd';
            throw new Error(`Błąd budowania aplikacji: ${details}`);
          }
          appendUpdateLog('Panel WWW zbudowany pomyślnie.');
        } finally {
          if (hasDistBackup && fs.existsSync(distBackupDir)) {
            try {
              fs.rmSync(distBackupDir, { recursive: true, force: true });
            } catch {}
          }
        }
      } else {
        appendUpdateLog('Brak skonfigurowanego zdalnego repozytorium Git — wklej link repozytorium w sekcji konfiguracji powyżej.');
      }
    }

    if (target === 'all' || target === 'system') {
      const aptPriv = await hasAptPrivilege();
      if (!aptPriv.available) {
        appendUpdateLog('Menedżer pakietów APT nie jest dostępny w tym środowisku.');
      } else if (!aptPriv.isRoot) {
        appendUpdateLog(
          'Pominięto apt-get upgrade: usługa nie działa z uprawnieniami root. Na serwerze Debian uruchom usługę jako root lub wykonaj jako root: apt update && apt upgrade -y'
        );
      } else {
        appendUpdateLog('Odświeżanie repozytoriów Debian 13 (apt-get update)...');
        const aptUpd = await runShellAsync('apt-get update -y 2>&1', 120000);
        if (!aptUpd.ok) {
          throw new Error(`Błąd apt-get update: ${aptUpd.stderr || aptUpd.stdout || aptUpd.errorMessage}`);
        }
        appendUpdateLog('Instalowanie aktualizacji pakietów systemowych (apt-get upgrade -y)...');
        const aptUpg = await runShellAsync(
          'DEBIAN_FRONTEND=noninteractive apt-get upgrade -y 2>&1',
          600000
        );
        if (!aptUpg.ok) {
          throw new Error(`Błąd apt-get upgrade: ${aptUpg.stderr || aptUpg.stdout || aptUpg.errorMessage}`);
        }
        appendUpdateLog('Pakiety systemu Debian 13 zostały pomyślnie zaktualizowane.');
      }
    }

    await performDebianUpdateCheck({ checkApt: target !== 'app' });

    const runningUnderSystemd = Boolean(process.env.INVOCATION_ID);
    if (appFilesChanged && runningUnderSystemd) {
      const unitName = fs.existsSync('/etc/systemd/system/harmoniabell.service')
        ? 'harmoniabell.service'
        : 'harmonia-bell.service';
      debianUpdateJob.restartScheduled = true;
      appendUpdateLog(`Wykryto usługę systemd — zaplanowano automatyczny restart ${unitName} za 2s...`);
      setTimeout(() => {
        execFile('systemctl', ['restart', unitName], () => {});
      }, 2000);
    }

    debianUpdateJob.state = 'completed';
    debianUpdateJob.finishedAt = new Date().toISOString();
    appendUpdateLog('Proces sprawdzania i aktualizacji został zakończony.');
  } catch (err: any) {
    debianUpdateJob.state = 'error';
    debianUpdateJob.finishedAt = new Date().toISOString();
    debianUpdateJob.error = err.message;
    appendUpdateLog(`BŁĄD: ${err.message}`);
  }
}

app.get('/api/debian/update-status', requireAnyPermission(['debian_view']), (_req: Request, res: Response) => {
  res.json({
    job: debianUpdateJob,
    lastCheck: lastDebianUpdateCheck,
    gitConfig: loadDebianGitConfig(),
  });
});

app.post('/api/debian/git-config', requireAnyPermission(['debian_view']), async (req: Request, res: Response) => {
  try {
    const validated = validateGitRepoInput(req.body?.repoUrl, req.body?.branch);
    if (!validated.ok) {
      return res.status(400).json({ success: false, error: validated.error });
    }

    const gitBin = await runCommandFile('git', ['--version'], 3000);
    if (!gitBin.ok) {
      return res.status(500).json({
        success: false,
        error: 'Narzędzie Git nie jest zainstalowane w systemie Debian (zainstaluj pakiet jako root: apt install -y git).',
      });
    }

    const { repoUrl } = validated;
    let resolvedBranch = validated.branch;

    // Verify remote repository accessibility and detect default branch if omitted
    const symrefRes = await runGitCommand(['ls-remote', '--symref', repoUrl, 'HEAD'], 15000);
    if (!symrefRes.ok) {
      return res.status(400).json({
        success: false,
        error: `Nie udało się połączyć z repozytorium Git: ${symrefRes.stderr || 'sprawdź poprawność adresu URL oraz dostęp do sieci/repozytorium.'}`,
      });
    }

    if (!resolvedBranch) {
      const symMatch = symrefRes.stdout.match(/^ref:\s+refs\/heads\/([^\s]+)\s+HEAD/m);
      resolvedBranch = symMatch?.[1] || 'main';
    } else {
      const branchCheck = await runGitCommand(['ls-remote', '--heads', repoUrl, resolvedBranch], 12000);
      if (!branchCheck.ok || !branchCheck.stdout) {
        return res.status(400).json({
          success: false,
          error: `Nie znaleziono gałęzi "${resolvedBranch}" w podanym repozytorium.`,
        });
      }
    }

    const gitInside = await runGitCommand(['rev-parse', '--is-inside-work-tree'], 4000);
    if (!gitInside.ok || gitInside.stdout !== 'true') {
      const initRes = await runGitCommand(['init'], 5000);
      if (!initRes.ok) {
        return res.status(500).json({
          success: false,
          error: `Nie udało się zainicjalizować repozytorium Git: ${initRes.stderr}`,
        });
      }
      await runGitCommand(['symbolic-ref', 'HEAD', `refs/heads/${resolvedBranch}`], 4000);
    }

    ensureDataExcludedFromGit();

    const remotesRes = await runGitCommand(['remote'], 4000);
    const remotes = remotesRes.ok ? remotesRes.stdout.split('\n').map((r) => r.trim()) : [];
    const remoteCmd = remotes.includes('origin')
      ? ['remote', 'set-url', 'origin', repoUrl]
      : ['remote', 'add', 'origin', repoUrl];
    const setRemoteRes = await runGitCommand(remoteCmd, 4000);
    if (!setRemoteRes.ok) {
      return res.status(500).json({
        success: false,
        error: `Nie udało się zapisać zdalnego źródła origin: ${setRemoteRes.stderr}`,
      });
    }

    await runGitCommand(['fetch', '--depth=1', 'origin', resolvedBranch], 20000);

    const newConfig: DebianGitConfig = {
      repoUrl,
      branch: resolvedBranch,
      updatedAt: new Date().toISOString(),
    };
    saveDebianGitConfig(newConfig);

    appendHistoryEvent({
      idPrefix: 'deb_git',
      bellType: 'settings_change',
      title: 'Skonfigurowano repozytorium aktualizacji Git',
      soundName: resolvedBranch,
      status: 'simulated',
      details: repoUrl,
      username: getRequestActor(req),
    });

    const checkResult = await performDebianUpdateCheck({ checkApt: false });

    res.json({
      success: true,
      gitConfig: newConfig,
      result: checkResult,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Błąd konfiguracji repozytorium Git.' });
  }
});

app.delete('/api/debian/git-config', requireAnyPermission(['debian_view']), async (req: Request, res: Response) => {
  try {
    saveDebianGitConfig(null);
    const gitInside = await runGitCommand(['rev-parse', '--is-inside-work-tree'], 4000);
    if (gitInside.ok && gitInside.stdout === 'true') {
      const remotesRes = await runGitCommand(['remote'], 4000);
      const remotes = remotesRes.ok ? remotesRes.stdout.split('\n').map((r) => r.trim()) : [];
      if (remotes.includes('origin')) {
        await runGitCommand(['remote', 'remove', 'origin'], 4000);
      }
    }
    appendHistoryEvent({
      idPrefix: 'deb_git_del',
      bellType: 'settings_change',
      title: 'Odłączono repozytorium aktualizacji Git',
      soundName: 'Git / Debian',
      status: 'simulated',
      details: 'Usunięto konfigurację repozytorium zdalnego',
      username: getRequestActor(req),
    });
    const checkResult = await performDebianUpdateCheck({ checkApt: false });
    res.json({
      success: true,
      gitConfig: null,
      result: checkResult,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message || 'Nie udało się odłączyć repozytorium.' });
  }
});

app.post('/api/debian/check-update', requireAnyPermission(['debian_view']), async (_req: Request, res: Response) => {
  try {
    const result = await performDebianUpdateCheck({ checkApt: true });
    res.json({ success: true, result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/debian/run-update', requireAnyPermission(['debian_view']), (req: Request, res: Response) => {
  if (debianUpdateJob.state === 'running') {
    return res.status(409).json({
      success: false,
      error: 'Aktualizacja jest już w trakcie wykonywania.',
      job: debianUpdateJob,
    });
  }

  const rawTarget = req.body?.target;
  const target: 'all' | 'app' | 'system' =
    rawTarget === 'app' || rawTarget === 'system' ? rawTarget : 'all';

  appendHistoryEvent({
    idPrefix: 'deb_upd',
    bellType: 'user_action',
    title: `Uruchomiono aktualizację (${target === 'app' ? 'aplikacja' : target === 'system' ? 'system Debian' : 'aplikacja i Debian'})`,
    soundName: 'Aktualizacja',
    status: 'simulated',
    details: `Cel aktualizacji: ${target}`,
    username: getRequestActor(req),
  });

  // Run asynchronously so client can poll live logs immediately
  void startDebianUpdateJob(target);

  res.json({
    success: true,
    job: debianUpdateJob,
  });
});

function detectHarmoniaSystemdUnit(): { unitName: string; unitExists: boolean } {
  const candidates = [
    { name: 'harmoniabell.service', paths: ['/etc/systemd/system/harmoniabell.service', '/lib/systemd/system/harmoniabell.service'] },
    { name: 'harmonia-bell.service', paths: ['/etc/systemd/system/harmonia-bell.service', '/lib/systemd/system/harmonia-bell.service'] },
  ];
  for (const cand of candidates) {
    if (cand.paths.some((p) => fs.existsSync(p))) {
      return { unitName: cand.name, unitExists: true };
    }
  }
  return { unitName: 'harmoniabell.service', unitExists: false };
}

app.post('/api/debian/restart-service', requireAnyPermission(['debian_view']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false;
    if (!isRoot) {
      return res.status(403).json({
        success: false,
        error: 'Restart usługi systemd wymaga uruchomienia aplikacji z uprawnieniami root.',
      });
    }

    const systemctlBin = await runCommandFile('which', ['systemctl'], 2000);
    if (!systemctlBin.ok || !fs.existsSync('/run/systemd/system')) {
      return res.status(400).json({
        success: false,
        error: 'Systemd (systemctl) nie jest aktywny w tym środowisku.',
      });
    }

    const { unitName, unitExists } = detectHarmoniaSystemdUnit();
    const runningUnderSystemd = Boolean(process.env.INVOCATION_ID);
    if (!unitExists && !runningUnderSystemd) {
      return res.status(400).json({
        success: false,
        error: 'Nie znaleziono usługi harmoniabell.service ani harmonia-bell.service w /etc/systemd/system/.',
      });
    }

    const actorUsername = req.auth?.user.username || 'admin';
    console.log(`[ZSMEBellController] Zlecono restart usługi ${unitName} przez ${actorUsername}`);
    appendHistoryEvent({
      idPrefix: 'deb_rst',
      bellType: 'user_action',
      title: `Zlecono restart usługi ${unitName}`,
      soundName: 'Systemd',
      status: 'simulated',
      details: 'Restart usługi serwera aplikacji',
      username: actorUsername,
    });
    res.json({
      success: true,
      unitName,
      message: `Zaplanowano restart usługi ${unitName} za 1,5 s. Panel odświeży połączenie po restarcie.`,
    });

    setTimeout(() => {
      execFile('systemctl', ['restart', unitName], () => {});
    }, 1500);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Błąd podczas planowania restartu usługi.',
    });
  }
});

app.post('/api/debian/reboot-system', requireAnyPermission(['debian_view']), async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (req.body?.confirm !== true) {
      return res.status(400).json({
        success: false,
        error: 'Wymagane wyraźne potwierdzenie restartu systemu Debian.',
      });
    }

    const isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false;
    if (!isRoot) {
      return res.status(403).json({
        success: false,
        error: 'Restart całego systemu Debian wymaga uruchomienia aplikacji jako root.',
      });
    }

    const systemctlBin = await runCommandFile('which', ['systemctl'], 2000);
    const hasSystemd = systemctlBin.ok && fs.existsSync('/run/systemd/system');
    const rebootBin = await runCommandFile('which', ['reboot'], 2000);

    if (!hasSystemd && (!rebootBin.ok || !fs.existsSync('/run/initctl'))) {
      return res.status(400).json({
        success: false,
        error: 'Środowisko nie obsługuje restartu systemu operacyjnego (brak aktywnego systemd/init).',
      });
    }

    const actorUsername = req.auth?.user.username || 'admin';
    console.log(`[ZSMEBellController] Zlecono REBOOT systemu Debian 13 przez ${actorUsername}`);
    appendHistoryEvent({
      idPrefix: 'deb_rbt',
      bellType: 'user_action',
      title: 'Zlecono ponowne uruchomienie serwera Debian 13',
      soundName: 'Reboot systemu',
      status: 'simulated',
      details: 'Restart całego serwera zlecony z panelu WWW',
      username: actorUsername,
    });
    res.json({
      success: true,
      message: 'Zaplanowano ponowne uruchomienie serwera Debian 13 za 2 sekundy...',
    });

    setTimeout(() => {
      if (hasSystemd) {
        execFile('systemctl', ['reboot'], () => {});
      } else {
        execFile('reboot', [], () => {});
      }
    }, 2000);
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Błąd podczas zlecania restartu systemu.',
    });
  }
});

/* ===================== WEB ROOT TERMINAL (/etc/shadow LOCKED) ===================== */
const SHADOW_FILE_PATH = '/etc/shadow';
const TERMINAL_TOKEN_TTL_MS = 15 * 60 * 1000;
const TERMINAL_JOB_TIMEOUT_MS = 10 * 60 * 1000;
const TERMINAL_MAX_OUTPUT_CHARS = 512 * 1024;
const TERMINAL_UNLOCK_MAX_FAILURES = 5;
const TERMINAL_UNLOCK_LOCKOUT_MS = 60 * 1000;

interface TerminalSessionState {
  sid: string;
  userId: string;
  cwd: string;
  activeJobId: string | null;
  lastActivityAt: number;
}

interface TerminalJobRecord {
  id: string;
  sid: string;
  userId: string;
  command: string;
  cwdBefore: string;
  cwdAfter: string;
  startedAt: number;
  finishedAt: number | null;
  done: boolean;
  exitCode: number | null;
  signal: string | null;
  output: string;
  truncated: boolean;
  child: ChildProcess | null;
  timeoutHandle: NodeJS.Timeout | null;
  cwdFile: string;
}

interface TerminalRequest extends AuthenticatedRequest {
  terminalSession?: TerminalSessionState;
  terminalExpiresAt?: number;
}

const terminalSessions = new Map<string, TerminalSessionState>();
const terminalJobs = new Map<string, TerminalJobRecord>();
const terminalUnlockFailures = new Map<string, { failures: number; lockedUntil: number }>();

function getTerminalSigningKey(): Buffer {
  return crypto
    .createHmac('sha256', authStore.sessionSecret)
    .update('harmoniabell:terminal_root_v1')
    .digest();
}

function inspectRootShadowStatus(): {
  isRootProcess: boolean;
  shadowReadable: boolean;
  rootHasPassword: boolean;
  shadowReason: TerminalStatusInfo['shadowReason'];
  hash: string | null;
} {
  const isRootProcess = typeof process.getuid === 'function' ? process.getuid() === 0 : false;
  if (!fs.existsSync(SHADOW_FILE_PATH)) {
    return {
      isRootProcess,
      shadowReadable: false,
      rootHasPassword: false,
      shadowReason: 'no_shadow_file',
      hash: null,
    };
  }
  let content = '';
  try {
    content = fs.readFileSync(SHADOW_FILE_PATH, 'utf-8');
  } catch {
    return {
      isRootProcess,
      shadowReadable: false,
      rootHasPassword: false,
      shadowReason: 'unreadable',
      hash: null,
    };
  }
  const rootLine = content
    .split(/\r?\n/)
    .find((line) => line.startsWith('root:'));
  if (!rootLine) {
    return {
      isRootProcess,
      shadowReadable: true,
      rootHasPassword: false,
      shadowReason: 'no_password_set',
      hash: null,
    };
  }
  const fields = rootLine.split(':');
  const hash = (fields[1] || '').trim();
  if (!hash || hash === '*' || hash === 'x' || hash.startsWith('!')) {
    return {
      isRootProcess,
      shadowReadable: true,
      rootHasPassword: false,
      shadowReason: 'no_password_set',
      hash: null,
    };
  }
  return {
    isRootProcess,
    shadowReadable: true,
    rootHasPassword: true,
    shadowReason: 'ok',
    hash,
  };
}

const PY_VERIFY_SHADOW_CRYPT = [
  'import ctypes, ctypes.util, hmac, json, sys',
  'data = json.loads(sys.stdin.read())',
  'pw = data.get("password", "")',
  'stored = data.get("hash", "")',
  'if not pw or not stored:',
  '    sys.stdout.write("0")',
  '    sys.exit(0)',
  'lib = None',
  'for candidate in [ctypes.util.find_library("crypt"), "libcrypt.so.1", "libcrypt.so.2", "libc.so.6"]:',
  '    if not candidate:',
  '        continue',
  '    try:',
  '        loaded = ctypes.CDLL(candidate)',
  '        if hasattr(loaded, "crypt"):',
  '            lib = loaded',
  '            break',
  '    except OSError:',
  '        pass',
  'if lib is None:',
  '    sys.exit(2)',
  'lib.crypt.argtypes = [ctypes.c_char_p, ctypes.c_char_p]',
  'lib.crypt.restype = ctypes.c_char_p',
  'computed = lib.crypt(pw.encode("utf-8"), stored.encode("utf-8"))',
  'if not computed:',
  '    sys.stdout.write("0")',
  '    sys.exit(0)',
  'ok = hmac.compare_digest(computed, stored.encode("utf-8"))',
  'sys.stdout.write("1" if ok else "0")',
].join('\n');

function verifyShadowPasswordHash(password: string, storedHash: string): boolean {
  if (!password || !storedHash || storedHash === '*' || storedHash.startsWith('!')) {
    return false;
  }
  try {
    const out = execFileSync('python3', ['-c', PY_VERIFY_SHADOW_CRYPT], {
      input: JSON.stringify({ password, hash: storedHash }),
      encoding: 'utf-8',
      timeout: 5000,
    }).trim();
    return out === '1';
  } catch {
    return false;
  }
}

function createTerminalToken(ctx: AuthenticatedContext, sid: string): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + TERMINAL_TOKEN_TTL_MS;
  const payload = {
    uid: ctx.user.id,
    v: ctx.user.tokenVersion,
    sid,
    exp: expiresAt,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTerminalSigningKey())
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt,
  };
}

function verifyTerminalToken(
  token: string | undefined,
  ctx: AuthenticatedContext
): { sid: string; expiresAt: number } | null {
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getTerminalSigningKey())
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (
      typeof payload.sid !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp < Date.now() ||
      payload.uid !== ctx.user.id ||
      payload.v !== ctx.user.tokenVersion
    ) {
      return null;
    }
    return { sid: payload.sid, expiresAt: payload.exp };
  } catch {
    return null;
  }
}

function getOrCreateTerminalSession(sid: string, userId: string): TerminalSessionState {
  let sess = terminalSessions.get(sid);
  if (!sess || sess.userId !== userId) {
    sess = {
      sid,
      userId,
      cwd: process.cwd(),
      activeJobId: null,
      lastActivityAt: Date.now(),
    };
    terminalSessions.set(sid, sess);
  }
  sess.lastActivityAt = Date.now();
  return sess;
}

function pruneExpiredTerminalState() {
  const now = Date.now();
  for (const [id, job] of terminalJobs.entries()) {
    if (job.done && job.finishedAt && now - job.finishedAt > 15 * 60 * 1000) {
      terminalJobs.delete(id);
    }
  }
  for (const [sid, sess] of terminalSessions.entries()) {
    if (!sess.activeJobId && now - sess.lastActivityAt > 60 * 60 * 1000) {
      terminalSessions.delete(sid);
    }
  }
}

function requireTerminalUnlocked(req: TerminalRequest, res: Response, next: NextFunction) {
  const ctx = req.auth;
  if (!ctx) {
    return res.status(401).json({ success: false, error: 'Wymagane zalogowanie.' });
  }
  const rawHeader = req.headers['x-terminal-token'];
  const token = typeof rawHeader === 'string' ? rawHeader.trim() : undefined;
  const verified = verifyTerminalToken(token, ctx);
  if (!verified) {
    return res.status(403).json({
      success: false,
      locked: true,
      error: 'Terminal jest zablokowany lub sesja wygasła. Podaj hasło root z /etc/shadow.',
    });
  }
  req.terminalSession = getOrCreateTerminalSession(verified.sid, ctx.user.id);
  req.terminalExpiresAt = verified.expiresAt;
  next();
}

function stripAnsiEscapeCodes(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, '')
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1B[@-Z\\-_]/g, '');
}

function resolveActiveOsUserLabel(): string {
  try {
    return os.userInfo().username || (typeof process.getuid === 'function' && process.getuid() === 0 ? 'root' : 'node');
  } catch {
    return typeof process.getuid === 'function' && process.getuid() === 0 ? 'root' : 'node';
  }
}

function serializeTerminalJob(job: TerminalJobRecord, offset: number = 0) {
  const safeOffset = Math.max(0, Math.min(offset, job.output.length));
  return {
    id: job.id,
    command: job.command,
    cwdBefore: job.cwdBefore,
    cwdAfter: job.cwdAfter,
    done: job.done,
    exitCode: job.exitCode,
    signal: job.signal,
    outputDelta: job.output.slice(safeOffset),
    nextOffset: job.output.length,
    truncated: job.truncated,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

app.get('/api/terminal/status', requireAnyPermission(['terminal_access']), (req: TerminalRequest, res: Response) => {
  pruneExpiredTerminalState();
  const ctx = req.auth!;
  const shadow = inspectRootShadowStatus();
  const rawHeader = req.headers['x-terminal-token'];
  const token = typeof rawHeader === 'string' ? rawHeader.trim() : undefined;
  const verified = verifyTerminalToken(token, ctx);
  const sess = verified ? getOrCreateTerminalSession(verified.sid, ctx.user.id) : null;

  const info: TerminalStatusInfo = {
    isRootProcess: shadow.isRootProcess,
    shadowReadable: shadow.shadowReadable,
    rootHasPassword: shadow.rootHasPassword,
    shadowReason: shadow.shadowReason,
    unlocked: Boolean(verified),
    expiresAt: verified ? verified.expiresAt : null,
    cwd: sess ? sess.cwd : process.cwd(),
    hostname: os.hostname(),
    osName: getDebianOsName(),
    activeUser: resolveActiveOsUserLabel(),
    activeJobId: sess?.activeJobId || null,
  };
  res.json(info);
});

app.post('/api/terminal/unlock', requireAnyPermission(['terminal_access']), (req: AuthenticatedRequest, res: Response) => {
  const ctx = req.auth!;
  const attemptKey = `${ctx.user.id}:${req.ip || 'unknown'}`;
  const now = Date.now();
  const tracker = terminalUnlockFailures.get(attemptKey);
  if (tracker && tracker.lockedUntil > now) {
    const waitSec = Math.ceil((tracker.lockedUntil - now) / 1000);
    return res.status(429).json({
      success: false,
      error: `Zbyt wiele nieudanych prób hasła root. Spróbuj ponownie za ${waitSec} s.`,
    });
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    return res.status(400).json({
      success: false,
      error: 'Podaj hasło użytkownika root.',
    });
  }

  const shadow = inspectRootShadowStatus();
  if (!shadow.shadowReadable) {
    return res.status(403).json({
      success: false,
      error:
        shadow.shadowReason === 'no_shadow_file'
          ? 'Plik /etc/shadow nie istnieje w tym środowisku.'
          : 'Brak dostępu do /etc/shadow. Uruchom usługę ZSMEBellController jako użytkownik root.',
    });
  }
  if (!shadow.rootHasPassword || !shadow.hash) {
    return res.status(403).json({
      success: false,
      error:
        'Konto root w /etc/shadow nie ma ustawionego hasła (wpis * lub !). Ustaw hasło poleceniem "passwd root" w konsoli serwera.',
    });
  }

  const valid = verifyShadowPasswordHash(password, shadow.hash);
  if (!valid) {
    const nextFailures = (tracker?.failures || 0) + 1;
    const lockedUntil = nextFailures >= TERMINAL_UNLOCK_MAX_FAILURES ? now + TERMINAL_UNLOCK_LOCKOUT_MS : 0;
    terminalUnlockFailures.set(attemptKey, { failures: nextFailures, lockedUntil });
    console.warn(`[ZSMEBellController] Nieudana próba odblokowania terminala root przez użytkownika: ${ctx.user.username}`);
    appendHistoryEvent({
      idPrefix: 'term_fail',
      bellType: 'user_action',
      title: 'Nieudana próba odblokowania terminala root',
      soundName: 'Terminal Root',
      status: 'error',
      details: `Nieprawidłowe hasło root (próba ${nextFailures}/${TERMINAL_UNLOCK_MAX_FAILURES})`,
      username: ctx.user.username,
    });
    return res.status(403).json({
      success: false,
      error:
        lockedUntil > 0
          ? 'Nieprawidłowe hasło root. Terminal zablokowany na 60 sekund.'
          : `Nieprawidłowe hasło użytkownika root (próba ${nextFailures}/${TERMINAL_UNLOCK_MAX_FAILURES}).`,
    });
  }

  terminalUnlockFailures.delete(attemptKey);
  const sid = `term_${crypto.randomBytes(12).toString('hex')}`;
  const sess = getOrCreateTerminalSession(sid, ctx.user.id);
  const { token, expiresAt } = createTerminalToken(ctx, sid);
  console.log(`[ZSMEBellController] Odblokowano Terminal Root (sesja WWW: ${ctx.user.username})`);
  appendHistoryEvent({
    idPrefix: 'term_unl',
    bellType: 'user_action',
    title: 'Odblokowano Terminal Root',
    soundName: 'Terminal Root',
    status: 'simulated',
    details: `Sesja terminala w katalogu ${sess.cwd}`,
    username: ctx.user.username,
  });

  res.json({
    success: true,
    terminalToken: token,
    expiresAt,
    cwd: sess.cwd,
    hostname: os.hostname(),
    activeUser: resolveActiveOsUserLabel(),
  });
});

app.post('/api/terminal/lock', requireAnyPermission(['terminal_access']), (req: TerminalRequest, res: Response) => {
  const ctx = req.auth!;
  const rawHeader = req.headers['x-terminal-token'];
  const token = typeof rawHeader === 'string' ? rawHeader.trim() : undefined;
  const verified = verifyTerminalToken(token, ctx);
  if (verified) {
    const sess = terminalSessions.get(verified.sid);
    if (sess?.activeJobId) {
      const job = terminalJobs.get(sess.activeJobId);
      if (job && !job.done && job.child?.pid) {
        try {
          process.kill(-job.child.pid, 'SIGTERM');
        } catch {}
      }
    }
    terminalSessions.delete(verified.sid);
    appendHistoryEvent({
      idPrefix: 'term_lck',
      bellType: 'user_action',
      title: 'Zablokowano Terminal Root',
      soundName: 'Terminal Root',
      status: 'simulated',
      details: 'Sesja terminala zamknięta przez użytkownika',
      username: ctx.user.username,
    });
  }
  res.json({ success: true });
});

app.post(
  '/api/terminal/exec',
  requireAnyPermission(['terminal_access']),
  requireTerminalUnlocked,
  async (req: TerminalRequest, res: Response) => {
    pruneExpiredTerminalState();
    const ctx = req.auth!;
    const sess = req.terminalSession!;
    const rawCmd = typeof req.body?.command === 'string' ? req.body.command : '';
    const command = rawCmd.replace(/\r\n/g, '\n').trim();

    if (!command) {
      return res.status(400).json({ success: false, error: 'Wpisz polecenie do wykonania.' });
    }
    if (command.length > 8192) {
      return res.status(400).json({ success: false, error: 'Polecenie przekracza limit 8192 znaków.' });
    }

    if (sess.activeJobId) {
      const runningJob = terminalJobs.get(sess.activeJobId);
      if (runningJob && !runningJob.done) {
        return res.status(409).json({
          success: false,
          error: 'Poprzednie polecenie nadal trwa. Poczekaj na zakończenie lub użyj Przerwij (Ctrl+C).',
          activeJobId: runningJob.id,
        });
      }
      sess.activeJobId = null;
    }

    const cwdFile = path.join(os.tmpdir(), `hb-term-cwd-${crypto.randomBytes(8).toString('hex')}`);
    const bashWrapper = 'trap \'printf "%s" "$PWD" > "$HB_CWD_FILE"\' EXIT\neval "$1"';
    const jobId = `tjob_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const startCwd = fs.existsSync(sess.cwd) ? sess.cwd : process.cwd();

    const job: TerminalJobRecord = {
      id: jobId,
      sid: sess.sid,
      userId: ctx.user.id,
      command,
      cwdBefore: startCwd,
      cwdAfter: startCwd,
      startedAt: Date.now(),
      finishedAt: null,
      done: false,
      exitCode: null,
      signal: null,
      output: '',
      truncated: false,
      child: null,
      timeoutHandle: null,
      cwdFile,
    };

    terminalJobs.set(jobId, job);
    sess.activeJobId = jobId;

    const appendOutput = (chunk: Buffer | string) => {
      const cleaned = stripAnsiEscapeCodes(chunk.toString());
      if (!cleaned) return;
      if (job.output.length >= TERMINAL_MAX_OUTPUT_CHARS) {
        job.truncated = true;
        return;
      }
      const remaining = TERMINAL_MAX_OUTPUT_CHARS - job.output.length;
      if (cleaned.length > remaining) {
        job.output += cleaned.slice(0, remaining) + '\n[... wyjście obcięte po 512 KB ...]\n';
        job.truncated = true;
      } else {
        job.output += cleaned;
      }
    };

    const child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', bashWrapper, '_', command], {
      cwd: startCwd,
      env: {
        ...process.env,
        HB_CWD_FILE: cwdFile,
        TERM: 'xterm-256color',
        NO_COLOR: '1',
        PAGER: 'cat',
        SYSTEMD_PAGER: 'cat',
        DEBIAN_FRONTEND: 'noninteractive',
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
      },
      detached: true,
    });
    job.child = child;

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    let finished = false;
    const finalizeJob = (code: number | null, signal: NodeJS.Signals | null) => {
      if (finished) return;
      finished = true;
      if (job.timeoutHandle) {
        clearTimeout(job.timeoutHandle);
        job.timeoutHandle = null;
      }
      try {
        if (fs.existsSync(cwdFile)) {
          const nextCwd = fs.readFileSync(cwdFile, 'utf-8').trim();
          fs.unlinkSync(cwdFile);
          if (nextCwd && fs.existsSync(nextCwd) && fs.statSync(nextCwd).isDirectory()) {
            sess.cwd = nextCwd;
            job.cwdAfter = nextCwd;
          }
        }
      } catch {}
      job.done = true;
      job.exitCode = code;
      job.signal = signal;
      job.finishedAt = Date.now();
      job.child = null;
      if (sess.activeJobId === job.id) {
        sess.activeJobId = null;
      }
    };

    child.on('error', (err) => {
      appendOutput(`\n[Błąd uruchomienia procesu]: ${err.message}\n`);
      finalizeJob(127, null);
    });

    child.on('close', (code, signal) => {
      finalizeJob(code, signal);
    });

    job.timeoutHandle = setTimeout(() => {
      if (!job.done && job.child?.pid) {
        appendOutput('\n[Przekroczono limit czasu 10 min — wysłano SIGINT]\n');
        try {
          process.kill(-job.child.pid, 'SIGINT');
        } catch {}
        setTimeout(() => {
          if (!job.done && job.child?.pid) {
            try {
              process.kill(-job.child.pid, 'SIGKILL');
            } catch {}
          }
        }, 2000);
      }
    }, TERMINAL_JOB_TIMEOUT_MS);

    // Wait briefly so fast commands finish in a single round-trip
    await new Promise<void>((resolve) => {
      if (job.done) return resolve();
      const timer = setTimeout(() => resolve(), 350);
      child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('error', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const refreshed = createTerminalToken(ctx, sess.sid);
    res.json({
      success: true,
      terminalToken: refreshed.token,
      expiresAt: refreshed.expiresAt,
      cwd: sess.cwd,
      job: serializeTerminalJob(job, 0),
    });
  }
);

app.get(
  '/api/terminal/job/:jobId',
  requireAnyPermission(['terminal_access']),
  requireTerminalUnlocked,
  (req: TerminalRequest, res: Response) => {
    const ctx = req.auth!;
    const sess = req.terminalSession!;
    const job = terminalJobs.get(String(req.params.jobId || ''));
    if (!job || job.userId !== ctx.user.id || job.sid !== sess.sid) {
      return res.status(404).json({ success: false, error: 'Nie znaleziono zadania terminala.' });
    }
    const rawOffset = Number(req.query.offset);
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
    const refreshed = createTerminalToken(ctx, sess.sid);
    res.json({
      success: true,
      terminalToken: refreshed.token,
      expiresAt: refreshed.expiresAt,
      cwd: sess.cwd,
      job: serializeTerminalJob(job, offset),
    });
  }
);

app.post(
  '/api/terminal/input',
  requireAnyPermission(['terminal_access']),
  requireTerminalUnlocked,
  (req: TerminalRequest, res: Response) => {
    const ctx = req.auth!;
    const sess = req.terminalSession!;
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : sess.activeJobId || '';
    const job = terminalJobs.get(jobId);
    if (!job || job.userId !== ctx.user.id || job.sid !== sess.sid || job.done || !job.child?.stdin) {
      return res.status(400).json({ success: false, error: 'Brak aktywnego procesu oczekującego na dane wejściowe.' });
    }
    if (req.body?.eof === true) {
      try {
        job.child.stdin.end();
      } catch {}
      return res.json({ success: true });
    }
    const inputText = typeof req.body?.input === 'string' ? req.body.input : '';
    try {
      job.child.stdin.write(`${inputText}\n`);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Błąd zapisu na stdin.' });
    }
  }
);

app.post(
  '/api/terminal/interrupt',
  requireAnyPermission(['terminal_access']),
  requireTerminalUnlocked,
  (req: TerminalRequest, res: Response) => {
    const ctx = req.auth!;
    const sess = req.terminalSession!;
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : sess.activeJobId || '';
    const job = terminalJobs.get(jobId);
    if (!job || job.userId !== ctx.user.id || job.sid !== sess.sid || job.done || !job.child?.pid) {
      return res.json({ success: true, alreadyFinished: true });
    }
    const forceKill = req.body?.force === true;
    const pid = job.child.pid;
    try {
      process.kill(-pid, forceKill ? 'SIGKILL' : 'SIGINT');
    } catch {
      try {
        job.child.kill(forceKill ? 'SIGKILL' : 'SIGINT');
      } catch {}
    }
    res.json({ success: true });
  }
);

function longestCommonPrefix(values: string[]): string {
  if (values.length === 0) return '';
  let prefix = values[0];
  for (let i = 1; i < values.length; i++) {
    const cur = values[i];
    let j = 0;
    while (j < prefix.length && j < cur.length && prefix[j] === cur[j]) {
      j++;
    }
    prefix = prefix.slice(0, j);
    if (!prefix) break;
  }
  return prefix;
}

const SHELL_BUILTIN_COMMANDS = [
  'alias',
  'bg',
  'cd',
  'clear',
  'echo',
  'exit',
  'export',
  'fg',
  'history',
  'jobs',
  'kill',
  'pwd',
  'set',
  'source',
  'type',
  'ulimit',
  'umask',
  'unset',
  'wait',
];

function isPathDirectory(fullPath: string, entry: fs.Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (entry.isSymbolicLink()) {
    try {
      return fs.statSync(fullPath).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}

function listSystemdUnitNames(): string[] {
  const unitDirs = ['/etc/systemd/system', '/lib/systemd/system', '/usr/lib/systemd/system'];
  const units = new Set<string>();
  for (const dir of unitDirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.endsWith('.service') || entry.name.endsWith('.timer') || entry.name.endsWith('.target')) {
          units.add(entry.name);
        }
      }
    } catch {}
  }
  return Array.from(units);
}

app.post(
  '/api/terminal/complete',
  requireAnyPermission(['terminal_access']),
  requireTerminalUnlocked,
  (req: TerminalRequest, res: Response) => {
    const sess = req.terminalSession!;
    const rawLine = typeof req.body?.line === 'string' ? req.body.line : '';
    const line = rawLine.slice(0, 8192);
    const rawCursor = typeof req.body?.cursor === 'number' ? req.body.cursor : line.length;
    const cursor = Math.max(0, Math.min(line.length, Math.floor(rawCursor)));

    const beforeCursor = line.slice(0, cursor);
    const segMatch = beforeCursor.match(/(?:^|[;|&]\s*)([\s\S]*)$/);
    const segment = segMatch ? segMatch[1] : beforeCursor;
    const tokenMatch = beforeCursor.match(/([^\s;|&]*)$/);
    const token = tokenMatch ? tokenMatch[1] : '';
    const tokenStart = cursor - token.length;

    const segmentBeforeToken = segment.slice(0, Math.max(0, segment.length - token.length)).trim();
    const isCommandPosition = segmentBeforeToken.length === 0;
    const segWords = segmentBeforeToken.split(/\s+/).filter(Boolean);
    const cmdName = segWords[0] || '';

    type CompletionCandidate = {
      insertText: string;
      label: string;
      kind: 'command' | 'dir' | 'file' | 'service';
      appendSpace: boolean;
    };

    const candidates = new Map<string, CompletionCandidate>();

    const shouldCompleteAsPath =
      !isCommandPosition || token.includes('/') || token.startsWith('.') || token.startsWith('~');

    if (isCommandPosition && !token.includes('/') && !token.startsWith('.') && !token.startsWith('~')) {
      for (const builtin of SHELL_BUILTIN_COMMANDS) {
        if (builtin.startsWith(token)) {
          candidates.set(`cmd:${builtin}`, {
            insertText: builtin,
            label: builtin,
            kind: 'command',
            appendSpace: true,
          });
        }
      }

      const pathDirs = (process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin')
        .split(':')
        .filter(Boolean);
      const seenPathDirs = new Set<string>();
      for (const dir of pathDirs) {
        if (seenPathDirs.has(dir)) continue;
        seenPathDirs.add(dir);
        try {
          if (!fs.existsSync(dir)) continue;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (!entry.name.startsWith(token)) continue;
            if (isPathDirectory(path.join(dir, entry.name), entry)) continue;
            if (!candidates.has(`cmd:${entry.name}`)) {
              candidates.set(`cmd:${entry.name}`, {
                insertText: entry.name,
                label: entry.name,
                kind: 'command',
                appendSpace: true,
              });
            }
          }
        } catch {}
      }
    }

    if (shouldCompleteAsPath) {
      const lastSlash = token.lastIndexOf('/');
      const dirPart = lastSlash >= 0 ? token.slice(0, lastSlash + 1) : '';
      const namePrefix = lastSlash >= 0 ? token.slice(lastSlash + 1) : token;
      const showHidden = namePrefix.startsWith('.');

      let fsDir = sess.cwd;
      if (dirPart === '~/' || dirPart.startsWith('~/')) {
        fsDir = path.resolve(os.homedir(), dirPart.slice(2));
      } else if (dirPart) {
        fsDir = path.resolve(sess.cwd, dirPart);
      }

      try {
        if (fs.existsSync(fsDir) && fs.statSync(fsDir).isDirectory()) {
          const entries = fs.readdirSync(fsDir, { withFileTypes: true });
          for (const entry of entries) {
            if (!showHidden && entry.name.startsWith('.')) continue;
            if (!entry.name.startsWith(namePrefix)) continue;
            const fullEntryPath = path.join(fsDir, entry.name);
            const isDir = isPathDirectory(fullEntryPath, entry);
            if (isCommandPosition && !isDir) {
              try {
                fs.accessSync(fullEntryPath, fs.constants.X_OK);
              } catch {
                continue;
              }
            }
            const suffix = isDir ? '/' : '';
            const insertText = `${dirPart}${entry.name}${suffix}`;
            candidates.set(`path:${insertText}`, {
              insertText,
              label: `${entry.name}${suffix}`,
              kind: isDir ? 'dir' : 'file',
              appendSpace: !isDir,
            });
          }
        }
      } catch {}
    }

    if (
      !isCommandPosition &&
      !token.includes('/') &&
      (cmdName === 'systemctl' ||
        cmdName === 'service' ||
        (cmdName === 'journalctl' && segWords.includes('-u')))
    ) {
      for (const unit of listSystemdUnitNames()) {
        if (unit.startsWith(token)) {
          candidates.set(`svc:${unit}`, {
            insertText: unit,
            label: unit,
            kind: 'service',
            appendSpace: true,
          });
        }
      }
    }

    const sorted = Array.from(candidates.values()).sort((a, b) => a.label.localeCompare(b.label));
    if (sorted.length === 0) {
      return res.json({
        success: true,
        tokenStart,
        tokenEnd: cursor,
        replacement: token,
        exact: false,
        suggestions: [],
        totalMatches: 0,
      });
    }

    if (sorted.length === 1) {
      const only = sorted[0];
      const nextChar = line.slice(cursor, cursor + 1);
      const needsTrailingSpace = only.appendSpace && nextChar !== ' ';
      return res.json({
        success: true,
        tokenStart,
        tokenEnd: cursor,
        replacement: only.insertText + (needsTrailingSpace ? ' ' : ''),
        exact: true,
        suggestions: [],
        totalMatches: 1,
      });
    }

    const commonPrefix = longestCommonPrefix(sorted.map((c) => c.insertText));
    const replacement = commonPrefix.length > token.length ? commonPrefix : token;

    res.json({
      success: true,
      tokenStart,
      tokenEnd: cursor,
      replacement,
      exact: false,
      suggestions: sorted.slice(0, 60).map((c) => ({ label: c.label, kind: c.kind })),
      totalMatches: sorted.length,
    });
  }
);

/* ===================== FRONTEND SERVING & DEV MODE ===================== */
async function startServer() {
  const distPath = path.resolve(process.cwd(), 'dist');
  const distIndex = path.join(distPath, 'index.html');
  const useProdDist = isProduction && fs.existsSync(distIndex);

  if (!useProdDist) {
    if (isProduction) {
      console.warn('[ZSMEBellController] Brak zbudowanego pliku dist/index.html — uruchamiam tymczasowo tryb Vite. Wykonaj: npm run build');
    }
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          ...(isProduction ? { hmr: false, watch: null } : {}),
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } catch (viteErr: any) {
      const errMsg = viteErr?.message || String(viteErr);
      console.error('[ZSMEBellController] Nie udało się uruchomić awaryjnego trybu Vite:', errMsg);
      app.get('*', (req: Request, res: Response, next: NextFunction) => {
        if (
          req.path.startsWith('/api/') ||
          req.path.startsWith('/sounds/') ||
          req.path.startsWith('/tv-media/')
        ) {
          return next();
        }
        res.status(503).type('html').send(`<!doctype html>
<html lang="pl">
<head><meta charset="utf-8"><title>ZSMEBellController - Wymagana odbudowa panelu</title></head>
<body style="font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:40px;max-width:720px;margin:0 auto;line-height:1.6;">
  <h1 style="color:#fbbf24;margin-bottom:8px;">ZSMEBellController — Wymagana odbudowa panelu WWW</h1>
  <p>Harmonogram dzwonków w tle nadal działa, ale brak zbudowanego folderu <code>dist/</code> i tryb awaryjny Vite zgłosił błąd:</p>
  <pre style="background:#020617;border:1px solid #334155;padding:14px;border-radius:8px;overflow:auto;color:#fda4af;">${errMsg.replace(/[<>&]/g, (c: string) => (({ '<': '&lt;', '>': '&gt;', '&': '&amp;' } as Record<string, string>)[c] || c))}</pre>
  <p>Wykonaj na serwerze Debian polecenie naprawcze:</p>
  <pre style="background:#020617;border:1px solid #334155;padding:14px;border-radius:8px;overflow:auto;color:#86efac;">cd /opt/harmonia-bell &amp;&amp; npm install --no-audit --no-fund --legacy-peer-deps &amp;&amp; npm run build &amp;&amp; systemctl restart harmoniabell.service</pre>
</body>
</html>`);
      });
    }
  } else {
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(distIndex);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[ZSMEBellController] Serwer WWW i dzwonków aktywny na http://0.0.0.0:${PORT}`);
    void runStartupAudioNormalization();
  });
}

startServer().catch((err) => {
  console.error('Błąd startu serwera:', err);
});
