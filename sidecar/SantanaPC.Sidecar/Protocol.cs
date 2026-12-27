using System.Text.Json;
using System.Text.Json.Serialization;

namespace SantanaPC.Sidecar;

// Protokół JSON Lines (jeden obiekt JSON na linię, UTF-8). Opis: /protocol.md.
// Wersję podbijamy przy każdej niekompatybilnej zmianie — Electron sprawdza ją w „hello”.

public static class ProtocolInfo
{
    public const int Version = 9;
}

// ---------- sidecar → Electron ----------

public sealed record PawnIoInfo(bool Installed, string? Version, bool Running);

public sealed record AntiCheatInfo(string Id, string Product, string Kind, bool Running);

public sealed record HelloMessage(
    int Protocol,
    string Version,
    int Pid,
    string Mode,
    bool IsAdmin,
    PawnIoInfo PawnIo,
    IReadOnlyList<AntiCheatInfo> AntiCheat,
    string CpuName,
    string Os,
    IReadOnlyList<string> EnabledGroups)
{
    public string Type => "hello";
}

public sealed record SensorDto(string Id, string Name, string Type, double? Value, double? Min, double? Max);

public sealed record HardwareDto(string Id, string Name, string Type, string? Parent, string Source, IReadOnlyList<SensorDto> Sensors);

/// <summary>Powody obniżenia taktowania GPU (maska bitowa NVML nvmlClocksEventReasons).</summary>
public sealed record GpuThrottleDto(string Name, ulong Reasons);

/// <summary>
/// Sygnały dławienia niezależne od trybu: liczniki Windows (PDH) dla CPU i NVML dla GPU NVIDIA.
/// CpuPerformancePct: taktowanie względem bazowego (≥100% = turbo). CpuPerformanceLimitPct: ile ogranicza firmware.
/// </summary>
public sealed record SignalsDto(
    double? CpuUtility,
    double? CpuPerformancePct,
    double? CpuBaseMHz,
    double? CpuEffectiveMHz,
    double? CpuPerformanceLimitPct,
    IReadOnlyList<GpuThrottleDto> Gpu);

public sealed record SnapshotMessage(long Seq, long T, double ElapsedMs, IReadOnlyList<HardwareDto> Hardware, SignalsDto Signals, TopProcessesDto? Top, IReadOnlyList<string>? Running = null)
{
    public string Type => "snapshot";
}

/// <summary>Proces (zgrupowany po nazwie pliku) i jego udział: CPU/GPU w %, RAM w MB (prywatny zestaw roboczy).</summary>
public sealed record TopProcDto(string Name, double Value);

/// <summary>Top 3 procesy próbki. Gpu = null, gdy liczniki GPU są niedostępne.</summary>
public sealed record TopProcessesDto(IReadOnlyList<TopProcDto> Cpu, IReadOnlyList<TopProcDto> Ram, IReadOnlyList<TopProcDto>? Gpu);

/// <summary>Zdrowie dysku: surowe wartości SMART / NVMe. Ocenę („dobry / uwaga / zły”) robi interfejs.</summary>
public sealed record DiskDto(
    string Id,
    string Name,
    string Kind,              // "nvme" | "ata" | "other"
    string? Firmware,
    double? CapacityGB,
    double? Temperature,
    double? WarningTemperature,
    double? CriticalTemperature,
    double? LifeRemainingPct,  // 100 − zużycie (NVMe Percentage Used / SSD Life Left)
    double? AvailableSparePct,
    double? AvailableSpareThresholdPct,
    int? CriticalWarning,      // NVMe: maska bitowa
    double? MediaErrors,
    double? ErrorLogEntries,
    double? UnsafeShutdowns,
    double? PowerOnHours,
    double? PowerCycles,
    double? DataReadTB,
    double? DataWrittenTB,
    double? Reallocated,       // ATA 05
    double? Pending,           // ATA C5
    double? Uncorrectable,     // ATA C6
    double? CrcErrors,         // ATA C7
    double? ReallocEvents,     // ATA C4
    bool SmartAvailable,
    IReadOnlyList<SmartAttrDto> Attributes,
    int? DriveNumber = null,    // numer dysku Windows (\Device\Harddisk<N>) — do łączenia ze zdarzeniami „disk”
    string? Key = null);        // stały odcisk dysku (skrót modelu i numeru seryjnego) — do historii SMART; nie trafia do raportów

