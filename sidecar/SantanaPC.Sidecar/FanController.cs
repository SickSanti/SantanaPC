using LibreHardwareMonitor.Hardware;

namespace SantanaPC.Sidecar;

/// <summary>
/// Uniwersalne sterowanie wentylatorami przez LHM: wszystko, co ma <see cref="ISensor.Control"/>
/// (Super I/O płyty — Nuvoton/ITE/Fintek, karty NVIDIA/AMD, kontrolery USB typu Corsair/NZXT).
/// Nie zna żadnej konkretnej płyty — kanały są wykrywane, a ich możliwości mierzy kalibracja.
///
/// Zabezpieczenia (działają w sidecarze, niezależnie od interfejsu):
///  • watchdog — brak sygnału „żyję” z Electrona przez 6 s → wszystkie kanały wracają do BIOS,
///  • awaria termiczna — CPU ≥ 95 °C albo GPU ≥ 90 °C → przejęte kanały na 100% (aż do spadku o 10 °C),
///  • zamknięcie sidecara (także po zniknięciu Electrona) → powrót do BIOS,
///  • znacznik „fans-active” na dysku: jeśli sidecar zginął z przejętymi wentylatorami, następny start o tym wie.
/// </summary>
public sealed class FanController : IDisposable
{
    private sealed record Channel(string Id, ISensor Control, IHardware Hw, string Kind)
    {
        // LHM aktywuje czujnik obrotów dopiero, gdy wentylator pierwszy raz się zakręci — szukamy go na bieżąco.
        // Para „sterowanie ↔ obroty”: ten sam układ, ten sam indeks (konwencja LHM), w razie czego ta sama nazwa.
        public ISensor? Fan =>
            Hw.Sensors.FirstOrDefault(f => f.SensorType == SensorType.Fan && f.Index == Control.Index)
            ?? Hw.Sensors.FirstOrDefault(f => f.SensorType == SensorType.Fan && f.Name == Control.Name);
    }

    private readonly Dictionary<string, Channel> _channels = new();
    private readonly HashSet<string> _touched = new();
    private readonly object _sync;
    private readonly string _marker;
    private DateTime _lastKeepalive = DateTime.UtcNow;
    private bool _emergency;
    private string? _calibrating;
    private CancellationTokenSource? _calibCts;

    public double? CpuTemp { get; private set; }
    public double? GpuTemp { get; private set; }
    public bool Emergency => _emergency;
    public bool RecoveredFromCrash { get; }
    /// <summary>Stan kanałów zmienił się (do wysłania komunikatu „fans”).</summary>
    public bool Dirty { get; set; } = true;
    public event Action<string, string>? Event; // (rodzaj, komunikat)

