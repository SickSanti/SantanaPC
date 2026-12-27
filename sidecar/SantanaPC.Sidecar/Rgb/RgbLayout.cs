namespace SantanaPC.Sidecar;

/// <summary>Kolor jednej diody (kanały w kolejności logicznej R, G, B; kolejność na kablu ustala <see cref="RgbLayout.Order"/>).</summary>
public readonly record struct RgbColor(byte R, byte G, byte B)
{
    public static readonly RgbColor Black = new(0, 0, 0);
    public RgbColor Scale(double k)
    {
        k = Math.Clamp(k, 0, 1);
        return new((byte)Math.Round(R * k), (byte)Math.Round(G * k), (byte)Math.Round(B * k));
    }
    public static RgbColor Lerp(RgbColor a, RgbColor b, double t)
    {
        t = Math.Clamp(t, 0, 1);
        return new((byte)Math.Round(a.R + (b.R - a.R) * t), (byte)Math.Round(a.G + (b.G - a.G) * t), (byte)Math.Round(a.B + (b.B - a.B) * t));
    }
}

/// <summary>Fragment logicznego paska: strefa <c>Zone</c> zajmuje diody [Start, Start + Count).</summary>
public readonly record struct RgbSegment(int Zone, int Start, int Count);

/// <summary>
/// JEDYNE miejsce z wiedzą o strefach kontrolera ASRock Polychrome USB i o układzie ramki per-LED.
/// Jeśli test „chodzącej diody” (--diag-rgb-walk) pokaże, że diody są przesunięte, poprawia się TYLKO tę klasę.
///
/// Ramka (jak w SignalRGB): zawsze 303 diody = 909 bajtów. Kolejność gniazd:
///   strefa 0 (1 dioda), strefa 1 (1), strefa 2 (80), strefa 3 (80), strefy 4, 5, 6 (ich liczby z cfg 0x02,
///   nieobecne = 0), strefa 7 (80), reszta zera.
/// </summary>
public sealed class RgbLayout
{
    public const int FrameLeds = 303;
    public const int FrameBytes = FrameLeds * 3;
    public const int ArgbSlot = 80;
    public const byte AbsentCount = 0x1E;

    /// <summary>Kolejność gniazd stref w ramce sprzętowej.</summary>
    private static readonly int[] SlotOrder = [0, 1, 2, 3, 4, 5, 6, 7];

    /// <summary>
    /// Kolejność stref w jednym wspólnym pasku efektów („synchronizacja”): fale płyną przez wszystko.
    /// Spec: 0,1,2,3,7,6; strefy 4 i 5 (PCH, osłona I/O) dopisane na końcu, żeby też świeciły, gdy istnieją.
    /// </summary>
    public static readonly int[] StripOrder = [0, 1, 2, 3, 7, 6, 4, 5, RamZoneFirst, RamZoneFirst + 1];

    /// <summary>Strefy wirtualne pamięci RAM (Corsair DDR5): 8 = pierwszy potwierdzony moduł, 9 = drugi. Nie trafiają do ramki płyty.</summary>
    public const int RamZoneFirst = 8;

    public static string ZoneName(int i) => i switch
    {
        0 => "RGB 12V 1", 1 => "RGB 12V 2", 2 => "ARGB 1", 3 => "ARGB 2",
        4 => "PCH", 5 => "Osłona I/O", 6 => "Płyta (PCB)", 7 => "ARGB 3", _ => $"Strefa {i}",
    };

    public static string ZoneKind(int i) => i switch { 0 or 1 => "rgb", 2 or 3 or 7 => "argb", _ => "fixed" };

    /// <summary>
    /// Strefy obecne na płycie: bit w cfg 0x01 i sensowna liczba diod z cfg 0x02
    /// (0x1E = brak; ARGB 3 tylko przy liczbie > 30 jak w SignalRGB; złącza 12 V mają zawsze 1 „diodę”).
    /// </summary>
    public static List<RgbZoneDto> DecodeZones(byte presentMask, ReadOnlySpan<byte> counts)
    {
        var list = new List<RgbZoneDto>();
        for (var i = 0; i < 8; i++)
        {
            if (((presentMask >> i) & 1) == 0) continue;
            var c = i < counts.Length ? counts[i] : (byte)0;
            int max;
            switch (i)
            {
                case 0 or 1: max = 1; break;
                case 7: if (c <= 30) continue; max = Math.Min((int)c, ArgbSlot); break;
                case 2 or 3: if (c == AbsentCount || c == 0) continue; max = Math.Min((int)c, ArgbSlot); break;
                default: if (c == AbsentCount || c == 0) continue; max = c; break;
            }
            list.Add(new RgbZoneDto(i, ZoneName(i), ZoneKind(i), max));
        }
        return list;
    }

