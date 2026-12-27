using System.Management;
using RAMSPDToolkit.I2CSMBus;
using RAMSPDToolkit.I2CSMBus.Interop.PawnIO;
using RAMSPDToolkit.Windows.Driver;
using RAMSPDToolkit.Windows.Driver.Interfaces;

namespace SantanaPC.Sidecar;

/// <summary>Moduł RAM z potwierdzoną tożsamością: adres SMBus i bajty 0x43/0x44.</summary>
public sealed record DramModule(byte Address, byte Vendor, byte Model);

/// <summary>Efekt zapisywany w kontrolerze RGB modułu (20 bajtów strumienia 0x20).</summary>
public sealed record DramEffect(byte Mode, byte Speed, bool Custom, RgbColor Color1, RgbColor Color2);

/// <summary>Wynik zapisu efektu w pamięci modułu. Fatal = błąd I/O lub niezgodność — wyjście RAM trzeba zatrzymać.</summary>
public sealed record DramSaveResult(bool Ok, bool Fatal, string Message);

/// <summary>
/// Podświetlenie Corsair Vengeance RGB DDR5 (CMH…) przez SMBus Intel i801 i PawnIO (sterownik, który załadował już LHM).
/// To JEDYNE miejsce w programie, które pisze na SMBus.
///
/// BEZPIECZEŃSTWO — wszystkie transakcje przechodzą przez <see cref="Xfer"/>, a ona przez <see cref="Guard"/>:
///  • adresy wyłącznie 0x19 i 0x1B, a po identyfikacji tylko te, które ją przeszły (bez skanowania, bez „quick write”);
///  • odczyty (BYTE_DATA): 0x43, 0x44 (tożsamość), 0x30 (status, bit 3 = zajęty), 0x42 (CRC bufora);
///  • zapisy BYTE_DATA: 0x0B←0, 0x21←0, 0x20←bajt (tylko w trakcie strumienia efektu), 0x82←1/2 (tylko w zapisie efektu);
///  • zapisy BLOCK_DATA: 0x31 (32 B) i 0x32 (6 B) — kolory bezpośrednie;
///  • NIGDY 0x23 (przełączenie w bootloader) ani nic innego;
///  • każda transakcja wymaga trzymania HardwareService.Sync i mutexu Global\Access_SMBUS.HTP.Method (ten sam co HWiNFO,
///    RAMSPDToolkit/LHM; zob. <see cref="Enter"/>).
/// Protokół i źródła: notatka badawcza (SignalRGB Corsair_Dominator_Ram.js — sprawdzone na tym komputerze — oraz mapa
/// rejestrów OpenRGB, tylko fakty, bez kodu).
/// </summary>
public sealed class CorsairDram : IDisposable
{
    public static readonly byte[] AllowedAddresses = [0x19, 0x1B];
    public const int LedsPerDimm = 10;           // CMH = Vengeance RGB DDR5: 10 diod
    public const string ProductName = "Corsair Vengeance RGB DDR5";

    private const string MutexName = @"Global\Access_SMBUS.HTP.Method";
    private const int MutexWaitMs = 50;
    private const int FrameSyncWaitMs = 1000;     // blokada w procesie: odczyt czujników trzyma ją do ~0,4 s
    private const int SaveSyncWaitMs = 3000;

    // protokoły Linux I2C_SMBUS_* (moduł PawnIO SmbusI801)
    private const int ProtoByteData = 2;
    private const int ProtoBlockData = 5;

    // rejestry kontrolera RGB
    private const byte RegResetBuffer = 0x0B;
    private const byte RegSetBinaryData = 0x20;
    private const byte RegBinaryStart = 0x21;
    private const byte RegStatus = 0x30;
    private const byte RegColorBlock1 = 0x31;
    private const byte RegColorBlock2 = 0x32;
    private const byte RegChecksum = 0x42;
    private const byte RegVendor = 0x43;
    private const byte RegModel = 0x44;
    private const byte RegWriteConfig = 0x82;
    private const byte StatusBusy = 0x08;

    private const byte ExpectedVendor = 0x1B;     // Corsair DDR5 (Dominator / Vengeance RGB)
    private const byte ExpectedModel = 0x04;      // protokół blokowy — jedyny sprawdzony na tym komputerze

    private const int DirectLen = 38;             // [0x0C, 12 × RGB, CRC] jak SignalRGB
    private const int EffectLen = 20;

