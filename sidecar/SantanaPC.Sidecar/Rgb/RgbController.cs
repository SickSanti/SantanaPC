using System.Diagnostics;

namespace SantanaPC.Sidecar;

/// <summary>
/// Sterowanie podświetleniem (zakładka „Podświetlenie”). Istnieje TYLKO po komendzie rgbOpen — przy wyłączonym
/// przełączniku w interfejsie nie ma ani obiektu, ani wątku, ani otwartego urządzenia.
///
/// Model wątków: jeden wątek roboczy robi CAŁE I/O z kontrolerem (otwarcie, odczyty, efekty sprzętowe, ramki).
/// Komendy z Electrona trafiają do kolejki jako akcje i zwracają Task z odpowiedzią „rgbState”, więc kolejność
/// komend jest zachowana, a pakiety nigdy się nie przeplatają.
///
/// Zasady:
///  • ramki per-LED najwyżej 30/s;
///  • zapisy efektów sprzętowych (0x10 z trybem, możliwy zapis we flash) tylko po zmianie przez użytkownika,
///    z opóźnieniem ≥ 500 ms (kolejne zmiany przesuwają termin, najdłużej o 2 s) i nie częściej niż co 500 ms,
///    oraz raz przy zamknięciu;
///  • 0x12 (utrwalenie) tylko z <see cref="Save"/>;
///  • 3 kolejne błędy/przekroczenia czasu → zamknięcie urządzenia i komunikat po polsku (<see cref="Failed"/>).
///
/// Pamięć RAM (od v9, <see cref="CorsairDram"/>): osobny przełącznik ram.enabled w konfiguracji. Gdy wyłączony, obiekt
/// CorsairDram w ogóle nie powstaje (żadnej transakcji SMBus). Moduły to strefy wirtualne 8/9 doklejone do paska po
/// strefach płyty; dostają ramki bezpośrednie najwyżej 30/s, a niezmienione kolory odświeżamy co 5 s. RAM działa także
/// bez kontrolera płyty. Każdy błąd RAM → koniec wyjścia RAM i komunikat (bez samodzielnych ponowień; ponowienie =
/// użytkownik wyłącza i włącza RAM). Zamknięcie nie wysyła czerni do RAM.
/// </summary>
public sealed class RgbController : IDisposable
{
    private const int FrameIntervalMs = 34;          // ≤ 30 kl./s
    private const int HwDebounceMs = 500;
    private const int HwMaxDelayMs = 2000;
    private const int HwMinSpacingMs = 500;
    private const int MaxFailures = 3;
    private const byte TestLevel = 153;              // biel 60%
    private const int RamRefreshMs = 5000;           // niezmienione kolory RAM: odświeżenie co 5 s
    private const int RamBusyGiveUpMs = 10_000;      // magistrala stale zajęta → koniec wyjścia RAM
    /// <summary>
    /// Czy przed ramkami per-LED ustawiać strefom tryb 0x0F (Direct). SignalRGB tego nie robi i u użytkownika działało,
    /// więc domyślnie nie. Zmienić po teście sprzętowym, jeśli ramki nie są widoczne (--diag-rgb-walk ... --set-direct).
    /// </summary>
    private static readonly bool SetDirectModeOnZones = false;

    public const string ErrNoDevice = "Nie znaleziono kontrolera ASRock Polychrome USB";
    public const string ErrStopped = "Kontroler podświetlenia przestał odpowiadać — sterowanie wyłączone. Spróbuj włączyć ponownie.";

    private readonly Func<HardwareService?> _hw;
    private readonly object _qLock = new();
    private readonly Queue<Action> _queue = new();
    private readonly AutoResetEvent _wake = new(false);
    private readonly Thread _thread;
    private readonly Task? _after;
    private volatile bool _alive = true;

