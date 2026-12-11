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
