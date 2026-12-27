# Protokół sidecar ↔ Electron (wersja 9)

Transport: **Named Pipe** `\\.\pipe\santanapc-<uuid>` (nazwa losowa przy każdym uruchomieniu).
Kodowanie: UTF-8, **JSON Lines** (jeden obiekt JSON na linię, zakończony `\n`). Nazwy pól camelCase.

Pipe tworzy sidecar (`NamedPipeServerStreamAcl`, 1 instancja, `FirstPipeInstance`) z ACL:
bieżący użytkownik (FullControl) + Interactive (ReadWrite). Dzięki temu nieuprzywilejowany Electron
połączy się z sidecarem uruchomionym jako administrator.

## Uruchomienie sidecara

```
SantanaPC.Sidecar.exe --mode safe|full --pipe <nazwa> --token <hex> --parent <pid Electrona> [--interval 1000]
```

- `--parent`: sidecar kończy pracę, gdy ten proces zniknie (zabezpieczenie przed „sierotą”).
- `--stdio`: zamiast pipe używa stdin/stdout (testy ręczne). `--once`: jedna próbka i koniec.
- Tryb **safe** (Anti-Cheat): LHM tylko GPU, dyski, sieć, kontrolery, zasilacz + liczniki Windows (PDH) dla CPU i RAM.
  Bez sterownika jądra.
- Tryb **full**: dodatkowo grupy CPU, Motherboard i Memory LHM, które używają sterownika **PawnIO**.

## Electron → sidecar

| Komenda | Pola | Opis |
|---|---|---|
| `auth` | `token` | **Musi być pierwszą linią**, w ciągu 30 s. Zły token → rozłączenie i koniec procesu. |
| `setInterval` | `ms` (250–10000) | Zmiana częstotliwości próbek. |
| `shutdown` | — | Grzeczne zamknięcie (w etapie 4: najpierw przywrócenie sterowania wentylatorami BIOS). |

## Sidecar → Electron

### `hello` (raz, po autoryzacji)
```json
{"type":"hello","protocol":1,"version":"0.1.0","pid":1234,"mode":"safe","isAdmin":true,
 "pawnIo":{"installed":true,"version":"2.2.0.0","running":true},
 "antiCheat":[{"id":"vgk","product":"Riot Vanguard","kind":"driver","running":true}],
 "cpuName":"Intel(R) Core(TM) i5-14600K","os":"Windows 11 Pro 26H2 (build 26300.9974)",
 "enabledGroups":["gpu","storage","network","controller","psu","cpu (Windows PDH)","memory (Windows)"]}
```
Electron sprawdza `protocol`; niezgodność → błąd „Niezgodna wersja sidecara”.

### `snapshot` (co `interval` ms)
```json
{"type":"snapshot","seq":42,"t":1765470000000,"elapsedMs":98.4,
 "hardware":[{"id":"/gpu-nvidia/0","name":"NVIDIA GeForce RTX 4070 SUPER","type":"GpuNvidia","parent":null,"source":"lhm",
   "sensors":[{"id":"/gpu-nvidia/0/temperature/0","name":"GPU Core","type":"Temperature","value":47,"min":44,"max":52}]}]}
```
- `type` urządzenia i czujnika = nazwy enumów LibreHardwareMonitor (`HardwareType`, `SensorType`).
- `source`: `lhm` albo `windows` (liczniki PDH / GlobalMemoryStatusEx; id zaczyna się od `/safe/`).
- `value`/`min`/`max` zaokrąglone do 3 miejsc; `null`, gdy brak odczytu.
- Podurządzenia (np. SuperIO płyty głównej) mają `parent` = id urządzenia nadrzędnego.
- Filtrowane są wirtualne adaptery sieciowe (QoS, WFP, Wi-Fi Direct, debuger jądra).

### `log`
```json
{"type":"log","level":"info|warn|error|fatal","message":"Czujniki gotowe po 471 ms."}
```

