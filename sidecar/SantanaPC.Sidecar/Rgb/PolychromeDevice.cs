using HidSharp;

namespace SantanaPC.Sidecar;

/// <summary>Stan strefy odczytany komendą 0x11 (surowe bajty — do przywrócenia dokładnie tego, co było).</summary>
public readonly record struct ZoneSnapshot(int Zone, byte Mode, byte C0, byte C1, byte C2, byte Speed);

/// <summary>
/// Kontroler ASRock Polychrome USB (HID 26CE:01A2) — niski poziom.
///
/// Ramka: raport wyjściowy 65 B ([0] = ID raportu 0x00, [1] = komenda), po każdym zapisie odczyt odpowiedzi
/// (limit 1 s). Przed komendą opróżniamy zaległe raporty wejściowe (inne programy z otwartym uchwytem też
/// dostają kopie), a odpowiedź dopasowujemy po powtórzonym bajcie komendy: [1] gdy bufor zawiera ID raportu
/// (HidSharp na Windows), [0] gdy ID zostało obcięte. Dane odpowiedzi leżą 4 bajty za bajtem komendy.
///
/// BEZPIECZEŃSTWO: jedyne miejsce, które pisze do urządzenia, to <see cref="Transact"/>, a ono przepuszcza tylko
/// białą listę (<see cref="Guard"/>): 0x10 (tryby 0x00–0x0F dla obecnych stref albo ramki 0xE3/0xE4),
/// 0x11 (obecne strefy), 0x12 (tylko z <see cref="Commit"/>), 0x14 (cfg 1–3). Komend 0x15 (zapis konfiguracji)
/// i 0xA4 nie da się wysłać.
/// </summary>
public sealed class PolychromeDevice : IDisposable
{
    public const int Vid = 0x26CE;
    public const int Pid = 0x01A2;
    public const string ProductName = "ASRock Polychrome USB";

    public const byte CfgPresent = 0x01;
    public const byte CfgLedCount = 0x02;
    public const byte CfgRgSwap = 0x03;

    private const byte CmdSetZone = 0x10;
    private const byte CmdReadZone = 0x11;
    private const byte CmdCommit = 0x12;
    private const byte CmdReadConfig = 0x14;
    private const byte DirectFirst = 0xE3;
    private const byte DirectNext = 0xE4;
    private const int PacketLen = 65;
    private const int ResponseTimeoutMs = 1000;
    private const int MaxResponseReads = 3;
    private const int FirstPacketLeds = 18;   // E3: kolory od [9]
    private const int NextPacketLeds = 19;    // E4: kolory od [5]
    private const int NextPackets = 15;

    private readonly HidStream _stream;
    private readonly byte[] _out;
    private readonly byte[] _in;
    private readonly byte[] _pkt = new byte[PacketLen];
    private readonly int _drainTimeoutMs;
    private byte _zoneMask;          // strefy, do których wolno pisać/czytać (z cfg 0x01, ewentualnie zawężone)
    private bool _maskKnown;
    private bool _commitArmed;

    public string DevicePath { get; }
    public int OutputLength => _out.Length;
    public int InputLength => _in.Length;
    /// <summary>Czy kontroler odpowiada na pakiety ramek per-LED (null = jeszcze nie wiadomo). SignalRGB ich nie czyta.</summary>
    public bool? DirectAck { get; private set; }
    /// <summary>Ostatnia surowa odpowiedź (do narzędzia --diag-rgb).</summary>
    public byte[] LastResponse { get; private set; } = [];
    public int LastEchoIndex { get; private set; } = -1;

    private PolychromeDevice(HidDevice dev, HidStream stream)
    {
        DevicePath = dev.DevicePath;
        _stream = stream;
        _out = new byte[Math.Max(PacketLen, dev.GetMaxOutputReportLength())];
        _in = new byte[Math.Max(PacketLen, dev.GetMaxInputReportLength())];
        _stream.WriteTimeout = ResponseTimeoutMs;
        // Opróżnianie bufora: odczyt bez czekania. Jeśli HidSharp nie przyjmie 0, 1 ms.
        try { _stream.ReadTimeout = 0; _drainTimeoutMs = 0; }
        catch { _drainTimeoutMs = 1; }
    }

