// Komunikaty sidecara (C#) — lustro sidecar/SantanaPC.Sidecar/Protocol.cs. Opis: /protocol.md.

export const PROTOCOL_VERSION = 4;

export type Mode = 'safe' | 'full';

export interface PawnIoInfo {
  installed: boolean;
  version: string | null;
  running: boolean;
}

export interface AntiCheatInfo {
  id: string;
  product: string;
  kind: 'driver' | 'service';
  running: boolean;
}

export interface HelloMessage {
  type: 'hello';
  protocol: number;
  version: string;
  pid: number;
  mode: Mode;
  isAdmin: boolean;
  pawnIo: PawnIoInfo;
  antiCheat: AntiCheatInfo[];
  cpuName: string;
  os: string;
  enabledGroups: string[];
}

export type SensorType =
  | 'Voltage' | 'Current' | 'Power' | 'Clock' | 'Temperature' | 'Load' | 'Frequency' | 'Fan' | 'Flow'
  | 'Control' | 'Level' | 'Factor' | 'Data' | 'SmallData' | 'Throughput' | 'TimeSpan' | 'Timing'
  | 'Energy' | 'Noise' | 'Conductivity' | 'Humidity';

export interface Sensor {
  id: string;
  name: string;
  type: SensorType | string;
  value: number | null;
  min: number | null;
  max: number | null;
}

export interface Hardware {
  id: string;
  name: string;
  /** HardwareType z LibreHardwareMonitor: Cpu, GpuNvidia, GpuAmd, GpuIntel, Memory, Motherboard, SuperIO, Storage, Network… */
  type: string;
  parent: string | null;
  /** 'lhm' = LibreHardwareMonitor, 'windows' = liczniki Windows (tryb Anti-Cheat). */
  source: 'lhm' | 'windows';
  sensors: Sensor[];
}

export interface GpuThrottle {
  name: string;
  /** Maska NVML nvmlClocksEventReasons — patrz GPU_REASON w shared/throttle.ts */
  reasons: number;
}

/** Sygnały dławienia niezależne od trybu (liczniki Windows + NVML). */
export interface Signals {
  cpuUtility: number | null;
  /** Taktowanie względem bazowego, % (≥100 = turbo). */
  cpuPerformancePct: number | null;
  cpuBaseMHz: number | null;
  cpuEffectiveMHz: number | null;
  /** 100 = brak ograniczenia; mniej = firmware/Windows ogranicza procesor. */
  cpuPerformanceLimitPct: number | null;
  gpu: GpuThrottle[];
}

export interface SnapshotMessage {
  type: 'snapshot';
  seq: number;
  t: number;
  elapsedMs: number;
  hardware: Hardware[];
  signals: Signals;
}

export interface SmartAttr {
  id: number;
  name: string;
  value: number;
  threshold: number;
}

export interface Disk {
  id: string;
  name: string;
  kind: 'nvme' | 'ata' | 'other';
  firmware: string | null;
  capacityGB: number | null;
  temperature: number | null;
  warningTemperature: number | null;
  criticalTemperature: number | null;
  lifeRemainingPct: number | null;
  availableSparePct: number | null;
  availableSpareThresholdPct: number | null;
  criticalWarning: number | null;
  mediaErrors: number | null;
  errorLogEntries: number | null;
  unsafeShutdowns: number | null;
  powerOnHours: number | null;
  powerCycles: number | null;
  dataReadTB: number | null;
  dataWrittenTB: number | null;
  reallocated: number | null;
  pending: number | null;
  uncorrectable: number | null;
  crcErrors: number | null;
  reallocEvents: number | null;
  smartAvailable: boolean;
  attributes: SmartAttr[];
  /** Numer dysku Windows (\Device\Harddisk<N>) */
  driveNumber: number | null;
}

export interface DumpFile {
  path: string;
  kind: 'minidump' | 'memory' | 'livekernel';
  folder: string;
  name: string;
  size: number;
  modified: number;
  code: string | null;
  params: string[] | null;
  dumpType: number | null;
  time: number | null;
}

export interface DumpsMessage {
  type: 'dumps';
  dumps: DumpFile[];
  error: string | null;
}

export interface DumpAnalysis {
  path: string;
  ok: boolean;
  error: string | null;
  bugcheckCode: string | null;
  bugcheckStr: string | null;
  moduleName: string | null;
  imageName: string | null;
  processName: string | null;
  failureBucket: string | null;
  symbolName: string | null;
  text: string | null;
}

export interface DumpAnalysisMessage {
  type: 'dumpAnalysis';
  analysis: DumpAnalysis;
}

export interface ActionResultMessage {
  type: 'actionResult';
  action: string;
  ok: boolean;
  message: string;
}

export interface DisksMessage {
  type: 'disks';
  disks: Disk[];
}

export interface LogMessage {
  type: 'log';
  level: 'info' | 'warn' | 'error' | 'fatal';
  message: string;
}

export interface FanChannel {
  id: string;
  name: string;
  hardware: string;
  kind: 'board' | 'gpu' | 'controller';
  fanSensorId: string | null;
  rpm: number | null;
  duty: number | null;
  min: number;
  max: number;
  /** bios = sterowanie BIOS / sterownika, software = przejęte przez SantanaPC */
  mode: 'bios' | 'software' | 'default';
  busy: boolean;
}

export interface FansMessage {
  type: 'fans';
  channels: FanChannel[];
  emergency: boolean;
  recoveredFromCrash: boolean;
  calibrating: string | null;
}

export interface CalPoint {
  duty: number;
  rpm: number;
}

export interface Calibration {
  id: string;
  phase: 'running' | 'done' | 'aborted' | 'error';
  progress: number;
  points: CalPoint[];
  /** Najniższa moc, przy której wentylator jeszcze się kręci. */
  stopDuty: number | null;
  /** Moc potrzebna do ruszenia z zatrzymania. */
  startDuty: number | null;
  maxRpm: number | null;
  message: string | null;
}

export interface CalibrationMessage {
  type: 'calibration';
  calibration: Calibration;
}

export interface FanEventMessage {
  type: 'fanEvent';
  kind: 'emergency' | 'emergencyEnd' | 'watchdog' | string;
  message: string;
}

export type SidecarMessage =
  | HelloMessage
  | SnapshotMessage
  | LogMessage
  | DisksMessage
  | DumpsMessage
  | DumpAnalysisMessage
  | ActionResultMessage
  | FansMessage
  | CalibrationMessage
  | FanEventMessage;
