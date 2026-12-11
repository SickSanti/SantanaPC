using System.Runtime.InteropServices;

namespace SantanaPC.Sidecar;

/// <summary>
/// Odczyty bez sterownika jądra: liczniki wydajności Windows (PDH) i GlobalMemoryStatusEx.
/// Uzupełniają tryb Anti-Cheat, w którym grupy CPU / płyta / RAM z LibreHardwareMonitor są wyłączone
/// (te grupy ładują PawnIO). Nazwy liczników są angielskie (PdhAddEnglishCounter), więc działają
/// w każdej wersji językowej Windows.
/// </summary>
public sealed class SafeProbes : IDisposable
{
    private nint _query;
    private nint _utilTotal, _perfTotal, _freqTotal, _limitTotal, _utilCores;
    private bool _primed;
    private bool _collected;

    // Ostatni odczyt (Collect raz na próbkę, potem Cpu() i Signals() czytają te same wartości).
    private double? _util, _perf, _freq, _limit;
    private List<(string, double)> _cores = new();

    public SafeProbes()
    {
        if (Pdh.PdhOpenQueryW(null, 0, out _query) != 0) { _query = 0; return; }
        Pdh.PdhAddEnglishCounterW(_query, @"\Processor Information(_Total)\% Processor Utility", 0, out _utilTotal);
        Pdh.PdhAddEnglishCounterW(_query, @"\Processor Information(_Total)\% Processor Performance", 0, out _perfTotal);
        Pdh.PdhAddEnglishCounterW(_query, @"\Processor Information(_Total)\Processor Frequency", 0, out _freqTotal);
        // „% Performance Limit”: o ile procent firmware/Windows ogranicza procesor (temperatura, limit mocy, zasilanie).
        Pdh.PdhAddEnglishCounterW(_query, @"\Processor Information(_Total)\% Performance Limit", 0, out _limitTotal);
        Pdh.PdhAddEnglishCounterW(_query, @"\Processor Information(*)\% Processor Utility", 0, out _utilCores);
        // Liczniki „%” potrzebują dwóch próbek: pierwsza tutaj, druga przy pierwszym odczycie.
        _primed = Pdh.PdhCollectQueryData(_query) == 0;
    }

    /// <summary>Jeden odczyt liczników na próbkę.</summary>
    public void Collect()
    {
        _collected = false;
        if (_query == 0 || Pdh.PdhCollectQueryData(_query) != 0 || !_primed) { _primed = true; return; }
        _util = Read(_utilTotal);
        _perf = Read(_perfTotal);
        _freq = Read(_freqTotal);
        _limit = Read(_limitTotal);
        _cores = ReadArray(_utilCores);
        _collected = true;
    }

    /// <summary>Sygnały dławienia CPU (w obu trybach — liczniki Windows nie wymagają sterownika).</summary>
    public (double? Util, double? PerfPct, double? BaseMHz, double? EffectiveMHz, double? LimitPct) Signals() =>
        _collected
            ? (_util is { } u ? Math.Round(Math.Clamp(u, 0, 100), 1) : null,
               _perf is { } p ? Math.Round(p, 1) : null,
               _freq,
               _perf is { } p2 && _freq is { } f ? Math.Round(f * p2 / 100.0) : null,
               _limit is { } l ? Math.Round(l, 1) : null)
            : (null, null, null, null, null);

    public HardwareDto Cpu(string cpuName)
    {
        var sensors = new List<SensorDto>();
        if (_collected)
        {
            if (_util is { } u) sensors.Add(new("/safe/cpu/load/total", "CPU Total", "Load", Math.Round(Math.Clamp(u, 0, 100), 3), null, null));
            if (_perf is { } p && _freq is { } f)
                sensors.Add(new("/safe/cpu/clock/effective", "Effective Clock", "Clock", Math.Round(f * p / 100.0), null, null));

            foreach (var (name, value) in _cores)
            {
                // Instancje mają postać "0,5" (grupa,numer). Pomijamy sumy "_Total" i "0,_Total".
                if (name.Contains("_Total")) continue;
                var idx = name.Split(',').Last();
                sensors.Add(new($"/safe/cpu/load/{idx}", $"CPU Thread #{int.Parse(idx) + 1}", "Load", Math.Round(Math.Clamp(value, 0, 100), 3), null, null));
            }
        }
        return new HardwareDto("/safe/cpu", cpuName, "Cpu", null, "windows", sensors);
    }

