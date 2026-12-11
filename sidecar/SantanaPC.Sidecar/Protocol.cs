using System.Text.Json;
using System.Text.Json.Serialization;

namespace SantanaPC.Sidecar;

// Protokół JSON Lines (jeden obiekt JSON na linię, UTF-8). Opis: /protocol.md.
// Wersję podbijamy przy każdej niekompatybilnej zmianie — Electron sprawdza ją w „hello”.

public static class ProtocolInfo
{
    public const int Version = 3;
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

public sealed record SnapshotMessage(long Seq, long T, double ElapsedMs, IReadOnlyList<HardwareDto> Hardware, SignalsDto Signals)
{
    public string Type => "snapshot";
}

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
    int? DriveNumber = null);   // numer dysku Windows (\Device\Harddisk<N>) — do łączenia ze zdarzeniami „disk”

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
    string? Text);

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

// ---------- Electron → sidecar ----------

public sealed record Command(string Cmd, string? Token, int? Ms, string? Path = null, string? Cdb = null, string? Symbols = null);
// cmd: "auth" (token), "setInterval" (ms), "refreshDisks", "listDumps", "analyzeDump" (path, cdb, symbols),
//      "enableSmallDumps", "shutdown"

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
[JsonSerializable(typeof(Command))]
public partial class Json : JsonSerializerContext
{
    public static readonly JsonSerializerOptions ReadOptions = new() { PropertyNameCaseInsensitive = true };
}
