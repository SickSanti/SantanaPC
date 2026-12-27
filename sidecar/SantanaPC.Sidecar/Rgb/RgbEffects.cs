using System.Globalization;

namespace SantanaPC.Sidecar;

public enum RgbEffect { Off, Static, Breathing, Strobe, Spectrum, Rainbow, Wave, Scanner, Temperature }

public sealed record RgbZoneSetting(int Index, bool Enabled, int Leds);

/// <summary>Konfiguracja po walidacji (wszystkie liczby w zakresie, strefy tylko obecne na płycie).</summary>
public sealed record RgbSettings(
    bool Direct,
    RgbEffect Effect,
    RgbColor Color1,
    RgbColor? Color2,
    double Speed,          // 0..1
    double Brightness,     // 0..1
    byte[] Perm,           // kolejność bajtów na kablu (RgbLayout.Order)
    IReadOnlyList<RgbZoneSetting> Zones,
    bool TempFromGpu,
    double TempLow,
    double TempHigh,
    bool Sync = true,        // „Synchronicznie”: każda strefa liczy efekt na swoich diodach (p = i/n), ten sam czas
    bool RamEnabled = false) // ram.enabled z konfiguracji
{
    /// <summary>Wspólny pasek: włączone strefy sklejone w kolejności <see cref="RgbLayout.StripOrder"/>.</summary>
    public List<RgbSegment> Segments()
    {
        var list = new List<RgbSegment>();
        var pos = 0;
        foreach (var z in RgbLayout.StripOrder)
        {
            var s = Zones.FirstOrDefault(x => x.Index == z);
            if (s is not { Enabled: true } || s.Leds <= 0) continue;
            list.Add(new RgbSegment(z, pos, s.Leds));
            pos += s.Leds;
        }
        return list;
    }
}

/// <summary>
/// Czyste renderowanie efektów (czas, konfiguracja, temperatura → kolory diod). Bez żadnego I/O.
/// Ten sam wygląd odtwarza podgląd w interfejsie (app/src/shared/rgb.ts).
/// </summary>
public static class RgbEffects
{
    public static RgbSettings Sanitize(RgbConfigDto? dto, IReadOnlyList<RgbZoneDto> present)
    {
        var effect = (dto?.Effect ?? "").ToLowerInvariant() switch
        {
            "off" => RgbEffect.Off,
            "static" => RgbEffect.Static,
            "breathing" => RgbEffect.Breathing,
            "strobe" => RgbEffect.Strobe,
            "spectrum" => RgbEffect.Spectrum,
            "rainbow" => RgbEffect.Rainbow,
            "wave" => RgbEffect.Wave,
            "scanner" => RgbEffect.Scanner,
            "temperature" => RgbEffect.Temperature,
            _ => RgbEffect.Static,
        };
        var colors = dto?.Colors ?? [];
        var c1 = colors.Count > 0 ? ParseColor(colors[0]) ?? new RgbColor(255, 255, 255) : new RgbColor(255, 255, 255);
        RgbColor? c2 = colors.Count > 1 ? ParseColor(colors[1]) ?? new RgbColor(255, 255, 255) : null;

        var zones = new List<RgbZoneSetting>();
        foreach (var p in present)
        {
            var z = dto?.Zones?.FirstOrDefault(x => x.Index == p.Index);
            var leds = p.Kind == "argb" ? Math.Clamp(z?.Leds ?? p.LedsMax, 1, p.LedsMax) : p.LedsMax;
            zones.Add(new RgbZoneSetting(p.Index, z?.Enabled ?? true, leds)); // strefa nieznana interfejsowi: włączona
        }

        var low = Clamp(dto?.Temp?.Low, 20, 100, 45);
        var high = Clamp(dto?.Temp?.High, 20, 110, 85);
        if (high < low + 1) high = low + 1;

        return new RgbSettings(
            Direct: !string.Equals(dto?.Engine, "hardware", StringComparison.OrdinalIgnoreCase),
            Effect: effect,
            Color1: c1,
            Color2: c2,
            Speed: Clamp(dto?.Speed, 0, 100, 50) / 100.0,
            Brightness: Clamp(dto?.Brightness, 0, 100, 80) / 100.0,
            Perm: RgbLayout.Order(dto?.ColorOrder),
            Zones: zones,
            TempFromGpu: string.Equals(dto?.Temp?.Source, "gpu", StringComparison.OrdinalIgnoreCase),
            TempLow: low,
            TempHigh: high,
            Sync: !string.Equals(dto?.Layout, "strip", StringComparison.OrdinalIgnoreCase),
            RamEnabled: dto?.Ram?.Enabled == true);
    }

