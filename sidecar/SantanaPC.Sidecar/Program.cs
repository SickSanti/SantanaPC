using System.Diagnostics;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using SantanaPC.Sidecar;

// SantanaPC Hardware Sidecar
//
// Użycie (Electron):  SantanaPC.Sidecar.exe --mode safe|full --pipe <nazwa> --token <token> --parent <pid>
// Test ręczny:        SantanaPC.Sidecar.exe --mode safe --stdio --once
//
// Named Pipe zamiast stdin/stdout, bo tryb Pełny startuje przez UAC („runas”), a proces podniesiony
// nie dziedziczy strumieni zwykłego procesu Electrona. Pipe ma ACL tylko dla bieżącego użytkownika
// (i sesji interaktywnej), a pierwsza linia od klienta musi zawierać jednorazowy token.

if (args.Contains("--diag-storage"))
{
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    Diag.Storage(w);
    return 0;
}
if (args.Contains("--diag-signals"))
{
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    Diag.Signals(w);
    return 0;
}

var opts = Options.Parse(args);
using var cts = new CancellationTokenSource();

ITransport transport;
try
{
    transport = opts.Stdio ? new StdioTransport() : await PipeTransport.ListenAsync(opts.Pipe!, opts.Token!, cts.Token);
}
catch (Exception ex)
{
    Console.Error.WriteLine($"[sidecar] nie udało się nawiązać połączenia: {ex.Message}");
    return 2;
}

// Electron zniknął (crash, zabicie procesu) → kończymy się sami.
if (opts.ParentPid is { } ppid)
{
    _ = Task.Run(async () =>
    {
        try { using var parent = Process.GetProcessById(ppid); await parent.WaitForExitAsync(cts.Token); }
        catch { /* rodzic już nie istnieje */ }
        cts.Cancel();
    });
}

var interval = Math.Clamp(opts.IntervalMs, 250, 10_000);
var refreshDisks = true; // pierwszy raport o dyskach od razu po starcie

// Polecenia z Electrona.
_ = Task.Run(async () =>
{
    while (!cts.IsCancellationRequested)
    {
        var line = await transport.ReadLineAsync(cts.Token);
        if (line == null)
        {
            // Rozłączenie pipe = koniec. W teście ręcznym (--stdio) brak wejścia nic nie znaczy.
            if (!opts.Stdio) cts.Cancel();
            break;
        }
        Command? cmd;
        try { cmd = JsonSerializer.Deserialize(line, Json.Default.Command); } catch { continue; }
        switch (cmd?.Cmd)
        {
            case "shutdown": cts.Cancel(); break;
            case "setInterval" when cmd.Ms is { } ms: interval = Math.Clamp(ms, 250, 10_000); break;
            case "refreshDisks": refreshDisks = true; break;
        }
    }
});

HardwareService? hw = null;
try
{
    var cpuName = SystemProbe.CpuName();
    var isAdmin = SystemProbe.IsAdmin();
    var mode = opts.Mode;
    if (mode == SidecarMode.Full && !isAdmin)
        await Send(new LogMessage("warn", "Tryb Pełny bez uprawnień administratora — PawnIO może nie zadziałać."));

    var sw = Stopwatch.StartNew();
    hw = new HardwareService(mode, cpuName);
    var openMs = sw.ElapsedMilliseconds;

    await Send(new HelloMessage(
        ProtocolInfo.Version,
        typeof(Program).Assembly.GetName().Version?.ToString(3) ?? "0.0.0",
        Environment.ProcessId,
        mode == SidecarMode.Full ? "full" : "safe",
        isAdmin,
        SystemProbe.PawnIo(),
        SystemProbe.AntiCheat(),
        cpuName,
        SystemProbe.Os(),
        hw.EnabledGroups));
    await Send(new LogMessage("info", $"Czujniki gotowe po {openMs} ms."));

    long seq = 0;
    var lastDisks = Stopwatch.StartNew();
    while (!cts.IsCancellationRequested)
    {
        sw.Restart();
        var (data, signals) = hw.Read();
        var elapsed = sw.Elapsed.TotalMilliseconds;
        await Send(new SnapshotMessage(++seq, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Math.Round(elapsed, 1), data, signals));

        // Zdrowie dysków co 5 min (wartości SMART zmieniają się powoli) albo na żądanie.
        if (refreshDisks || lastDisks.Elapsed > TimeSpan.FromMinutes(5))
        {
            refreshDisks = false;
            lastDisks.Restart();
            try { await Send(new DisksMessage(DiskReader.Read(hw.Computer))); }
            catch (Exception ex) { await Send(new LogMessage("warn", $"Odczyt zdrowia dysków nieudany: {ex.Message}")); }
        }
        if (opts.Once) break;
        var wait = interval - (int)elapsed;
        try { await Task.Delay(Math.Max(wait, 50), cts.Token); } catch (OperationCanceledException) { }
    }
}
catch (Exception ex) when (ex is not OperationCanceledException)
{
    try { await Send(new LogMessage("fatal", ex.ToString())); } catch { }
    return 1;
}
finally
{
    // Etap 4: tutaj przywracanie sterowania wentylatorami przez BIOS (fail-safe).
    hw?.Dispose();
    transport.Dispose();
}
return 0;

