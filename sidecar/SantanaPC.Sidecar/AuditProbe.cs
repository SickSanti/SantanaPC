using System.Runtime.InteropServices;
using System.Text;

namespace SantanaPC.Sidecar;

/// <summary>
/// Dane do audytu konfiguracji, których nie da się wygodnie odczytać z procesu Electrona:
///  - monitory: bieżąca rozdzielczość i odświeżanie oraz najwyższe odświeżanie dostępne w tej rozdzielczości
///    (EnumDisplaySettings), nazwa monitora z EDID (DisplayConfigGetDeviceInfo);
///  - Resizable BAR kart NVIDIA: rozmiar okna BAR1 z NVML. Bez ReBAR okno ma 256 MB, z ReBAR ≈ cała pamięć karty.
/// Wszystko tylko do odczytu, działa bez administratora i bez sterownika jądra.
/// </summary>
public static class AuditProbe
{
    public static AuditInfoMessage Run()
    {
        List<MonitorDto> monitors;
        try { monitors = Monitors(); } catch { monitors = new(); }
        List<GpuBarDto> bars;
        try { bars = NvidiaBars(); } catch { bars = new(); }
        return new AuditInfoMessage(monitors, bars);
    }

    // ---------- monitory ----------

    private const int ENUM_CURRENT_SETTINGS = -1;
    private const int DEVMODE_SIZE = 220;
    private const int DISPLAY_DEVICE_ATTACHED_TO_DESKTOP = 0x1;
    private const int DISPLAY_DEVICE_PRIMARY_DEVICE = 0x4;

    private static List<MonitorDto> Monitors()
    {
        var names = FriendlyNames();
        var list = new List<MonitorDto>();
        for (uint i = 0; i < 16; i++)
        {
            var dd = new DisplayDevice { cb = Marshal.SizeOf<DisplayDevice>() };
            if (!EnumDisplayDevicesW(null, i, ref dd, 0)) break;
            if ((dd.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP) == 0) continue;

            var cur = Mode(dd.DeviceName, ENUM_CURRENT_SETTINGS);
            if (cur == null) continue;
            var max = cur.Value.Hz;
            for (var m = 0; m < 4000; m++)
            {
                var mode = Mode(dd.DeviceName, m);
                if (mode == null) break;
                if (mode.Value.W == cur.Value.W && mode.Value.H == cur.Value.H && mode.Value.Hz > max) max = mode.Value.Hz;
            }
            list.Add(new MonitorDto(
                names.GetValueOrDefault(dd.DeviceName) ?? $"Monitor {list.Count + 1}",
                dd.DeviceString.Trim(),
                cur.Value.W, cur.Value.H, cur.Value.Hz, max,
                (dd.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE) != 0));
        }
        return list;
    }