    // zapis w pamięci modułu (możliwy flash): najwyżej raz na 10 s i 20 razy na proces
    private const int CommitSpacingMs = 10_000;
    private const int MaxCommitsPerProcess = 20;
    private static readonly object CommitLock = new();
    private static long _lastCommitTicks = -1;
    private static int _commits;

    private static readonly object ModuleLock = new();
    private static IPawnIOModule? _sharedModule;

    private readonly IPawnIOModule _module;
    private readonly object _sync;
    private readonly Mutex _mutex;
    private readonly HashSet<byte> _confirmed = [];
    private readonly List<DramModule> _modules = [];
    private int _owner;           // wątek, który trzyma obie blokady (0 = nikt)
    private bool _identifying;
    private bool _effectArmed;
    private bool _commitArmed;
    private readonly byte[] _pkt = new byte[DirectLen];

    public IReadOnlyList<DramModule> Modules => _modules;
    public int CorsairPartsInWmi { get; private set; }
    public string BusInfo { get; private set; } = "";
    public bool? SpdWriteProtected { get; private set; }

    private CorsairDram(IPawnIOModule module, object sync)
    {
        _module = module;
        _sync = sync;
        _mutex = new Mutex(false, MutexName);
    }

    // ---------- tworzenie (tożsamość tylko do odczytu) ----------

    /// <summary>
    /// Sprawdza wszystko i zwraca gotowy obiekt albo komunikat po polsku. Tylko odczyty: WMI, ioctl_identity modułu PawnIO
    /// oraz rejestry 0x43/0x44 na 0x19 i 0x1B. <paramref name="log"/> — szczegóły dla narzędzia --diag-ram.
    /// </summary>
    public static CorsairDram? TryOpen(HardwareService? hw, out string? error, Action<string>? log = null)
    {
        error = null;
        if (hw == null) { error = "Moduł czujników jeszcze się uruchamia — spróbuj za chwilę."; return null; }
        if (hw.Mode != SidecarMode.Full) { error = "Wymaga pełnego trybu czujników (PawnIO)."; return null; }

        // 1. WMI: moduły CMH… (Vengeance RGB DDR5)
        var parts = WmiParts(log);
        var cmh = parts.Count(p => p.Part.StartsWith("CMH", StringComparison.OrdinalIgnoreCase));
        if (cmh == 0) { error = "Nie wykryto pamięci Corsair Vengeance RGB DDR5 (numer katalogowy CMH…)."; return null; }

        // 2. Moduł PawnIO SmbusI801 z tego samego sterownika, którego używa LHM do odczytu SPD.
        IPawnIOModule? module;
        try { module = SharedModule(log); }
        catch (Exception ex) { log?.Invoke($"PawnIO: {ex.GetType().Name}: {ex.Message}"); module = null; }
        if (module == null) { error = "PawnIO nie udostępnia magistrali SMBus (sterownik nie załadowany przez czujniki)."; return null; }

        // 3. Kontroler SMBus: musi być Intel i801.
        string bus;
        try
        {
            var o = new long[3];
            var st = module.Execute("ioctl_identity", new long[1], 1, o, 3, out _);
            if (st != 0) { error = $"Moduł SMBus nie odpowiada (status 0x{st:X8})."; return null; }
            var name = (o[0] & 0xFFFFFFFF) == 0x31303869; // 'i','8','0','1' od najmłodszego bajtu
            var vid = o[2] & 0xFFFF;
            var did = (o[2] >> 16) & 0xFFFF;
            bus = $"i801={name} I/O=0x{o[1]:X4} PCI {vid:X4}:{did:X4}";
            log?.Invoke($"Kontroler SMBus: {bus}");
            if (!name || vid != 0x8086) { error = "Obsługiwany jest tylko kontroler SMBus Intel (i801)."; return null; }
        }
        catch (Exception ex) { error = $"Odczyt kontrolera SMBus nieudany: {ex.Message}"; return null; }

        var d = new CorsairDram(module, hw.Sync) { CorsairPartsInWmi = cmh, BusInfo = bus };
        try { d.SpdWriteProtected = SMBusManager.RegisteredSMBuses.FirstOrDefault()?.HasSPDWriteProtection; } catch { }
        log?.Invoke($"Ochrona zapisu SPD (SPD_WD): {(d.SpdWriteProtected is { } wp ? (wp ? "włączona" : "WYŁĄCZONA") : "nieznana")}");

        // 4. Tożsamość na 0x19 i 0x1B (2 z 3 zgodnych odczytów, 10 ms odstępu).
        try
        {
            d._identifying = true;
            foreach (var addr in AllowedAddresses)
            {
                var vendor = d.Vote(addr, RegVendor, log);
                var model = vendor == ExpectedVendor ? d.Vote(addr, RegModel, log) : null;
                log?.Invoke($"0x{addr:X2}: 0x43={(vendor is { } v ? $"0x{v:X2}" : "—")} 0x44={(model is { } m ? $"0x{m:X2}" : "—")}");
                if (vendor == ExpectedVendor && model == ExpectedModel) d._modules.Add(new DramModule(addr, vendor.Value, model.Value));
            }
        }
        catch (TimeoutException) { d.Dispose(); error = BusyText; return null; }
        catch (Exception ex) { d.Dispose(); error = $"Odczyt tożsamości RAM nieudany: {ex.Message}"; return null; }
        finally { d._identifying = false; }

        if (d._modules.Count == 0) { d.Dispose(); error = "Kontrolery RGB pamięci nie odpowiedziały (0x19/0x1B)."; return null; }
        if (d._modules.Count > cmh) { d.Dispose(); error = "Liczba kontrolerów RGB nie zgadza się z modułami Corsair w systemie — wstrzymane dla bezpieczeństwa."; return null; }
        foreach (var m in d._modules) d._confirmed.Add(m.Address);
        return d;
    }

