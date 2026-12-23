# Protokół sidecar ↔ Electron (wersja 6)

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

## Zmiany wersji
- **1** (etap 1): hello, snapshot, log; auth, setInterval, shutdown.
- **2** (etap 2): `snapshot.signals`, komunikat `disks`, komenda `refreshDisks`.
- **3** (etap 3): `listDumps`, `analyzeDump`, `enableSmallDumps`; `Disk.driveNumber`.
- **4** (etap 4): wentylatory: `fans`, `calibration`, `fanEvent`, komendy `fan*`.
- **5** (etap 6): `snapshot.top`, `Disk.key`, komenda `auditProbe` → `auditInfo`.
- **6** (etap 7): `snapshot.running`, komendy `watch` i `listProcesses` → `processes`.
- **7** (1.2.2): `parseDump`, `analyzeDump.sid`; w analizie `systemUptime`, `bugcheckP1–P4`, `imageVersion`, `stackText`, `dumpCopy`. Od 1.2.3 także opcjonalne `errorCode` i `exceptionCode` (jedna linia, najwyżej 140 znaków); numer protokołu bez zmian, bo to tylko dodatkowe pola.

## Format `.santanapc` (od aplikacji 1.1.0, nie zmienia protokołu sidecara — dalej v6)
Plik dla znajomego, który pomaga szukać przyczyny awarii. Gzip (poziom 9) z JSON-em w UTF-8, nazwa `santana-RRRR-MM-DD-GGmm.santanapc`.
- Nagłówek: `format: "santanapc"`, `schemaVersion: 1`, `appVersion`, `exportedAt` (ms). Typy: `app/src/shared/package.ts` (`SantanaPackage`, `validatePackage`).
- Sekcje: `hardware` (SystemInfo + monitory z Hz, tryb, administrator), `stability` (`report` = DiagReport za 180 dni, `dumps` = zrzuty i analizy poziomu 1 i 2), `recorder.incidents` (pełne incydenty Czarnej skrzynki z top procesami), `disks` (`disks` + historia `smart`), `audit`, `snapshots`, `drivers` (`inventory`, `wu` tylko z pamięci podręcznej — eksport nie czeka na Windows Update), `notes` (czego brakuje w paczce i dlaczego).
- Anonimizacja: jeden `Sanitizer` (`shared/sanitize.ts`, kontekst z `main/local-identity.ts`) przechodzi po całym obiekcie (wartości i klucze): nazwa komputera → `<PC>`, login i `C:\Users\<login>` → `<USER>`, IP i MAC tego komputera oraz każdy MAC → `<IP>`/`<MAC>`, numery seryjne w identyfikatorach urządzeń → `<ID>`, `Disk.key` → `dysk-N`, GUID-y → `{GUID-N}` (spójnie). Ogólnego wzorca IPv4 celowo nie ma (wersje sterowników wyglądają jak adresy). Po serializacji `findLeaks` sprawdza wynik jeszcze raz; jeśli coś znajdzie, plik nie powstaje.
- Odczyt (`main/package.ts`): rozszerzenie, rozmiar ≤ 25 MB, nagłówek gzip, rozpakowanie ≤ 150 MB, JSON, `validatePackage` (nowszy `schemaVersion` → prośba o aktualizację). Komunikaty po polsku.
- Podgląd: tylko okno (React `SourceContext` → `previewSource`). Proces główny, sidecar, wentylatory, profile automatyczne, ikona w zasobniku, Czarna skrzynka i historia SMART tego komputera działają dalej bez zmian. Otwieranie: przycisk w menu, przeciągnięcie na okno (`webUtils.getPathForFile`), dwuklik (NSIS `fileAssociations`, argument startowy albo `second-instance`).