    public FanController(Computer computer, object sync)
    {
        _sync = sync;
        var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "SantanaPC");
        _marker = Path.Combine(dir, "fans-active");
        try { RecoveredFromCrash = File.Exists(_marker); } catch { }
        foreach (var hw in computer.Hardware) Discover(hw);
    }

    private void Discover(IHardware hw)
    {
        foreach (var sub in hw.SubHardware) Discover(sub);
        var kind = hw.HardwareType switch
        {
            HardwareType.SuperIO or HardwareType.Motherboard or HardwareType.EmbeddedController => "board",
            HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel => "gpu",
            _ => "controller",
        };
        foreach (var s in hw.Sensors)
        {
            if (s.SensorType != SensorType.Control || s.Control == null) continue;
            var id = s.Identifier.ToString();
            _channels[id] = new Channel(id, s, hw, kind);
        }
    }

    public int Count => _channels.Count;

    public FansMessage Message()
    {
        lock (_sync)
        {
            var list = _channels.Values.Select(c =>
            {
                var ctl = c.Control.Control!;
                var mode = ctl.ControlMode switch { ControlMode.Software => "software", ControlMode.Default => "default", _ => "bios" };
                var fan = c.Fan;
                return new FanChannelDto(c.Id, c.Control.Name, DiskReader.Clean(c.Hw.Name), c.Kind, fan?.Identifier.ToString(),
                    Num(fan?.Value), Num(c.Control.Value), ctl.MinSoftwareValue, ctl.MaxSoftwareValue,
                    _touched.Contains(c.Id) ? "software" : mode, _calibrating == c.Id);
            }).ToList();
            return new FansMessage(list, _emergency, RecoveredFromCrash, _calibrating);
        }
    }

    // ---------- komendy ----------

    public void Keepalive() => _lastKeepalive = DateTime.UtcNow;

    public string? Set(string id, double duty)
    {
        if (!_channels.TryGetValue(id, out var c)) return "Nieznany kanał.";
        if (_calibrating == id) return null;        // kalibracja ma pierwszeństwo
        if (_emergency) return null;                 // w trybie awaryjnym trzymamy 100%
        Keepalive();
        Write(c, duty);
        return null;
    }

    private void Write(Channel c, double duty)
    {
        var ctl = c.Control.Control!;
        var v = (float)Math.Clamp(duty, ctl.MinSoftwareValue, ctl.MaxSoftwareValue);
        lock (_sync)
        {
            if (_touched.Add(c.Id)) { Dirty = true; WriteMarker(); }
            if (ctl.ControlMode != ControlMode.Software || Math.Abs(ctl.SoftwareValue - v) >= 0.5f)
                ctl.SetSoftware(v);
        }
    }

    public void Auto(string id)
    {
        if (!_channels.TryGetValue(id, out var c) || _calibrating == id) return;
        lock (_sync)
        {
            try { c.Control.Control!.SetDefault(); } catch { }
            if (_touched.Remove(c.Id)) Dirty = true;
            if (_touched.Count == 0) DeleteMarker();
        }
    }

    public void AutoAll()
    {
        _calibCts?.Cancel();
        lock (_sync)
        {
            foreach (var id in _touched.ToList())
                try { _channels[id].Control.Control!.SetDefault(); } catch { }
            if (_touched.Count > 0) Dirty = true;
            _touched.Clear();
            DeleteMarker();
        }
    }

    /// <summary>„Pokaż, który to”: 100% przez 5 s, potem powrót do poprzedniego stanu.</summary>
    public async Task Identify(string id, CancellationToken ct)
    {
        if (!_channels.TryGetValue(id, out var c) || _calibrating != null) return;
        var ctl = c.Control.Control!;
        var wasTouched = _touched.Contains(id);
        var prev = ctl.SoftwareValue;
        _calibrating = id; Dirty = true;
        try
        {
            Write(c, ctl.MaxSoftwareValue);
            await Task.Delay(5000, ct);
        }
        catch (OperationCanceledException) { }
        finally
        {
            _calibrating = null; Dirty = true;
            if (wasTouched) Write(c, prev); else Auto(id);
        }
    }

    // ---------- kalibracja ----------

    public void CancelCalibration() => _calibCts?.Cancel();

    /// <summary>
    /// Mierzy obroty przy kolejnych ustawieniach mocy (od 100% w dół), potem szuka progu startu (od 0% w górę).
    /// Przerywa przy wysokiej temperaturze. Na koniec oddaje kanał BIOS-owi — krzywą nakłada z powrotem Electron.
    /// </summary>
    public async Task<CalibrationDto> Calibrate(string id, Func<CalibrationDto, Task> progress, CancellationToken outer)
    {
        if (!_channels.TryGetValue(id, out var c)) return new CalibrationDto(id, "error", 0, [], null, null, null, "Nieznany kanał.");
        if (_calibrating != null) return new CalibrationDto(id, "error", 0, [], null, null, null, "Trwa już inna kalibracja.");
        if (_emergency) return new CalibrationDto(id, "error", 0, [], null, null, null, "Temperatura jest za wysoka na kalibrację.");

        _calibCts = CancellationTokenSource.CreateLinkedTokenSource(outer);
        var ct = _calibCts.Token;
        _calibrating = id; Dirty = true;
        var ctl = c.Control.Control!;
        var min = ctl.MinSoftwareValue;
        var max = ctl.MaxSoftwareValue;
        var down = new[] { 100, 85, 70, 55, 40, 30, 25, 20, 15, 10, 5, 0 }.Where(d => d >= min && d <= max).Select(d => (double)d).ToList();
        var total = down.Count + 8;
        var points = new List<CalPointDto>();
        double? stop = null, start = null;
        var step = 0;
        string? abortReason = null;

        async Task<double?> Measure(double duty, int settleMs)
        {
            Write(c, duty);
            await Task.Delay(settleMs, ct);
            if (TooHot()) { abortReason = "Przerwano: procesor albo karta graficzna zrobiły się za gorące."; return null; }
            // Średnia z 3 odczytów (pętla główna odświeża czujniki co ~1 s).
            var sum = 0.0;
            for (var i = 0; i < 3; i++) { await Task.Delay(700, ct); sum += c.Fan!.Value ?? 0; }
            return Math.Round(sum / 3);
        }

        try
        {
            if (c.Fan == null)
            {
                // Złącze, na którym nic się jeszcze nie kręciło: 100% przez 5 s i sprawdzamy, czy pojawią się obroty.
                Write(c, max);
                await Task.Delay(5000, ct);
                if (c.Fan == null) abortReason = "Na tym złączu nie wykryto wentylatora (brak obrotów przy 100%).";
            }
            var first = abortReason == null;
            foreach (var d in abortReason == null ? down : new List<double>())
            {
                var rpm = await Measure(d, first ? 5000 : 2500);
                first = false;
                if (rpm == null) break;
                points.Add(new CalPointDto(d, rpm.Value));
                if (rpm > 0) stop = d;
                await progress(new CalibrationDto(id, "running", ++step / (double)total, points.ToList(), null, null, null, $"Moc {d:0}% → {rpm:0} obr./min"));
                if (rpm == 0) break; // niżej też stoi
            }
            if (abortReason == null)
            {
                if (points.Count > 0 && points[^1].Rpm == 0)
                {
                    // Próg startu: z zatrzymania w górę co 5% (silnik potrzebuje więcej mocy do ruszenia niż do kręcenia się).
                    await Task.Delay(3000, ct);
                    for (var d = Math.Max(5, min); d <= Math.Min(60, max); d += 5)
                    {
                        var rpm = await Measure(d, 2500);
                        if (rpm == null) break;
                        await progress(new CalibrationDto(id, "running", Math.Min(0.98, ++step / (double)total), points.ToList(), stop, null, null, $"Szukam progu startu: {d:0}% → {rpm:0} obr./min"));
                        if (rpm > 0) { start = d; break; }
                    }
                }
                else { stop = null; start = null; } // nie zatrzymuje się nawet przy minimum — brak progu
            }
        }
        catch (OperationCanceledException) { abortReason ??= "Kalibracja anulowana."; }
        catch (Exception ex) { abortReason = ex.Message; }
        finally
        {
            _calibrating = null; Dirty = true;
            if (abortReason != null && TooHot()) Write(c, max);
            Auto(id);
            _calibCts.Dispose(); _calibCts = null;
        }

        var maxRpm = points.Count > 0 ? points.Max(p => p.Rpm) : (double?)null;
        return abortReason != null
            ? new CalibrationDto(id, "aborted", 1, points, stop, start, maxRpm, abortReason)
            : new CalibrationDto(id, "done", 1, points, stop, start, maxRpm,
                maxRpm is null or 0 ? "Wentylator nie kręci się przy żadnej mocy — złącze puste albo sterowane inaczej." : "Kalibracja zakończona.");
    }

    // ---------- co próbkę: temperatury, awaria, watchdog ----------

    public void Tick(IReadOnlyList<HardwareDto> data, bool electronConnected)
    {
        CpuTemp = MaxTemp(data, h => h.Type == "Cpu", s => s.Name is "CPU Package" or "Core Max" or "Core (Tctl/Tdie)" or "Package");
        GpuTemp = MaxTemp(data, h => h.Type.StartsWith("Gpu"), s => s.Name is "GPU Core" or "GPU Hot Spot");

        if (!_emergency && TooHot())
        {
            _emergency = true; Dirty = true;
            lock (_sync) foreach (var id in _touched.ToList()) { var c = _channels[id]; c.Control.Control!.SetSoftware(c.Control.Control.MaxSoftwareValue); }
            Event?.Invoke("emergency", $"Wysoka temperatura (CPU {CpuTemp:0} °C, GPU {GpuTemp:0} °C) — wentylatory na 100%.");
        }
        else if (_emergency && (CpuTemp ?? 0) < 85 && (GpuTemp ?? 0) < 80)
        {
            _emergency = false; Dirty = true;
            Event?.Invoke("emergencyEnd", "Temperatura spadła — wracam do krzywych.");
        }

        if (_touched.Count > 0 && _calibrating == null && !_emergency && (!electronConnected || DateTime.UtcNow - _lastKeepalive > TimeSpan.FromSeconds(6)))
        {
            AutoAll();
            Event?.Invoke("watchdog", "Interfejs przestał odpowiadać — wentylatory wróciły pod kontrolę BIOS.");
        }
    }

    private bool TooHot() => (CpuTemp ?? 0) >= 95 || (GpuTemp ?? 0) >= 90;

    private static double? MaxTemp(IReadOnlyList<HardwareDto> data, Func<HardwareDto, bool> hw, Func<SensorDto, bool> sensor)
    {
        double? best = null;
        foreach (var h in data.Where(hw))
            foreach (var s in h.Sensors)
                if (s.Type == "Temperature" && sensor(s) && s.Value is { } v && v > 0 && v < 150)
                    best = best is { } b ? Math.Max(b, v) : v;
        return best;
    }

    private void WriteMarker()
    {
        try { Directory.CreateDirectory(Path.GetDirectoryName(_marker)!); File.WriteAllText(_marker, DateTime.UtcNow.ToString("o")); } catch { }
    }

    private void DeleteMarker()
    {
        try { File.Delete(_marker); } catch { }
    }

    private static double? Num(float? v) => v is { } f && float.IsFinite(f) ? Math.Round(f, 1) : null;

    public void Dispose() => AutoAll();
}
