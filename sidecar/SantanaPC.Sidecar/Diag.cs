using LibreHardwareMonitor.Hardware;
using LibreHardwareMonitor.Hardware.Storage;

namespace SantanaPC.Sidecar;

/// <summary>Narzędzia diagnostyczne dla programisty (--diag-storage). Nie używane przez aplikację.</summary>
public static class Diag
{
    public static void Storage(TextWriter o)
    {
        var c = new Computer { IsStorageEnabled = true };
        c.Open();
        foreach (var hw in c.Hardware)
        {
            hw.Update();
            o.WriteLine($"=== {hw.Name} | {hw.GetType().FullName}");
            foreach (var p in hw.GetType().GetProperties())
            {
                if (p.Name is "Sensors" or "SubHardware" or "Parent" or "Properties") continue;
                object? v;
                try { v = p.GetValue(hw); } catch (Exception ex) { v = "!" + ex.GetType().Name; }
                if (v is ISmart smart)
                {
                    o.WriteLine($"  {p.Name}: ISmart ({v.GetType().FullName})");
                    try
                    {
                        foreach (var a in smart.Attributes)
                            o.WriteLine($"     [{a.Id:X2}] {a.Name} = {a.Value} (thr {a.Threshold}) sensor={a.SensorType}/{a.SensorName}");
                    }
                    catch (Exception ex) { o.WriteLine("     !" + ex.Message); }
                    foreach (var sp in v.GetType().GetProperties())
                        if (sp.Name != "Attributes")
                            try { o.WriteLine($"     .{sp.Name} = {Fmt(sp.GetValue(v))}"); } catch { }
                }
                else o.WriteLine($"  {p.Name} = {Fmt(v)}");
            }
            if (hw is ISmart sm)
                foreach (var a in sm.Attributes)
                    o.WriteLine($"  A [{a.Id:X2}] {a.Name} = {a.Value} (thr {a.Threshold}) sensor={a.SensorType}/{a.SensorName}");
            var storage = hw.GetType().GetProperty("Storage")?.GetValue(hw);
            foreach (var sub in new[] { "Smart", "ATAInfo" })
            {
                var v = storage?.GetType().GetProperty(sub)?.GetValue(storage);
                o.WriteLine($"  {sub}: {Fmt(v)}");
                if (v == null) continue;
                foreach (var p in v.GetType().GetProperties())
                {
                    object? pv;
                    try { pv = p.GetValue(v); } catch { continue; }
                    if (pv is System.Collections.IEnumerable en and not string)
                        foreach (var item in en) o.WriteLine($"     {p.Name}[] {Fmt(item)}");
                    else if (pv != null && !pv.GetType().IsPrimitive && pv is not string && !pv.GetType().IsEnum)
                        o.WriteLine($"     {p.Name}: {Fmt(pv)}");
                }
            }
        }
        c.Close();
    }

    public static void Signals(TextWriter o)
    {
        using var pdh = new SafeProbes();
        using var nv = new Nvml();
        o.WriteLine($"NVML dostępny: {nv.Available}");
        for (var i = 0; i < 4; i++)
        {
            Thread.Sleep(1000);
            pdh.Collect();
            var s = pdh.Signals();
            o.WriteLine($"CPU util={s.Util} perf%={s.PerfPct} base={s.BaseMHz} eff={s.EffectiveMHz} limit%={s.LimitPct} | GPU: " +
                        string.Join("; ", nv.Read().Select(g => $"{g.Name} reasons=0x{g.Reasons:X}")));
        }
    }

    /// <summary>Tylko odczyt: jakie wentylatory i kanały sterowania widzi LHM (nic nie zmienia).</summary>
    public static void Fans(TextWriter o)
    {
        var c = new Computer { IsMotherboardEnabled = true, IsGpuEnabled = true, IsControllerEnabled = true, IsCpuEnabled = true };
        c.Open();
        void Walk(IHardware hw, string indent)
        {
            hw.Update();
            o.WriteLine($"{indent}=== {hw.Name} | {hw.HardwareType} | {hw.Identifier}");
            foreach (var s in hw.Sensors.Where(s => s.SensorType is SensorType.Fan or SensorType.Control or SensorType.Temperature))
            {
                var ctl = s.Control;
                o.WriteLine($"{indent}  {s.SensorType,-11} {s.Index,2} {s.Name,-28} = {s.Value?.ToString("0.#") ?? "-"}" +
                            (ctl != null ? $"  [ctl mode={ctl.ControlMode} sw={ctl.SoftwareValue} min={ctl.MinSoftwareValue} max={ctl.MaxSoftwareValue}]" : ""));
            }
            foreach (var sub in hw.SubHardware) Walk(sub, indent + "  ");
        }
        foreach (var hw in c.Hardware) Walk(hw, "");
        c.Close();
    }

