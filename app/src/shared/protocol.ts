// Komunikaty sidecara (C#) — lustro sidecar/SantanaPC.Sidecar/Protocol.cs. Opis: /protocol.md.

export const PROTOCOL_VERSION = 1;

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

export interface SnapshotMessage {
  type: 'snapshot';
  seq: number;
  t: number;
  elapsedMs: number;
  hardware: Hardware[];
}

export interface LogMessage {
  type: 'log';
  level: 'info' | 'warn' | 'error' | 'fatal';
  message: string;
}

export type SidecarMessage = HelloMessage | SnapshotMessage | LogMessage;