    public const string BusyText = "Magistrala SMBus jest zajęta przez inny program (np. SignalRGB, iCUE, HWiNFO). Zamknij go i spróbuj ponownie.";

    private static IPawnIOModule? SharedModule(Action<string>? log)
    {
        lock (ModuleLock)
        {
            if (_sharedModule != null) return _sharedModule;
            var drv = DriverManager.Driver;
            log?.Invoke($"DriverManager.Driver: {drv?.GetType().FullName ?? "null"} otwarty={(drv?.IsOpen.ToString() ?? "—")}");
            if (drv is not IPawnIODriver pawn || !drv.IsOpen) return null;
            _sharedModule = pawn.LoadModule(PawnIOSMBusIdentifier.I801);
            return _sharedModule;
        }
    }

    private static List<(string Part, string Maker)> WmiParts(Action<string>? log)
    {
        var list = new List<(string, string)>();
        try
        {
            using var s = new ManagementObjectSearcher("SELECT PartNumber, Manufacturer, DeviceLocator FROM Win32_PhysicalMemory");
            foreach (var o in s.Get())
            {
                using (o)
                {
                    var part = (o["PartNumber"] as string ?? "").Trim();
                    var maker = (o["Manufacturer"] as string ?? "").Trim();
                    log?.Invoke($"WMI: {o["DeviceLocator"]} {maker} {part}");
                    list.Add((part, maker));
                }
            }
        }
        catch (Exception ex) { log?.Invoke($"WMI: {ex.Message}"); }
        return list;
    }

    /// <summary>Głosowanie 2 z 3 odczytów (null = brak zgodności albo brak urządzenia).</summary>
    private byte? Vote(byte addr, byte reg, Action<string>? log)
    {
        var got = new List<byte>();
        for (var i = 0; i < 3; i++)
        {
            if (i > 0) Thread.Sleep(10);
            if (!Enter(FrameSyncWaitMs)) throw new TimeoutException();
            try { got.Add(ReadByte(addr, reg)); }
            catch (IOException ex) { log?.Invoke($"0x{addr:X2} rej. 0x{reg:X2}: {ex.Message}"); }
            finally { Exit(); }
            var best = got.GroupBy(x => x).FirstOrDefault(g => g.Count() >= 2);
            if (best != null) return best.Key;
        }
        return null;
    }

    // ---------- kolory bezpośrednie ----------