    /// <summary>Szuka i otwiera (współdzielnie) kontroler. null = nie ma go w systemie.</summary>
    public static PolychromeDevice? Open()
    {
        var dev = DeviceList.Local.GetHidDevices(Vid, Pid).FirstOrDefault(d =>
        {
            try { return d.GetMaxOutputReportLength() >= PacketLen && d.GetMaxInputReportLength() > 0; }
            catch { return false; }
        });
        if (dev == null) return null;
        var cfg = new OpenConfiguration();
        cfg.SetOption(OpenOption.Exclusive, false); // inne programy mogą mieć uchwyt (Windows HID i tak jest współdzielony)
        if (!dev.TryOpen(cfg, out var stream))
            throw new IOException("Urządzenie jest zajęte albo brak dostępu.");
        try { return new PolychromeDevice(dev, stream); }
        catch { stream.Dispose(); throw; }
    }

    // ---------- komendy ----------

    /// <summary>Odczyt tablicy konfiguracji (cfg 1 = maska stref, 2 = liczby diod, 3 = zamiana R/G). Zwraca 12 bajtów danych.</summary>
    public byte[] ReadConfig(byte cfg)
    {
        Clear();
        _pkt[1] = CmdReadConfig;
        _pkt[3] = cfg;
        var (buf, c) = Transact(true);
        var data = Data(buf, c, 12);
        if (cfg == CfgPresent) { _zoneMask = data[0]; _maskKnown = true; }
        return data;
    }

    /// <summary>Zawęża zbiór stref, do których wolno wysyłać 0x10/0x11 (nigdy nie rozszerza ponad cfg 0x01).</summary>
    public void RestrictZones(IEnumerable<int> zones)
    {
        byte m = 0;
        foreach (var z in zones) if (z is >= 0 and < 8) m |= (byte)(1 << z);
        _zoneMask &= m;
    }

    public ZoneSnapshot ReadZone(int zone)
    {
        Clear();
        _pkt[1] = CmdReadZone;
        _pkt[3] = (byte)zone;
        var (buf, c) = Transact(true);
        var d = Data(buf, c, 5); // tryb, 3 bajty koloru, prędkość (surowo, jak na kablu)
        return new ZoneSnapshot(zone, d[0], d[1], d[2], d[3], d[4]);
    }

    /// <summary>Efekt sprzętowy strefy. Kolor: 3 bajty już w kolejności kabla. Może trafiać do pamięci flash — nie w pętli!</summary>
    public void WriteZone(int zone, byte mode, byte c0, byte c1, byte c2, byte speed)
    {
        Clear();
        _pkt[1] = CmdSetZone;
        _pkt[3] = (byte)zone;
        _pkt[4] = mode;
        _pkt[5] = c0; _pkt[6] = c1; _pkt[7] = c2;
        _pkt[8] = speed;
        _pkt[9] = 0xFF;
        _pkt[16] = 0x00; // „allzone” = tylko ta strefa
        Transact(true);
    }

    public void WriteZone(ZoneSnapshot s) => WriteZone(s.Zone, s.Mode, s.C0, s.C1, s.C2, s.Speed);

    /// <summary>Utrwalenie w płycie (0x12). Tylko na wyraźne polecenie użytkownika („Zapisz w płycie”).</summary>
    public void Commit()
    {
        Clear();
        _pkt[1] = CmdCommit;
        _commitArmed = true;
        try { Transact(true); }
        finally { _commitArmed = false; }
    }

    /// <summary>Ramka per-LED: 909 bajtów (303 diody) → pakiet E3 (18 diod) + 15 × E4 (19 diod). Bajt [64] = 0.</summary>
    public void WriteDirect(ReadOnlySpan<byte> frame)
    {
        if (frame.Length < RgbLayout.FrameBytes) throw new ArgumentException("Ramka musi mieć 909 bajtów.");
        var pos = 0;
        for (var p = 0; p <= NextPackets; p++)
        {
            Clear();
            _pkt[1] = CmdSetZone;
            _pkt[3] = 0xFF;
            int at, n;
            if (p == 0)
            {
                _pkt[4] = DirectFirst;
                _pkt[7] = RgbLayout.FrameLeds & 0xFF;        // 0x2F
                _pkt[8] = (RgbLayout.FrameLeds >> 8) & 0xFF; // 0x01
                at = 9; n = FirstPacketLeds * 3;
            }
            else { _pkt[4] = DirectNext; at = 5; n = NextPacketLeds * 3; }
            frame.Slice(pos, n).CopyTo(_pkt.AsSpan(at, n));
            pos += n;
            if (DirectAck == null)
            {
                // Pierwszy pakiet ramki w tej sesji: sprawdzamy, czy kontroler w ogóle odpowiada na ramki.
                try { Transact(true); DirectAck = true; }
                catch (TimeoutException) { DirectAck = false; }
            }
            // Dalej NIE czekamy na odpowiedzi ramek (jak SignalRGB): czekanie na każdy z 16 pakietów dawało tylko ~10 kl./s
            // (test na B760 Pro RS 2026-12-27). Zapis HID i tak blokuje do wysłania pakietu, a zaległe odpowiedzi
            // zbiera Drain() przed każdym pakietem. Komendy stref i konfiguracji nadal czekają na odpowiedź.
            else Transact(false);
        }
    }