    public static HardwareDto Memory()
    {
        var m = new MemoryStatusEx { dwLength = (uint)Marshal.SizeOf<MemoryStatusEx>() };
        var sensors = new List<SensorDto>();
        if (GlobalMemoryStatusEx(ref m))
        {
            const double gb = 1024.0 * 1024 * 1024;
            var used = (m.ullTotalPhys - m.ullAvailPhys) / gb;
            sensors.Add(new("/safe/ram/load", "Memory", "Load", m.dwMemoryLoad, null, null));
            sensors.Add(new("/safe/ram/used", "Memory Used", "Data", Math.Round(used, 2), null, null));
            sensors.Add(new("/safe/ram/available", "Memory Available", "Data", Math.Round(m.ullAvailPhys / gb, 2), null, null));
            sensors.Add(new("/safe/ram/total", "Memory Total", "Data", Math.Round(m.ullTotalPhys / gb, 2), null, null));
        }
        return new HardwareDto("/safe/ram", "Pamięć RAM", "Memory", null, "windows", sensors);
    }

    private static double? Read(nint counter)
    {
        if (counter == 0) return null;
        return Pdh.PdhGetFormattedCounterValue(counter, Pdh.PDH_FMT_DOUBLE | Pdh.PDH_FMT_NOCAP100, out _, out var v) == 0 && v.CStatus == 0
            ? v.doubleValue
            : null;
    }

    private static List<(string, double)> ReadArray(nint counter)
    {
        var list = new List<(string, double)>();
        if (counter == 0) return list;
        uint size = 0, count = 0;
        var rc = Pdh.PdhGetFormattedCounterArrayW(counter, Pdh.PDH_FMT_DOUBLE | Pdh.PDH_FMT_NOCAP100, ref size, ref count, 0);
        if (rc != Pdh.PDH_MORE_DATA || size == 0) return list;
        var buf = Marshal.AllocHGlobal((int)size);
        try
        {
            if (Pdh.PdhGetFormattedCounterArrayW(counter, Pdh.PDH_FMT_DOUBLE | Pdh.PDH_FMT_NOCAP100, ref size, ref count, buf) != 0) return list;
            var itemSize = Marshal.SizeOf<Pdh.PdhFmtCounterValueItem>();
            for (var i = 0; i < count; i++)
            {
                var item = Marshal.PtrToStructure<Pdh.PdhFmtCounterValueItem>(buf + i * itemSize);
                if (item.FmtValue.CStatus != 0) continue;
                var name = Marshal.PtrToStringUni(item.szName) ?? "";
                list.Add((name, item.FmtValue.doubleValue));
            }
        }
        finally { Marshal.FreeHGlobal(buf); }
        // Kolejność rdzeni rosnąco (PDH zwraca ją w dowolnej kolejności).
        return list.OrderBy(x => int.TryParse(x.Item1.Split(',').Last(), out var n) ? n : int.MaxValue).ToList();
    }

    public void Dispose()
    {
        if (_query != 0) Pdh.PdhCloseQuery(_query);
        _query = 0;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatusEx
    {
        public uint dwLength, dwMemoryLoad;
        public ulong ullTotalPhys, ullAvailPhys, ullTotalPageFile, ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx buffer);
}

internal static class Pdh
{
    public const uint PDH_FMT_DOUBLE = 0x00000200;
    public const uint PDH_FMT_NOCAP100 = 0x00008000;
    public const uint PDH_MORE_DATA = 0x800007D2;

    [StructLayout(LayoutKind.Explicit)]
    public struct PdhFmtCounterValue
    {
        [FieldOffset(0)] public uint CStatus;
        [FieldOffset(8)] public double doubleValue;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PdhFmtCounterValueItem
    {
        public nint szName;
        public PdhFmtCounterValue FmtValue;
    }

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    public static extern uint PdhOpenQueryW(string? dataSource, nint userData, out nint query);

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    public static extern uint PdhAddEnglishCounterW(nint query, string path, nint userData, out nint counter);

    [DllImport("pdh.dll")]
    public static extern uint PdhCollectQueryData(nint query);

    [DllImport("pdh.dll")]
    public static extern uint PdhGetFormattedCounterValue(nint counter, uint format, out uint type, out PdhFmtCounterValue value);

    [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
    public static extern uint PdhGetFormattedCounterArrayW(nint counter, uint format, ref uint bufferSize, ref uint itemCount, nint items);

    [DllImport("pdh.dll")]
    public static extern uint PdhCloseQuery(nint query);
}