### `snapshot.signals` (od v2)
```json
{"cpuUtility":25.3,"cpuPerformancePct":129.8,"cpuBaseMHz":3500,"cpuEffectiveMHz":4543,"cpuPerformanceLimitPct":100,
 "gpu":[{"name":"NVIDIA GeForce RTX 4070 SUPER","reasons":1}]}
```
- Liczniki Windows PDH w **obu** trybach: `% Processor Performance` (≥100 = turbo), `% Performance Limit` (100 = brak ograniczenia).
- `gpu[].reasons`: maska NVML `nvmlClocksEventReasons` (0x1 bezczynność, 0x4 limit mocy, 0x8 HW slowdown, 0x20 SW thermal, 0x40 HW thermal, 0x80 power brake).

### `disks` (od v2; po starcie, co 5 min i po `refreshDisks`)
Surowe dane SMART/NVMe bez numeru seryjnego. Pola w `app/src/shared/protocol.ts` (`Disk`). Ocenę robi `shared/disks.ts`.
Bez administratora lista jest pusta.

### Zrzuty pamięci (od v3, sidecar musi mieć administratora)
- `{"cmd":"listDumps"}` → `{"type":"dumps","dumps":[…],"error":null}`. Źródła: `Minidump\*.dmp`, `MEMORY.DMP`, `LiveKernelReports\**`, `ProgramData\Microsoft\Windows\WER\Report{Queue,Archive}\Kernel_*\*.dmp`. Nagłówek PAGEDU64: kod 0x38, parametry 0x40–0x58, typ 0xF98, czas 0xFA8.
- `{"cmd":"analyzeDump","path":…,"cdb":…,"symbols":…,"sid":…}` → `{"type":"dumpAnalysis","analysis":{…}}`. Tylko dla ścieżek z listy powyżej. Limit to 6 min. Dozwolone debuggery (`DebuggerPath.cs`): `cdb.exe` z `Program Files*\Windows Kits` oraz alias `…\AppData\Local\Microsoft\WindowsApps\cdbX64.exe`, o ile naprawdę wskazuje na paczkę Microsoft.WinDbg. `ok=true` wymaga kodu wyjścia 0, sekcji „Bugcheck Analysis” i kodu, bucketu albo symbolu.
- Tryb awaryjny (od v7): gdy Windows nie pozwala uruchomić aliasu jako administrator, `analysis.dumpCopy` zawiera ścieżkę kopii zrzutu czytelnej tylko dla konta `sid`. Electron uruchamia WinDbg sam i odsyła `{"cmd":"parseDump","path":…,"text":…,"exitCode":…}` (albo `"error"`). Sidecar usuwa kopię i odpowiada zwykłym `dumpAnalysis`.
- `{"cmd":"enableSmallDumps"}` → `{"type":"actionResult",…}` (CrashDumpEnabled=3, gdy było 0).

### Wentylatory (od v4)
- `fans` (sidecar → Electron) przychodzi przy starcie i przy każdej zmianie stanu. Zawiera kanały, czyli każdy `ISensor.Control` z LHM (Super I/O, GPU, kontrolery USB), oraz pola `emergency`, `recoveredFromCrash` i `calibrating`.
- Komendy:
  - `fanSet {id,duty}`;
  - `fanAuto {id}`;
  - `fanAutoAll`;
  - `fanKeepalive`;
  - `fanCalibrate {id}` → kolejne komunikaty `calibration` (running…done/aborted/error);
  - `fanCancelCalibration`;
  - `fanIdentify {id}` (5 s na 100%).
- Bezpieczeństwo w sidecarze:
  - watchdog: brak `fanSet`/`fanKeepalive` przez 6 s albo rozłączenie pipe → wszystkie kanały wracają do BIOS (`fanEvent` „watchdog”);
  - CPU ≥ 95 °C lub GPU ≥ 90 °C → przejęte kanały na 100% do spadku poniżej 85/80 °C (`fanEvent` „emergency”/„emergencyEnd”);
  - wyjście z sidecara → SetDefault;
  - znacznik `%ProgramData%\SantanaPC\fans-active` istnieje, dopóki jakiś kanał jest przejęty.

