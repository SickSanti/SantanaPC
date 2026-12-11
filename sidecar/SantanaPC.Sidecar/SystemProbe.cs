using System.Security.Principal;
using System.ServiceProcess;
using Microsoft.Win32;

namespace SantanaPC.Sidecar;

/// <summary>Informacje o systemie potrzebne do wyboru trybu: uprawnienia, PawnIO, anti-cheaty.</summary>
public static class SystemProbe
{
    public static bool IsAdmin()
    {
        using var id = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator);
    }

    /// <summary>
    /// PawnIO: wersja z wpisu deinstalacji (tak samo sprawdza LibreHardwareMonitor) + czy sterownik działa.
    /// Samo sprawdzenie nie otwiera sterownika.
    /// </summary>
    public static PawnIoInfo PawnIo()
    {
        string? version = null;
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            using var key = hklm.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\PawnIO");
            version = key?.GetValue("DisplayVersion") as string;
            if (version != null) break;
        }
        var running = false;
        try
        {
            running = ServiceController.GetDevices()
                .Any(d => d.ServiceName.Equals("PawnIO", StringComparison.OrdinalIgnoreCase) && d.Status == ServiceControllerStatus.Running);
        }
        catch { /* brak dostępu do SCM — zostawiamy false */ }
        return new PawnIoInfo(version != null, version, running);
    }

    // Znane sterowniki i usługi anti-cheatów działających na poziomie jądra.
    private static readonly (string Id, string Product)[] KnownAntiCheat =
    [
        ("vgk", "Riot Vanguard"),
        ("vgc", "Riot Vanguard"),
        ("FACEIT", "FACEIT"),
        ("FACEITService", "FACEIT"),
        ("EasyAntiCheat", "Easy Anti-Cheat"),
        ("EasyAntiCheat_EOS", "Easy Anti-Cheat"),
        ("EasyAntiCheatSys", "Easy Anti-Cheat"),
        ("EasyAntiCheat_EOSSys", "Easy Anti-Cheat"),
        ("BEService", "BattlEye"),
        ("BEDaisy", "BattlEye"),
        ("EAAntiCheatService", "EA Javelin"),
        ("ESEADriver2", "ESEA"),
        ("mhyprot2", "HoYoverse"),
        ("mhyprot3", "HoYoverse"),
    ];

    /// <summary>Zainstalowane anti-cheaty (sterowniki jądra i usługi) wraz z informacją, czy teraz działają.</summary>
    public static List<AntiCheatInfo> AntiCheat()
    {
        var found = new List<AntiCheatInfo>();
        void Scan(ServiceController[] items, string kind)
        {
            foreach (var s in items)
            {
                var hit = KnownAntiCheat.FirstOrDefault(k => k.Id.Equals(s.ServiceName, StringComparison.OrdinalIgnoreCase));
                if (hit.Id == null) continue;
                bool running;
                try { running = s.Status == ServiceControllerStatus.Running; } catch { running = false; }
                found.Add(new AntiCheatInfo(s.ServiceName, hit.Product, kind, running));
            }
        }
        try { Scan(ServiceController.GetDevices(), "driver"); } catch { }
        try { Scan(ServiceController.GetServices(), "service"); } catch { }
        return found;
    }

    public static string CpuName()
    {
        using var key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0");
        return (key?.GetValue("ProcessorNameString") as string)?.Trim() ?? "CPU";
    }

    public static string Os()
    {
        using var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        var name = key?.GetValue("ProductName") as string ?? "Windows";
        var build = key?.GetValue("CurrentBuild") as string ?? "?";
        var ubr = key?.GetValue("UBR")?.ToString() ?? "0";
        var display = key?.GetValue("DisplayVersion") as string ?? "";
        // ProductName w Windows 11 wciąż mówi „Windows 10” — poprawiamy po numerze kompilacji.
        if (int.TryParse(build, out var b) && b >= 22000) name = name.Replace("Windows 10", "Windows 11");
        return $"{name} {display} (build {build}.{ubr})".Trim();
    }
}