    // --- stan wątku roboczego (tylko on go dotyka) ---
    private bool _stop;
    private PolychromeDevice? _dev;
    private RgbLayout? _layout;
    private List<RgbZoneDto> _zones = [];
    private byte _rgSwap;
    private readonly Dictionary<int, ZoneSnapshot> _snapshot = new();
    private RgbSettings? _cfg;
    private List<RgbSegment> _segments = [];
    private RgbColor[] _strip = new RgbColor[RgbLayout.FrameLeds];
    private readonly byte[] _frame = new byte[RgbLayout.FrameBytes];
    private bool _paused;
    private (int Zone, int Count)? _test;
    private bool _directZonesSet;
    private long _hwDue = -1, _hwFirstPending = -1, _lastHwBatch = -100_000;
    private long _nextFrame;
    private int _failures;
    private string? _error;
    private int _fps, _framesInWindow;
    private long _fpsWindowStart;
    private readonly Stopwatch _clock = Stopwatch.StartNew();

    // --- RAM (tylko wątek roboczy) ---
    private CorsairDram? _ram;
    private bool _ramWanted;
    private string? _ramError;
    private List<RgbZoneDto> _ramZones = [];
    private RgbColor[][] _ramLast = [];
    private long _ramLastSent = -100_000, _ramBusySince = -1;
    private bool _ramForce = true;

    // --- temperatury (z pętli próbek) ---
    private readonly object _tLock = new();
    private double? _cpuEma, _gpuEma;
    private long _tLast = -1;

    /// <summary>Stan zmienił się sam (błąd płyty albo RAM). Argument: stan do wysłania.</summary>
    public event Action<RgbStateMessage>? Failed;

    /// <summary>Wątek działa (urządzenie płyty albo RAM jest sterowane albo czeka na komendy).</summary>
    public bool Alive => _alive;

    /// <param name="hw">Moduł czujników (blokada Sync i tryb); null, dopóki się uruchamia.</param>
    /// <param name="after">Zadanie, na które trzeba poczekać przed otwarciem urządzenia (zamykanie poprzedniej instancji).</param>
    public RgbController(Func<HardwareService?> hw, Task? after = null)
    {
        _hw = hw;
        _after = after;
        _thread = new Thread(Run) { IsBackground = true, Name = "SantanaPC RGB", Priority = ThreadPriority.AboveNormal };
        _thread.Start();
    }

    public static RgbStateMessage ClosedState(string? error = null, RamStateDto? ram = null) => new(false, "off", null, 0, null, error, ram);

    // ---------- API (wywoływane z wątku komend) ----------

    public Task<RgbStateMessage> Open(RgbConfigDto? cfg = null) => Post(() => DoOpen(cfg));
    public Task<RgbStateMessage> Apply(RgbConfigDto cfg) => Post(() => DoApply(cfg));
    public Task<RgbStateMessage> Save(RgbConfigDto cfg) => Post(() => DoSave(cfg));
    public Task<RgbStateMessage> Pause(bool paused) => Post(() => DoPause(paused));
    public Task<RgbStateMessage> Test(int zone, int count) => Post(() => DoTest(zone, count));
    public Task<RgbStateMessage> Close(bool restore) => Post(() => DoClose(restore));

    /// <summary>
    /// Zapis stałego koloru w modułach RAM przez działające tu sterowanie RAM. null = RAM nie jest tu aktywna
    /// (wtedy wywołujący robi jednorazowe <see cref="CorsairDram.SaveStaticOnce"/>).
    /// </summary>
    public async Task<DramSaveResult?> RamSaveStatic(RgbColor color)
    {
        DramSaveResult? res = null;
        await Post(() =>
        {
            if (_ram == null) return State();
            res = _ram.SaveEffect(CorsairDram.StaticEffect(color));
            if (res.Fatal) StopRam(res.Message);
            else _ramForce = true;
            return State();
        });
        return res;
    }

    /// <summary>Najnowsze temperatury (CPU pakiet / najgorętszy rdzeń, GPU rdzeń). Wygładzane EMA ~2 s.</summary>
    public void SetTemps(double? cpu, double? gpu)
    {
        lock (_tLock)
        {
            var now = _clock.ElapsedMilliseconds;
            var dt = _tLast < 0 ? 0 : Math.Clamp((now - _tLast) / 1000.0, 0, 10);
            _tLast = now;
            var a = 1 - Math.Exp(-dt / 2.0);
            _cpuEma = cpu is { } c ? (_cpuEma is { } pc ? pc + (c - pc) * a : c) : null;
            _gpuEma = gpu is { } g ? (_gpuEma is { } pg ? pg + (g - pg) * a : g) : null;
        }
    }