public sealed record SmartAttrDto(int Id, string Name, double Value, int Threshold);

public sealed record DisksMessage(IReadOnlyList<DiskDto> Disks)
{
    public string Type => "disks";
}

public sealed record DumpFileDto(
    string Path,
    string Kind,            // "minidump" | "memory" | "livekernel"
    string Folder,          // np. Minidump, WATCHDOG
    string Name,
    long Size,
    long Modified,
    string? Code,           // 0x00000124
    IReadOnlyList<string>? Params,
    int? DumpType,
    long? Time);

public sealed record DumpsMessage(IReadOnlyList<DumpFileDto> Dumps, string? Error)
{
    public string Type => "dumps";
}

public sealed record DumpAnalysisDto(
    string Path,
    bool Ok,
    string? Error,
    string? BugcheckCode,
    string? BugcheckStr,
    string? ModuleName,
    string? ImageName,
    string? ProcessName,
    string? FailureBucket,
    string? SymbolName,
    string? Text,
    // od v7
    string? SystemUptime = null,
    string? BugcheckP1 = null,
    string? BugcheckP2 = null,
    string? BugcheckP3 = null,
    string? BugcheckP4 = null,
    string? ImageVersion = null,
    string? StackText = null,
    /// <summary>Tymczasowa kopia zrzutu: sidecar nie mógł uruchomić WinDbg, ma to zrobić Electron i odesłać „parseDump”.</summary>
    string? DumpCopy = null,
    // od aplikacji 1.2.3 (pola opcjonalne, protokół dalej v7)
    string? ErrorCode = null,
    string? ExceptionCode = null);

public sealed record DumpAnalysisMessage(DumpAnalysisDto Analysis)
{
    public string Type => "dumpAnalysis";
}

public sealed record ActionResultMessage(string Action, bool Ok, string Message)
{
    public string Type => "actionResult";
}

public sealed record LogMessage(string Level, string Message)
{
    public string Type => "log";
}

/// <summary>Kanał sterowania wentylatorem (LHM ISensor.Control). Mode: bios | software (przejęty przez SantanaPC).</summary>
public sealed record FanChannelDto(
    string Id,
    string Name,
    string Hardware,
    string Kind,              // "board" | "gpu" | "controller"
    string? FanSensorId,
    double? Rpm,
    double? Duty,
    double Min,
    double Max,
    string Mode,
    bool Busy);               // kalibracja / identyfikacja w toku

public sealed record FansMessage(IReadOnlyList<FanChannelDto> Channels, bool Emergency, bool RecoveredFromCrash, string? Calibrating)
{
    public string Type => "fans";
}

public sealed record CalPointDto(double Duty, double Rpm);

public sealed record CalibrationDto(
    string Id,
    string Phase,             // running | done | aborted | error
    double Progress,
    IReadOnlyList<CalPointDto> Points,
    double? StopDuty,         // najniższa moc, przy której jeszcze się kręci
    double? StartDuty,        // moc potrzebna, by ruszył z zatrzymania
    double? MaxRpm,
    string? Message);

public sealed record CalibrationMessage(CalibrationDto Calibration)
{
    public string Type => "calibration";
}

public sealed record FanEventMessage(string Kind, string Message)
{
    public string Type => "fanEvent";
}

/// <summary>Monitor: bieżący tryb i najwyższe odświeżanie dostępne w tej samej rozdzielczości.</summary>
public sealed record MonitorDto(string Name, string Adapter, int Width, int Height, int Hz, int MaxHz, bool Primary);

/// <summary>Okno BAR1 karty NVIDIA (256 MB = Resizable BAR wyłączony).</summary>
public sealed record GpuBarDto(string Name, double? Bar1MB, double? VramMB);

public sealed record ProcessesMessage(IReadOnlyList<string> Names)
{
    public string Type => "processes";
}

public sealed record AuditInfoMessage(IReadOnlyList<MonitorDto> Monitors, IReadOnlyList<GpuBarDto> Gpus)
{
    public string Type => "auditInfo";
}

/// <summary>Strefa podświetlenia (tylko obecne). Kind: rgb | argb | fixed | ram. LedsMax: liczba z cfg 0x02 (ARGB najwyżej 80);
/// od v9 strefy 8 i 9 = moduły RAM Corsair (kind „ram”, 10 diod).</summary>
public sealed record RgbZoneDto(int Index, string Name, string Kind, int LedsMax);