### Top procesy (od v5)
`snapshot.top` = `{"cpu":[{"name":"game.exe","value":23.4}],"ram":[{"name":"brave.exe","value":1630}],"gpu":[…]|null}` albo `null` (pierwsza próbka).
- Procesy zgrupowane po nazwie pliku, po 3 na kategorię. CPU/GPU w % całego układu, RAM w MB (prywatny zestaw roboczy).
- CPU i RAM: `NtQuerySystemInformation(SystemProcessInformation)` raz na próbkę (~2 ms, bez uchwytów, działa bez administratora).
- GPU: PDH `\GPU Engine(*)\Utilization Percentage`, co 4. próbkę; na proces najbardziej zajęty silnik (jak Menedżer zadań).
- Narzut zmierzony 2026-12-11: ~0,06% CPU. Test: `SantanaPC.Sidecar.exe --diag-procs`.

### Odcisk dysku (od v5)
`Disk.key`: 16 znaków hex = SHA-256(model | numer seryjny) albo (model | pojemność), gdy brak numeru. Numer seryjny nie opuszcza sidecara.
Klucz służy tylko do historii SMART (`smart-history.json`) i migawek; nie trafia do raportów.

### Audyt konfiguracji (od v5)
`{"cmd":"auditProbe"}` → `{"type":"auditInfo","monitors":[{"name","adapter","width","height","hz","maxHz","primary"}],"gpus":[{"name","bar1MB","vramMB"}]}`.
Monitory: `EnumDisplaySettings` (bieżący tryb + najwyższe odświeżanie w tej rozdzielczości), nazwa z EDID (`DisplayConfigGetDeviceInfo`).
ReBAR: NVML `nvmlDeviceGetBAR1MemoryInfo` (256 MB = wyłączony). Bez administratora.

### Obserwowane procesy (od v6)
- `{"cmd":"watch","names":["cs2.exe","fancontrol.exe",…]}` ustawia listę nazw plików. Od tej chwili `snapshot.running` = te z nich, które działają (małe litery). Lista pochodzi z reguł profili wentylatorów i z listy programów sterujących wentylatorami (`shared/conflicts.ts`). Electron wysyła ją po każdym starcie sidecara i po zmianie reguł.
- `{"cmd":"listProcesses"}` → `{"type":"processes","names":[…]}`: uruchomione programy `.exe` bez procesów systemowych (do wyboru reguły).
- Źródło: to samo wywołanie `NtQuerySystemInformation` co top procesy (bez dodatkowego kosztu).

### Podświetlenie — ASRock Polychrome USB (od v8)
Zakładka „Podświetlenie”, domyślnie wyłączona. Dopóki Electron nie wyśle `rgbOpen`, sidecar nie wylicza ani nie otwiera
urządzeń HID kontrolera i nie ma wątku RGB. Kod: `sidecar/SantanaPC.Sidecar/Rgb/` (`PolychromeDevice` — HID, `RgbLayout` —
strefy i układ ramki, `RgbEffects` — czyste efekty, `RgbController` — stan i wątek).

Komendy (pola w `Command`):

| Komenda | Pola | Opis |
|---|---|---|
| `rgbOpen` | — | Otwiera kontroler (HID 26CE:01A2, współdzielnie), czyta cfg 0x01/0x02/0x03 i robi migawkę stref (0x11, w pamięci). Brak urządzenia → `rgbState{open:false,error:"Nie znaleziono kontrolera ASRock Polychrome USB"}`. |
| `rgbApply` | `rgb` | Zapamiętuje konfigurację i ją stosuje: `engine:"direct"` → ramki per-LED z sidecara, `engine:"hardware"` → efekt sprzętowy (zapis opóźniony ≥ 500 ms). |
| `rgbSave` | `rgb` | Odpowiednik sprzętowy we wszystkich strefach (wyłączone: Off), potem 0x12. Odpowiedź z `savedAt`. |
| `rgbPause` | `enabled` | `true`: koniec rysowania i jedna czarna ramka (blokada, uśpienie). `false`: wznowienie. |
| `rgbTest` | `zone`, `count` | Pierwsze `count` diod strefy białe (60%), reszta czarna. `zone:-1` kończy test. |
| `rgbClose` | `restore` | `true`: migawka wraca (0x10 na strefę, bez 0x12). `false`: jeśli działały efekty z aplikacji, zapisuje ich odpowiednik sprzętowy (światła zostają bez aplikacji), bez 0x12. Potem zamknięcie urządzenia i wątku. Odpowiedź `rgbState{open:false}`. |

