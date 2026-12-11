using System.Runtime.InteropServices;

namespace SantanaPC.Sidecar;

/// <summary>
/// Top procesy dla czarnej skrzynki: CPU, RAM i (co kilka sekund) GPU.
///
/// CPU i RAM: jedno wywołanie NtQuerySystemInformation(SystemProcessInformation) na próbkę — zwraca czasy
/// i pamięć WSZYSTKICH procesów bez otwierania uchwytów (działa też bez administratora i dla procesów chronionych).
/// Koszt: ~1 ms. Procesy grupujemy po nazwie pliku (chrome.exe ×30 = jedna pozycja), jak Menedżer zadań.
///
/// GPU: liczniki Windows „GPU Engine(*)\Utilization Percentage” (pid_…_engtype_…). Mają setki instancji,
/// więc czytamy je rzadziej (co <see cref="GpuEvery"/> próbek). Na proces bierzemy najbardziej zajęty silnik
/// (tak liczy Menedżer zadań). Brak liczników (stary sterownik, karta bez WDDM 2) → GPU = null.
/// </summary>
public sealed class ProcessSampler : IDisposable
{
    private const int GpuEvery = 4;
    private const int SystemProcessInformation = 5;
    private const uint STATUS_INFO_LENGTH_MISMATCH = 0xC0000004;

    private readonly int _cpus = Environment.ProcessorCount;
    private Dictionary<(long Pid, long Create), long> _prevTimes = new();
    private long _prevTick;
    private nint _buf;
    private int _bufSize = 1 << 20;
    private readonly Dictionary<long, string> _names = new();
    private HashSet<string> _running = new(StringComparer.OrdinalIgnoreCase);
    private HashSet<string> _watch = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>Nazwy plików, których obecność raportujemy w każdej próbce (reguły profili wentylatorów, wykrywacz konfliktów).</summary>
    public void SetWatch(IEnumerable<string> names) => _watch = new HashSet<string>(names.Where(n => !string.IsNullOrWhiteSpace(n)).Select(n => n.Trim()), StringComparer.OrdinalIgnoreCase);

    /// <summary>Które z obserwowanych procesów działały w ostatniej próbce (nazwy małymi literami).</summary>
    public List<string> Running() => _watch.Count == 0 ? new() : _running.Where(_watch.Contains).Select(n => n.ToLowerInvariant()).OrderBy(n => n).ToList();

    /// <summary>Wszystkie nazwy uruchomionych procesów (do wyboru reguły), bez procesów systemowych.</summary>
    public List<string> AllNames() => _running
        .Where(n => n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && !SystemNames.Contains(n))
        .OrderBy(n => n, StringComparer.OrdinalIgnoreCase)
        .ToList();

