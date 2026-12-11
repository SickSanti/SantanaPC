using System.Runtime.InteropServices;
using System.Text;

namespace SantanaPC.Sidecar;

/// <summary>
/// NVML (nvml.dll ze sterownika NVIDIA, w System32): powody obniżenia taktowania GPU.
/// Działa bez administratora i bez sterownika jądra (tryb Anti-Cheat też).
/// Brak karty NVIDIA / starego sterownika → <see cref="Available"/> = false, bez wyjątków.
/// </summary>
public sealed class Nvml : IDisposable
{
    // nvmlClocksEventReasons (dawniej ClocksThrottleReasons)
    public const ulong Idle = 0x1, AppClocks = 0x2, SwPowerCap = 0x4, HwSlowdown = 0x8, SyncBoost = 0x10,
        SwThermal = 0x20, HwThermal = 0x40, HwPowerBrake = 0x80, DisplayClocks = 0x100;

    private readonly List<(nint Handle, string Name)> _devices = new();
    private readonly bool _newApi;
    public bool Available { get; }

    public Nvml()
    {
        try
        {
            if (nvmlInit_v2() != 0) return;
            if (nvmlDeviceGetCount_v2(out var count) != 0) return;
            for (uint i = 0; i < count; i++)
            {
                if (nvmlDeviceGetHandleByIndex_v2(i, out var h) != 0) continue;
                var sb = new StringBuilder(96);
                nvmlDeviceGetName(h, sb, (uint)sb.Capacity);
                _devices.Add((h, sb.ToString()));
            }
            try { _newApi = nvmlDeviceGetCurrentClocksEventReasons(_devices.FirstOrDefault().Handle, out _) == 0; } catch { _newApi = false; }
            Available = _devices.Count > 0;
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
    }

    public List<GpuThrottleDto> Read()
    {
        var list = new List<GpuThrottleDto>();
        if (!Available) return list;
        foreach (var (h, name) in _devices)
        {
            ulong reasons;
            var rc = _newApi ? nvmlDeviceGetCurrentClocksEventReasons(h, out reasons) : nvmlDeviceGetCurrentClocksThrottleReasons(h, out reasons);
            if (rc == 0) list.Add(new GpuThrottleDto(name, reasons));
        }
        return list;
    }

    public void Dispose()
    {
        if (Available) try { nvmlShutdown(); } catch { }
    }

    private const string Dll = "nvml.dll";
    [DllImport(Dll)] private static extern int nvmlInit_v2();
    [DllImport(Dll)] private static extern int nvmlShutdown();
    [DllImport(Dll)] private static extern int nvmlDeviceGetCount_v2(out uint count);
    [DllImport(Dll)] private static extern int nvmlDeviceGetHandleByIndex_v2(uint index, out nint device);
    [DllImport(Dll, CharSet = CharSet.Ansi)] private static extern int nvmlDeviceGetName(nint device, StringBuilder name, uint length);
    [DllImport(Dll)] private static extern int nvmlDeviceGetCurrentClocksEventReasons(nint device, out ulong reasons);
    [DllImport(Dll)] private static extern int nvmlDeviceGetCurrentClocksThrottleReasons(nint device, out ulong reasons);
}
