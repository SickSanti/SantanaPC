using LibreHardwareMonitor.Hardware;

namespace SantanaPC.Sidecar;

public enum SidecarMode { Safe, Full }

/// <summary>
/// Odczyt czujników przez LibreHardwareMonitorLib 0.9.6.
///
/// Tryb Anti-Cheat (Safe) — włączamy TYLKO grupy, które nie ładują sterownika jądra
/// (sprawdzone w kodzie LHM v0.9.6: Computer.Open() sam nie ładuje sterownika; ładują go
/// konstruktory grup CPU/MSR, płyty głównej/Super I/O i RAM/SPD-SMBus):
///   GPU (NVIDIA NvAPI/NVML, AMD ADL), dyski, sieć, kontrolery USB HID, zasilacze USB.
///   Uwaga: grupa Intel iGPU jest dodawana tylko przy włączonym CPU, więc w Safe jej nie ma.
///   CPU i RAM w Safe dostarcza SafeProbes (liczniki Windows).
///
/// Tryb Pełny — wszystkie grupy, PawnIO (wymaga uprawnień administratora).
/// </summary>
public sealed class HardwareService : IDisposable
{
    private readonly Computer _computer;
    private readonly SafeProbes _pdh;       // liczniki Windows — w obu trybach (sygnały dławienia CPU)
    private readonly Nvml _nvml;            // powody dławienia GPU NVIDIA — w obu trybach
    private readonly bool _safeCards;       // w trybie Anti-Cheat liczniki Windows zastępują karty CPU i RAM
    private readonly string _cpuName;
    public Computer Computer => _computer;
    /// <summary>Blokada dostępu do sprzętu: odczyt czujników i zapis sterowania wentylatorami nie mogą się przeplatać.</summary>
    public object Sync { get; } = new();
    public SidecarMode Mode { get; }
    public IReadOnlyList<string> EnabledGroups { get; }

    public HardwareService(SidecarMode mode, string cpuName)
    {
        Mode = mode;
        _cpuName = cpuName;
        var full = mode == SidecarMode.Full;
        _computer = new Computer
        {
            IsGpuEnabled = true,
            IsStorageEnabled = true,
            IsNetworkEnabled = true,
            IsControllerEnabled = true,
            IsPsuEnabled = true,
            IsCpuEnabled = full,
            IsMotherboardEnabled = full,
            IsMemoryEnabled = full,
        };
        var groups = new List<string> { "gpu", "storage", "network", "controller", "psu" };
        if (full) groups.AddRange(["cpu", "motherboard", "memory"]);
        else groups.AddRange(["cpu (Windows PDH)", "memory (Windows)"]);
        EnabledGroups = groups;

        _computer.Open();
        _pdh = new SafeProbes();
        _nvml = new Nvml();
        _safeCards = !full;
        if (_nvml.Available) groups.Add("nvml");
    }

    public (List<HardwareDto> Hardware, SignalsDto Signals) Read()
    {
        _pdh.Collect();
        var list = new List<HardwareDto>();
        if (_safeCards)
        {
            list.Add(_pdh.Cpu(_cpuName));
            list.Add(SafeProbes.Memory());
        }
        lock (Sync) foreach (var hw in _computer.Hardware) Collect(hw, null, list);

        var s = _pdh.Signals();
        List<GpuThrottleDto> gpu;
        try { gpu = _nvml.Read(); } catch { gpu = new(); }
        return (list, new SignalsDto(s.Util, s.PerfPct, s.BaseMHz, s.EffectiveMHz, s.LimitPct, gpu));
    }

    // Windows pokazuje każdy filtr sterownika sieci jako osobny „adapter” (QoS, WFP…), do tego wirtualne
    // adaptery Wi-Fi Direct („Połączenie lokalne* 5”) i adapter debugera jądra. Dla użytkownika to szum.
    private static readonly System.Text.RegularExpressions.Regex NoiseAdapter = new(
        @"-(QoS|WFP|Native|Virtual|.*Filter).*-\d{4}$|Packet Scheduler|LightWeight Filter|\*\s*\d+|debug",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static void Collect(IHardware hw, string? parent, List<HardwareDto> into)
    {
        if (hw.HardwareType == HardwareType.Network && NoiseAdapter.IsMatch(hw.Name)) return;
        try { hw.Update(); }
        catch { /* pojedyncze urządzenie potrafi rzucić (np. odłączony dysk USB) — pomijamy w tej próbce */ }

        var sensors = hw.Sensors
            .Select(s => new SensorDto(s.Identifier.ToString(), s.Name, s.SensorType.ToString(), Num(s.Value), Num(s.Min), Num(s.Max)))
            .ToList();
        var id = hw.Identifier.ToString();
        into.Add(new HardwareDto(id, DiskReader.Clean(hw.Name), hw.HardwareType.ToString(), parent, "lhm", sensors));
        foreach (var sub in hw.SubHardware) Collect(sub, id, into);
    }

    private static double? Num(float? v) => v is { } f && float.IsFinite(f) ? Math.Round(f, 3) : null;

    public void Dispose()
    {
        try { _computer.Close(); } catch { }
        _pdh.Dispose();
        _nvml.Dispose();
    }
}