    /// <summary>
    /// Ramka kolorów dla wszystkich modułów (kolejność jak <see cref="Modules"/>, po 10 diod). false = magistrala zajęta,
    /// ramka pominięta (bez kolejkowania). Wyjątek = błąd I/O.
    /// </summary>
    public bool WriteColors(IReadOnlyList<RgbColor[]> perModule)
    {
        if (!Enter(FrameSyncWaitMs)) return false;
        try
        {
            for (var m = 0; m < _modules.Count; m++)
            {
                var leds = m < perModule.Count ? perModule[m] : [];
                Array.Clear(_pkt);
                _pkt[0] = 0x0C;
                for (var i = 0; i < LedsPerDimm; i++)
                {
                    var c = i < leds.Length ? leds[i] : RgbColor.Black;
                    _pkt[1 + i * 3] = c.R; _pkt[2 + i * 3] = c.G; _pkt[3 + i * 3] = c.B;
                }
                _pkt[DirectLen - 1] = Crc8(_pkt.AsSpan(0, DirectLen - 1));
                var a = _modules[m].Address;
                WriteBlock(a, RegColorBlock1, _pkt.AsSpan(0, 32));
                Thread.Sleep(1);
                WriteBlock(a, RegColorBlock2, _pkt.AsSpan(32, 6));
            }
            return true;
        }
        finally { Exit(); }
    }

    // ---------- efekt zapisany w module ----------

    public static byte[] BuildEffect(DramEffect e)
    {
        var b = new byte[EffectLen];
        b[0] = e.Mode;
        b[1] = Math.Min(e.Speed, (byte)2);
        b[2] = e.Custom ? (byte)1 : (byte)0;
        b[3] = 0; // kierunek
        b[4] = e.Color1.R; b[5] = e.Color1.G; b[6] = e.Color1.B; b[7] = 0xFF;
        b[8] = e.Color2.R; b[9] = e.Color2.G; b[10] = e.Color2.B; b[11] = 0xFF;
        return b;
    }

    /// <summary>
    /// Zapis efektu we wszystkich modułach: najpierw strumień efektu i porównanie CRC (0x42) na KAŻDYM module,
    /// dopiero gdy wszystkie się zgadzają — 0x82←1 i czekanie na bit zajętości 0x30. Bez zgody CRC nic nie jest utrwalane.
    /// </summary>
    public DramSaveResult SaveEffect(DramEffect effect)
    {
        lock (CommitLock)
        {
            var now = Environment.TickCount64;
            if (_commits >= MaxCommitsPerProcess) return new(false, false, "Limit zapisów w pamięci RAM w tej sesji został wyczerpany. Uruchom aplikację ponownie.");
            if (_lastCommitTicks >= 0 && now - _lastCommitTicks < CommitSpacingMs) return new(false, false, "Odczekaj 10 sekund przed kolejnym zapisem w pamięci RAM.");
        }
        var bytes = BuildEffect(effect);
        var crc = Crc8(bytes);
        if (!Enter(SaveSyncWaitMs)) return new(false, false, BusyText);
        var committed = false;
        try
        {
            foreach (var m in _modules)
            {
                if (!WaitIdle(m.Address, 5)) return new(false, true, $"Kontroler RGB modułu 0x{m.Address:X2} jest zajęty — nic nie zapisano.");
                _effectArmed = true;
                WriteByte(m.Address, RegResetBuffer, 0x00);
                WriteByte(m.Address, RegBinaryStart, 0x00);
                foreach (var b in bytes) WriteByte(m.Address, RegSetBinaryData, b);
                _effectArmed = false;
                var dev = ReadByte(m.Address, RegChecksum);
                if (dev != crc) return new(false, true, $"Suma kontrolna modułu 0x{m.Address:X2} się nie zgadza (0x{dev:X2} ≠ 0x{crc:X2}) — nic nie zapisano.");
            }
            foreach (var m in _modules)
            {
                _commitArmed = true;
                WriteByte(m.Address, RegWriteConfig, 0x01);
                _commitArmed = false;
                committed = true;
                if (!WaitIdle(m.Address, 20)) return new(false, true, $"Moduł 0x{m.Address:X2} nie potwierdził zapisu.");
                Thread.Sleep(15);
            }
            // Tryb stały (0x10, kolory własne) bierze kolor NIE z efektu, tylko z osobnej tablicy kolorów diod
            // (bufor 2: 4 bajty na diodę R,G,B,0xFF, bez nagłówka). Bez niej moduł świeci na biało — sprawdzone 2026-12-27.
            // Ta sama zasada: zapis do bufora → CRC z 0x42 → dopiero przy zgodności 0x82←2.
            if (effect.Mode == 0x10 && effect.Custom)
            {
                var colors = new byte[LedsPerDimm * 4];
                for (var i = 0; i < LedsPerDimm; i++)
                {
                    colors[i * 4] = effect.Color1.R; colors[i * 4 + 1] = effect.Color1.G; colors[i * 4 + 2] = effect.Color1.B; colors[i * 4 + 3] = 0xFF;
                }
                var ccrc = Crc8(colors);
                foreach (var m in _modules)
                {
                    if (!WaitIdle(m.Address, 5)) return new(false, true, $"Kontroler RGB modułu 0x{m.Address:X2} jest zajęty — kolor nie został zapisany.");
                    _effectArmed = true;
                    WriteByte(m.Address, RegResetBuffer, 0x00);
                    WriteByte(m.Address, RegBinaryStart, 0x00);
                    foreach (var b in colors) WriteByte(m.Address, RegSetBinaryData, b);
                    _effectArmed = false;
                    var dev = ReadByte(m.Address, RegChecksum);
                    if (dev != ccrc) return new(false, true, $"Suma kontrolna kolorów modułu 0x{m.Address:X2} się nie zgadza (0x{dev:X2} ≠ 0x{ccrc:X2}) — kolor nie został zapisany.");
                }
                foreach (var m in _modules)
                {
                    _commitArmed = true;
                    WriteByte(m.Address, RegWriteConfig, 0x02);
                    _commitArmed = false;
                    if (!WaitIdle(m.Address, 20)) return new(false, true, $"Moduł 0x{m.Address:X2} nie potwierdził zapisu koloru.");
                    Thread.Sleep(15);
                }
            }
            return new(true, false, _modules.Count == 1 ? "Zapisano w pamięci RAM (1 moduł)." : $"Zapisano w pamięci RAM ({_modules.Count} moduły).");
        }
        catch (Exception ex) { return new(false, true, $"Błąd zapisu w pamięci RAM: {ex.Message}"); }
        finally
        {
            _effectArmed = _commitArmed = false;
            Exit();
            if (committed) lock (CommitLock) { _commits++; _lastCommitTicks = Environment.TickCount64; }
        }
    }