    private readonly int[] _start = new int[8];
    private readonly int[] _size = new int[8];

    public RgbLayout(IReadOnlyList<RgbZoneDto> zones)
    {
        var pos = 0;
        foreach (var z in SlotOrder)
        {
            var present = zones.FirstOrDefault(x => x.Index == z);
            var size = z switch
            {
                0 or 1 => 1,
                2 or 3 or 7 => ArgbSlot,
                _ => present?.LedsMax ?? 0,
            };
            size = Math.Clamp(size, 0, Math.Max(0, FrameLeds - pos));
            _start[z] = pos;
            _size[z] = size;
            pos += size;
        }
    }

    public int Start(int zone) => _start[zone];
    public int Size(int zone) => _size[zone];

    private static readonly byte[] PermRgb = [0, 1, 2];
    private static readonly byte[] PermGrb = [1, 0, 2];

    /// <summary>Zamienia nazwę kolejności („GRB”) na permutację: bajt k na kablu = kanał perm[k] (0 = R, 1 = G, 2 = B).</summary>
    public static byte[] Order(string? order)
    {
        var o = (order ?? "AUTO").ToUpperInvariant();
        // AUTO = kolejność wg bitu RGSwap strefy (tablica konfiguracji 3): bit ustawiony → R,G,B, inaczej G,R,B.
        // Na B760 Pro RS wszystkie strefy mają bit ustawiony (0xCF): wentylatory chłodzenia chcą R,G,B (sprawdzone 2026-12-28 —
        // przy G,R,B niebieski #0050FF wychodził fioletowy).
        if (o == "AUTO") return [];
        if (o.Length != 3 || o.Distinct().Count() != 3 || o.Any(ch => ch is not ('R' or 'G' or 'B'))) return [];
        return o.Select(ch => (byte)(ch == 'R' ? 0 : ch == 'G' ? 1 : 2)).ToArray();
    }

    /// <summary>Zapisuje kolor jednej diody strefy w ramce (diody poza gniazdem strefy są pomijane).</summary>
    public void Put(Span<byte> frame, int zone, int led, RgbColor c, ReadOnlySpan<byte> perm)
    {
        if (zone is < 0 or > 7 || led < 0 || led >= _size[zone]) return;
        PutRaw(frame, _start[zone] + led, c, perm);
    }

    /// <summary>Zapis według surowego numeru gniazda ramki (0..302) — tylko do testów układu.</summary>
    public static void PutRaw(Span<byte> frame, int slot, RgbColor c, ReadOnlySpan<byte> perm)
    {
        if (slot < 0 || slot >= FrameLeds) return;
        var o = slot * 3;
        for (var k = 0; k < 3; k++)
            frame[o + k] = perm[k] switch { 0 => c.R, 1 => c.G, _ => c.B };
    }

    /// <summary>
    /// Buduje ramkę 909 bajtów z logicznego paska (strefy sklejone wg <see cref="StripOrder"/>).
    /// Wszystko, czego pasek nie pokrywa (strefy wyłączone, diody ponad ustawioną liczbę), jest czarne.
    /// </summary>
    public void BuildFrame(ReadOnlySpan<RgbColor> strip, IReadOnlyList<RgbSegment> segments, ReadOnlySpan<byte> perm, Span<byte> frame, byte rgSwap = 0)
    {
        frame[..FrameBytes].Clear();
        foreach (var s in segments)
        {
            ReadOnlySpan<byte> p = perm.Length == 3 ? perm : ((rgSwap >> s.Zone) & 1) == 1 ? PermRgb : PermGrb;
            for (var i = 0; i < s.Count && s.Start + i < strip.Length; i++)
                Put(frame, s.Zone, i, strip[s.Start + i], p);
        }
    }
}