    private static (int W, int H, int Hz)? Mode(string device, int index)
    {
        var buf = Marshal.AllocHGlobal(DEVMODE_SIZE);
        try
        {
            for (var i = 0; i < DEVMODE_SIZE; i++) Marshal.WriteByte(buf, i, 0);
            Marshal.WriteInt16(buf, 68, DEVMODE_SIZE); // dmSize
            if (!EnumDisplaySettingsW(device, index, buf)) return null;
            // DEVMODEW (część ekranowa): dmPelsWidth @172, dmPelsHeight @176, dmDisplayFrequency @184
            return (Marshal.ReadInt32(buf, 172), Marshal.ReadInt32(buf, 176), Marshal.ReadInt32(buf, 184));
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    /// <summary>\\.\DISPLAY1 → nazwa z EDID (np. „LG ULTRAGEAR”). Pusta mapa, gdy API zawiedzie.</summary>
    private static Dictionary<string, string> FriendlyNames()
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        const uint QDC_ONLY_ACTIVE_PATHS = 2;
        if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, out var nPaths, out var nModes) != 0) return map;
        const int PATH = 72, MODE = 64;
        var paths = Marshal.AllocHGlobal((int)nPaths * PATH);
        var modes = Marshal.AllocHGlobal((int)nModes * MODE);
        try
        {
            if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, ref nPaths, paths, ref nModes, modes, 0) != 0) return map;
            for (var i = 0; i < nPaths; i++)
            {
                var p = paths + i * PATH;
                // sourceInfo: LUID @0, id @8 · targetInfo: LUID @20, id @28
                var srcLuid = Marshal.ReadInt64(p, 0);
                var srcId = Marshal.ReadInt32(p, 8);
                var tgtLuid = Marshal.ReadInt64(p, 20);
                var tgtId = Marshal.ReadInt32(p, 28);

                // DISPLAYCONFIG_SOURCE_DEVICE_NAME: nagłówek (20 B) + WCHAR[32]
                var src = Header(1, 84, srcLuid, srcId);
                // DISPLAYCONFIG_TARGET_DEVICE_NAME: nagłówek (20 B) + 16 B pól + WCHAR[64] nazwa @36 + WCHAR[128] ścieżka
                var tgt = Header(2, 420, tgtLuid, tgtId);
                try
                {
                    if (DisplayConfigGetDeviceInfo(src) != 0 || DisplayConfigGetDeviceInfo(tgt) != 0) continue;
                    var gdi = Marshal.PtrToStringUni(src + 20) ?? "";
                    var friendly = (Marshal.PtrToStringUni(tgt + 36) ?? "").Trim();
                    if (gdi.Length > 0 && friendly.Length > 0) map[gdi] = friendly;
                }
                finally
                {
                    Marshal.FreeHGlobal(src);
                    Marshal.FreeHGlobal(tgt);
                }
            }
        }
        finally
        {
            Marshal.FreeHGlobal(paths);
            Marshal.FreeHGlobal(modes);
        }
        return map;
    }

    private static nint Header(int type, int size, long luid, int id)
    {
        var b = Marshal.AllocHGlobal(size);
        for (var i = 0; i < size; i++) Marshal.WriteByte(b, i, 0);
        Marshal.WriteInt32(b, 0, type);
        Marshal.WriteInt32(b, 4, size);
        Marshal.WriteInt64(b, 8, luid);
        Marshal.WriteInt32(b, 16, id);
        return b;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DisplayDevice
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool EnumDisplayDevicesW(string? device, uint devNum, ref DisplayDevice dd, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool EnumDisplaySettingsW(string device, int modeNum, nint devMode);

    [DllImport("user32.dll")]
    private static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPaths, out uint numModes);

    [DllImport("user32.dll")]
    private static extern int QueryDisplayConfig(uint flags, ref uint numPaths, nint paths, ref uint numModes, nint modes, nint topologyId);

    [DllImport("user32.dll")]
    private static extern int DisplayConfigGetDeviceInfo(nint packet);

    // ---------- Resizable BAR (NVIDIA) ----------

    private static List<GpuBarDto> NvidiaBars()
    {
        var list = new List<GpuBarDto>();
        try
        {
            if (nvmlInit_v2() != 0) return list;
            try
            {
                if (nvmlDeviceGetCount_v2(out var count) != 0) return list;
                for (uint i = 0; i < count; i++)
                {
                    if (nvmlDeviceGetHandleByIndex_v2(i, out var h) != 0) continue;
                    var sb = new StringBuilder(96);
                    nvmlDeviceGetName(h, sb, (uint)sb.Capacity);
                    double? bar = nvmlDeviceGetBAR1MemoryInfo(h, out var b) == 0 ? b.Total / 1048576.0 : null;
                    double? vram = nvmlDeviceGetMemoryInfo(h, out var m) == 0 ? m.Total / 1048576.0 : null;
                    list.Add(new GpuBarDto(sb.ToString(), bar is { } x ? Math.Round(x) : null, vram is { } y ? Math.Round(y) : null));
                }
            }
            finally { nvmlShutdown(); }
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        return list;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NvmlMem3 { public ulong Total, Free, Used; }

    private const string Nvml = "nvml.dll";
    [DllImport(Nvml)] private static extern int nvmlInit_v2();
    [DllImport(Nvml)] private static extern int nvmlShutdown();
    [DllImport(Nvml)] private static extern int nvmlDeviceGetCount_v2(out uint count);
    [DllImport(Nvml)] private static extern int nvmlDeviceGetHandleByIndex_v2(uint index, out nint device);
    [DllImport(Nvml, CharSet = CharSet.Ansi)] private static extern int nvmlDeviceGetName(nint device, StringBuilder name, uint length);
    [DllImport(Nvml)] private static extern int nvmlDeviceGetBAR1MemoryInfo(nint device, out NvmlMem3 bar1);
    [DllImport(Nvml)] private static extern int nvmlDeviceGetMemoryInfo(nint device, out NvmlMem3 memory);
}