    /// <summary>Temperatury z próbki — te same czujniki co alarm termiczny w FanController (CPU Package / Core Max, GPU Core).</summary>
    public static (double? Cpu, double? Gpu) TempsFrom(IReadOnlyList<HardwareDto> data)
    {
        double? Max(Func<HardwareDto, bool> hw, Func<SensorDto, bool> sensor)
        {
            double? best = null;
            foreach (var h in data)
            {
                if (!hw(h)) continue;
                foreach (var s in h.Sensors)
                    if (s.Type == "Temperature" && sensor(s) && s.Value is { } v && v > 0 && v < 150)
                        best = best is { } b ? Math.Max(b, v) : v;
            }
            return best;
        }
        return (Max(h => h.Type == "Cpu", s => s.Name is "CPU Package" or "Core Max" or "Core (Tctl/Tdie)" or "Package"),
                Max(h => h.Type.StartsWith("Gpu"), s => s.Name == "GPU Core"));
    }

    private Task<RgbStateMessage> Post(Func<RgbStateMessage> work)
    {
        var tcs = new TaskCompletionSource<RgbStateMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_qLock)
        {
            if (!_alive) return Task.FromResult(ClosedState(_error, RamState));
            _queue.Enqueue(() =>
            {
                try { tcs.TrySetResult(work()); }
                catch (Exception ex) { tcs.TrySetResult(State($"Błąd podświetlenia: {ex.Message}")); }
            });
        }
        try { _wake.Set(); } catch (ObjectDisposedException) { }
        return tcs.Task;
    }

    // ---------- wątek roboczy ----------

    private void Run()
    {
        try
        {
            try { _after?.Wait(15_000); } catch { /* poprzednia instancja zakończyła się błędem — i tak zamknięta */ }
            while (true)
            {
                while (true)
                {
                    Action? a;
                    lock (_qLock) a = _queue.Count > 0 ? _queue.Dequeue() : null;
                    if (a == null) break;
                    a();
                    if (_stop) break;
                }
                if (_stop) break;

                var wait = Timeout.Infinite;
                if (Active)
                {
                    var now = _clock.ElapsedMilliseconds;
                    if (Streaming || RamStreaming)
                    {
                        if (now >= _nextFrame)
                        {
                            Tick();
                            _nextFrame = Math.Max(_nextFrame + FrameIntervalMs, now + FrameIntervalMs / 2);
                            now = _clock.ElapsedMilliseconds;
                        }
                        wait = (int)Math.Max(1, _nextFrame - now);
                    }
                    if (_hwDue >= 0 && !_stop && _dev != null)
                    {
                        var due = Math.Max(_hwDue, _lastHwBatch + HwMinSpacingMs);
                        if (now >= due) { _hwDue = _hwFirstPending = -1; WriteHardwareBatch(_cfg!, true); }
                        else wait = wait == Timeout.Infinite ? (int)(due - now) : (int)Math.Min(wait, due - now);
                    }
                }
                if (_stop) break;
                _wake.WaitOne(wait);
            }
        }
        catch (Exception ex) { _error ??= $"Błąd podświetlenia: {ex.Message}"; }
        finally
        {
            CloseDevice();
            DisposeRam();
            Action[] left;
            lock (_qLock) { _alive = false; left = _queue.ToArray(); _queue.Clear(); }
            foreach (var a in left) a(); // każda czekająca komenda dostaje odpowiedź (urządzenie zamknięte)
        }
    }

    /// <summary>Płyta albo RAM jest sterowana.</summary>
    private bool Active => _dev != null || _ram != null;

    private bool Streaming => _dev != null && (_test != null || (!_paused && _cfg is { Direct: true }));

    /// <summary>RAM dostaje ramki bezpośrednie zawsze, gdy działa (także przy silniku „hardware” płyty).</summary>
    private bool RamStreaming => _ram != null && _cfg != null && !_paused;

    private string Mode => !Active ? "off" : _test != null ? "test" : _paused ? "paused" : _cfg == null ? "off" : _cfg.Direct || _dev == null ? "direct" : "hardware";

    private List<RgbZoneDto> AllZones => _ramZones.Count == 0 ? _zones : [.. _zones, .. _ramZones];

    private RamStateDto? RamState => _ramWanted || _ramError != null
        ? new RamStateDto(_ram != null, _ram?.Modules.Count ?? 0, _ramError)
        : null;

    private RgbStateMessage State(string? error = null, long? savedAt = null) =>
        !Active
            ? ClosedState(error ?? _error, RamState)
            : new RgbStateMessage(true, Mode,
                new RgbDeviceDto(_dev != null ? PolychromeDevice.ProductName : CorsairDram.ProductName, AllZones),
                Streaming || RamStreaming ? _fps : 0, savedAt, error ?? (_dev == null ? _error : null), RamState);

    private void CloseDevice()
    {
        _dev?.Dispose();
        _dev = null;
    }

    /// <summary>Obsługa błędu I/O płyty. Zwraca false; po 3 kolejnych błędach zamyka urządzenie płyty.</summary>
    private bool Io(Action op)
    {
        if (_dev == null) return false;
        try { op(); _failures = 0; return true; }
        catch (Exception ex) when (ex is not InvalidOperationException)
        {
            if (++_failures >= MaxFailures)
            {
                _error = ErrStopped;
                CloseDevice();
                _test = null;
                if (!Active) _stop = true;
                try { Failed?.Invoke(State(_error)); } catch { }
            }
            return false;
        }
    }

    // ---------- RAM ----------

    /// <summary>Uruchomienie sterowania RAM — tylko na wyraźne włączenie (otwarcie albo zmiana ram.enabled na true).</summary>
    private void StartRam()
    {
        if (_ram != null) return;
        _ramError = null;
        var d = CorsairDram.TryOpen(_hw(), out var err);
        if (d == null) { _ramError = err ?? "Pamięć RAM niedostępna."; return; }
        _ram = d;
        _ramZones = d.Modules.Select((m, i) => new RgbZoneDto(RgbLayout.RamZoneFirst + i, $"RAM {i + 1}", "ram", CorsairDram.LedsPerDimm)).ToList();
        _ramLast = [];
        _ramForce = true;
        _ramBusySince = -1;
        _nextFrame = 0;
        ResetFps();
    }

    /// <summary>Koniec wyjścia RAM (bez czerni — moduły zostają z tym, co mają). error ≠ null → komunikat dla interfejsu.</summary>
    private void StopRam(string? error, bool notify = true)
    {
        var had = _ram != null;
        DisposeRam();
        if (error != null) _ramError = error;
        if (had && error != null && notify)
        {
            if (!Active) _stop = true;
            try { Failed?.Invoke(State()); } catch { }
        }
    }

    private void DisposeRam()
    {
        _ram?.Dispose();
        _ram = null;
        _ramZones = [];
        _ramLast = [];
    }

    private void SetRamWanted(bool want)
    {
        if (want && !_ramWanted) StartRam();
        else if (!want && _ramWanted) { DisposeRam(); _ramError = null; }
        _ramWanted = want;
    }

    /// <summary>Kolory modułów z paska (strefy 8/9); strefa wyłączona = czarna. Zwraca false, gdy RAM zatrzymano.</summary>
    private void SendRam(bool rendered)
    {
        if (_ram == null) return;
        var n = _ram.Modules.Count;
        var frames = new RgbColor[n][];
        for (var m = 0; m < n; m++)
        {
            frames[m] = new RgbColor[CorsairDram.LedsPerDimm];
            if (!rendered) continue;
            var seg = _segments.FirstOrDefault(s => s.Zone == RgbLayout.RamZoneFirst + m);
            if (seg.Count <= 0) continue;
            for (var i = 0; i < CorsairDram.LedsPerDimm && i < seg.Count && seg.Start + i < _strip.Length; i++) frames[m][i] = _strip[seg.Start + i];
        }
        var now = _clock.ElapsedMilliseconds;
        var same = !_ramForce && _ramLast.Length == n && _ramLast.Zip(frames).All(p => p.First.AsSpan().SequenceEqual(p.Second));
        if (same && now - _ramLastSent < RamRefreshMs) return;

        bool ok;
        try { ok = _ram.WriteColors(frames); }
        catch (Exception ex) { StopRam($"Błąd podświetlenia RAM — sterowanie RAM wyłączone: {ex.Message}"); return; }
        if (!ok)
        {
            // Magistrala zajęta (inny program albo odczyt czujników) — ramka pominięta, bez kolejkowania.
            if (_ramBusySince < 0) _ramBusySince = now;
            else if (now - _ramBusySince > RamBusyGiveUpMs) StopRam("Magistrala SMBus jest stale zajęta przez inny program (np. SignalRGB, iCUE) — sterowanie RAM wyłączone.");
            return;
        }
        _ramBusySince = -1;
        _ramLast = frames;
        _ramLastSent = now;
        _ramForce = false;
        if (_dev == null || !Streaming) CountFrame();
    }

    // ---------- komendy ----------

    private RgbStateMessage DoOpen(RgbConfigDto? cfg)
    {
        if (cfg != null) SetRamWanted(cfg.Ram?.Enabled == true);
        if (_dev != null) return State();
        string? boardError = null;
        PolychromeDevice? dev = null;
        try { dev = PolychromeDevice.Open(); if (dev == null) boardError = ErrNoDevice; }
        catch (Exception ex) { boardError = $"Nie udało się otworzyć kontrolera ASRock Polychrome USB: {ex.Message}"; }

        if (dev != null)
        {
            try
            {
                var present = dev.ReadConfig(PolychromeDevice.CfgPresent)[0];
                var counts = dev.ReadConfig(PolychromeDevice.CfgLedCount);
                _rgSwap = dev.ReadConfig(PolychromeDevice.CfgRgSwap)[0];
                _zones = RgbLayout.DecodeZones(present, counts);
                dev.RestrictZones(_zones.Select(z => z.Index)); // zapisy tylko do stref, które pokazujemy
                _layout = new RgbLayout(_zones);
            }
            catch (Exception ex)
            {
                dev.Dispose();
                dev = null;
                _zones = [];
                _layout = null;
                boardError = $"Kontroler podświetlenia nie odpowiada na odczyt konfiguracji ({ex.Message}).";
            }
        }

        if (dev == null)
        {
            _error = boardError;
            if (_ram == null) { _stop = true; return ClosedState(_error, RamState); }
            return State(); // sama pamięć RAM
        }

        _dev = dev;
        _snapshot.Clear();
        foreach (var z in _zones)
        {
            try { _snapshot[z.Index] = dev.ReadZone(z.Index); }
            catch { /* bez migawki tej strefy nie przywracamy */ }
        }
        _failures = 0;
        _error = null;
        return State();
    }

    private RgbSettings Settings(RgbConfigDto dto) => RgbEffects.Sanitize(dto, AllZones);

    private void SetConfig(RgbSettings s)
    {
        _cfg = s;
        _segments = s.Segments();
        var n = _segments.Count == 0 ? 0 : _segments[^1].Start + _segments[^1].Count;
        if (_strip.Length < n) _strip = new RgbColor[n];
        _ramForce = true;
    }

    private RgbStateMessage DoApply(RgbConfigDto dto)
    {
        SetRamWanted(dto.Ram?.Enabled == true);
        if (!Active)
        {
            _stop = true;
            return ClosedState(_error ?? ErrNoDevice, RamState);
        }
        var wasDirect = _cfg is { Direct: true };
        SetConfig(Settings(dto));
        if (_dev == null) return State();
        if (_cfg!.Direct)
        {
            _hwDue = _hwFirstPending = -1; // efekt sprzętowy nieaktualny — rysujemy sami
            if (!wasDirect) { _directZonesSet = false; _nextFrame = 0; ResetFps(); }
            EnsureDirectZones();
        }
        else ScheduleHardware();
        return State();
    }

    private void ScheduleHardware()
    {
        var now = _clock.ElapsedMilliseconds;
        if (_hwFirstPending < 0) _hwFirstPending = now;
        _hwDue = Math.Min(now + HwDebounceMs, _hwFirstPending + HwMaxDelayMs);
        _wake.Set();
    }

    private void EnsureDirectZones()
    {
        if (!SetDirectModeOnZones || _directZonesSet || _dev == null) return;
        WaitSpacing();
        foreach (var z in _zones)
            if (!Io(() => _dev!.WriteZone(z.Index, 0x0F, 0, 0, 0, 0xFF))) break;
        _lastHwBatch = _clock.ElapsedMilliseconds;
        _directZonesSet = true;
    }

    private void WaitSpacing()
    {
        var left = _lastHwBatch + HwMinSpacingMs - _clock.ElapsedMilliseconds;
        if (left > 0) Thread.Sleep((int)left);
    }

    /// <summary>Jeden zestaw zapisów sprzętowych: włączone strefy dostają efekt, wyłączone tryb Off.</summary>
    private bool WriteHardwareBatch(RgbSettings s, bool countFailures)
    {
        if (_dev == null) return false;
        WaitSpacing();
        var (mode, color, speed) = RgbEffects.Hardware(s);
        var ok = true;
        var errors = 0;
        foreach (var z in _zones)
        {
            var on = s.Zones.FirstOrDefault(x => x.Index == z.Index)?.Enabled ?? true;
            // Kolejność koloru w efektach sprzętowych: G,R,B, a R,G,B gdy płyta ma ustawioną zamianę R/G dla strefy (cfg 0x03).
            var swap = ((_rgSwap >> z.Index) & 1) == 1;
            var c = on ? color : RgbColor.Black;
            var (b0, b1, b2) = swap ? (c.R, c.G, c.B) : (c.G, c.R, c.B);
            var m = on ? mode : (byte)0x00;
            if (countFailures)
            {
                if (!Io(() => _dev!.WriteZone(z.Index, m, b0, b1, b2, speed))) { ok = false; if (_dev == null) break; }
            }
            else
            {
                try { _dev.WriteZone(z.Index, m, b0, b1, b2, speed); }
                catch { ok = false; if (++errors >= 2) break; }
            }
        }
        _lastHwBatch = _clock.ElapsedMilliseconds;
        _directZonesSet = false;
        return ok;
    }

    private RgbStateMessage DoSave(RgbConfigDto dto)
    {
        SetRamWanted(dto.Ram?.Enabled == true);
        if (!Active) return State();
        SetConfig(Settings(dto));
        string? err = null;
        if (_dev != null)
        {
            _hwDue = _hwFirstPending = -1;
            if (!WriteHardwareBatch(_cfg!, true)) err = "Nie udało się zapisać efektu we wszystkich strefach.";
            else if (!Io(() => _dev!.Commit())) err = "Kontroler nie potwierdził zapisu w płycie.";
            if (_dev != null && _cfg!.Direct) { _nextFrame = 0; EnsureDirectZones(); }
        }
        if (_ram != null)
        {
            // Strefa RAM wyłączona w konfiguracji → zapisujemy czerń (tak jak strefy płyty dostają Off).
            var ramOn = _cfg!.Zones.Any(z => z.Index >= RgbLayout.RamZoneFirst && z.Enabled);
            var r = _ram.SaveEffect(ramOn ? RgbEffects.RamOnboard(_cfg) : CorsairDram.StaticEffect(RgbColor.Black));
            if (!r.Ok)
            {
                err = err == null ? r.Message : $"{err} {r.Message}";
                if (r.Fatal) StopRam(r.Message, false);
            }
            _ramForce = true;
            if (!Active) { _stop = true; return ClosedState(err, RamState); }
        }
        return State(err, err == null ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : null);
    }

    private RgbStateMessage DoPause(bool paused)
    {
        if (!Active) return State();
        if (paused)
        {
            if (!_paused)
            {
                _paused = true;
                _test = null;
                Array.Clear(_frame);
                if (_dev != null) Io(() => _dev!.WriteDirect(_frame)); // jedna czarna ramka (blokada / uśpienie)
                if (_ram != null) { _ramForce = true; SendRam(false); }
            }
        }
        else if (_paused)
        {
            _paused = false;
            Resume();
        }
        return State();
    }

    private void Resume()
    {
        _nextFrame = 0;
        _ramForce = true;
        ResetFps();
        if (_cfg is { Direct: false } && _dev != null) ScheduleHardware(); // czarna ramka mogła przykryć efekt sprzętowy
    }

    private RgbStateMessage DoTest(int zone, int count)
    {
        if (!Active) return State();
        if (zone < 0)
        {
            if (_test != null) { _test = null; if (!_paused) Resume(); }
            return State();
        }
        if (_dev == null || _layout == null) return State("Test diod działa tylko dla złączy płyty.");
        var z = _zones.FirstOrDefault(x => x.Index == zone);
        if (z == null) return State("Ta strefa nie istnieje na płycie.");
        _test = (zone, Math.Clamp(count, 0, _layout.Size(zone)));
        _nextFrame = 0;
        ResetFps();
        return State();
    }

    private RgbStateMessage DoClose(bool restore)
    {
        if (_dev != null)
        {
            if (restore)
            {
                // Przywrócenie stanu sprzed włączenia (0x10 na strefę, bez 0x12).
                WaitSpacing();
                var errors = 0;
                foreach (var s in _snapshot.Values.OrderBy(s => s.Zone))
                {
                    if (s.Mode > 0x0F) continue;
                    try { _dev.WriteZone(s); }
                    catch { if (++errors >= 2) break; }
                }
            }
            else if (_cfg != null && (_cfg.Direct || _hwDue >= 0))
            {
                // Światła mają zostać po zamknięciu aplikacji: zapisujemy odpowiednik sprzętowy (bez 0x12).
                WriteHardwareBatch(_cfg, false);
            }
        }
        CloseDevice();
        // RAM: nic nie wysyłamy (żadnej czerni) — moduły zostają z ostatnimi kolorami / zapisanym efektem.
        DisposeRam();
        _stop = true;
        return ClosedState();
    }

    // ---------- ramki ----------

    private void Tick()
    {
        var rendered = false;
        if (_cfg != null && (RamStreaming || (Streaming && _test == null)))
        {
            double? temp;
            lock (_tLock) temp = _cfg.TempFromGpu ? _gpuEma : _cpuEma;
            RgbEffects.Render(_clock.Elapsed.TotalSeconds, _cfg, _segments, temp, _strip);
            rendered = true;
        }
        if (Streaming) SendFrame();
        if (RamStreaming) SendRam(rendered);
    }

    private void SendFrame()
    {
        if (_dev == null || _layout == null) return;
        if (_test is { } t)
        {
            Array.Clear(_frame);
            var white = new RgbColor(TestLevel, TestLevel, TestLevel);
            for (var i = 0; i < t.Count; i++) _layout.Put(_frame, t.Zone, i, white, [0, 1, 2]);
        }
        else _layout.BuildFrame(_strip, _segments, _cfg!.Perm, _frame, _rgSwap);
        if (Io(() => _dev!.WriteDirect(_frame))) CountFrame();
    }

    private void ResetFps()
    {
        _fps = 0;
        _framesInWindow = 0;
        _fpsWindowStart = _clock.ElapsedMilliseconds;
    }

    private void CountFrame()
    {
        _framesInWindow++;
        var now = _clock.ElapsedMilliseconds;
        if (now - _fpsWindowStart >= 1000)
        {
            _fps = (int)Math.Round(_framesInWindow * 1000.0 / (now - _fpsWindowStart));
            _framesInWindow = 0;
            _fpsWindowStart = now;
        }
    }

    /// <summary>Jak rgbClose{restore:false}: światła zostają z odpowiednikiem sprzętowym, urządzenie zamknięte, wątek zatrzymany.</summary>
    public void Dispose()
    {
        if (_alive)
        {
            try { Close(false).Wait(10_000); } catch { }
        }
        if (Thread.CurrentThread != _thread) _thread.Join(3000);
        if (!_thread.IsAlive) _wake.Dispose();
    }
}
