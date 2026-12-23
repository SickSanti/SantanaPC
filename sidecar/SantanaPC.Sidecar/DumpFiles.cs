using System.ComponentModel;
using System.Diagnostics;
using System.Text;
using Microsoft.Win32;

namespace SantanaPC.Sidecar;

/// <summary>
/// Zrzuty pamięci (wymaga administratora — foldery są chronione):
///  - poziom 1: lista plików + nagłówek PAGEDU64 (kod błędu i parametry, typ zrzutu, czas) — bez debuggera,
///  - poziom 2: cdb „!analyze -v” (alias cdbX64.exe paczki WinDbg albo cdb.exe z Windows SDK) z symbolami Microsoftu.
/// </summary>
public static class DumpFiles
{
    private static readonly string Win = Environment.GetFolderPath(Environment.SpecialFolder.Windows);

    private static IEnumerable<(string Path, string Kind)> Candidates()
    {
        var mini = Path.Combine(Win, "Minidump");
        if (Directory.Exists(mini))
            foreach (var f in SafeFiles(mini, "*.dmp", SearchOption.TopDirectoryOnly)) yield return (f, "minidump");
        var full = Path.Combine(Win, "MEMORY.DMP");
        if (File.Exists(full)) yield return (full, "memory");
        var live = Path.Combine(Win, "LiveKernelReports");
        if (Directory.Exists(live))
            foreach (var f in SafeFiles(live, "*.dmp", SearchOption.AllDirectories)) yield return (f, "livekernel");
        // Windows Error Reporting przenosi zrzuty jądra („watchdog”, live dump) do kolejki raportów.
        var wer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "Microsoft", "Windows", "WER");
        foreach (var q in new[] { "ReportQueue", "ReportArchive" })
        {
            var dir = Path.Combine(wer, q);
            if (!Directory.Exists(dir)) continue;
            string[] kernelDirs;
            try { kernelDirs = Directory.GetDirectories(dir, "Kernel_*"); } catch { continue; }
            foreach (var k in kernelDirs)
                foreach (var f in SafeFiles(k, "*.dmp", SearchOption.TopDirectoryOnly)) yield return (f, "livekernel");
        }
    }

    /// <summary>Błędy zbierane przy przeszukiwaniu (do diagnostyki).</summary>
    public static readonly List<string> Errors = new();

    // Rekurencja ręczna: jeden niedostępny podfolder nie może ukryć reszty.
    private static IEnumerable<string> SafeFiles(string dir, string pattern, SearchOption opt)
    {
        var result = new List<string>();
        var stack = new Stack<string>();
        stack.Push(dir);
        while (stack.Count > 0)
        {
            var d = stack.Pop();
            try { result.AddRange(Directory.GetFiles(d, pattern)); }
            catch (Exception ex) { Errors.Add($"{d}: {ex.Message}"); }
            if (opt != SearchOption.AllDirectories) continue;
            try { foreach (var s in Directory.GetDirectories(d)) stack.Push(s); }
            catch (Exception ex) { Errors.Add($"{d}: {ex.Message}"); }
        }
        return result;
    }

    public static List<DumpFileDto> List()
    {
        var list = new List<DumpFileDto>();
        foreach (var (path, kind) in Candidates())
        {
            try
            {
                var fi = new FileInfo(path);
                var h = ReadHeader(path);
                list.Add(new DumpFileDto(
                    path, kind, fi.Directory?.Name ?? "", fi.Name, fi.Length,
                    new DateTimeOffset(fi.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                    h?.Code, h?.Params, h?.DumpType, h?.Time));
            }
            catch { /* plik zablokowany / w trakcie zapisu */ }
        }
        return list.OrderByDescending(d => d.Time ?? d.Modified).ToList();
    }

    private sealed record Header(string Code, IReadOnlyList<string> Params, int DumpType, long? Time);

    /// <summary>Nagłówek 64-bitowego zrzutu jądra (DUMP_HEADER64, sygnatura „PAGEDU64”).</summary>
    private static Header? ReadHeader(string path)
    {
        var buf = new byte[0x1000 + 0x100];
        using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            var n = fs.Read(buf, 0, buf.Length);
            if (n < 0x1000) return null;
        }
        if (Encoding.ASCII.GetString(buf, 0, 8) != "PAGEDU64") return null;
        var code = BitConverter.ToUInt32(buf, 0x38);
        var ps = Enumerable.Range(0, 4).Select(i => "0x" + BitConverter.ToUInt64(buf, 0x40 + i * 8).ToString("X16")).ToList();
        var dumpType = BitConverter.ToInt32(buf, 0xF98);
        long? time = null;
        var ft = BitConverter.ToInt64(buf, 0xFA8);
        if (ft > 0)
            try { time = DateTimeOffset.FromFileTime(ft).ToUnixTimeMilliseconds(); } catch { }
        return new Header("0x" + code.ToString("X8"), ps, dumpType, time);
    }

    // ---------- poziom 2: cdb ----------

    private static bool AllowedDump(string path)
    {
        var full = Path.GetFullPath(path);
        return full.EndsWith(".dmp", StringComparison.OrdinalIgnoreCase) && Candidates().Any(c => string.Equals(Path.GetFullPath(c.Path), full, StringComparison.OrdinalIgnoreCase));
    }

    /// <param name="userSid">Konto zalogowanego użytkownika — tylko ono dostanie odczyt tymczasowej kopii zrzutu (tryb awaryjny).</param>
    public static async Task<DumpAnalysisDto> AnalyzeAsync(string dump, string cdb, string symbolCache, string? userSid, CancellationToken ct)
    {
        if (!AllowedDump(dump)) return Fail(dump, "Niedozwolona ścieżka zrzutu.");
        using var check = DebuggerPath.Validate(cdb);
        if (check.Error != null) return Fail(dump, check.Error);
        try { Directory.CreateDirectory(symbolCache); } catch (Exception ex) { return Fail(dump, $"Folder symboli: {ex.Message}"); }

        // Te same argumenty ma tryb awaryjny w Electronie (app/src/main/cdb-user.ts).
        var psi = new ProcessStartInfo(cdb)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            WorkingDirectory = symbolCache, // bez tego dziedziczy C:\WINDOWS\system32
        };
        psi.ArgumentList.Add("-z"); psi.ArgumentList.Add(dump);
        psi.ArgumentList.Add("-y"); psi.ArgumentList.Add($"srv*{symbolCache}*https://msdl.microsoft.com/download/symbols");
        psi.ArgumentList.Add("-c"); psi.ArgumentList.Add(".symopt+0x100; !analyze -v; q");
        psi.Environment["_NT_SYMBOL_PROXY"] = "";

        Process? p;
        try { p = Process.Start(psi); }
        catch (Win32Exception ex) { return Blocked(dump, symbolCache, userSid, check.IsAlias, ex); }
        if (p == null) return Fail(dump, "Nie udało się uruchomić WinDbg.");
        using var _ = p;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(6));
        var outTask = p.StandardOutput.ReadToEndAsync(timeout.Token);
        var errTask = p.StandardError.ReadToEndAsync(timeout.Token);
        try
        {
            await p.WaitForExitAsync(timeout.Token);
            return CdbOutput.Parse(dump, await outTask + "\n" + await errTask, p.ExitCode);
        }
        catch (OperationCanceledException)
        {
            try { p.Kill(true); } catch { }
            return Fail(dump, "Analiza przekroczyła 6 minut (wolne pobieranie symboli?).");
        }
    }

    /// <summary>
    /// Windows nie pozwolił uruchomić debuggera z procesu administratora (np. błąd 5 lub 1920, gdy UAC użył innego konta,
    /// na którym paczka WinDbg nie jest zarejestrowana). Dla aliasu: kopia zrzutu, którą przeanalizuje Electron.
    /// </summary>
    private static DumpAnalysisDto Blocked(string dump, string symbolCache, string? userSid, bool alias, Win32Exception ex)
    {
        var why = $"Windows nie pozwolił uruchomić WinDbg jako administrator (błąd {ex.NativeErrorCode}: {ex.Message.TrimEnd('.')}).";
        if (!alias || userSid == null) return Fail(dump, why);
        try
        {
            var parent = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(Path.GetFullPath(symbolCache)))!;
            return Fail(dump, why) with { DumpCopy = DumpCopies.Create(dump, parent, userSid) };
        }
        catch (Exception e) { return Fail(dump, $"{why} Kopia zrzutu do analizy na koncie użytkownika też się nie udała: {e.Message}"); }
    }

    public static DumpAnalysisDto Fail(string dump, string error) =>
        new(dump, false, error, null, null, null, null, null, null, null, null);

    // ---------- ustawienia zrzutów ----------

    /// <summary>Włącza małe zrzuty pamięci (minidump) — CrashDumpEnabled=3.</summary>
    public static string EnableSmallDumps()
    {
        using var k = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\CrashControl", writable: true)
                      ?? throw new InvalidOperationException("Brak klucza CrashControl.");
        var cur = k.GetValue("CrashDumpEnabled") is int v ? v : 0;
        if (cur == 0) k.SetValue("CrashDumpEnabled", 3, RegistryValueKind.DWord);
        var dir = k.GetValue("MinidumpDir") as string;
        if (string.IsNullOrWhiteSpace(dir)) k.SetValue("MinidumpDir", @"%SystemRoot%\Minidump", RegistryValueKind.ExpandString);
        return cur == 0 ? "Włączono małe zrzuty pamięci." : "Zrzuty pamięci były już włączone.";
    }
}
