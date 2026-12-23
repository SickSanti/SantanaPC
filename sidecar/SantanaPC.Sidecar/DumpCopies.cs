using System.Collections.Concurrent;
using System.Security.AccessControl;
using System.Security.Principal;

namespace SantanaPC.Sidecar;

/// <summary>
/// Tymczasowe kopie zrzutów dla awaryjnej analizy w procesie zwykłego użytkownika (Electron).
/// Folder ma losową nazwę i własne uprawnienia: administrator + tylko ten jeden użytkownik (odczyt).
/// Kopia znika po analizie, po 8 minutach albo przy końcu sidecara — co nastąpi pierwsze.
/// </summary>
public static class DumpCopies
{
    private static readonly ConcurrentDictionary<string, string> Active = new(StringComparer.OrdinalIgnoreCase); // zrzut → folder kopii

    public static string Create(string dump, string parent, string userSid)
    {
        var user = new SecurityIdentifier(userSid);
        if (!user.IsAccountSid()) throw new ArgumentException("Nieprawidłowe konto użytkownika.");
        var size = new FileInfo(dump).Length;
        var free = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(parent))!).AvailableFreeSpace;
        if (free < size + (1L << 30)) throw new IOException("Za mało miejsca na dysku na tymczasową kopię zrzutu.");

        Remove(dump);
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        const InheritanceFlags inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null), FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        acl.AddAccessRule(new FileSystemAccessRule(user, FileSystemRights.ReadAndExecute, inherit, PropagationFlags.None, AccessControlType.Allow));

        var dir = new DirectoryInfo(Path.Combine(parent, "dump-" + Guid.NewGuid().ToString("N")));
        dir.Create(acl);
        Active[dump] = dir.FullName;
        try
        {
            var copy = Path.Combine(dir.FullName, Path.GetFileName(dump));
            using (var src = new FileStream(dump, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var dst = new FileStream(copy, FileMode.CreateNew, FileAccess.Write))
                src.CopyTo(dst);
            _ = Task.Delay(TimeSpan.FromMinutes(8)).ContinueWith(_ => { if (Active.TryGetValue(dump, out var d) && d == dir.FullName) Remove(dump); });
            return copy;
        }
        catch { Remove(dump); throw; }
    }

    public static bool Remove(string dump)
    {
        if (!Active.TryRemove(dump, out var dir)) return false;
        for (var i = 0; i < 5; i++)
        {
            try { Directory.Delete(dir, true); return true; }
            catch (DirectoryNotFoundException) { return true; }
            catch { Thread.Sleep(200); }
        }
        Active.TryAdd(dump, dir); // jeszcze zajęty: RemoveAll spróbuje przy zamykaniu
        return true;
    }

    public static void RemoveAll()
    {
        foreach (var d in Active.Keys) Remove(d);
    }
}