Task Send<T>(T message)
{
    var json = message switch
    {
        HelloMessage m => JsonSerializer.Serialize(m, Json.Default.HelloMessage),
        SnapshotMessage m => JsonSerializer.Serialize(m, Json.Default.SnapshotMessage),
        LogMessage m => JsonSerializer.Serialize(m, Json.Default.LogMessage),
        DisksMessage m => JsonSerializer.Serialize(m, Json.Default.DisksMessage),
        _ => throw new ArgumentException("Nieznany typ komunikatu"),
    };
    return transport.WriteLineAsync(json, cts.Token);
}

// ---------- opcje ----------

sealed class Options
{
    public SidecarMode Mode = SidecarMode.Safe;
    public string? Pipe;
    public string? Token;
    public int? ParentPid;
    public bool Stdio;
    public bool Once;
    public int IntervalMs = 1000;

    public static Options Parse(string[] args)
    {
        var o = new Options();
        for (var i = 0; i < args.Length; i++)
        {
            string Next() => i + 1 < args.Length ? args[++i] : throw new ArgumentException($"Brak wartości dla {args[i]}");
            switch (args[i])
            {
                case "--mode": o.Mode = Next() == "full" ? SidecarMode.Full : SidecarMode.Safe; break;
                case "--pipe": o.Pipe = Next(); break;
                case "--token": o.Token = Next(); break;
                case "--parent": o.ParentPid = int.Parse(Next()); break;
                case "--interval": o.IntervalMs = int.Parse(Next()); break;
                case "--stdio": o.Stdio = true; break;
                case "--once": o.Once = true; break;
            }
        }
        if (!o.Stdio && (string.IsNullOrEmpty(o.Pipe) || string.IsNullOrEmpty(o.Token)))
            throw new ArgumentException("Wymagane --pipe i --token (albo --stdio do testów).");
        return o;
    }
}

// ---------- transport ----------

interface ITransport : IDisposable
{
    Task<string?> ReadLineAsync(CancellationToken ct);
    Task WriteLineAsync(string line, CancellationToken ct);
}

sealed class StdioTransport : ITransport
{
    private readonly StreamReader _in = new(Console.OpenStandardInput(), new UTF8Encoding(false));
    private readonly StreamWriter _out = new(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    private readonly SemaphoreSlim _lock = new(1, 1);

    public async Task<string?> ReadLineAsync(CancellationToken ct)
    {
        try { return await _in.ReadLineAsync(ct); } catch { return null; }
    }

    public async Task WriteLineAsync(string line, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try { await _out.WriteLineAsync(line); } finally { _lock.Release(); }
    }

    public void Dispose() { }
}

sealed class PipeTransport : ITransport
{
    private readonly NamedPipeServerStream _pipe;
    private readonly StreamReader _reader;
    private readonly StreamWriter _writer;
    private readonly SemaphoreSlim _lock = new(1, 1);

    private PipeTransport(NamedPipeServerStream pipe)
    {
        _pipe = pipe;
        _reader = new StreamReader(pipe, new UTF8Encoding(false));
        _writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
    }

    public static async Task<PipeTransport> ListenAsync(string name, string token, CancellationToken ct)
    {
        var security = new PipeSecurity();
        using (var me = WindowsIdentity.GetCurrent())
        {
            security.AddAccessRule(new PipeAccessRule(me.User!, PipeAccessRights.FullControl, AccessControlType.Allow));
        }
        // Sesja interaktywna — gdy UAC podniósł proces na INNE konto administratora (zwykły użytkownik
        // wpisał hasło admina), Electron nadal może się połączyć. Dostęp i tak wymaga tokenu.
        security.AddAccessRule(new PipeAccessRule(
            new SecurityIdentifier(WellKnownSidType.InteractiveSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));

        var pipe = NamedPipeServerStreamAcl.Create(
            name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.FirstPipeInstance, 0, 0, security);

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        await pipe.WaitForConnectionAsync(timeout.Token);

        var t = new PipeTransport(pipe);
        var first = await t._reader.ReadLineAsync(timeout.Token);
        Command? auth = null;
        try { auth = first == null ? null : JsonSerializer.Deserialize(first, Json.Default.Command); } catch { }
        var ok = auth?.Cmd == "auth" && auth.Token != null &&
                 CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(auth.Token), Encoding.UTF8.GetBytes(token));
        if (!ok)
        {
            t.Dispose();
            throw new UnauthorizedAccessException("Nieprawidłowy token klienta.");
        }
        return t;
    }

    public async Task<string?> ReadLineAsync(CancellationToken ct)
    {
        try { return await _reader.ReadLineAsync(ct); } catch { return null; }
    }

    public async Task WriteLineAsync(string line, CancellationToken ct)
    {
        await _lock.WaitAsync(ct);
        try { await _writer.WriteLineAsync(line); } finally { _lock.Release(); }
    }

    public void Dispose()
    {
        try { _pipe.Dispose(); } catch { }
    }
}
