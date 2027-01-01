import type { Disk, DumpAnalysis, HelloMessage, Mode, SnapshotMessage, TopProcesses } from './protocol';
import type { CdbInfo, DiagReport, DumpsResult, InstallWinDbgResult } from './diag';
import type { AppRule, CurvePoint, CurveProfile, FanProfile, FanRole, FanSource, FanState } from './fans';
import type { HistoryPoint } from './metrics';
import type { AuditReport } from './audit';
import type { PcSnapshot, SnapshotSummary } from './snapshots';
import type { SmartDiskHistory } from './smart';
import type { DriverInventory, WuResult } from './drivers';
import type { ExportResult, OpenResult } from './package';
import { DEFAULT_RGB_SETTINGS, type RgbSettings, type RgbUiState } from './rgb';

export type NotifyKind = 'whea' | 'tdr' | 'throttle' | 'smart';

/** Dokąd prowadzi kliknięcie powiadomienia (okno samo wybiera odpowiednik w trybie zwykłym). */
export type NavTarget = 'dashboard' | 'disks' | 'diag' | 'recorder' | 'fans' | 'settings';

export type TrayTemp = 'off' | 'cpu' | 'gpu';

export type StressLevel = 'light' | 'medium' | 'high';

export interface StressState {
  running: boolean;
  level: StressLevel;
  seconds: 30 | 60;
  /** próg przerwania, °C (60–90) */
  limit: number;
  startedAt: number | null;
  endsAt: number | null;
  threads: number;
  startTemp: number | null;
  maxTemp: number | null;
  lastTemp: number | null;
  result: { ok: boolean; reason: string; at: number } | null;
}

export interface NotifySettings {
  whea: boolean;
  tdr: boolean;
  throttle: boolean;
  smart: boolean;
  /** Nie przeszkadzaj w aplikacjach pełnoekranowych: zdarzenie trafia tylko do dziennika w aplikacji. */
  dnd: boolean;
}

export interface NotifyEntry {
  id: string;
  at: number;
  kind: NotifyKind;
  title: string;
  body: string;
  /** czy baner Windows został pokazany */
  shown: boolean;
  /** dlaczego nie: kategoria wyłączona albo gra pełnoekranowa */
  reason?: 'off' | 'fullscreen';
  /** dławienie: program, który najbardziej obciążał wtedy CPU/GPU (od 1.0.4) */
  culprit?: string;
}

export interface Settings {
  version: 1;
  /** Tryb czujników: 'full' = PawnIO (domyślny), 'safe' = Anti-Cheat (awaryjny, bez sterownika jądra). */
  mode: Mode;
  /** Czy prosić o uprawnienia administratora (dyski, a w przyszłości Minidump i wentylatory). */
  elevate: boolean;
  intervalMs: number;
  /** Widok zaawansowany: surowe wartości, wszystkie kolumny, atrybuty SMART. */
  advanced: boolean;
  /** Start z Windows (zadanie w Harmonogramie). null = jeszcze nie ustawione (wersja zainstalowana włącza je domyślnie). */
  autostart: boolean | null;
  /** Powitanie przy pierwszym uruchomieniu już pokazane. */
  welcomed: boolean;
  /** Powiadomienia systemowe (od 1.1). */
  notify: NotifySettings;
  /** Temperatura na ikonie zasobnika (od 1.1). */
  trayTemp: TrayTemp;
  /** Aktualizacje (od 1.0.2): auto = sprawdzaj co 6 h, skip = wersja pominięta przez użytkownika. */
  updates: UpdateSettings;
  /** Stabilność → „Wyczyść”: pokazuj tylko zdarzenia od tej chwili (null = wszystkie). */
  diagSince: number | null;
  /** Podświetlenie RGB (zakładka „Podświetlenie”); domyślnie wyłączone. */
  rgb: RgbSettings;
}

export interface UpdateSettings {
  auto: boolean;
  skip: string | null;
}

export type UpdatePhase = 'disabled' | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error';

export interface UpdateState {
  phase: UpdatePhase;
  current: string;
  /** najnowsza wersja na GitHubie (po sprawdzeniu) */
  latest: string | null;
  percent: number | null;
  message: string | null;
  checkedAt: number | null;
  portable: boolean;
}

export interface AppInfo {
  version: string;
  /** Wersja zainstalowana (Program Files); przenośna i deweloperska = false. */
  installed: boolean;
  portable: boolean;
  autostart: boolean | null;
}

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  // Pełny domyślnie: PawnIO jest podpisany i anti-cheaty go przepuszczają (sprawdzone z Vanguard).
  // Anti-Cheat zostaje jako awaryjny wyłącznik, gdyby jakaś gra zablokowała sterownik.
  mode: 'full',
  elevate: true,
  intervalMs: 1000,
  advanced: false,
  autostart: null,
  welcomed: false,
  notify: { whea: true, tdr: true, throttle: true, smart: true, dnd: true },
  trayTemp: 'off',
  updates: { auto: true, skip: null },
  diagSince: null,
  rgb: DEFAULT_RGB_SETTINGS,
};