    // ---------- najniższy poziom ----------

    private void Clear() => Array.Clear(_pkt);

    private static byte[] Data(byte[] buf, int echo, int count)
    {
        var d = new byte[count];
        var from = echo + 4;
        for (var i = 0; i < count && from + i < buf.Length; i++) d[i] = buf[from + i];
        return d;
    }

    /// <summary>Biała lista. Wszystko spoza niej to błąd programu — wyjątek, nic nie wychodzi do urządzenia.</summary>
    private void Guard(ReadOnlySpan<byte> p)
    {
        if (p.Length != PacketLen || p[0] != 0x00) throw new InvalidOperationException("Nieprawidłowy pakiet RGB.");
        switch (p[1])
        {
            case CmdReadConfig:
                if (p[3] is not (CfgPresent or CfgLedCount or CfgRgSwap)) throw new InvalidOperationException("Niedozwolona tablica konfiguracji.");
                break;
            case CmdReadZone:
                RequireZone(p[3]);
                break;
            case CmdCommit:
                if (!_commitArmed) throw new InvalidOperationException("Zapis w płycie tylko na polecenie użytkownika.");
                break;
            case CmdSetZone:
                if (p[3] == 0xFF)
                {
                    if (p[4] is not (DirectFirst or DirectNext)) throw new InvalidOperationException("Niedozwolona podkomenda ramki.");
                }
                else
                {
                    RequireZone(p[3]);
                    if (p[4] > 0x0F) throw new InvalidOperationException("Niedozwolony tryb strefy.");
                }
                break;
            default:
                // m.in. 0x15 (zapis konfiguracji kontrolera) i 0xA4 — zablokowane na stałe.
                throw new InvalidOperationException($"Zablokowana komenda 0x{p[1]:X2}.");
        }
    }

    private void RequireZone(byte zone)
    {
        if (!_maskKnown || zone > 7 || ((_zoneMask >> zone) & 1) == 0)
            throw new InvalidOperationException($"Strefa {zone} nie jest obecna.");
    }

    /// <summary>JEDYNE miejsce zapisu do urządzenia: kontrola białej listy → opróżnienie wejścia → zapis 65 B → odczyt odpowiedzi.</summary>
    private (byte[] Buf, int Echo) Transact(bool expectResponse)
    {
        Guard(_pkt);
        var cmd = _pkt[1];
        Drain();
        Array.Clear(_out);
        _pkt.CopyTo(_out, 0);
        _stream.Write(_out, 0, _out.Length);
        if (!expectResponse) return (_in, -1);

        _stream.ReadTimeout = ResponseTimeoutMs;
        for (var i = 0; i < MaxResponseReads; i++)
        {
            var n = _stream.Read(_in, 0, _in.Length); // TimeoutException po 1 s
            // Sprawdzone na B760 Pro RS (2026-12-27): odpowiedź NIE powtarza komendy. Bajt [1] = 0x00,
            // a [4] powtarza numer tablicy (0x14) albo strefy (0x11); dane od [5]. Na 0x10 przychodzi [4]=0x07.
            // Raport ID zostaje w buforze (HidSharp), więc „echo” = 1 i dane = echo + 4.
            var echo = n >= 6 && _in[0] == 0x00 && (cmd is CmdReadConfig or CmdReadZone ? _in[4] == _pkt[3] : true) ? 1 : -1;
            if (echo < 0) continue; // cudza albo spóźniona odpowiedź
            LastResponse = _in.AsSpan(0, n).ToArray();
            LastEchoIndex = echo;
            return (LastResponse, echo);
        }
        throw new IOException($"Brak pasującej odpowiedzi na komendę 0x{cmd:X2}.");
    }

    private void Drain()
    {
        _stream.ReadTimeout = _drainTimeoutMs;
        for (var i = 0; i < 32; i++)
        {
            try { if (_stream.Read(_in, 0, _in.Length) <= 0) break; }
            catch (TimeoutException) { break; }
        }
    }

    public void Dispose()
    {
        try { _stream.Dispose(); } catch { }
    }
}
