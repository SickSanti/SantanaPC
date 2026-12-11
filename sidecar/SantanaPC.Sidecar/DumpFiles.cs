using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace SantanaPC.Sidecar;

/// <summary>
/// Zrzuty pamięci (wymaga administratora — foldery są chronione):
///  - poziom 1: lista plików + nagłówek PAGEDU64 (kod błędu i parametry, typ zrzutu, czas) — bez debuggera,
///  - poziom 2: cdb.exe „!analyze -v” (WinDbg ze Sklepu albo Windows SDK) z symbolami Microsoftu.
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

    /// <summary>Tylko prawdziwy cdb.exe z WinDbg (Sklep) albo Windows SDK — proces ma prawa administratora.</summary>
    private static bool AllowedCdb(string path)
    {
        var full = Path.GetFullPath(path);
        if (!full.EndsWith("\\cdb.exe", StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) return false;
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        return full.StartsWith(Path.Combine(pf, "WindowsApps", "Microsoft.WinDbg_"), StringComparison.OrdinalIgnoreCase)
               || full.StartsWith(Path.Combine(pf86, "Windows Kits"), StringComparison.OrdinalIgnoreCase)
               || full.StartsWith(Path.Combine(pf, "Windows Kits"), StringComparison.OrdinalIgnoreCase);
    }

    public static async Task<DumpAnalysisDto> AnalyzeAsync(string dump, string cdb, string symbolCache, CancellationToken ct)
    {
        if (!AllowedDump(dump)) return Fail(dump, "Niedozwolona ścieżka zrzutu.");
        if (!AllowedCdb(cdb)) return Fail(dump, "Nie znaleziono cdb.exe (WinDbg).");
        try { Directory.CreateDirectory(symbolCache); } catch (Exception ex) { return Fail(dump, $"Folder symboli: {ex.Message}"); }

        var psi = new ProcessStartInfo(cdb)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
        };
        psi.ArgumentList.Add("-z"); psi.ArgumentList.Add(dump);
        psi.ArgumentList.Add("-y"); psi.ArgumentList.Add($"srv*{symbolCache}*https://msdl.microsoft.com/download/symbols");
        psi.ArgumentList.Add("-c"); psi.ArgumentList.Add(".symopt+0x100; !analyze -v; q");
        psi.Environment["_NT_SYMBOL_PROXY"] = "";

        using var p = Process.Start(psi);
        if (p == null) return Fail(dump, "Nie udało się uruchomić cdb.exe.");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromMinutes(6));
        var outTask = p.StandardOutput.ReadToEndAsync(timeout.Token);
        var errTask = p.StandardError.ReadToEndAsync(timeout.Token);
        try { await p.WaitForExitAsync(timeout.Token); }
        catch (OperationCanceledException)
        {
            try { p.Kill(true); } catch { }
            return Fail(dump, "Analiza przekroczyła 6 minut (wolne pobieranie symboli?).");
        }
        var text = await outTask + await errTask;

        string? F(string key)
        {
            var m = Regex.Match(text, @"^" + Regex.Escape(key) + @":\s*(.+)$", RegexOptions.Multiline);
            return m.Success ? m.Groups[1].Value.Trim() : null;
        }
        // Część z „!analyze -v” (bez wstępu cdb z listą modułów).
        var idx = text.IndexOf("Bugcheck Analysis", StringComparison.OrdinalIgnoreCase);
        var body = idx > 0 ? text[Math.Max(0, idx - 200)..] : text;
        if (body.Length > 60_000) body = body[..60_000] + "\n…(ucięte)";

        return new DumpAnalysisDto(
            dump, true, null,
            F("BUGCHECK_CODE") is { } bc ? "0x" + bc.PadLeft(8, '0').ToUpperInvariant() : null,
            F("BUGCHECK_STR"),
            F("MODULE_NAME"),
            F("IMAGE_NAME"),
            F("PROCESS_NAME"),
            F("FAILURE_BUCKET_ID"),
            F("SYMBOL_NAME"),
            body);
    }

    private static DumpAnalysisDto Fail(string dump, string error) =>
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