export type SidecarPhase =
  | 'starting' // uruchamianie procesu / czekanie na UAC
  | 'connecting'
  | 'running'
  | 'restarting'
  | 'stopped'
  | 'failed';

export interface SidecarStatus {
  phase: SidecarPhase;
  /** Tryb, o który prosił użytkownik. */
  requestedMode: Mode;
  /** Czy prosiliśmy o administratora i czy się udało. */
  elevation: 'not-requested' | 'granted' | 'denied' | 'pending';
  hello: HelloMessage | null;
  /** Komunikat dla użytkownika (po polsku) — np. czemu działa wersja ograniczona. */
  notice: string | null;
  lastError: string | null;
}

// ---------- czarna skrzynka ----------

export interface RecorderColumn {
  /** id czujnika (albo sig:… dla sygnałów) */
  k: string;
  /** nazwa czujnika */
  n: string;
  /** typ czujnika (Temperature, Voltage…) */
  t: string;
  /** nazwa urządzenia */
  h: string;
  /** typ urządzenia (Cpu, GpuNvidia, SuperIO…) */
  ht: string;
}

/** Tabela kolumnowa: t[i] = czas próbki, series[c][i] = wartość kolumny c. */
export interface RecorderData {
  mode: string;
  columns: RecorderColumn[];
  t: number[];
  series: (number | null)[][];
  /** top procesy dla każdej próbki (od 1.1; brak w starszych zapisach) */
  top?: (TopProcesses | null)[];
}

export interface CrashEvent {
  id: number;
  provider: string;
  time: number;
  title: string;
  bugcheck: string | null;
  data: Record<string, string>;
}

export interface IncidentSummary {
  id: string;
  kind: 'crash' | 'test';
  /** czas awarii (najwcześniejsze zdarzenie) */
  at: number;
  lastSampleAt: number;
  events: CrashEvent[];
  seconds: number;
}

export interface Incident {
  id: string;
  kind: 'crash' | 'test';
  at: number;
  lastSampleAt: number;
  events: CrashEvent[];
  data: RecorderData;
}