    /// <summary>Czeka, aż bit 3 rejestru 0x30 zgaśnie (co 10 ms, najwyżej <paramref name="polls"/> razy).</summary>
    /// <summary>Moduły, które nie odpowiadają na odczyt 0x30 (NACK). Na CMH32GX5M2B6000Z30 / model 0x04 sprawdzone 2026-12-27.</summary>
    private readonly HashSet<byte> _noStatus = new();
    private const int NoStatusDelayMs = 40;

    private bool WaitIdle(byte addr, int polls)
    {
        if (_noStatus.Contains(addr)) { Thread.Sleep(NoStatusDelayMs); return true; }
        for (var i = 0; i < polls; i++)
        {
            byte st;
            try { st = ReadByte(addr, RegStatus); }
            catch (IOException) when (i == 0)
            {
                // Rejestr stanu nieobsługiwany (urządzenie nie potwierdza odczytu). Nie jest to błąd zapisu:
                // zamiast odpytywania czekamy stały czas. Ochrona przed utrwaleniem złych danych zostaje — CRC z 0x42.
                _noStatus.Add(addr);
                Thread.Sleep(NoStatusDelayMs);
                return true;
            }
            if ((st & StatusBusy) == 0) return true;
            Thread.Sleep(10);
        }
        return false;
    }

    /// <summary>
    /// Jednorazowy zapis stałego koloru (polecenie ramSaveStatic / --diag-ram-save): otwarcie, zapis, zamknięcie.
    /// </summary>
    public static DramSaveResult SaveStaticOnce(HardwareService? hw, RgbColor color, Action<string>? log = null)
    {
        using var d = TryOpen(hw, out var err, log);
        if (d == null) return new(false, true, err ?? "Pamięć RAM niedostępna.");
        return d.SaveEffect(StaticEffect(color));
    }

    public static DramEffect StaticEffect(RgbColor c) => new(0x10, 0, true, c, c);

    // ---------- CRC-8 (wielomian 0x07, start 0, bez odbicia) — ta sama suma co SMBus PEC, ale w danych ----------

    public static byte Crc8(ReadOnlySpan<byte> data)
    {
        byte crc = 0;
        foreach (var b in data)
        {
            crc ^= b;
            for (var i = 0; i < 8; i++) crc = (byte)((crc & 0x80) != 0 ? (crc << 1) ^ 0x07 : crc << 1);
        }
        return crc;
    }

    // ---------- blokady ----------