    /// <summary>
    /// Tylko odczyt: kontroler ASRock Polychrome USB — urządzenie, cfg 0x01/0x02/0x03 (surowo i po dekodowaniu),
    /// stan każdej strefy (0x11) i układ gniazd ramki. Żadnych 0x10 ani 0x12.
    /// </summary>
    public static void Rgb(TextWriter o)
    {
        using var dev = PolychromeDevice.Open();
        if (dev == null) { o.WriteLine(RgbController.ErrNoDevice); return; }
        o.WriteLine($"Urządzenie: {dev.DevicePath} | raport wyjściowy {dev.OutputLength} B, wejściowy {dev.InputLength} B");
        string Hex(byte[] b) => string.Join(" ", b.Select(x => x.ToString("X2")));

        byte[] present, counts, swap;
        try
        {
            present = dev.ReadConfig(PolychromeDevice.CfgPresent);
            o.WriteLine($"cfg 0x01 surowo: {Hex(dev.LastResponse)} (echo komendy na [{dev.LastEchoIndex}])");
            counts = dev.ReadConfig(PolychromeDevice.CfgLedCount);
            o.WriteLine($"cfg 0x02 surowo: {Hex(dev.LastResponse)}");
            swap = dev.ReadConfig(PolychromeDevice.CfgRgSwap);
            o.WriteLine($"cfg 0x03 surowo: {Hex(dev.LastResponse)}");
        }
        catch (Exception ex) { o.WriteLine($"Odczyt konfiguracji nieudany: {ex.GetType().Name}: {ex.Message}"); return; }

        o.WriteLine($"Maska stref: 0b{Convert.ToString(present[0], 2).PadLeft(8, '0')} | liczby diod: {string.Join(", ", counts.Take(8).Select((c, i) => $"{i}={c}"))} | zamiana R/G: 0b{Convert.ToString(swap[0], 2).PadLeft(8, '0')}");
        var zones = RgbLayout.DecodeZones(present[0], counts);
        var layout = new RgbLayout(zones);
        for (var i = 0; i < 8; i++)
        {
            var z = zones.FirstOrDefault(x => x.Index == i);
            o.WriteLine($"  strefa {i} {RgbLayout.ZoneName(i),-12} bit={(present[0] >> i) & 1} liczba={counts[i],3} → {(z != null ? $"OBECNA ({z.Kind}, max {z.LedsMax})" : "pominięta")} | gniazda ramki {layout.Start(i)}..{layout.Start(i) + layout.Size(i) - 1} ({layout.Size(i)})");
        }
        foreach (var z in zones)
        {
            try
            {
                var s = dev.ReadZone(z.Index);
                o.WriteLine($"  0x11 strefa {z.Index}: tryb=0x{s.Mode:X2} kolor(surowo)={s.C0:X2} {s.C1:X2} {s.C2:X2} prędkość=0x{s.Speed:X2} | {Hex(dev.LastResponse)}");
            }
            catch (Exception ex) { o.WriteLine($"  0x11 strefa {z.Index}: {ex.GetType().Name}: {ex.Message}"); }
        }
    }

