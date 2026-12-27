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
if (args.Contains("--diag-dumps"))
{
    // Test: lista zrzutów + analiza pierwszego zrzutu podanego po --analyze (wymaga administratora).
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    var dumps = DumpFiles.List();
    w.WriteLine($"admin={SystemProbe.IsAdmin()} zrzutów={dumps.Count}");
    foreach (var e in DumpFiles.Errors) w.WriteLine("BŁĄD " + e);
    foreach (var dir in new[] { @"C:\Windows\LiveKernelReports", @"C:\ProgramData\Microsoft\Windows\WER\ReportQueue", @"C:\ProgramData\Microsoft\Windows\WER\ReportArchive" })
        try
        {
            foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories).Where(f => f.Contains("Kernel_") || f.Contains("LiveKernel")).Take(30))
                w.WriteLine($"  plik: {f} ({new FileInfo(f).Length / 1024} KB)");
        }
        catch (Exception ex) { w.WriteLine($"  {dir}: {ex.Message}"); }
    foreach (var d in dumps) w.WriteLine($"{d.Kind} {d.Folder}\\{d.Name} {d.Size / 1024} KB code={d.Code} type={d.DumpType} time={(d.Time is { } t ? DateTimeOffset.FromUnixTimeMilliseconds(t).LocalDateTime : null)}");
    var ai = Array.IndexOf(args, "--analyze");
    if (ai >= 0 && ai + 2 < args.Length)
    {
        var target = dumps.FirstOrDefault(d => d.Code == args[ai + 1]) ?? dumps.FirstOrDefault();
        if (target != null)
        {
            var r = await DumpFiles.AnalyzeAsync(target.Path, args[ai + 2], args[ai + 3], System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value, CancellationToken.None);
            DumpCopies.RemoveAll();
            w.WriteLine($"ANALIZA {target.Name}: ok={r.Ok} err={r.Error} code={r.BugcheckCode} str={r.BugcheckStr} module={r.ModuleName} image={r.ImageName} proc={r.ProcessName} bucket={r.FailureBucket} sym={r.SymbolName} textLen={r.Text?.Length} uptime={r.SystemUptime} p1={r.BugcheckP1} p2={r.BugcheckP2} p3={r.BugcheckP3} p4={r.BugcheckP4} imgver={r.ImageVersion} copy={r.DumpCopy}\n{r.StackText}");
        }
    }
    return 0;
}
if (args.Contains("--diag-fans"))
{
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    w.WriteLine($"admin={SystemProbe.IsAdmin()}");
    Diag.Fans(w);
    return 0;
}
if (Array.IndexOf(args, "--diag-fan-cal") is var fi and >= 0 && fi + 1 < args.Length)
{
    // Test programisty: kalibracja jednego kanału (po fragmencie identyfikatora), z pętlą odczytu w tle.
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    using var hws = new HardwareService(SidecarMode.Full, SystemProbe.CpuName());
    using var fc = new FanController(hws.Computer, hws.Sync);
    using var stop = new CancellationTokenSource();
    var loop = Task.Run(async () =>
    {
        while (!stop.IsCancellationRequested) { var (d, _) = hws.Read(); fc.Keepalive(); fc.Tick(d, true); try { await Task.Delay(1000, stop.Token); } catch { } }
    });
    await Task.Delay(1500);
    w.WriteLine($"recovered={fc.RecoveredFromCrash} CPU={fc.CpuTemp} GPU={fc.GpuTemp}");
    foreach (var ch in fc.Message().Channels) w.WriteLine($"  {ch.Id} {ch.Hardware} {ch.Name} rpm={ch.Rpm} duty={ch.Duty} {ch.Min}-{ch.Max} mode={ch.Mode}");
    var target = fc.Message().Channels.FirstOrDefault(c => c.Id.Contains(args[fi + 1]));
    if (target != null)
    {
        var r = await fc.Calibrate(target.Id, p => { w.WriteLine($"  … {p.Progress:P0} {p.Message}"); return Task.CompletedTask; }, CancellationToken.None);
        w.WriteLine($"WYNIK {r.Phase}: stop={r.StopDuty} start={r.StartDuty} maxRpm={r.MaxRpm} {r.Message}");
        w.WriteLine("  " + string.Join(", ", r.Points.Select(p => $"{p.Duty}%={p.Rpm}")));
        await Task.Delay(2500);
        var after = fc.Message().Channels.First(c => c.Id == target.Id);
        w.WriteLine($"PO: mode={after.Mode} duty={after.Duty} rpm={after.Rpm}");
    }
    stop.Cancel(); await loop;
    return 0;
}
if (args.Contains("--diag-procs"))
{
    // Test programisty: top procesy przez 10 s + narzut próbkowania, potem dane audytu (monitory, ReBAR).
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    using var ps = new ProcessSampler();
    var cpu0 = Process.GetCurrentProcess().TotalProcessorTime;
    var sw0 = Stopwatch.StartNew();
    for (var i = 0; i < 10; i++)
    {
        var t0 = Stopwatch.GetTimestamp();
        var top = ps.Sample();
        var ms = Stopwatch.GetElapsedTime(t0).TotalMilliseconds;
        string F(IReadOnlyList<TopProcDto>? l) => l == null ? "—" : string.Join(", ", l.Select(x => $"{x.Name} {x.Value}"));
        w.WriteLine($"[{ms:F1} ms] CPU: {F(top?.Cpu)} | RAM MB: {F(top?.Ram)} | GPU: {F(top?.Gpu)}");
        await Task.Delay(1000);
    }
    var cpu1 = Process.GetCurrentProcess().TotalProcessorTime;
    w.WriteLine($"Zużycie CPU przez próbkowanie: {(cpu1 - cpu0).TotalMilliseconds / sw0.Elapsed.TotalMilliseconds * 100 / Environment.ProcessorCount:F3}% całego procesora");
    var a = AuditProbe.Run();
    foreach (var m in a.Monitors) w.WriteLine($"Monitor: {m.Name} ({m.Adapter}) {m.Width}x{m.Height} {m.Hz} Hz, max {m.MaxHz} Hz, główny={m.Primary}");
    foreach (var g in a.Gpus) w.WriteLine($"GPU: {g.Name} BAR1={g.Bar1MB} MB VRAM={g.VramMB} MB");
    return 0;
}
if (Array.IndexOf(args, "--diag-rgb-walk") is var wi and >= 0)
{
    // Test programisty: ramki per-LED przez 10 s (pierwsze <count> diod strefy <zone>), potem przywrócenie migawki (bez 0x12).
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    if (wi + 2 >= args.Length || !int.TryParse(args[wi + 1], out var wz) || !int.TryParse(args[wi + 2], out var wc))
    {
        w.WriteLine("Użycie: --diag-rgb-walk <strefa 0-7 albo -1 = surowe gniazda> <liczba diod> [--set-direct]");
        return 2;
    }
    Diag.RgbWalk(w, wz, wc, args.Contains("--set-direct"));
    return 0;
}
if (args.Contains("--diag-ram"))
{
    // Tylko odczyt: tożsamość kontrolerów RGB pamięci (0x43/0x44 na 0x19 i 0x1B), WMI, ochrona SPD. Wymaga administratora + PawnIO.
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    Diag.Ram(w);
    return 0;
}
if (Array.IndexOf(args, "--diag-ram-save") is var rsi and >= 0)
{
    // Zapis stałego koloru w pamięci modułów RAM (z pełnymi kontrolami). Użycie: --diag-ram-save #0050ff
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    if (rsi + 1 >= args.Length || RgbEffects.ParseColor(args[rsi + 1]) is not { } rc)
    {
        w.WriteLine("Użycie: --diag-ram-save #rrggbb");
        return 2;
    }
    return Diag.RamSave(w, rc) ? 0 : 1;
}
if (args.Contains("--diag-rgb"))
{
    using var w = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
    Diag.Rgb(w);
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
FanController? fans = null;
ProcessSampler? procs = null;
IReadOnlyList<string>? pendingWatch = null; // „watch” mogło przyjść, zanim powstał ProcessSampler
var connected = true;
// Podświetlenie: obiekt istnieje tylko po „rgbOpen” (przełącznik w interfejsie). rgbClosing = zamykanie poprzedniego.
RgbController? rgb = null;
var rgbClosing = Task.CompletedTask;
var rgbLock = new object();
var ramSaveLock = new SemaphoreSlim(1, 1);
HardwareService? hw = null;

RgbController? TakeRgb() { lock (rgbLock) { var r = rgb; rgb = null; return r; } }

// Jak rgbClose{restore}: odpowiednik sprzętowy albo migawka, zamknięcie urządzenia, koniec wątku (w tle).
Task<RgbStateMessage> CloseRgb(bool restore)
{
    var r = TakeRgb();
    if (r == null) return Task.FromResult(RgbController.ClosedState());
    var t = r.Close(restore);
    lock (rgbLock) rgbClosing = t.ContinueWith(_ => r.Dispose(), TaskScheduler.Default);
    return t;
}

void SendRgb(Task<RgbStateMessage> t) => _ = Task.Run(async () =>
{
    try { await Send(await t); } catch { }
});

// Polecenia z Electrona.
_ = Task.Run(async () =>
{
    while (!cts.IsCancellationRequested)
    {
        var line = await transport.ReadLineAsync(cts.Token);
        if (line == null)
        {
            // Rozłączenie pipe = koniec (finally oddaje wentylatory BIOS-owi). W teście ręcznym (--stdio) brak wejścia nic nie znaczy.
            connected = false;
            fans?.AutoAll();
            _ = CloseRgb(false);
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
            case "watch" when cmd.Names != null:
                procs?.SetWatch(cmd.Names);
                pendingWatch = cmd.Names;
                break;
            case "listProcesses":
                await Send(new ProcessesMessage(procs?.AllNames() ?? []));
                break;
            case "auditProbe":
                _ = Task.Run(async () =>
                {
                    try { await Send(AuditProbe.Run()); }
                    catch (Exception ex) { await Send(new LogMessage("warn", $"Audyt konfiguracji: {ex.Message}")); await Send(new AuditInfoMessage([], [])); }
                });
                break;
            case "listDumps":
                _ = Task.Run(async () =>
                {
                    if (!SystemProbe.IsAdmin()) { await Send(new DumpsMessage([], "Lista zrzutów wymaga uprawnień administratora.")); return; }
                    try { await Send(new DumpsMessage(DumpFiles.List(), null)); }
                    catch (Exception ex) { await Send(new DumpsMessage([], ex.Message)); }
                });
                break;
            case "analyzeDump" when cmd.Path != null && cmd.Cdb != null && cmd.Symbols != null:
                _ = Task.Run(async () =>
                {
                    DumpAnalysisDto res;
                    try { res = await DumpFiles.AnalyzeAsync(cmd.Path, cmd.Cdb, cmd.Symbols, cmd.Sid, cts.Token); }
                    catch (Exception ex) { res = DumpFiles.Fail(cmd.Path, ex.Message); }
                    await Send(new DumpAnalysisMessage(res));
                });
                break;
            case "parseDump" when cmd.Path != null:
                _ = Task.Run(async () =>
                {
                    DumpAnalysisDto res;
                    try
                    {
                        res = cmd.Text != null && cmd.ExitCode is { } code
                            ? CdbOutput.Parse(cmd.Path, cmd.Text, code)
                            : DumpFiles.Fail(cmd.Path, cmd.Error ?? "Analiza na koncie użytkownika nie powiodła się.");
                    }
                    catch (Exception ex) { res = DumpFiles.Fail(cmd.Path, ex.Message); }
                    finally { DumpCopies.Remove(cmd.Path); }
                    await Send(new DumpAnalysisMessage(res));
                });
                break;
            case "enableSmallDumps":
                try { await Send(new ActionResultMessage("enableSmallDumps", true, DumpFiles.EnableSmallDumps())); }
                catch (Exception ex) { await Send(new ActionResultMessage("enableSmallDumps", false, ex.Message)); }
                break;
            case "setAutostart" when cmd.Enabled is { } en:
            {
                var sid = cmd.Sid;
                _ = Task.Run(async () =>
                {
                    try { await Send(new ActionResultMessage("setAutostart", true, Setup.SetAutostart(en, sid))); }
                    catch (Exception ex) { await Send(new ActionResultMessage("setAutostart", false, ex.Message)); }
                });
                break;
            }
            case "queryAutostart":
                _ = Task.Run(async () => await Send(new ActionResultMessage("queryAutostart", true, Setup.AutostartEnabled() ? "on" : "off")));
                break;
            case "installPawnIo":
                _ = Task.Run(async () =>
                {
                    if (!SystemProbe.IsAdmin()) { await Send(new ActionResultMessage("installPawnIo", false, "Instalacja wymaga uprawnień administratora.")); return; }
                    try { await Send(new ActionResultMessage("installPawnIo", true, Setup.InstallPawnIo())); }
                    catch (Exception ex) { await Send(new ActionResultMessage("installPawnIo", false, ex.Message)); }
                });
                break;
            case "fanKeepalive": fans?.Keepalive(); break;
            case "fanSet" when cmd.Id != null && cmd.Duty is { } duty:
                try { fans?.Set(cmd.Id, duty); }
                catch (Exception ex) { await Send(new LogMessage("warn", $"Sterowanie wentylatorem nieudane: {ex.Message}")); }
                break;
            case "fanAuto" when cmd.Id != null: fans?.Auto(cmd.Id); break;
            case "fanAutoAll": fans?.AutoAll(); break;
            case "fanCancelCalibration": fans?.CancelCalibration(); break;
            case "fanIdentify" when cmd.Id != null && fans != null:
                _ = fans.Identify(cmd.Id, cts.Token);
                break;
            case "fanCalibrate" when cmd.Id != null && fans != null:
                _ = Task.Run(async () =>
                {
                    var res = await fans.Calibrate(cmd.Id, p => Send(new CalibrationMessage(p)), cts.Token);
                    await Send(new CalibrationMessage(res));
                });
                break;

            // ---------- podświetlenie (v8) ----------
            case "rgbOpen" when !cts.IsCancellationRequested:
            {
                RgbController r;
                lock (rgbLock)
                {
                    if (rgb is { Alive: false } dead) { rgb = null; dead.Dispose(); }
                    if (rgb == null)
                    {
                        rgb = new RgbController(() => hw, rgbClosing);
                        rgb.Failed += st => _ = Send(st);
                    }
                    r = rgb;
                }
                SendRgb(r.Open(cmd.Rgb));
                break;
            }
            case "rgbApply" when cmd.Rgb != null:
                SendRgb(rgb?.Apply(cmd.Rgb) ?? Task.FromResult(RgbController.ClosedState()));
                break;
            case "rgbSave" when cmd.Rgb != null:
                SendRgb(rgb?.Save(cmd.Rgb) ?? Task.FromResult(RgbController.ClosedState()));
                break;
            case "rgbPause" when cmd.Enabled is { } paused:
                SendRgb(rgb?.Pause(paused) ?? Task.FromResult(RgbController.ClosedState()));
                break;
            case "rgbTest" when cmd.Zone is { } tz:
                SendRgb(rgb?.Test(tz, cmd.Count ?? 0) ?? Task.FromResult(RgbController.ClosedState()));
                break;
            case "rgbClose":
                SendRgb(CloseRgb(cmd.Restore ?? false));
                break;
            case "ramSaveStatic" when cmd.Color != null:
            {
                var color = cmd.Color;
                _ = Task.Run(async () =>
                {
                    ActionResultMessage res;
                    try
                    {
                        if (RgbEffects.ParseColor(color) is not { } c) res = new("ramSaveStatic", false, "Nieprawidłowy kolor.");
                        else
                        {
                            await ramSaveLock.WaitAsync();
                            try
                            {
                                RgbController? live;
                                lock (rgbLock) live = rgb;
                                // Najpierw przez działające sterowanie RAM (ten sam wątek co ramki), inaczej jednorazowo.
                                var r = live is { Alive: true } ? await live.RamSaveStatic(c) : null;
                                r ??= await Task.Run(() => CorsairDram.SaveStaticOnce(hw, c));
                                res = new("ramSaveStatic", r.Ok, r.Message);
                            }
                            finally { ramSaveLock.Release(); }
                        }
                    }
                    catch (Exception ex) { res = new("ramSaveStatic", false, $"Błąd zapisu w pamięci RAM: {ex.Message}"); }
                    await Send(res);
                });
                break;
            }
        }
    }
});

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

    try
    {
        fans = new FanController(hw.Computer, hw.Sync);
        fans.Event += (kind, message) => _ = Send(new FanEventMessage(kind, message));
    }
    catch (Exception ex) { await Send(new LogMessage("warn", $"Sterowanie wentylatorami niedostępne: {ex.Message}")); }

    try { procs = new ProcessSampler(); if (pendingWatch != null) procs.SetWatch(pendingWatch); }
    catch (Exception ex) { await Send(new LogMessage("warn", $"Lista procesów niedostępna: {ex.Message}")); }

    long seq = 0;
    var lastDisks = Stopwatch.StartNew();
    while (!cts.IsCancellationRequested)
    {
        sw.Restart();
        var (data, signals) = hw.Read();
        var elapsed = sw.Elapsed.TotalMilliseconds;
        var top = procs?.Sample();
        await Send(new SnapshotMessage(++seq, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Math.Round(elapsed, 1), data, signals, top, procs?.Running()));
        if (rgb is { } rgbNow)
        {
            var (cpuT, gpuT) = RgbController.TempsFrom(data);
            rgbNow.SetTemps(cpuT, gpuT);
        }
        if (fans != null)
        {
            try { fans.Tick(data, connected); }
            catch (Exception ex) { await Send(new LogMessage("warn", $"Wentylatory: {ex.Message}")); }
            if (fans.Dirty)
            {
                fans.Dirty = false;
                await Send(fans.Message());
            }
        }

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
    // Fail-safe: każde wyjście z sidecara (także po zniknięciu Electrona) oddaje wentylatory BIOS-owi.
    try { fans?.Dispose(); } catch { }
    // Podświetlenie jak rgbClose{restore:false}: światła zostają (odpowiednik sprzętowy), urządzenie zamknięte.
    try { _ = CloseRgb(false); Task rc; lock (rgbLock) rc = rgbClosing; rc.Wait(12_000); } catch { }
    try { DumpCopies.RemoveAll(); } catch { }
    hw?.Dispose();
    procs?.Dispose();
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
        DumpsMessage m => JsonSerializer.Serialize(m, Json.Default.DumpsMessage),
        DumpAnalysisMessage m => JsonSerializer.Serialize(m, Json.Default.DumpAnalysisMessage),
        ActionResultMessage m => JsonSerializer.Serialize(m, Json.Default.ActionResultMessage),
        FansMessage m => JsonSerializer.Serialize(m, Json.Default.FansMessage),
        CalibrationMessage m => JsonSerializer.Serialize(m, Json.Default.CalibrationMessage),
        FanEventMessage m => JsonSerializer.Serialize(m, Json.Default.FanEventMessage),
        AuditInfoMessage m => JsonSerializer.Serialize(m, Json.Default.AuditInfoMessage),
        ProcessesMessage m => JsonSerializer.Serialize(m, Json.Default.ProcessesMessage),
        RgbStateMessage m => JsonSerializer.Serialize(m, Json.Default.RgbStateMessage),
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
