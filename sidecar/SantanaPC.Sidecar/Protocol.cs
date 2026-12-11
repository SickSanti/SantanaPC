using System.Text.Json;
using System.Text.Json.Serialization;

namespace SantanaPC.Sidecar;

// Protokół JSON Lines (jeden obiekt JSON na linię, UTF-8). Opis: /protocol.md.
// Wersję podbijamy przy każdej niekompatybilnej zmianie — Electron sprawdza ją w „hello”.

public static class ProtocolInfo
{
    public const int Version = 1;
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

public sealed record SnapshotMessage(long Seq, long T, double ElapsedMs, IReadOnlyList<HardwareDto> Hardware)
{
    public string Type => "snapshot";
}

public sealed record LogMessage(string Level, string Message)
{
    public string Type => "log";
}

// ---------- Electron → sidecar ----------

public sealed record Command(string Cmd, string? Token, int? Ms);

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    NumberHandling = JsonNumberHandling.AllowNamedFloatingPointLiterals)]
[JsonSerializable(typeof(HelloMessage))]
[JsonSerializable(typeof(SnapshotMessage))]
[JsonSerializable(typeof(LogMessage))]
[JsonSerializable(typeof(Command))]
public partial class Json : JsonSerializerContext
{
    public static readonly JsonSerializerOptions ReadOptions = new() { PropertyNameCaseInsensitive = true };
}
