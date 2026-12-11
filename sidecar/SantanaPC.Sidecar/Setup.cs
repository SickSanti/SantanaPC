using System.Diagnostics;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;

namespace SantanaPC.Sidecar;

/// <summary>
/// Czynności instalacyjne wymagające administratora (sidecar w trybie Pełnym je ma):
///  • autostart przez Harmonogram zadań z najwyższymi uprawnieniami — SantanaPC startuje z Windows bez okna UAC,
///  • instalacja PawnIO przez winget (oficjalne źródło, nie rozprowadzamy instalatora).
///
/// Bezpieczeństwo autostartu: ścieżkę programu wylicza sidecar sam (nie przyjmuje jej z zewnątrz)
/// i zgadza się tylko na instalację w Program Files — folderze, do którego zwykły program nie może pisać.
/// Inaczej dowolny program użytkownika mógłby podmienić plik i dostać prawa administratora przy logowaniu.
/// </summary>
public static class Setup
{
    public const string TaskName = "SantanaPC";

    public static string AppExe() =>
        Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "SantanaPC.exe"));

    public static string SetAutostart(bool enable, string? sid)
    {
        if (!enable)
        {
            var (code, _) = Run("schtasks.exe", $"/Delete /TN \"{TaskName}\" /F", 30_000);
            return code == 0 ? "Autostart wyłączony." : "Autostart był już wyłączony.";
        }
        if (sid == null || !Regex.IsMatch(sid, @"^S-1-5-21(-\d+){4}$")) throw new ArgumentException("Nieprawidłowy identyfikator użytkownika.");
        var exe = AppExe();
        if (!File.Exists(exe)) throw new InvalidOperationException("Autostart działa tylko w zainstalowanej wersji SantanaPC.");
        var pf = new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }
            .Select(f => Environment.GetFolderPath(f).TrimEnd('\\') + "\\");
        if (!pf.Any(p => exe.StartsWith(p, StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("Autostart z uprawnieniami administratora działa tylko dla wersji zainstalowanej w Program Files.");

        var xml = $"""
            <?xml version="1.0" encoding="UTF-16"?>
            <Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
              <RegistrationInfo><Description>SantanaPC: monitoring, wentylatory i czarna skrzynka — start z Windows.</Description></RegistrationInfo>
              <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>{sid}</UserId><Delay>PT5S</Delay></LogonTrigger></Triggers>
              <Principals><Principal id="Author"><UserId>{sid}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
              <Settings>
                <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
                <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
                <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
                <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
                <Priority>5</Priority>
                <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
              </Settings>
              <Actions Context="Author"><Exec><Command>"{SecurityElement.Escape(exe)}"</Command><Arguments>--autostart</Arguments></Exec></Actions>
            </Task>
            """;
        var tmp = Path.Combine(Path.GetTempPath(), $"santanapc-task-{Guid.NewGuid():N}.xml");
        try
        {
            File.WriteAllText(tmp, xml, Encoding.Unicode);
            var (code, output) = Run("schtasks.exe", $"/Create /TN \"{TaskName}\" /XML \"{tmp}\" /F", 30_000);
            if (code != 0) throw new InvalidOperationException($"Harmonogram zadań odmówił: {output.Trim()}");
        }
        finally { try { File.Delete(tmp); } catch { } }
        return "Autostart włączony.";
    }

    public static bool AutostartEnabled() => Run("schtasks.exe", $"/Query /TN \"{TaskName}\"", 15_000).Code == 0;

    public static string InstallPawnIo()
    {
        if (SystemProbe.PawnIo().Installed) return "PawnIO jest już zainstalowane.";
        var winget = FindWinget() ?? throw new InvalidOperationException("Brak programu winget (Instalator aplikacji). Zainstaluj PawnIO ze strony pawnio.eu.");
        var (code, output) = Run(winget,
            "install --id namazso.PawnIO --exact --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity",
            6 * 60_000);
        if (SystemProbe.PawnIo().Installed) return "PawnIO zainstalowane.";
        var last = output.Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.Length > 0) ?? "";
        throw new InvalidOperationException($"Instalacja PawnIO nie powiodła się (kod {code}). {last}");
    }

    private static string? FindWinget()
    {
        var local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WindowsApps", "winget.exe");
        if (File.Exists(local)) return local;
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            try { var p = Path.Combine(dir.Trim(), "winget.exe"); if (File.Exists(p)) return p; } catch { }
        return null;
    }

    private static (int Code, string Output) Run(string exe, string args, int timeoutMs)
    {
        var psi = new ProcessStartInfo(exe, args)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
        };
        using var p = Process.Start(psi)!;
        var so = p.StandardOutput.ReadToEndAsync();
        var se = p.StandardError.ReadToEndAsync();
        if (!p.WaitForExit(timeoutMs))
        {
            try { p.Kill(true); } catch { }
            return (-1, "przekroczono czas");
        }
        return (p.ExitCode, so.Result + se.Result);
    }
}