    private static readonly HashSet<string> SystemNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "svchost.exe", "csrss.exe", "smss.exe", "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe", "fontdrvhost.exe",
        "dwm.exe", "conhost.exe", "RuntimeBroker.exe", "dllhost.exe", "sihost.exe", "taskhostw.exe", "ctfmon.exe", "WmiPrvSE.exe",
        "SearchIndexer.exe", "spoolsv.exe", "audiodg.exe", "WUDFHost.exe", "dasHost.exe", "SecurityHealthService.exe", "MsMpEng.exe",
        "NisSrv.exe", "smartscreen.exe", "SearchHost.exe", "StartMenuExperienceHost.exe", "ShellExperienceHost.exe", "TextInputHost.exe",
        "LsaIso.exe", "Registry", "MemCompression", "System", "Idle", "SantanaPC.Sidecar.exe",
    };

    private nint _gpuQuery;
    private nint _gpuCounter;
    private int _tick;
    private List<TopProcDto>? _gpuTop;
    private bool _gpuPrimed;

    public ProcessSampler()
    {
        _buf = Marshal.AllocHGlobal(_bufSize);
        try
        {
            if (Pdh.PdhOpenQueryW(null, 0, out _gpuQuery) == 0 &&
                Pdh.PdhAddEnglishCounterW(_gpuQuery, @"\GPU Engine(*)\Utilization Percentage", 0, out _gpuCounter) == 0)
                _gpuPrimed = Pdh.PdhCollectQueryData(_gpuQuery) == 0;
            else _gpuCounter = 0;
        }
        catch { _gpuCounter = 0; }
    }

    public TopProcessesDto? Sample()
    {
        try
        {
            var now = Environment.TickCount64;
            var procs = Enumerate();
            if (procs == null) return null;

            var cpuByName = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            var ramByName = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            var nextTimes = new Dictionary<(long, long), long>(procs.Count);
            var running = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var span = (now - _prevTick) * 10_000.0 * _cpus; // ms → jednostki 100 ns × liczba wątków
            _names.Clear();
            foreach (var p in procs)
            {
                if (p.Pid == 0) continue; // „Proces bezczynności systemu”
                _names[p.Pid] = p.Name;
                running.Add(p.Name);
                nextTimes[(p.Pid, p.Create)] = p.Time;
                if (_prevTick > 0 && span > 0 && _prevTimes.TryGetValue((p.Pid, p.Create), out var before))
                {
                    var pct = (p.Time - before) / span * 100.0;
                    if (pct > 0) cpuByName[p.Name] = cpuByName.GetValueOrDefault(p.Name) + pct;
                }
                ramByName[p.Name] = ramByName.GetValueOrDefault(p.Name) + p.PrivateWs / 1048576.0;
            }
            _running = running;
            var first = _prevTick == 0;
            _prevTimes = nextTimes;
            _prevTick = now;
            if (first) return null;

            if (_tick++ % GpuEvery == 0) _gpuTop = ReadGpu();

            return new TopProcessesDto(
                Top(cpuByName, 1),
                Top(ramByName, 0),
                _gpuTop);
        }
        catch
        {
            return null;
        }
    }

    private static List<TopProcDto> Top(Dictionary<string, double> by, int digits) =>
        by.OrderByDescending(kv => kv.Value)
          .Take(3)
          .Where(kv => kv.Value > 0)
          .Select(kv => new TopProcDto(kv.Key, Math.Round(kv.Value, digits)))
          .ToList();

    private readonly record struct ProcInfo(long Pid, long Create, long Time, long PrivateWs, string Name);

    // Układ SYSTEM_PROCESS_INFORMATION (x64) — przesunięcia pól:
    //   0 NextEntryOffset (ULONG) · 8 WorkingSetPrivateSize (LARGE_INTEGER) · 32 CreateTime · 40 UserTime · 48 KernelTime
    //   56 ImageName (UNICODE_STRING: Length USHORT, MaximumLength USHORT, Buffer PWSTR @64) · 80 UniqueProcessId (HANDLE)
    private List<ProcInfo>? Enumerate()
    {
        for (var attempt = 0; attempt < 4; attempt++)
        {
            var st = NtQuerySystemInformation(SystemProcessInformation, _buf, _bufSize, out var needed);
            if (st == STATUS_INFO_LENGTH_MISMATCH)
            {
                Marshal.FreeHGlobal(_buf);
                _bufSize = Math.Max(needed + (64 << 10), _bufSize * 2);
                _buf = Marshal.AllocHGlobal(_bufSize);
                continue;
            }
            if (st != 0) return null;

            var list = new List<ProcInfo>(400);
            var off = 0;
            while (true)
            {
                var p = _buf + off;
                var next = Marshal.ReadInt32(p, 0);
                var pid = (long)Marshal.ReadIntPtr(p, 80);
                var len = (ushort)Marshal.ReadInt16(p, 56);
                var namePtr = Marshal.ReadIntPtr(p, 64);
                var name = pid == 0 ? "Idle" : pid == 4 ? "System" : namePtr != 0 && len > 0 ? Marshal.PtrToStringUni(namePtr, len / 2) : "?";
                list.Add(new ProcInfo(
                    pid,
                    Marshal.ReadInt64(p, 32),
                    Marshal.ReadInt64(p, 40) + Marshal.ReadInt64(p, 48),
                    Marshal.ReadInt64(p, 8),
                    name));
                if (next == 0) break;
                off += next;
            }
            return list;
        }
        return null;
    }

    private List<TopProcDto>? ReadGpu()
    {
        if (_gpuCounter == 0) return null;
        if (Pdh.PdhCollectQueryData(_gpuQuery) != 0) return null;
        if (!_gpuPrimed) { _gpuPrimed = true; return null; }

        uint size = 0, count = 0;
        var rc = Pdh.PdhGetFormattedCounterArrayW(_gpuCounter, Pdh.PDH_FMT_DOUBLE | Pdh.PDH_FMT_NOCAP100, ref size, ref count, 0);
        if (rc != Pdh.PDH_MORE_DATA || size == 0) return new List<TopProcDto>();
        var buf = Marshal.AllocHGlobal((int)size);
        // pid → (typ silnika → suma). Kilka instancji tego samego typu (np. 3D na dwóch kartach) sumujemy, a potem bierzemy max po typach.
        var perPid = new Dictionary<long, Dictionary<string, double>>();
        try
        {
            if (Pdh.PdhGetFormattedCounterArrayW(_gpuCounter, Pdh.PDH_FMT_DOUBLE | Pdh.PDH_FMT_NOCAP100, ref size, ref count, buf) != 0) return null;
            var itemSize = Marshal.SizeOf<Pdh.PdhFmtCounterValueItem>();
            for (var i = 0; i < count; i++)
            {
                var item = Marshal.PtrToStructure<Pdh.PdhFmtCounterValueItem>(buf + i * itemSize);
                if (item.FmtValue.CStatus != 0 || item.FmtValue.doubleValue <= 0.05) continue;
                var inst = Marshal.PtrToStringUni(item.szName) ?? "";
                // pid_1234_luid_0x00000000_0x0000C5D2_phys_0_eng_0_engtype_3D
                var a = inst.IndexOf("pid_", StringComparison.Ordinal);
                var b = inst.IndexOf('_', a + 4);
                if (a < 0 || b < 0 || !long.TryParse(inst.AsSpan(a + 4, b - a - 4), out var pid)) continue;
                var t = inst.IndexOf("engtype_", StringComparison.Ordinal);
                var eng = t >= 0 ? inst[(t + 8)..] : "?";
                if (!perPid.TryGetValue(pid, out var engines)) perPid[pid] = engines = new();
                engines[eng] = engines.GetValueOrDefault(eng) + item.FmtValue.doubleValue;
            }
        }
        finally { Marshal.FreeHGlobal(buf); }

        var byName = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
        foreach (var (pid, engines) in perPid)
        {
            var name = _names.GetValueOrDefault(pid, $"PID {pid}");
            byName[name] = Math.Min(100, byName.GetValueOrDefault(name) + engines.Values.Max());
        }
        return Top(byName, 1);
    }

    public void Dispose()
    {
        if (_buf != 0) Marshal.FreeHGlobal(_buf);
        _buf = 0;
        if (_gpuQuery != 0) Pdh.PdhCloseQuery(_gpuQuery);
        _gpuQuery = 0;
    }

    [DllImport("ntdll.dll")]
    private static extern uint NtQuerySystemInformation(int infoClass, nint buffer, int length, out int returnLength);
}