    /// <summary>
    /// Test układu ramki: przez 10 s ramki per-LED, w których świeci pierwsze <paramref name="count"/> diod strefy
    /// (pierwsza czerwona, ostatnia niebieska, reszta biała 60%). <paramref name="zone"/> = -1: surowe gniazda 0..count-1.
    /// Potem migawka wraca przez 0x10 na strefę (bez 0x12). <paramref name="setDirect"/>: najpierw tryb 0x0F na strefach.
    /// </summary>
    public static void RgbWalk(TextWriter o, int zone, int count, bool setDirect)
    {
        using var dev = PolychromeDevice.Open();
        if (dev == null) { o.WriteLine(RgbController.ErrNoDevice); return; }
        List<RgbZoneDto> zones;
        try
        {
            var present = dev.ReadConfig(PolychromeDevice.CfgPresent)[0];
            zones = RgbLayout.DecodeZones(present, dev.ReadConfig(PolychromeDevice.CfgLedCount));
            dev.RestrictZones(zones.Select(z => z.Index));
        }
        catch (Exception ex) { o.WriteLine($"Odczyt konfiguracji nieudany: {ex.Message}"); return; }
        if (zone >= 0 && zones.All(z => z.Index != zone)) { o.WriteLine($"Strefa {zone} nie jest obecna."); return; }

        var snapshot = new List<ZoneSnapshot>();
        foreach (var z in zones)
            try { snapshot.Add(dev.ReadZone(z.Index)); } catch (Exception ex) { o.WriteLine($"  migawka strefy {z.Index}: {ex.Message}"); }
        o.WriteLine($"Migawka: {string.Join("; ", snapshot.Select(s => $"{s.Zone}: tryb 0x{s.Mode:X2} {s.C0:X2}{s.C1:X2}{s.C2:X2} v=0x{s.Speed:X2}"))}");

        var layout = new RgbLayout(zones);
        var frame = new byte[RgbLayout.FrameBytes];
        byte[] perm = [0, 1, 2]; // kolejność bez zmian: czerwony/niebieski pokażą też, czy zgadza się kolejność kolorów
        for (var i = 0; i < count; i++)
        {
            var c = i == 0 ? new RgbColor(255, 0, 0) : i == count - 1 ? new RgbColor(0, 0, 255) : new RgbColor(153, 153, 153);
            if (zone < 0) RgbLayout.PutRaw(frame, i, c, perm);
            else layout.Put(frame, zone, i, c, perm);
        }
        o.WriteLine(zone < 0 ? $"Surowe gniazda 0..{count - 1}" : $"Strefa {zone}: gniazda {layout.Start(zone)}..{layout.Start(zone) + Math.Min(count, layout.Size(zone)) - 1}");

        try
        {
            if (setDirect)
            {
                foreach (var z in zones) dev.WriteZone(z.Index, 0x0F, 0, 0, 0, 0xFF);
                Thread.Sleep(500);
            }
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var frames = 0;
            while (sw.Elapsed < TimeSpan.FromSeconds(10))
            {
                dev.WriteDirect(frame);
                frames++;
                Thread.Sleep(33);
            }
            o.WriteLine($"Wysłano {frames} ramek w {sw.Elapsed.TotalSeconds:0.0} s, odpowiedzi na ramki: {dev.DirectAck}");
        }
        catch (Exception ex) { o.WriteLine($"Błąd ramek: {ex.GetType().Name}: {ex.Message}"); }
        finally
        {
            Thread.Sleep(500);
            foreach (var s in snapshot)
                try { if (s.Mode <= 0x0F) dev.WriteZone(s); } catch (Exception ex) { o.WriteLine($"  przywracanie strefy {s.Zone}: {ex.Message}"); }
            o.WriteLine("Migawka przywrócona (bez zapisu w płycie).");
        }
    }

    /// <summary>
    /// Tylko odczyt: pamięć Corsair DDR5 — WMI (numery katalogowe), kontroler SMBus (ioctl_identity), ochrona SPD,
    /// rejestry 0x43/0x44 na 0x19 i 0x1B (głosowanie 2 z 3). Żadnych zapisów. LHM uruchamiany jak w trybie Pełnym.
    /// </summary>
    public static void Ram(TextWriter o)
    {
        o.WriteLine($"admin={SystemProbe.IsAdmin()}");
        using var hws = new HardwareService(SidecarMode.Full, SystemProbe.CpuName());
        o.WriteLine($"Grupy: {string.Join(", ", hws.EnabledGroups)}");
        using var d = CorsairDram.TryOpen(hws, out var err, o.WriteLine);
        if (d == null) { o.WriteLine($"NIEDOSTĘPNE: {err}"); return; }
        o.WriteLine($"OK: {d.Modules.Count} moduł(y) potwierdzone ({string.Join(", ", d.Modules.Select(m => $"0x{m.Address:X2} [0x43=0x{m.Vendor:X2} 0x44=0x{m.Model:X2}]"))}), CMH w WMI: {d.CorsairPartsInWmi}, {d.BusInfo}");
    }

    /// <summary>Zapis stałego koloru w pamięci modułów RAM (pełne kontrole jak w aplikacji). Odmawia, gdy działa inny program do RGB.</summary>
    public static bool RamSave(TextWriter o, RgbColor color)
    {
        o.WriteLine($"admin={SystemProbe.IsAdmin()} kolor=#{color.R:X2}{color.G:X2}{color.B:X2}");
        string[] conflicts = ["icue", "icue5", "corsair.service", "signalrgb", "signalrgblauncher", "openrgb"];
        var running = System.Diagnostics.Process.GetProcesses()
            .Select(p => { try { return p.ProcessName; } catch { return ""; } finally { p.Dispose(); } })
            .Where(n => conflicts.Contains(n.ToLowerInvariant())).Distinct().ToList();
        if (running.Count > 0) { o.WriteLine($"ODMOWA: działa {string.Join(", ", running)} — zamknij przed zapisem."); return false; }
        using var hws = new HardwareService(SidecarMode.Full, SystemProbe.CpuName());
        var r = CorsairDram.SaveStaticOnce(hws, color, o.WriteLine);
        o.WriteLine($"{(r.Ok ? "OK" : "BŁĄD")}: {r.Message}");
        return r.Ok;
    }

    private static string Fmt(object? v)
    {
        if (v == null) return "null";
        var t = v.GetType();
        if (t.IsPrimitive || v is string || v is decimal || t.IsEnum) return v.ToString()!;
        var props = t.GetProperties().Take(40)
            .Select(p => { try { return $"{p.Name}={p.GetValue(v)}"; } catch { return $"{p.Name}=?"; } });
        return $"{t.Name} {{ {string.Join(", ", props)} }}";
    }
}