export interface SantanaApi {
  getSettings(): Promise<Settings>;
  setMode(mode: Mode): void;
  setElevate(elevate: boolean): void;
  setAdvanced(advanced: boolean): void;
  getStatus(): Promise<SidecarStatus>;
  onStatus(cb: (s: SidecarStatus) => void): () => void;
  onSnapshot(cb: (s: SnapshotMessage) => void): () => void;
  getHistory(): Promise<HistoryPoint[]>;
  getDisks(): Promise<Disk[] | null>;
  onDisks(cb: (d: Disk[]) => void): () => void;
  refreshDisks(): void;
  recorderLive(): Promise<RecorderData | null>;
  listIncidents(): Promise<IncidentSummary[]>;
  getIncident(id: string): Promise<Incident | null>;
  deleteIncident(id: string): Promise<void>;
  saveTestIncident(): Promise<IncidentSummary | null>;
  onIncident(cb: (i: IncidentSummary) => void): () => void;
  gameData(): Promise<import('../main/gaming').GameData>;
  gameNames(names:string[]):Promise<void>;
  fansGet(): Promise<FanState | null>;
  onFans(cb: (s: FanState) => void): () => void;
  fansSetProfile(p: FanProfile): void;
  fansSetChannel(
    id: string,
    patch: { name?: string; role?: FanRole; source?: FanSource; hysteresis?: number; response?: number; sensors?: string[]; sensorMode?: 'max' | 'avg' },
  ): void;
  fansSetAuto(patch: { rules?: AppRule[]; fullscreen?: { enabled: boolean; profile: FanProfile }; cooldownSec?: number }): void;
  fansListProcesses(): Promise<string[]>;
  /** Okno wyboru pliku .exe → sama nazwa pliku (albo null). */
  fansPickExe(): Promise<string | null>;
  stressGet(): Promise<StressState>;
  stressStart(opts: { level: StressLevel; seconds: 30 | 60; limit: number }): Promise<StressState>;
  stressStop(): void;
  onStress(cb: (s: StressState) => void): () => void;
  setTrayTemp(v: TrayTemp): Promise<Settings>;
  onSettings(cb: (s: Settings) => void): () => void;
  /** points = null → przywróć domyślną krzywą profilu */
  fansSetCurve(id: string, profile: CurveProfile, points: CurvePoint[] | null): void;
  fansCalibrate(id: string): void;
  fansCancelCalibration(): void;
  fansIdentify(id: string): void;
  diagScan(days: number): Promise<DiagReport>;
  /** true = pokazuj problemy dopiero od teraz, false = pokaż całą historię; zwraca nowy raport. */
  diagClear(clear: boolean): Promise<DiagReport>;
  diagDumps(): Promise<DumpsResult>;
  diagCdb(): Promise<CdbInfo>;
  /** Instaluje WinDbg (winget, bez administratora); zwraca nowy stan cdb. */
  diagInstallWinDbg(): Promise<InstallWinDbgResult>;
  diagAnalyze(path: string): Promise<DumpAnalysis>;
  diagEnableDumps(): Promise<{ ok: boolean; message: string }>;
  /** Kopiuje raport do schowka; zwraca liczbę znaków. */
  diagCopyReport(): Promise<number>;
  /** Kopiuje raport dla AI o jednym zrzucie; false = brak udanej analizy. */
  diagCopyAiReport(path: string): Promise<boolean>;
  openExternal(target: 'pawnio' | 'windbg-store'): void;
  restartSidecar(): void;
  appInfo(): Promise<AppInfo>;
  setAutostart(enabled: boolean): Promise<{ ok: boolean; message: string }>;
  installPawnIo(): Promise<{ ok: boolean; message: string }>;
  setWelcomed(): void;
  // ---------- etap 6 ----------
  setNotify(patch: Partial<NotifySettings>): Promise<Settings>;
  notifyList(): Promise<NotifyEntry[]>;
  notifyClear(): Promise<void>;
  /** Pokazuje powiadomienie testowe; false = Windows nie obsługuje powiadomień. */
  notifyTest(): Promise<boolean>;
  onNotify(cb: (e: NotifyEntry) => void): () => void;
  smartHistory(): Promise<SmartDiskHistory[]>;
  smartAck(key: string): Promise<SmartDiskHistory[]>;
  onSmartHistory(cb: (h: SmartDiskHistory[]) => void): () => void;
  auditRun(): Promise<AuditReport>;
  snapshotsList(): Promise<SnapshotSummary[]>;
  snapshotGet(id: string): Promise<PcSnapshot | null>;
  /** id = null → bieżący stan (bez zapisu) */
  snapshotCurrent(): Promise<PcSnapshot>;
  snapshotCreate(name: string): Promise<SnapshotSummary>;
  snapshotRename(id: string, name: string): Promise<void>;
  snapshotDelete(id: string): Promise<void>;
  // ---------- aktualizacje ----------
  updateState(): Promise<UpdateState>;
  /** Sprawdza teraz; gdy jest nowa wersja, pokazuje okno z pytaniem. */
  updateCheck(): Promise<UpdateState>;
  /** Ponownie pokazuje okno z pytaniem (dostępna wersja). */
  updateAsk(): void;
  setUpdateAuto(auto: boolean): Promise<Settings>;
  onUpdate(cb: (s: UpdateState) => void): () => void;
  // ---------- sterowniki ----------
  driversScan(): Promise<DriverInventory>;
  /** force = pomiń pamięć podręczną (30 min) */
  driversWu(force: boolean): Promise<WuResult>;
  /** 'wu-optional' | 'wu' | 'devmgmt' | adres https z listy dozwolonych */
  driversOpen(target: string): void;
  // ---------- paczka .santanapc (1.1.0) ----------
  packageExport(): Promise<ExportResult>;
  packageOpenDialog(): Promise<OpenResult>;
  packageOpenPath(path: string): Promise<OpenResult>;
  /** paczka z dwukliku przy starcie (raz) */
  packagePending(): Promise<OpenResult | null>;
  onPackageOpened(cb: (r: OpenResult) => void): () => void;
  /** Kliknięto powiadomienie: przejdź do zakładki. */
  onNavigate(cb: (t: NavTarget) => void): () => void;
  /** ścieżka upuszczonego pliku (webUtils) */
  pathForFile(file: File): string;
  // ---------- podświetlenie RGB ----------
  rgbGet(): Promise<RgbUiState>;
  /** Włącza / wyłącza sterowanie. Odmowa (np. działa SignalRGB) → `notice` w zwróconym stanie, `enabled` false. */
  rgbSetEnabled(enabled: boolean): Promise<RgbUiState>;
  /** Nowa konfiguracja (sprawdzana w procesie głównym); wysyłana do kontrolera z opóźnieniem 150 ms. */
  rgbSetConfig(config: unknown): void;
  rgbSetOptions(patch: { offOnLock?: boolean; offOnSleep?: boolean }): Promise<RgbUiState>;
  /** „Zapisz w płycie” */
  rgbSave(): Promise<RgbUiState>;
  /** Test diod: pierwsze `count` diod strefy `zone` na biało; zone = -1 kończy test. */
  rgbTest(zone: number, count: number): void;
  /** Przywraca światła sprzed włączenia i wyłącza sterowanie. */
  rgbRestoreSnapshot(): Promise<RgbUiState>;
  /** Synchronizacja pamięci RAM Corsair z resztą świateł (config.ram.enabled). Odmowa → `notice` (np. wymaga pełnego trybu). */
  rgbSetRam(enabled: boolean): Promise<RgbUiState>;
  /** Zapis stałego koloru '#rrggbb' w pamięci modułów RAM (świeci bez aplikacji). Wynik w `ram.lastSave`. */
  rgbRamSaveStatic(color: string): Promise<RgbUiState>;
  onRgb(cb: (s: RgbUiState) => void): () => void;
}