    private static double Clamp(double? v, double min, double max, double def) =>
        v is { } x && double.IsFinite(x) ? Math.Clamp(x, min, max) : def;

    public static RgbColor? ParseColor(string? s)
    {
        if (s is not { Length: 7 } || s[0] != '#') return null;
        return uint.TryParse(s.AsSpan(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var v)
            ? new RgbColor((byte)(v >> 16), (byte)(v >> 8), (byte)v)
            : null;
    }

    /// <summary>Barwa (0..1, koło) → kolor przy pełnym nasyceniu i jasności.</summary>
    public static RgbColor Hue(double h)
    {
        h = (h % 1 + 1) % 1 * 6;
        var i = (int)Math.Floor(h);
        var f = h - i;
        byte Up() => (byte)Math.Round(255 * f);
        byte Down() => (byte)Math.Round(255 * (1 - f));
        return i switch
        {
            0 => new(255, Up(), 0),
            1 => new(Down(), 255, 0),
            2 => new(0, 255, Up()),
            3 => new(0, Down(), 255),
            4 => new(Up(), 0, 255),
            _ => new(255, 0, Down()),
        };
    }

    /// <summary>Kolor dla temperatury: ≤ niski próg zielony, środek żółty/pomarańczowy, ≥ wysoki czerwony.</summary>
    public static RgbColor TempColor(double t, double low, double high)
    {
        var f = Math.Clamp((t - low) / (high - low), 0, 1);
        return Hue(120.0 / 360 * (1 - f));
    }

    private static double Frac(double x) => x - Math.Floor(x);

    /// <summary>
    /// Renderuje cały pasek. <paramref name="t"/> w sekundach, <paramref name="temp"/> wygładzona temperatura
    /// wybranego źródła (null = brak odczytu → kolor stały).
    /// </summary>
    public static void Render(double t, RgbSettings s, IReadOnlyList<RgbSegment> segments, double? temp, Span<RgbColor> strip)
    {
        var n = segments.Count == 0 ? 0 : segments[^1].Start + segments[^1].Count;
        n = Math.Min(n, strip.Length);
        var u = s.Speed;
        var c1 = s.Color1;
        var c2 = s.Color2 ?? RgbColor.Black;

        switch (s.Effect)
        {
            case RgbEffect.Off:
                strip[..n].Fill(RgbColor.Black);
                break;
            case RgbEffect.Static:
                strip[..n].Fill(c1);
                break;
            // Wzory identyczne z podglądem w interfejsie (app/src/shared/rgb.ts, renderPreview). u = speed/100.
            case RgbEffect.Breathing:
            {
                var period = 6 - 5 * u;
                var k = (1 - Math.Cos(2 * Math.PI * t / period)) / 2;
                strip[..n].Fill(c1.Scale(k));
                break;
            }
            case RgbEffect.Strobe:
            {
                var period = 1 - 0.85 * u;
                var on = Frac(t / period) < 0.3;
                strip[..n].Fill(on ? c1 : RgbColor.Black);
                break;
            }
            case RgbEffect.Spectrum:
                strip[..n].Fill(Hue((10 + 110 * u) * t / 360));
                break;
            case RgbEffect.Rainbow:
            {
                var shift = t * (20 + 220 * u); // stopnie
                if (s.Sync)
                {
                    // Każda strefa: pełna tęcza na swoich diodach, ta sama faza → te same kolory w tym samym momencie.
                    foreach (var seg in segments)
                        for (var i = 0; i < seg.Count && seg.Start + i < n; i++)
                            strip[seg.Start + i] = Hue((i / (double)seg.Count * 360 - shift) / 360);
                }
                else
                    for (var i = 0; i < n; i++) strip[i] = Hue((i / (double)n * 360 - shift) / 360);
                break;
            }
            case RgbEffect.Wave:
            {
                const double wavelength = 40;    // diod
                var v = 5 + 55 * u;              // diod na sekundę
                if (s.Sync)
                {
                    var cps = v / wavelength;    // cykli na sekundę
                    foreach (var seg in segments)
                        for (var i = 0; i < seg.Count && seg.Start + i < n; i++)
                        {
                            var p = i / (double)seg.Count;
                            strip[seg.Start + i] = RgbColor.Lerp(c1, c2, (1 + Math.Sin(2 * Math.PI * (p - cps * t))) / 2);
                        }
                }
                else
                    for (var i = 0; i < n; i++)
                        strip[i] = RgbColor.Lerp(c1, c2, (1 + Math.Sin(2 * Math.PI * (i - v * t) / wavelength)) / 2);
                break;
            }
            case RgbEffect.Scanner:
            {
                // Jasna „głowa” z gasnącym ogonem odbija się w obrębie KAŻDEJ strefy osobno (tam i z powrotem w jednym okresie).
                // Faza x jest wspólna, więc w obu układach głowa jest w tym samym ułamku długości każdej strefy.
                var period = 3 - 2.4 * u;
                var phase = Frac(t / period);           // 0..1
                var forward = phase < 0.5;
                var x = forward ? phase * 2 : 2 - phase * 2; // 0..1
                foreach (var seg in segments)
                {
                    var len = seg.Count;
                    var head = x * Math.Max(0, len - 1);
                    var tail = Math.Max(1.5, 0.18 * len);
                    for (var i = 0; i < len && seg.Start + i < n; i++)
                    {
                        var d = forward ? head - i : i - head; // > 0 = za głową
                        var k = d < 0 ? (d > -0.5 ? 1 : 0) : Math.Max(0, 1 - d / tail);
                        strip[seg.Start + i] = RgbColor.Lerp(c2, c1, k * k);
                    }
                }
                break;
            }
            case RgbEffect.Temperature:
                strip[..n].Fill(temp is { } tc ? TempColor(tc, s.TempLow, s.TempHigh) : c1);
                break;
        }

        if (s.Brightness < 0.999)
            for (var i = 0; i < n; i++) strip[i] = strip[i].Scale(s.Brightness);
    }

    /// <summary>
    /// Odpowiednik sprzętowy (tryb „Zapisane w płycie” i zapis przy wyjściu): numer trybu, kolor × jasność, bajt prędkości
    /// (0xFF = najwolniej). Skaner i temperatura nie mają odpowiednika → kolor stały.
    /// </summary>
    public static (byte Mode, RgbColor Color, byte Speed) Hardware(RgbSettings s)
    {
        byte mode = s.Effect switch
        {
            RgbEffect.Off => 0x00,
            RgbEffect.Static => 0x01,
            RgbEffect.Breathing => 0x02,
            RgbEffect.Strobe => 0x03,
            RgbEffect.Spectrum => 0x04,
            RgbEffect.Rainbow => 0x0E,
            RgbEffect.Wave => 0x07,
            _ => 0x01,
        };
        var speed = (byte)(0xFF - (int)Math.Round(s.Speed * 100 * 2.55));
        return (mode, s.Color1.Scale(s.Brightness), speed);
    }

    /// <summary>
    /// Efekt zapisywany w pamięci modułów RAM (Corsair DDR5): stały 0x10 (też dla skanera, temperatury i błysków),
    /// oddychanie → pulsowanie 0x01, zmiana kolorów → tęcza 0x08, tęcza → fala tęczy 0x03, fala → fala koloru 0x04,
    /// wyłączone → stały czarny. Kolory × jasność. Prędkość 0/1/2 (wolno/średnio/szybko — przypuszczenie).
    /// </summary>
    public static DramEffect RamOnboard(RgbSettings s)
    {
        var c1 = s.Color1.Scale(s.Brightness);
        var c2 = (s.Color2 ?? RgbColor.Black).Scale(s.Brightness);
        var speed = (byte)(s.Speed < 0.34 ? 0 : s.Speed < 0.67 ? 1 : 2);
        return s.Effect switch
        {
            RgbEffect.Off => CorsairDram.StaticEffect(RgbColor.Black),
            RgbEffect.Breathing => new DramEffect(0x01, speed, true, c1, c1),
            RgbEffect.Spectrum => new DramEffect(0x08, speed, false, c1, c2),
            RgbEffect.Rainbow => new DramEffect(0x03, speed, false, c1, c2),
            RgbEffect.Wave => new DramEffect(0x04, speed, true, c1, c2),
            _ => CorsairDram.StaticEffect(c1),
        };
    }
}