public sealed record RgbDeviceDto(string Name, IReadOnlyList<RgbZoneDto> Zones);

/// <summary>Stan podświetlenia (od v8). Mode: off | hardware | direct | test | paused.</summary>
public sealed record RgbStateMessage(
    bool Open,
    string Mode,
    RgbDeviceDto? Device,
    int Fps,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? SavedAt,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Error,
    RamStateDto? Ram = null)   // od v9: null = podświetlenie RAM nie jest włączone
{
    public string Type => "rgbState";
}

/// <summary>Stan podświetlenia RAM (od v9). Available = trwa sterowanie; Dimms = potwierdzone moduły.</summary>
public sealed record RamStateDto(
    bool Available,
    int Dimms,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Error);

// ---------- Electron → sidecar ----------

/// <summary>Konfiguracja podświetlenia z interfejsu (ten sam kształt co RgbConfig w app/src/shared/rgb.ts). Sidecar i tak ją waliduje.</summary>
public sealed record RgbConfigDto(
    string? Engine,
    string? Effect,
    IReadOnlyList<string>? Colors,
    double? Speed,
    double? Brightness,
    string? ColorOrder,
    IReadOnlyList<RgbZoneCfgDto>? Zones,
    RgbTempCfgDto? Temp,
    string? Layout = null,          // od v9: "sync" (domyślnie) | "strip"
    RgbRamCfgDto? Ram = null);      // od v9: brak = RAM wyłączona

public sealed record RgbRamCfgDto(bool? Enabled);

public sealed record RgbZoneCfgDto(int Index, bool Enabled, int? Leds);

public sealed record RgbTempCfgDto(string? Source, double? Low, double? High);

public sealed record Command(string Cmd, string? Token, int? Ms, string? Path = null, string? Cdb = null, string? Symbols = null, string? Id = null, double? Duty = null, bool? Enabled = null, string? Sid = null, IReadOnlyList<string>? Names = null, string? Text = null, int? ExitCode = null, string? Error = null,
    RgbConfigDto? Rgb = null, bool? Restore = null, int? Zone = null, int? Count = null, string? Color = null);
// pamięć RAM (v9): "rgbOpen" może mieć rgb (żeby od razu wiedzieć o ram.enabled); "ramSaveStatic" (color "#rrggbb")
//      → actionResult "ramSaveStatic" (zapis stałego koloru w module, działa też bez włączonego sterowania)
// podświetlenie (v8): "rgbOpen", "rgbApply" (rgb), "rgbSave" (rgb), "rgbPause" (enabled), "rgbTest" (zone, count),
//      "rgbClose" (restore) → rgbState
// instalacja: "setAutostart" (enabled, sid), "queryAutostart", "installPawnIo" → actionResult
// cmd: "auth" (token), "setInterval" (ms), "refreshDisks", "listDumps", "analyzeDump" (path, cdb, symbols, sid),
//      "parseDump" (path, text + exitCode albo error) → dumpAnalysis, usuwa kopię zrzutu,
//      "enableSmallDumps", "shutdown", "auditProbe" (→ auditInfo),
//      procesy: "watch" (names) → snapshot.running, "listProcesses" → processes,
//      wentylatory: "fanSet" (id, duty), "fanAuto" (id), "fanAutoAll", "fanKeepalive", "fanCalibrate" (id),
//      "fanCancelCalibration", "fanIdentify" (id)

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals)]
[JsonSerializable(typeof(HelloMessage))]
[JsonSerializable(typeof(SnapshotMessage))]
[JsonSerializable(typeof(LogMessage))]
[JsonSerializable(typeof(DisksMessage))]
[JsonSerializable(typeof(DumpsMessage))]
[JsonSerializable(typeof(DumpAnalysisMessage))]
[JsonSerializable(typeof(ActionResultMessage))]
[JsonSerializable(typeof(FansMessage))]
[JsonSerializable(typeof(CalibrationMessage))]
[JsonSerializable(typeof(FanEventMessage))]
[JsonSerializable(typeof(AuditInfoMessage))]
[JsonSerializable(typeof(ProcessesMessage))]
[JsonSerializable(typeof(RgbStateMessage))]
[JsonSerializable(typeof(Command))]
public partial class Json : JsonSerializerContext
{
    public static readonly JsonSerializerOptions ReadOptions = new() { PropertyNameCaseInsensitive = true };
}
