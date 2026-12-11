using LibreHardwareMonitor.Hardware;
using LibreHardwareMonitor.Hardware.Storage;

namespace SantanaPC.Sidecar;

/// <summary>
/// Zdrowie dysków z LHM 0.9.6 (DiskInfoToolkit): atrybuty SMART (ATA) i NVMe Health Log.
/// Wymaga administratora — bez niego LHM nie widzi dysków i lista jest pusta.
/// Numer seryjny celowo NIE jest wysyłany (raporty mają być anonimowe).
/// Dane szczegółowe obiektu Storage czytamy refleksją, bo to typy biblioteki pośredniej (DiskInfoToolkit).
/// </summary>
public static class DiskReader
{
    public static List<DiskDto> Read(Computer computer)
    {
        var list = new List<DiskDto>();
        foreach (var hw in computer.Hardware)
        {
            if (hw.HardwareType != HardwareType.Storage) continue;
            try { list.Add(One(hw)); } catch { /* pojedynczy dysk może zawieść — pomijamy */ }
        }
        return list;
    }

    /// <summary>
    /// Stały odcisk dysku do historii SMART: skrót SHA-256 z modelu i numeru seryjnego (16 znaków hex).
    /// Numer seryjny nie opuszcza sidecara, a skrót nie trafia do raportów ani paczek diagnostycznych.
    /// Bez numeru seryjnego: model + pojemność (wystarczy, dopóki w komputerze nie ma dwóch identycznych dysków).
    /// </summary>
    private static string Fingerprint(string model, string? serial, ulong size)
    {
        var src = $"{model}|{(string.IsNullOrWhiteSpace(serial) ? $"size:{size}" : Clean(serial))}";
        var hash = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(src));
        return Convert.ToHexString(hash, 0, 8).ToLowerInvariant();
    }

    /// <summary>Firmware dysków dopełnia nazwy zerowymi bajtami i spacjami.</summary>
    public static string Clean(string s) => s.Replace("\0", "").Trim();

    private static DiskDto One(IHardware hw)
    {
        var attrs = (hw as ISmart)?.Attributes ?? (IReadOnlyList<SmartAttribute>)Array.Empty<SmartAttribute>();
        double? A(params string[] names)
        {
            foreach (var n in names)
            {
                var a = attrs.FirstOrDefault(x => string.Equals(x.Name, n, StringComparison.OrdinalIgnoreCase));
                if (a != null && float.IsFinite(a.Value)) return Math.Round(a.Value, 3);
            }
            return null;
        }
        double? S(SensorType type, string name)
        {
            var s = hw.Sensors.FirstOrDefault(x => x.SensorType == type && x.Name == name);
            return s?.Value is { } v && float.IsFinite(v) ? Math.Round(v, 2) : null;
        }

        var storage = hw.GetType().GetProperty("Storage")?.GetValue(hw);
        T? P<T>(string name)
        {
            try { return storage?.GetType().GetProperty(name)?.GetValue(storage) is T t ? t : default; } catch { return default; }
        }

        var isNvme = P<bool>("IsNVMe");
        var kind = isNvme ? "nvme" : attrs.Count > 0 ? "ata" : "other";
        var size = P<ulong>("TotalSize");
        var gbRead = S(SensorType.Data, "Data Read");
        var gbWritten = S(SensorType.Data, "Data Written");

        var dedup = attrs
            .Where(a => float.IsFinite(a.Value))
            .GroupBy(a => (a.Id, a.Name))
            .Select(g => g.First())
            .Select(a => new SmartAttrDto(a.Id, a.Name, Math.Round(a.Value, 3), a.Threshold))
            .ToList();

        return new DiskDto(
            Id: hw.Identifier.ToString(),
            Name: Clean(P<string>("Model") ?? hw.Name),
            Kind: kind,
            Firmware: P<string>("Firmware") is { } fw ? Clean(fw) : null,
            CapacityGB: size > 0 ? Math.Round(size / 1e9, 0) : null,
            Temperature: S(SensorType.Temperature, "Composite Temperature") ?? S(SensorType.Temperature, "Temperature"),
            WarningTemperature: S(SensorType.Temperature, "Warning Temperature"),
            CriticalTemperature: S(SensorType.Temperature, "Critical Temperature"),
            LifeRemainingPct: S(SensorType.Level, "Life") ?? (A("Percentage Used") is { } used ? 100 - used : null),
            AvailableSparePct: A("Available Spare"),
            AvailableSpareThresholdPct: A("Available Spare Threshold"),
            CriticalWarning: A("Critical Warning") is { } cw ? (int)cw : null,
            MediaErrors: A("Media and Data Integrity Errors"),
            ErrorLogEntries: A("Number of Error Information Log Entries"),
            UnsafeShutdowns: A("Unsafe Shutdowns"),
            PowerOnHours: A("Power On Hours", "Power-On Hours") ?? S(SensorType.Factor, "Power On Hours"),
            PowerCycles: A("Power Cycles", "Power Cycle Count") ?? S(SensorType.Factor, "Power On Count"),
            DataReadTB: gbRead is { } r ? Math.Round(r / 1024, 2) : null,
            DataWrittenTB: gbWritten is { } w ? Math.Round(w / 1024, 2) : null,
            Reallocated: kind == "ata" ? A("Reallocated Sectors Count") : null,
            Pending: kind == "ata" ? A("Current Pending Sector Count") : null,
            Uncorrectable: kind == "ata" ? A("Uncorrectable Sector Count", "Offline Uncorrectable") : null,
            CrcErrors: kind == "ata" ? A("UltraDMA CRC Error Count") : null,
            ReallocEvents: kind == "ata" ? A("Reallocation Event Count") : null,
            SmartAvailable: attrs.Count > 0,
            Attributes: dedup,
            DriveNumber: storage?.GetType().GetProperty("DriveNumber")?.GetValue(storage) is int dn ? dn : null,
            Key: Fingerprint(Clean(P<string>("Model") ?? hw.Name), P<string>("SerialNumber") ?? P<string>("Serial"), size));
    }
}
