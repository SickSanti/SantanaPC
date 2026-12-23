using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace SantanaPC.Sidecar;

/// <summary>
/// Które debuggery wolno uruchomić z prawami administratora:
///  - cdb.exe z Windows Kits (Program Files, zapis tylko dla administratora),
///  - cdbX64.exe, alias uruchamiania paczki Microsoft.WinDbg w profilu użytkownika.
/// Alias leży w folderze, do którego użytkownik może pisać, więc sama ścieżka nie wystarcza: sprawdzamy, że to
/// prawdziwy punkt APPEXECLINK wskazujący cdb.exe w Program Files\WindowsApps\Microsoft.WinDbg_*.
/// </summary>
public static class DebuggerPath
{
    private const string AliasTail = @"\AppData\Local\Microsoft\WindowsApps\cdbX64.exe";
    private const string PackageFamily = "Microsoft.WinDbg_8wekyb3d8bbwe";

    /// <summary>Uchwyt trzyma alias otwarty (bez zgody na usunięcie), żeby nikt go nie podmienił między sprawdzeniem a startem.</summary>
    public sealed record Check(string? Error, bool IsAlias, SafeFileHandle? Hold) : IDisposable
    {
        public void Dispose() => Hold?.Dispose();
    }

    private static Check Bad(string error) => new(error, false, null);

    public static Check Validate(string path)
    {
        string full;
        try { full = Path.GetFullPath(path); } catch { return Bad("Nieprawidłowa ścieżka debuggera."); }
        var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        var pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);

        if (Under(full, Path.Combine(pf, "WindowsApps")))
            return Bad(@"Windows blokuje uruchamianie plików bezpośrednio z Program Files\WindowsApps. Potrzebny jest alias cdbX64.exe albo cdb.exe z Windows SDK.");

        if ((Under(full, Path.Combine(pf86, "Windows Kits")) || Under(full, Path.Combine(pf, "Windows Kits")))
            && string.Equals(Path.GetFileName(full), "cdb.exe", StringComparison.OrdinalIgnoreCase))
            return File.Exists(full) ? new Check(null, false, null) : Bad("Nie znaleziono cdb.exe (Windows SDK).");

        if (full.Length > 3 && full[1] == ':' && full.EndsWith(AliasTail, StringComparison.OrdinalIgnoreCase))
            return CheckAlias(full, Path.Combine(pf, "WindowsApps", "Microsoft.WinDbg_"));

        return Bad("Niedozwolona ścieżka debuggera.");
    }

    private static bool Under(string full, string dir) => full.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase);

    private static Check CheckAlias(string alias, string targetPrefix)
    {
        var h = CreateFileW(alias, GenericRead, FileShareRead, 0, OpenExisting, OpenReparsePoint, 0);
        if (h.IsInvalid)
        {
            var code = Marshal.GetLastPInvokeError();
            h.Dispose();
            return Bad(code is 2 or 3 ? "Nie znaleziono aliasu cdbX64.exe (WinDbg)." : $"Nie można sprawdzić aliasu cdbX64.exe (błąd {code}).");
        }
        var buf = new byte[16 * 1024];
        if (!DeviceIoControl(h, FsctlGetReparsePoint, 0, 0, buf, buf.Length, out var n, 0) || n < 12
            || BitConverter.ToUInt32(buf, 0) != TagAppExecLink)
        {
            h.Dispose();
            return Bad("Plik cdbX64.exe nie jest aliasem systemu Windows — nie uruchamiam go.");
        }
        // Dane: wersja (4 B), potem teksty zakończone zerem: rodzina paczki, identyfikator aplikacji, plik docelowy, typ.
        var parts = Encoding.Unicode.GetString(buf, 12, n - 12).Split('\0');
        var target = parts.Length > 2 ? parts[2] : "";
        try { target = Path.GetFullPath(target); } catch { target = ""; }
        if (!string.Equals(parts[0], PackageFamily, StringComparison.OrdinalIgnoreCase)
            || !target.StartsWith(targetPrefix, StringComparison.OrdinalIgnoreCase)
            || !target.EndsWith("\\cdb.exe", StringComparison.OrdinalIgnoreCase))
        {
            h.Dispose();
            return Bad("Alias cdbX64.exe nie wskazuje na WinDbg Microsoftu — nie uruchamiam go.");
        }
        return new Check(null, true, h);
    }

    private const uint GenericRead = 0x80000000, FileShareRead = 1, OpenExisting = 3, OpenReparsePoint = 0x00200000;
    private const uint FsctlGetReparsePoint = 0x000900A8, TagAppExecLink = 0x8000001B;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string name, uint access, uint share, nint security, uint disposition, uint flags, nint template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(SafeFileHandle h, uint code, nint inBuf, int inSize, byte[] outBuf, int outSize, out int returned, nint overlapped);
}