Zakończenie sidecara (komenda `shutdown`, rozłączenie pipe, zniknięcie Electrona) działa jak `rgbClose{restore:false}`.

Każda komenda dostaje odpowiedź `rgbState`; ten sam komunikat przychodzi też sam, gdy kontroler przestał odpowiadać:
```json
{"type":"rgbState","open":true,"mode":"off|hardware|direct|test|paused",
 "device":{"name":"ASRock Polychrome USB","zones":[{"index":2,"name":"ARGB 1","kind":"argb","ledsMax":80}]},
 "fps":30,"savedAt":1798400000000,"error":"…"}
```
`savedAt` i `error` pojawiają się tylko, gdy mają wartość. `fps` = zmierzone ramki/s w trybie per-LED, inaczej 0.
`device` = null, gdy zamknięte. Strefy: 0 „RGB 12V 1”, 1 „RGB 12V 2”, 2 „ARGB 1”, 3 „ARGB 2”, 4 „PCH”, 5 „Osłona I/O”,
6 „Płyta (PCB)”, 7 „ARGB 3”; obecna = bit w cfg 0x01 i liczba z cfg 0x02 ≠ 0x1E (ARGB 3 tylko przy > 30; ARGB najwyżej 80).

`RgbConfig` (`rgb`): `engine` direct|hardware, `effect` off|static|breathing|strobe|spectrum|rainbow|wave|scanner|temperature,
`colors` ['#rrggbb', opcjonalnie drugi], `speed` i `brightness` 0–100, `colorOrder` (AUTO domyślnie = wg RGSwap złącza, albo GRB/RGB/…; tylko ramki per-LED),
`zones` [{index, enabled, leds}], `temp` {source cpu|gpu, low, high}. Sidecar waliduje wszystko jeszcze raz (zakresy,
nieznany efekt → static, zły kolor → #ffffff, tylko obecne strefy; strefa nieznana konfiguracji = włączona, wszystkie diody).

Zasady bezpieczeństwa (w sidecarze, `PolychromeDevice.Guard` — jedyna droga zapisu do urządzenia):
- dozwolone tylko 0x10, 0x11, 0x12, 0x14; **0x15 (zapis konfiguracji) i 0xA4 są zablokowane**;
- tryby 0x00–0x0F, tylko strefy obecne; 0x12 tylko z `rgbSave`;
- zapisy efektów sprzętowych (mogą trafiać do flash): tylko po zmianie, opóźnione ≥ 500 ms (najdłużej 2 s), nie częściej niż co 500 ms, raz przy zamknięciu;
- ramki per-LED ≤ 30/s z jednego wątku; przed każdym pakietem opróżnienie wejścia, odpowiedź dopasowana po bajcie komendy ([1] z ID raportu albo [0] bez), najwyżej 3 odczyty, limit 1 s;
- 3 kolejne błędy → zamknięcie urządzenia i `rgbState{open:false,error}`.

Pakiety (bufor 65 B, [0] = 0x00):
- odczyt cfg: `[1]=0x14 [3]=cfg`; dane odpowiedzi od bajtu komendy + 4 (z ID raportu: [5]);
- odczyt strefy: `[1]=0x11 [3]=strefa`; odpowiedź (z ID raportu) [5] tryb, [6..8] kolor, [9] prędkość;
- efekt strefy: `[1]=0x10 [3]=strefa [4]=tryb [5..7]=kolor [8]=prędkość [9]=0xFF [16]=0`; kolor G,R,B, a R,G,B gdy strefa ma bit w cfg 0x03; prędkość = 0xFF − round(speed × 2,55); tryby: off 0x00, static 0x01, breathing 0x02, strobe 0x03, spectrum 0x04, wave 0x07, rainbow 0x0E (skaner i temperatura → static);
- ramka per-LED: 303 diody (909 B) = `[1]=0x10 [3]=0xFF [4]=0xE3 [7..8]=0x2F 0x01`, kolory od [9] (18 diod), potem 15 × `[4]=0xE4`, kolory od [5] (19 diod); [64] = 0. Jeśli kontroler nie odpowiada na pierwszy pakiet ramki, kolejne ramki idą bez czekania na odpowiedź (jak w SignalRGB);
- gniazda ramki (`RgbLayout`, jedyne miejsce): strefa 0 (1), 1 (1), 2 (80), 3 (80), 4, 5, 6 (liczby z cfg 0x02, nieobecne 0), 7 (80). Pasek efektów: włączone strefy w kolejności 0, 1, 2, 3, 7, 6, 4, 5.

Narzędzia programisty: `--diag-rgb` (tylko odczyt: cfg surowo i po dekodowaniu, 0x11 każdej strefy, gniazda ramki) oraz
`--diag-rgb-walk <strefa|-1> <liczba> [--set-direct]` (10 s ramek per-LED: pierwsza dioda czerwona, ostatnia niebieska, reszta biała;
-1 = surowe gniazda 0..liczba-1; potem migawka przez 0x10, bez 0x12; `--set-direct` najpierw ustawia strefom tryb 0x0F).

### Pamięć RAM Corsair DDR5 przez SMBus (od v9)
- `RgbConfig` ma dwa nowe pola: `layout` (`"sync"` domyślnie — każda strefa liczy efekt na swoich diodach, p = i/n, ten sam
  czas; `"strip"` — jeden ciągły pasek jak w v8) i `ram: { enabled }` (domyślnie false). Przy `ram.enabled` false sidecar nie
  tworzy `CorsairDram` i nie wykonuje żadnej transakcji SMBus.
- `rgbOpen` może mieć `rgb` (sidecar od razu wie o `ram.enabled`). Bez kontrolera płyty, ale z działającą RAM, `rgbState.open` = true,
  `device.name` = "Corsair Vengeance RGB DDR5", a `zones` zawiera tylko strefy RAM.
- Strefy wirtualne: 8 = „RAM 1”, 9 = „RAM 2” (`kind: "ram"`, `ledsMax: 10`), w pasku po strefach płyty. Ramki bezpośrednie do RAM
  najwyżej 30/s, niezmienione kolory co 5 s; RAM dostaje ramki także przy silniku `hardware` płyty.
- `rgbState.ram`: `{ available, dimms, error? }` albo null (RAM nie włączona).
- `rgbSave` przy włączonej RAM zapisuje też efekt w pamięci modułów (stały 0x10 dla static/scanner/temperature/strobe, breathing → 0x01,
  spectrum → 0x08, rainbow → 0x03, wave → 0x04, off → stały czarny). `rgbClose` niczego nie wysyła do RAM (bez czerni).
- `ramSaveStatic` (`color: "#rrggbb"`) → `actionResult` `ramSaveStatic`: zapis stałego koloru w pamięci modułów; działa też bez
  `rgbOpen` (jednorazowe otwarcie i zamknięcie). Najwyżej 1 zapis na 10 s i 20 na proces sidecara.
- Wymaga pełnego trybu (PawnIO załadowane przez LHM). Biała lista, mutex `Global\Access_SMBUS.HTP.Method` i kolejność transakcji: `Rgb/CorsairDram.cs`.
- Narzędzia programisty: `--diag-ram` (tylko odczyt: WMI, kontroler SMBus, SPD_WD, 0x43/0x44 na 0x19 i 0x1B) oraz
  `--diag-ram-save #rrggbb` (zapis stałego koloru z pełnymi kontrolami; odmawia, gdy działa iCUE/SignalRGB/OpenRGB). Oba wymagają administratora.

## Zmiany wersji
- **1** (etap 1): hello, snapshot, log; auth, setInterval, shutdown.
- **2** (etap 2): `snapshot.signals`, komunikat `disks`, komenda `refreshDisks`.
- **3** (etap 3): `listDumps`, `analyzeDump`, `enableSmallDumps`; `Disk.driveNumber`.
- **4** (etap 4): wentylatory: `fans`, `calibration`, `fanEvent`, komendy `fan*`.
- **5** (etap 6): `snapshot.top`, `Disk.key`, komenda `auditProbe` → `auditInfo`.
- **6** (etap 7): `snapshot.running`, komendy `watch` i `listProcesses` → `processes`.
- **7** (1.2.2): `parseDump`, `analyzeDump.sid`; w analizie `systemUptime`, `bugcheckP1–P4`, `imageVersion`, `stackText`, `dumpCopy`. Od 1.2.3 także opcjonalne `errorCode` i `exceptionCode` (jedna linia, najwyżej 140 znaków); numer protokołu bez zmian, bo to tylko dodatkowe pola.
- **8** (podświetlenie): komendy `rgbOpen`, `rgbApply`, `rgbSave`, `rgbPause`, `rgbTest`, `rgbClose` (nowe pola `Command`: `rgb`, `restore`, `zone`, `count`) → komunikat `rgbState`. Lista `watch` obejmuje też programy RGB z konfliktem.
- **9** (pamięć RAM): `RgbConfig.layout`, `RgbConfig.ram`, `rgbOpen.rgb`, strefy 8/9 `kind: "ram"`, `rgbState.ram`, komenda `ramSaveStatic` (pole `color`) → `actionResult`.

## Format `.santanapc` (od aplikacji 1.1.0, nie zmienia protokołu sidecara — dalej v6)
Plik dla znajomego, który pomaga szukać przyczyny awarii. Gzip (poziom 9) z JSON-em w UTF-8, nazwa `santana-RRRR-MM-DD-GGmm.santanapc`.
- Nagłówek: `format: "santanapc"`, `schemaVersion: 1`, `appVersion`, `exportedAt` (ms). Typy: `app/src/shared/package.ts` (`SantanaPackage`, `validatePackage`).
- Sekcje: `hardware` (SystemInfo + monitory z Hz, tryb, administrator), `stability` (`report` = DiagReport za 180 dni, `dumps` = zrzuty i analizy poziomu 1 i 2), `recorder.incidents` (pełne incydenty Czarnej skrzynki z top procesami), `disks` (`disks` + historia `smart`), `audit`, `snapshots`, `drivers` (`inventory`, `wu` tylko z pamięci podręcznej — eksport nie czeka na Windows Update), `notes` (czego brakuje w paczce i dlaczego).
- Anonimizacja: jeden `Sanitizer` (`shared/sanitize.ts`, kontekst z `main/local-identity.ts`) przechodzi po całym obiekcie (wartości i klucze): nazwa komputera → `<PC>`, login i `C:\Users\<login>` → `<USER>`, IP i MAC tego komputera oraz każdy MAC → `<IP>`/`<MAC>`, numery seryjne w identyfikatorach urządzeń → `<ID>`, `Disk.key` → `dysk-N`, GUID-y → `{GUID-N}` (spójnie). Ogólnego wzorca IPv4 celowo nie ma (wersje sterowników wyglądają jak adresy). Po serializacji `findLeaks` sprawdza wynik jeszcze raz; jeśli coś znajdzie, plik nie powstaje.
- Odczyt (`main/package.ts`): rozszerzenie, rozmiar ≤ 25 MB, nagłówek gzip, rozpakowanie ≤ 150 MB, JSON, `validatePackage` (nowszy `schemaVersion` → prośba o aktualizację). Komunikaty po polsku.
- Podgląd: tylko okno (React `SourceContext` → `previewSource`). Proces główny, sidecar, wentylatory, profile automatyczne, ikona w zasobniku, Czarna skrzynka i historia SMART tego komputera działają dalej bez zmian. Otwieranie: przycisk w menu, przeciągnięcie na okno (`webUtils.getPathForFile`), dwuklik (NSIS `fileAssociations`, argument startowy albo `second-instance`).