    /// <summary>Kolejność jak w odczycie czujników (Sync, potem mutex w RAMSPDToolkit), żeby nie było zakleszczenia.</summary>
    private bool Enter(int syncWaitMs)
    {
        if (!Monitor.TryEnter(_sync, syncWaitMs)) return false;
        bool got;
        try { got = _mutex.WaitOne(MutexWaitMs); }
        catch (AbandonedMutexException) { got = true; }
        catch { got = false; }
        if (!got) { Monitor.Exit(_sync); return false; }
        _owner = Environment.CurrentManagedThreadId;
        return true;
    }

    private void Exit()
    {
        _owner = 0;
        try { _mutex.ReleaseMutex(); } catch { }
        Monitor.Exit(_sync);
    }

    // ---------- najniższy poziom ----------

    private byte ReadByte(byte addr, byte reg) => Xfer(addr, true, reg, ProtoByteData, []);
    private void WriteByte(byte addr, byte reg, byte v) => Xfer(addr, false, reg, ProtoByteData, [v]);
    private void WriteBlock(byte addr, byte reg, ReadOnlySpan<byte> data) => Xfer(addr, false, reg, ProtoBlockData, data);

    /// <summary>Biała lista. Wszystko spoza niej to błąd programu — wyjątek, nic nie wychodzi na magistralę.</summary>
    private void Guard(byte addr, bool read, byte reg, int proto, ReadOnlySpan<byte> data)
    {
        if (Array.IndexOf(AllowedAddresses, addr) < 0) throw new InvalidOperationException($"Zablokowany adres SMBus 0x{addr:X2}.");
        if (_owner != Environment.CurrentManagedThreadId) throw new InvalidOperationException("Transakcja SMBus bez blokady.");
        if (_identifying)
        {
            if (!(read && proto == ProtoByteData && reg is RegVendor or RegModel)) throw new InvalidOperationException("Podczas identyfikacji dozwolone są tylko odczyty 0x43/0x44.");
            return;
        }
        if (!_confirmed.Contains(addr)) throw new InvalidOperationException($"Adres 0x{addr:X2} nie przeszedł identyfikacji.");
        if (read)
        {
            if (proto != ProtoByteData || reg is not (RegVendor or RegModel or RegStatus or RegChecksum))
                throw new InvalidOperationException($"Zablokowany odczyt 0x{reg:X2}.");
            return;
        }
        var ok = proto switch
        {
            ProtoByteData when data.Length == 1 => reg switch
            {
                RegResetBuffer or RegBinaryStart => _effectArmed && data[0] == 0x00,
                RegSetBinaryData => _effectArmed,
                RegWriteConfig => _commitArmed && data[0] is 0x01 or 0x02,
                _ => false, // m.in. 0x23 (bootloader) — nigdy
            },
            ProtoBlockData => (reg == RegColorBlock1 && data.Length == 32) || (reg == RegColorBlock2 && data.Length == 6),
            _ => false,
        };
        if (!ok) throw new InvalidOperationException($"Zablokowany zapis SMBus 0x{addr:X2} rej. 0x{reg:X2}.");
    }

    /// <summary>JEDYNE miejsce, które wywołuje ioctl_smbus_xfer.</summary>
    private byte Xfer(byte addr, bool read, byte reg, int proto, ReadOnlySpan<byte> data)
    {
        Guard(addr, read, reg, proto, data);
        long[] inBuf;
        if (proto == ProtoBlockData)
        {
            // in[4..8] = 33 bajty little-endian: [długość, dane...]
            inBuf = new long[9];
            Span<byte> raw = stackalloc byte[40];
            raw.Clear();
            raw[0] = (byte)data.Length;
            data.CopyTo(raw[1..]);
            for (var k = 0; k <= data.Length; k++) inBuf[4 + k / 8] |= (long)raw[k] << (8 * (k % 8));
        }
        else
        {
            inBuf = new long[5];
            inBuf[4] = read ? 0 : data[0];
        }
        inBuf[0] = addr;
        inBuf[1] = read ? 1 : 0;
        inBuf[2] = reg;
        inBuf[3] = proto;
        var outBuf = new long[1];
        var st = _module.Execute("ioctl_smbus_xfer", inBuf, (uint)inBuf.Length, outBuf, read ? 1u : 0u, out _);
        if (st != 0) throw new IOException($"SMBus 0x{addr:X2} rej. 0x{reg:X2}: status 0x{st:X8}");
        return read ? (byte)(outBuf[0] & 0xFF) : (byte)0;
    }

    public void Dispose()
    {
        try { _mutex.Dispose(); } catch { }
    }
}
