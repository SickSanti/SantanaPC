# SantanaPC — kontekst projektu

Odpowiadaj po polsku. Użytkownik nie jest programistą: polecenia, które ma wpisać sam, podawaj gotowe do wklejenia w PowerShell.

## Co to jest
Aplikacja na Windows 11 do monitoringu podzespołów, sterowania wentylatorami i diagnostyki stabilności (BSOD, Kernel-Power 41, WHEA, TDR).
Dwa tryby czujników:
- **Pełny (full, domyślny od 2026-12-11)**: LHM CPU, Motherboard (SuperIO) i Memory (SPD) przez podpisany sterownik **PawnIO**. Nigdy WinRing0. Anti-cheaty blokują tylko znane dziurawe sterowniki (WinRing0). PawnIO działał razem z Vanguardem. Wtyczka Stream Dock użytkownika czyta temperatury w grach tak samo, przez sterownik jądra HWiNFO (`HWiNFO_x64_204.sys`).
- **Anti-Cheat (safe, awaryjny)**: bez sterownika jądra. LHM: GPU (NVAPI/ADL), dyski, sieć, kontrolery, zasilacz. CPU i RAM z liczników Windows (PDH, `GlobalMemoryStatusEx`). Bez temperatur CPU, płyty i RAM.
- Odrzucony pomysł: odczyt z pamięci współdzielonej HWiNFO. Aplikacja ma działać u znajomych bez HWiNFO, a PawnIO to załatwia. W etapie 5 instalator może sam doinstalować PawnIO.

## Architektura
- `app/`: Electron 45 + React 19 + TS + Vite 8 + Tailwind 4 + motion. Interfejs działa **bez** administratora.
- `sidecar/SantanaPC.Sidecar/`: C# .NET 10, `WinExe`, self-contained single-file (`sidecar/publish/SantanaPC.Sidecar.exe`, ~38 MB), LibreHardwareMonitorLib 0.9.6.
- Komunikacja: Named Pipe + JSON Lines + jednorazowy token. Opis w `protocol.md`.
- Uprawnienia: `app/src/main/sidecar.ts` (`SidecarManager`). Gdy `settings.elevate` (domyślnie tak), sidecar startuje przez `ShellExecuteW "runas"` (koffi `.async`, `app/src/main/elevate.ts`) i pojawia się okno UAC. Odmowa w UAC uruchamia tryb Anti-Cheat bez administratora („wersja ograniczona”: bez dysków) i pokazuje komunikat. Zmiana trybu oznacza nowy proces sidecara.
- Sidecar kończy się sam, gdy zniknie Electron (`--parent`) albo pipe się rozłączy. Po awarii Electron wznawia go z opóźnieniem 1/3/10/30/60 s.
- Zamknięcie okna chowa aplikację do zasobnika. „Zamknij” w zasobniku wysyła `shutdown` do sidecara.
- Ustawienia: `%APPDATA%\SantanaPC\settings.json`.

## Środowisko użytkownika
- Windows 11 Insider 26H2 build 26300. i5-14600K, ASRock B760 Pro RS (SuperIO Nuvoton NCT6796D-R, 7 kanałów wentylatorów), RTX 4070 SUPER, 2× Corsair DDR5-6000 16 GB, NVMe ADATA SX8200 Pro + Goodram PX700, HDD WD Blue (wyjęty 24.12). Od grudnia 2026 chłodzenie MSI MPG CoreLiquid P13 360 (wentylatory chłodnicy na złączu `control/1`, pompa na `control/6` — w `fans.json` u użytkownika rola „pump”, kalibracje do powtórzenia). Ekranik AIO to monitor (Wallpaper Engine), nie USB-sterowanie. VID_26CE to kontroler RGB ASRock Polychrome (zakładka Podświetlenie).
- Riot Vanguard (`vgk`) działa stale. EAC jest zainstalowany. PawnIO 2.2.0 jest zainstalowany. Działają też HWiNFO i FanControl (uwaga na konflikty przy sterowaniu wentylatorami w etapie 4).
- **Na C: jest bardzo mało miejsca.** Wszystko trzymaj na D:.
- .NET 10 SDK: `D:\dotnet` (nie w PATH). Paczki NuGet: `D:\nuget-packages`. Git: `D:\Program Files\Git\cmd\git.exe` (nie w PATH).

## Komendy (w `D:\SantanaPC\app`)
- `npm run sidecar`: publikuje sidecar do `sidecar/publish/`.
- `npm run dev`: Vite + esbuild watch + Electron (wymaga wcześniej `npm run sidecar`).
- `npm run build`, `npm run typecheck`, `npm run dist` (instalator NSIS + wersja portable w `app/release/`).
- Test ręczny sidecara (WinExe, więc wyjście trzeba przekierować):
  `Start-Process sidecar\publish\SantanaPC.Sidecar.exe -ArgumentList '--mode','safe','--stdio','--once' -RedirectStandardOutput out.jsonl -Wait -NoNewWindow`

## Pomiary (etap 1)
- Anti-Cheat bez administratora: CPU (PDH, 22 czujniki), RAM, GPU (43), sieć. Dyski **nie** działają (SMART wymaga administratora).
- Anti-Cheat jako administrator: dodatkowo 3 dyski z temperaturą i zdrowiem. Start 0,6 s, odczyt ~100–150 ms.
- Pełny jako administrator: CPU (87 czujników, temperatury rdzeni), SuperIO NCT6796D-R (36), 2 moduły DIMM z temperaturą. Start 3,5 s, odczyt ~370 ms.

## Etap 2 (pulpit, czarna skrzynka, dyski)
- `shared/metrics.ts`: `extractMetrics(snapshot)` wybiera kluczowe wartości. Proces główny trzyma historię 10 min (`history:get`), żeby wykresy miały dane także po wyjęciu okna z zasobnika.
- `shared/throttle.ts`: alerty (TjMax ≤ 2 °C, `% Performance Limit` < 95 pod obciążeniem, bity NVML, temperatury GPU, VRAM, RAM i dysków). W interfejsie alert pojawia się po 2 próbkach i zostaje jeszcze 30 s.
- `main/recorder.ts` (czarna skrzynka): dwa pliki `ring-0/1.jsonl` po 60 s w `%APPDATA%\SantanaPC\recorder`, kolumnowo, `fdatasync` po każdej próbce, `state.json` z flagą `clean`.
- `main/incidents.ts`: przy starcie po nieczystym końcu sprawdza, czy był restart (boot time > ostatnia próbka) i czy w dzienniku System są zdarzenia 41/1001/6008 (`wevtutil`, bez administratora). Jeśli tak, zapisuje incydent w `incidents/` (najwyżej 30), wyświetla powiadomienie Windows i baner.
- `shared/disks.ts`: ocena Dobry/Uwaga/Zły (NVMe: critical warning, spare, media errors, life; ATA: pending, uncorrectable, reallocated, CRC).
- Ustawienie `advanced` (przełącznik „Zaawansowane”): surowe wartości, atrybuty SMART, wszystkie kolumny czarnej skrzynki, przycisk „Zapisz test teraz”.
- Dyski użytkownika (2026-12-11): **WD Blue HDD ma 303 reallocated i 258 pending, czyli jest w złym stanie** (użytkownik został ostrzeżony). NVMe: ADATA 89%, Goodram 86%.
- Pułapki: `Total Activity` w LHM 0.9.6 stale pokazuje ~100% (ignorować). Nazwy modeli dysków mają zerowe bajty (`DiskReader.Clean`). Ustawienia mogą mieć BOM (usuwany przy odczycie).
- Uwaga: `npm run dev` przebudowuje proces główny w locie. Przy zmianie protokołu najpierw `npm run sidecar`, inaczej pojawi się „Niezgodna wersja sidecara”.

## Etap 3 (diagnostyka)
- `main/diagnostics.ts` działa bez administratora:
  - `wevtutil` XPath za 180 dni: KP41, 6008, BugCheck 1001, WHEA, disk 7/11/51/153, storahci/stornvme 129, Ntfs 55, nvlddmkm/amdkmdag (Level ≤ 3), Display 4101, Kernel-General 12; Application: WER 1001 LiveKernelEvent/BlueScreen;
  - jedno wywołanie PowerShell (CIM + rejestr): system, mikrokod, CrashControl, PagingFiles, lokalizacja WinDbg.
- `shared/diagnose.ts` liczy wszystko na czysto, bez I/O:
  - WHEA: parser CPER z RawData; rekordy STORPORT oznaczają błąd dysku (model jest w ASCII);
  - KP41: `BugcheckCode` → BSOD, `PowerButtonTimestamp` (FILETIME) → zawieszenie wyłączone przyciskiem, `SleepInProgress`, w pozostałych przypadkach „power”;
  - ostatni ślad pracy systemu = ostatnie zdarzenie przed startem (Kernel-General 12 `StartTime`);
  - korelacja: 30 min przed awarią;
  - wnioski z akcjami po polsku.
- `shared/bugchecks.ts`: baza kodów BSOD po polsku. `shared/report.ts`: raport Markdown, zanonimizowany (`anonymize`).
- `main/diag-ipc.ts`: IPC; wyniki cdb zapamiętywane w `analyses.json`. Symbole Microsoftu idą do `userData\symbols`. Gdy na dysku systemowym jest mniej niż 50 GB wolnego, trafiają na inny dysk z największą ilością miejsca: `X:\SantanaPC-cache\symbols` (u użytkownika D:).
- cdb: kolejność w `cdbInfo()` to Windows Kits (x86, x64), potem alias `%LOCALAPPDATA%\Microsoft\WindowsApps\cdbX64.exe`. Nigdy bezpośrednio z `Program Files\WindowsApps` (odmowa dostępu). Alias wykrywać przez `lstat`, bo `existsSync` zwraca dla niego false. Instalacja: `winget install Microsoft.WinDbg` z procesu głównego, a gdy się nie uda, przycisk do Microsoft Store. Nie dołączamy WinDbg do instalatora, bo licencja Microsoftu na to nie pozwala.
- Zrzuty jądra „watchdog” Windows przenosi do `ProgramData\Microsoft\Windows\WER\ReportQueue\Kernel_*`, a nie zostawia w `LiveKernelReports`.
- Narzędzia programisty w sidecarze: `--diag-storage`, `--diag-signals`, `--diag-dumps --analyze <kod> <cdb> <symbole>`.
- Wyniki u użytkownika (2026-12-11):
  - dysk WD Blue: 4798× disk 7, 9× WHEA STORPORT, 3× Ntfs 55;
  - nvlddmkm 153: 41×; 0x193 live dump: 56×;
  - KP41: zawieszenie 6.12 (przycisk), nagłe restarty 18.11 i 20.09;
  - mikrokod 0x12F (aktualny);
  - brak BSOD i minidumpów.

## Etap 4 (wentylatory)
- Działa uniwersalnie, bez bazy płyt. Kanały to wszystko, co LHM wystawia jako `ISensor.Control`.
- Para „sterowanie ↔ obroty”: ten sam układ i ten sam indeks. Czujnik obrotów LHM aktywuje dopiero po pierwszym obrocie, więc jest szukany na bieżąco (`Channel.Fan`).
- Sidecar (`FanController.cs`): wykonuje polecenia, kalibruje i pilnuje bezpieczeństwa (zob. `protocol.md`). Odczyt i zapis sprzętu idą przez wspólną blokadę `HardwareService.Sync`.
- `main/fans.ts` (`FanManager`) prowadzi pętlę co próbkę:
  - temperatura wygładzana EMA: w górę 0,5, w dół 0,15;
  - moc rośnie do +10%/s, spada do −2%/s, różnice mniejsze niż 2% są pomijane;
  - konfiguracja w `userData\fans.json`.
- `shared/fans.ts`: role, profile (BIOS / Cichy / Zrównoważony / Wydajny), krzywe domyślne dla procesora i karty graficznej, minimum mocy (procesor 25%, inne 15%, albo próg zatrzymania + 5%).
- **Zasada bezpieczeństwa:**
  - kanał bez roli zostaje pod BIOS, pompa zawsze pod BIOS;
  - wentylatory GPU są sterowane tylko po nadaniu im roli;
  - profil BIOS oznacza, że aplikacja nic nie przejmuje;
  - przy uśpieniu i przy zamykaniu aplikacji wszystko wraca do BIOS.
- U użytkownika: Nuvoton NCT6796D-R (7 złączy; kręcą się złącze 2, ok. 1550 obr./min przy 100%, i złącze 7) oraz RTX 4070 SUPER (2 wentylatory, 30–100%).
  - Kalibracja złącza 7: 600–1890 obr./min, nie zatrzymuje się przy 0%.
  - Po kalibracji BIOS przejął wentylator z powrotem (40,8%, sprawdzone).
- Narzędzia programisty: `--diag-fans` (tylko odczyt) i `--diag-fan-cal <fragment id>`.
- **Etap 4 przetestowany przez użytkownika 2026-12-11 („spoko działa”).**

## Etap 5 (pakowanie)
- `npm run dist` tworzy w `release/` dwa pliki: `SantanaPC Setup <wersja>.exe` (NSIS, oneClick, **perMachine** w Program Files, UAC raz przy instalacji) oraz `SantanaPC <wersja> portable.exe`. Pamięć podręczna electron-builder i Electron jest na D: (zmienne użytkownika `ELECTRON_BUILDER_CACHE`, `ELECTRON_CACHE`).
- Autostart:
  - zadanie Harmonogramu „SantanaPC” z RunLevel HighestAvailable, wyzwalane przy logowaniu użytkownika (SID z `whoami`), opóźnienie 5 s, argument `--autostart` (start bez okna);
  - tworzy je sidecar (`Setup.cs`), bo ma administratora. Ścieżkę programu wylicza sam i akceptuje tylko Program Files, bo folder, do którego może pisać każdy, oznaczałby podniesienie uprawnień;
  - wersja zainstalowana włącza autostart domyślnie (`settings.autostart` null → true); przełącznik „Start z Windows” jest w pasku bocznym;
  - wersja przenośna nie ma autostartu;
  - odinstalowanie usuwa zadanie (`build/installer.nsh`), aktualizacja go nie rusza (`${isUpdated}`).
- PawnIO (licencja „Proprietary (Freeware)”) **nie jest dołączane**. Przycisk „Zainstaluj PawnIO” uruchamia przez sidecar `winget install --id namazso.PawnIO --exact --silent`, a potem restartuje czujniki.
- Powitanie przy pierwszym uruchomieniu (`settings.welcomed`).
- U użytkownika UAC ma `ConsentPromptBehaviorAdmin=0`: uprawnienia są podnoszone bez okna, więc u niego okna UAC nie widać.
- Test 2026-12-11:
  - instalacja `/S` → Program Files;
  - pierwsze uruchomienie samo utworzyło zadanie;
  - zamknięcie aplikacji zamyka też sidecar;
  - `schtasks /Run` uruchamia aplikację w tle z sidecarem.
- **Etap 5 przetestowany przez użytkownika 2026-12-11 („Etap 5 ok”)**: po restarcie zadanie wystartowało 20 s po rozruchu (logowanie + 5 s), sidecar 4 s później, jedna instancja.

## Etap 6 (diagnostyka „level wyżej”, protokół v5)
- **Top procesy**: sidecar `ProcessSampler.cs` (NtQuerySystemInformation + PDH „GPU Engine” co 4 s), pole `snapshot.top`. Czarna skrzynka zapisuje je w linii jako `p` (~150 B/próbkę). `RecorderData.top` jest opcjonalne, bo starsze zapisy go nie mają. Panel „Najbardziej obciążające procesy” pod wykresami ma wspólny kursor (`TimeChart` `hover`/`onHover`).
- **Historia SMART**:
  - `shared/smart.ts` (logika) i `main/smart-history.ts` (`smart-history.json`);
  - klucz to `Disk.key` (skrót modelu i numeru seryjnego z sidecara);
  - wzrost `reallocated`/`pending`/`uncorrectable`/`mediaErrors` o ≥1 względem poprzedniego odczytu (także z poprzedniego uruchomienia) powoduje czerwony baner na karcie dysku z informacją „+N (a → b) między X a Y”, licznik w menu i powiadomienie;
  - „Przyjmuję do wiadomości” ustawia `acked`.
- **Migawki**:
  - `main/snapshots.ts` (`snapshots/`, najwyżej 50) i `shared/snapshots.ts` (`diffSnapshots`);
  - zawartość: system i sterowniki (`systemInfo`, pamięć podręczna 5 min), średnie z ostatniej minuty historii, dyski, `counts` z dziennika za 30 dni (`diag.scanQuiet`, nie nadpisuje raportu w Diagnostyce) i audyt;
  - porównanie z inną migawką albo z „Teraz”.
- **Audyt** („Konfiguracja”, tylko odczyt):
  - `main/audit.ts`: jedno wywołanie PowerShell (CIM, rejestr, powercfg) oraz sidecar `auditProbe`;
  - `shared/audit.ts`: werdykty ok/warn/info;
  - RAM: XMP rozpoznawany po `ConfiguredClockSpeed` > `Speed` (JEDEC) albo po prędkości z numeru katalogowego;
  - jedyna akcja to „Włącz małe zrzuty” po potwierdzeniu (istniejące `enableSmallDumps`).
- **Powiadomienia** (`main/notify.ts`):
  - WHEA i TDR (Display 4101, nvlddmkm 153, amdkmdag 4101): `wevtutil` co 60 s, tylko zdarzenia po starcie aplikacji;
  - dławienie: ≥ 80% próbek z ostatnich 30 s (`shared/sustain.ts`, od 1.2.5; wcześniej skok co 3 s liczył się jako ciągłe), nie częściej niż co 10 min na część;
  - wzrost SMART;
  - ustawienia `settings.notify` (whea/tdr/throttle/smart/dnd);
  - „Nie przeszkadzaj” korzysta z `SHQueryUserNotificationState` (koffi), stany 2/3/4 oznaczają pełny ekran;
  - dziennik w `notifications.json` (200 wpisów) i w zakładce „Ustawienia”.
- Wyniki u użytkownika (2026-12-11):
  - plan zasilania „Driver Booster Power Plan”, minimalny stan procesora 100% (ostrzeżenie);
  - Fast Startup zaznaczony, ale hibernacja wyłączona, więc nieaktywny;
  - RAM 6000 MT/s (JEDEC 4800), XMP OK;
  - ReBAR włączony (BAR1 16 GB);
  - monitory: Odyssey G60SD 2560×1440 360 Hz i 24G2W1G4 1080p 144 Hz, oba na maksimum.
- Narzędzie programisty: `--diag-procs` (top procesy, narzut, monitory, ReBAR).
- **Aktualizacje (od 1.0.2, 2026-12-12)**: repozytorium https://github.com/SickSanti/SantanaPC jest publiczne, wydania idą na GitHub Releases.
  - `main/updater.ts` (electron-updater, `autoDownload=false`): sprawdzanie 60 s po starcie i co 6 h (`settings.updates.auto`); powiadomienie albo okno „Aktualizuj teraz / Później / Pomiń tę wersję” (`settings.updates.skip`); instalacja `quitAndInstall(true, true)` (UAC raz); wersja przenośna otwiera stronę wydań; dziennik `userData\updater.log`.
  - Wydanie: podbij `version` w `app/package.json`, opisz zmiany w `app/build/release-notes.md`, commit + push, potem `npm run release` (token z `GH_TOKEN` albo z Git Credential Manager; skrypt `scripts/release.mjs` sam tworzy wydanie i wysyła pliki po kolei, `latest.yml` na końcu; `--upload-only` uzupełnia brakujące pliki). Wbudowanej publikacji electron-buildera nie używać: tworzy wydanie z dwóch wątków i GitHub odrzuca jeden (422). `npm run dist` niczego nie publikuje.
  - Nazwy plików bez spacji (`SantanaPC-Setup-<wersja>.exe`), bo GitHub zamienia spacje i `latest.yml` by nie pasował.
  - Test lokalny: zbudować wyższą wersję (`-c.extraMetadata.version=… -c.directories.output=…`), wystawić `python -m http.server`, w zainstalowanej podmienić `resources\app-update.yml` na `provider: generic` + `url`. Przetestowane 1.0.2 → 1.0.3 przez użytkownika 2026-12-12.

## Etap 7 (wygoda i chłodzenie, protokół v6)
- **Decyzje użytkownika z 2026-12-12** („rób jak uważasz”):
  - kolejność: 7 → 8 (1.1.0) → 9–11 (1.2.0);
  - test etapów 6 i 7 robimy razem;
  - skaner sterowników w etapie 9: opcjonalne sterowniki z Windows Update **tylko informacyjnie**, z przyciskiem `ms-settings:windowsupdate-optionalupdates`, bez instalacji z SantanaPC.
- **Menu w grupach** (zwijane, stan w `localStorage`):
  - Monitoring: Pulpit, Czujniki, Wentylatory;
  - Diagnostyka: Stabilność (dawniej „Diagnostyka”), Czarna skrzynka, Dyski;
  - Narzędzia: Konfiguracja, Migawki;
  - „Ustawienia” na dole.
  - W etapach 9–11 dojdą: Testy na żywo (Sieć, DPC, USB) w Diagnostyce oraz Sterowniki, Autostart, Porządki i Pierwsza pomoc w Narzędziach.
- **Wentylatory** (`main/fans.ts`, `shared/fans.ts`):
  - wygładzanie dla każdego kanału osobno, `stepSmoothing`: czas reakcji τ (w górę τ/2, w dół 2τ), domyślnie 3 s, co odpowiada dawnym wagom 0,5/0,15; histereza H (domyślnie 2 °C), czyli przy spadku krzywa dostaje min(poprzednia, temperatura + H);
  - źródło `custom`: wybrane czujniki temperatury (max albo średnia, najwyżej 8); gdy żaden nie działa, kanał wraca pod BIOS;
  - ograniczenie szybkości zmian (+10/−2 %/s) i wszystkie zabezpieczenia sidecara bez zmian.
- **Profile automatyczne**:
  - `fans.json`: `rules` (exe → profil, kolejność = priorytet), `fullscreen` (`SHQueryUserNotificationState`), `cooldownSec` (domyślnie 20);
  - profil działający = `auto ?? profile`; po zniknięciu wyzwalacza powrót następuje po `cooldownSec`;
  - ręczna zmiana profilu wyłącza regułę do zamknięcia jej programu (`suppressed`);
  - menu zasobnika pokazuje „Wentylatory (auto: X)”.
- **Konflikty**: `shared/conflicts.ts` (FanControl, Afterburner, Armoury Crate, MSI Center, iCUE, NZXT CAM, GCC, L-Connect, OpenRGB, SignalRGB…), wykrywane przez `snapshot.running`. Baner pojawia się w Wentylatorach, a na innych zakładkach tylko wtedy, gdy SantanaPC steruje (profil ≠ BIOS).
- **Temperatura na ikonie** (`main/tray-icon.ts`):
  - `settings.trayTemp` = off/cpu/gpu;
  - 7-segmentowe cyfry rysowane w pełnych pikselach dla 16/20/24/32 px, własny koder PNG (`zlib.crc32`);
  - progi kolorów: CPU 70/85, GPU 70/80;
  - ikona jest przerysowywana tylko po zmianie wartości albo koloru;
  - wybór w Ustawieniach i w menu zasobnika.
- **Stres-test** (`main/stress.ts`):
  - `worker_threads` z pętlą obliczeń; ¼, ½ albo wszystkie wątki; 30 albo 60 s; próg 60–90 °C (domyślnie 90);
  - przerywa: STOP, próg temperatury, brak odczytu temperatury przez 3 s, alarm termiczny z sidecara, schowanie lub minimalizacja okna, wyjście z zakładki, uśpienie, zamykanie aplikacji;
  - bez temperatury CPU (tryb Anti-Cheat) się nie uruchamia.

## Skaner sterowników (z etapu 9, wydany w 1.0.6, 2026-12-12)
- Narzędzia → Sterowniki. **Tylko informacja**, SantanaPC niczego nie instaluje (decyzja użytkownika).
- `main/drivers.ts` (bez administratora): PowerShell CIM (`Win32_PnPSignedDriver`, `Win32_PnPEntity` z ConfigManagerErrorCode ≠ 0, BaseBoard, BIOS) ~2 s; osobno Windows Update COM `IsInstalled=0 and Type='Driver' and IsHidden=0` (10–60 s, pamięć podręczna 30 min). Przyciski: `ms-settings:windowsupdate-optionalupdates`, Menedżer urządzeń, linki tylko z `LINK_HOSTS`.
- `shared/drivers.ts` (`judgeDrivers`): klasy DISPLAY/NET/BLUETOOTH/MEDIA/SYSTEM(Intel/AMD)/SCSIADAPTER/HDC bez Microsoftu i wirtualnych; GPU > 120 dni „Sprawdź”, > 365 „Stary”; reszta > 3 lata (ME > 2) „Stary”; data < 2006 (Intel INF ma 1968) = „bez daty”; chipset INF zwinięty do jednego wiersza; BIOS > 1 rok „Sprawdź”; wersja NVIDIA 32.0.16.2147 → 621.47; linki: płyta (Google: producent + model), NVIDIA/AMD/Intel DSA, peryferia: wyszukiwanie.
- Od 1.0.7 sekcja „Biblioteki dla gier” (`judgeRuntimes`): Visual C++ 2015–2022 x64/x86 z rejestru `VC\Runtimes` (minimum 14.40, inaczej link `aka.ms/vs/17/release/vc_redist.<arch>.exe`), Visual C++ 2005–2013 z listy programów (tylko informacja), DirectX June 2010 (`d3dx9_43.dll` w System32/SysWOW64), .NET Desktop Runtime. Wszystko jest kompletne u użytkownika.
- U użytkownika: Realtek HD Audio z 2022 („Stary”), BIOS 13.01 z 09.2025 („Sprawdź”), WU: drukarka Canon, VirtualBox Host-Only wyłączony (kod 22).

## Etap 8 (paczka `.santanapc`, wydany w 1.1.0, 2026-12-12)
- Format, anonimizacja i odczyt opisane w `protocol.md` („Format .santanapc”). Protokół sidecara bez zmian (v6).
- Pliki: `shared/sanitize.ts` (jeden `Sanitizer` dla raportu tekstowego i paczki; `findLeaks` przed zapisem), `shared/package.ts` (typy, `validatePackage`, limity), `main/local-identity.ts` (login, nazwa komputera, IP, MAC tego komputera), `main/package.ts` (zbieranie, eksport, odczyt, IPC `package:*`, argument startowy i `second-instance`).
- Okno: `renderer/lib/source.tsx` (`DataSource`: `liveSource` albo `previewSource`; zakładki biorą dane przez `useSource()` i ukrywają przyciski zmieniające cokolwiek, gdy `readOnly`), `components/PreviewBar.tsx` (pasek podglądu, sprzęt znajomego, `PreviewBoundary` na uszkodzone dane). W podglądzie Pulpit, Czujniki, Wentylatory i Ustawienia są wyszarzone, a przełącznik trybu zablokowany.
- Migawki w podglądzie: bez „Teraz” (to byłby stan mojego komputera); porównanie najstarszej z najnowszą.
- Test anonimizacji na danych użytkownika: 0 przecieków, paczka ~14 KB. Przetestowane przez użytkownika 2026-12-12 („testy ok”).

## Etapy
1. **Audyt + szkielet + strumień na żywo w obu trybach**: gotowe.
2. **Dashboard (sparkline, ostrzeżenia o throttlingu) + czarna skrzynka (bufor 2 min) + zdrowie dysków**: gotowe, przetestowane przez użytkownika 2026-12-11. Wysokie temperatury CPU pod obciążeniem to znany problem: słabe chłodzenie, użytkownik planuje kupić lepsze.
3. **Diagnostyka: analizator BSOD (nagłówki minidumpów i zdarzenia; poziom 2 przez cdb `!analyze -v`), Kernel-Power 41, WHEA, TDR, oś stabilności, zanonimizowany raport**: gotowe, przetestowane przez użytkownika 2026-12-11 („elegancko działa”).
4. **Wentylatory: kalibracja, krzywe z histerezą, Mix, profile, fail-safe „Przywróć BIOS”**: gotowe, przetestowane przez użytkownika 2026-12-11.
5. **Pakowanie: instalator, autostart przez Harmonogram zadań z najwyższymi uprawnieniami (bez UAC przy każdym starcie)**: gotowe, przetestowane przez użytkownika 2026-12-11.
6. Diagnostyka „level wyżej”: top procesy w czarnej skrzynce, migawki „Przed / Po”, przyrost SMART, audyt konfiguracji, powiadomienia. Przetestowane przez użytkownika 2026-12-12.
7. Wygoda i chłodzenie: profile wentylatorów pod aplikacje (z czasem schłodzenia), temperatura w ikonie zasobnika, wykrywacz konfliktów PWM, histereza i czas reakcji, wiele czujników jako źródło, stres-test krzywych, menu w grupach. Gotowe. Test 2026-12-12: ikona i płynność ok; do sprawdzenia: menu, własne czujniki, profile pod aplikacje, konflikty, stres-test.
8. Dystrybucja: paczka `.santanapc` (gzip JSON, zanonimizowana) z trybem podglądu tylko do odczytu. Gotowe, wydane jako 1.1.0, przetestowane przez użytkownika 2026-12-12.

Po każdym etapie podaj użytkownikowi konkretne kroki testu.

## Poprawki 2026-12-21, wydane jako 1.2.0 (powiadomienia, czytelność, tryb zwykły/zaawansowany)
- **Powiadomienia**: wszystkie przez `main/toast.ts` (`toast(opts, target)`), który trzyma referencje (inaczej GC gubi `click`). Kliknięcie: `showAt(target)` → okno na wierzch + IPC `nav:go` (`NavTarget`: SMART → Dyski, WHEA/TDR/awaria → Stabilność, dławienie/alarm → Pulpit, watchdog → Wentylatory, aktualizacja → okno aktualizacji). Okno w trybie zwykłym mapuje zakładkę na odpowiednik.
- **Przyczyna ekranu „To run a local app…”**: Electron sam tworzy skrót `%APPDATA%\…\Start Menu\Programs\Electron.lnk` (cel `node_modules\electron\dist\electron.exe`, bez argumentów) z AUMID aplikacji. Ten sam AUMID w kilku skrótach sprawiał, że Windows uruchamiał goły electron.exe. Teraz dev ma AUMID `pl.santanapc.app.dev`, a wersja zainstalowana przy starcie usuwa taki stary skrót (`cleanupDevShortcut`). U użytkownika usunięty ręcznie 2026-12-21.
- **Czytelność**: jaśniejsze `--text-2`/`--text-3`, wszystkie rozmiary czcionek +1–2 px, menu 14 px, body 14 px. Baner „Wykryto anti-cheat” usunięty; w trybie zaawansowanym jest klikalna plakietka w pasku tytułu, a w Ustawieniach sekcja „Czujniki”.
- **Tryb zwykły** (`settings.advanced` false, domyślnie): menu Pulpit / Zdrowie i problemy (`health`: wnioski Stabilności + dyski w wersji prostej + eksport) / Wentylatory (4 kafelki profili) / Konfiguracja i sterowniki (`setup`: Audyt + Sterowniki w wersji `simple`) / Ustawienia. Pulpit: `views/SimpleDashboard.tsx`. Pasek tytułu bez plakietek, bez stopki. Tryb zaawansowany = dawne pełne menu.
- Podgląd UI bez zatrzymywania zainstalowanej wersji: `electron . --user-data-dir=<tmp> --remote-debugging-port=9333` z `settings.json` `{"mode":"safe","elevate":false,"welcomed":true}` (osobna blokada jednej instancji, bez administratora).

## Klikanie powiadomień przy podniesionej aplikacji (2026-12-23, wydane jako 1.2.1)
- Przyczyna: autostart uruchamia SantanaPC jako administrator, a kliknięcie powiadomienia (COM) z niepodniesionej powłoki do niej nie dociera (dziennik System: DCOM 10010). Dotyczy też 1.2.0.
- `main/activation.ts`: powiadomienia otwierają `santanapc://open/<cel>`; drugi egzemplarz zapisuje cel z białej listy do `%APPDATA%\SantanaPC\activation\signal`, działający sprawdza plik co 0,4 s. Nie dodawać tam żadnych ścieżek ani parametrów (granica uprawnień).
- Wersja przenośna zostaje przy COM. Otwarcie okna, gdy czeka aktualizacja, od razu o nią pyta (raz na wersję w sesji).
- Do sprawdzenia po instalacji: kliknięcie przy aplikacji uruchomionej z Harmonogramu.

## Analiza zrzutów i raport dla AI (2026-12-23, wydane jako 1.2.2, protokół v7)
- Parser `CdbOutput.cs`, walidacja debuggera `DebuggerPath.cs`, tryb awaryjny `DumpCopies.cs` + `main/cdb-user.ts` (opis w `protocol.md`).
- Nowe pola analizy są opcjonalne: starsze wpisy w `analyses.json` działają i mają przycisk „Analizuj ponownie”. Puste wpisy z `ok=true` są pomijane (`usable`).
- „Kopiuj raport dla AI”: `buildAiDumpReport` w `shared/report.ts`, zanonimizowany; sterownik NVIDIA jako `621.47 (32.0.16.2147)`.
- Rozszerzenie raportu (2026-12-23, wydane jako 1.2.3): inne kody z 7 dni, `ERROR_CODE`/`EXCEPTION_CODE` (tylko gdy są), monitory z `screen` Electrona, zdarzenia ±5 min (`eventsNear` w `main/diagnostics.ts`: osobne zapytanie `wevtutil` RenderedXml, limit 8 s, powtórzenia zwinięte jako ×N, najpierw źródła GPU/WHEA/zasilanie/dyski). Opisy zdarzeń anonimizować przed skróceniem.
- Mikrokod (2026-12-23, wydane jako 1.2.3): w nowszych kompilacjach Windows rejestr `Update Revision` ma 4 bajty zamiast 8; odczyt obsługuje oba formaty.
- Testy UI bez sprzętu: `SANTANA_SIDECAR` wskazujący atrapę. Nie uruchamiać drugiego prawdziwego sidecara obok zainstalowanej aplikacji: wspólny znacznik wentylatorów `fans-active`.

## Stabilność: „Wyczyść” i odłączone dyski (2026-12-24, wydane jako 1.2.4)
- Zdarzenia `disk` mają tylko numer (`Harddisk0`), a po wyjęciu dysku numery się przesuwają (błędy WD trafiały na konto Goodrama). `shared/disk-map.ts` ustala dysk z chwili zdarzenia z dziennika `Microsoft-Windows-Partition/Diagnostic` 1006 (bez administratora); numery seryjne tylko do porównań, nigdy do raportu.
- Dysk, którego nie ma w `Win32_DiskDrive`, daje tylko informację „jest odłączony”; zdarzenia Ntfs 55 z nieistniejących liter są pomijane we wnioskach. Gdy listy dysków nie da się odczytać, nic nie jest uznawane za odłączone.
- „Wyczyść” zapisuje `settings.diagSince` (IPC `diag:clear`), „Pokaż całą historię” to cofa. Dziennik Windows zostaje. Obejmuje też zrzuty, raport tekstowy i paczkę; migawki (`scanQuiet`) liczą zawsze pełny okres.
- WD Blue HDD wyjęty przez użytkownika 2026-12-24.

## Temperatura procesora: skoki a dławienie (2026-12-24, wydane jako 1.2.5)
- `SustainTracker` (`shared/sustain.ts`) jest wspólny dla powiadomień i Pulpitu: start przy ≥ 80% gorących próbek z 30 s, koniec poniżej 50%, przerwa > 10 s zeruje okno. `cpu-thermal` zalicza też `cpu-hot`.
- Pulpit: alerty CPU tylko z trackera, krótkie skoki jako `cpu-spike` (informacja, bez licznika w menu). Po otwarciu okna tracker jest uzupełniany z historii (`HistoryPoint.tj`).
- Alarm termiczny sidecara (wentylatory 100%) bez zmian.

## Podświetlenie RGB (2026-12-27, wydane jako 1.3.0, protokół v9)
- Zakładka „Podświetlenie” (`renderer/views/Rgb.tsx`, `RgbExtra.tsx`, `RgbRig.tsx`, style `.rgbx-*` w `styles.css`), logika okna `main/rgb.ts` (`RgbManager`), wspólne `shared/rgb.ts` (typy, `sanitizeRgbConfig`, `renderPreview` = ta sama matematyka co `RgbEffects.cs`). Ustawienia `settings.rgb` (`enabled` domyślnie false = żadnej komendy rgb*).
- Sidecar `Rgb/`: `PolychromeDevice.cs` (HID 26CE:01A2, HidSharp; `Guard` = biała lista: 0x10/0x11/0x12/0x14, nigdy 0x15/0xA4; 0x12 tylko z `rgbSave`), `RgbController.cs` (jeden wątek, ≤ 30 kl./s, zapisy stref sprzętowych z opóźnieniem ≥ 500 ms, migawka/przywracanie), `RgbEffects.cs`, `RgbLayout.cs` (tablica gniazd ramki), `CorsairDram.cs` (RAM).
- **Fakty sprzętowe (B760 Pro RS, sprawdzone):** odpowiedź kontrolera NIE powtarza komendy: [1]=0x00, [4] = numer tablicy/strefy, dane od [5]. Maska stref 0x4F (0,1,2,3,6), liczby diod 1,1,80,80,1E,1E,5,80, RGSwap 0xCF → kolory sprzętowe R,G,B. Ramki per-LED działają; czekanie na odpowiedź każdego z 16 pakietów dawało ~10 kl./s, więc ramki idą bez czekania (Drain przed pakietem). SignalRGB zostawia strefy w trybie 0xE3 → bez niego ciemno.
- **RAM Corsair Vengeance RGB DDR5 (CMH):** SMBus i801 przez moduł PawnIO z LHM (`RAMSPDToolkit DriverManager.Driver` → `ioctl_smbus_xfer`, bloki pakowane ręcznie), adresy tylko 0x19/0x1B po identyfikacji 0x43=0x1B, 0x44=0x04, mutex `Global\Access_SMBUS.HTP.Method` + `HardwareService.Sync`. Rejestr 0x30 nie odpowiada (NACK) → stałe opóźnienie. Stały kolor = efekt 0x10 (0x82←1) **i** tablica kolorów 10×(R,G,B,FF) (0x82←2), oba po zgodności CRC-8 z 0x42; bez tablicy świeci na biało. Tylko w trybie pełnym, osobny przełącznik.
- Narzędzia: `--diag-rgb` (odczyt), `--diag-rgb-walk <strefa> <n>`, `--diag-ram` (odczyt), `--diag-ram-save #rrggbb`. Konflikty RGB dopisane do jedynej listy `watch` w `FanManager.sendWatch`.
- U użytkownika: chłodzenie CPU (3 wentylatory) + wentylator obudowy = ARGB 2; ARGB 1 nic nie świeci; zapisane w płycie i RAM na stałe `#20A0FF`. Liczba diod ARGB 2 do ustawienia w zakładce.
- Test UI bez zainstalowanej wersji: profil `D:\SantanaPC-cache\rgb-test-profile` (`electron . --user-data-dir=…`). Nie uruchamiać dwóch sidecarów w trybie pełnym naraz przy operacjach na RAM.
- Od 1.3.1 `colorOrder` domyślnie `AUTO`: kolejność ramek per-LED wg bitu RGSwap złącza (bit → R,G,B, brak → G,R,B). W 1.3.0 domyślne GRB dawało fiolet zamiast niebieskiego (potwierdzone u użytkownika: ręczne RGB naprawia). Zapisane 'GRB' bez `colorOrderV: 2` jest migrowane na AUTO.

## Gaming Report i Fan Insights (2027-01-01, wydane jako 1.4.1)
- Napisane przez Astrę jako lokalna 1.4.0 (nigdy niepublikowana), sprawdzone i poprawione przed wydaniem. Protokół bez zmian (v9).
- `main/detect-game.ts` (`Detector`): okno na wierzchu (koffi, tylko ścieżka i rozmiar; ścieżka nigdy nie jest zapisywana) + lista znanych gier / katalog biblioteki (1,5 s) albo GPU ≥ 12% (8 s); `ignore` = programy, które nie są grami. Znane gry bez dostępu do ścieżki są rozpoznawane z `top.gpu`.
- `main/gaming.ts` (`Gaming`): sesje w `gaming.json` (30), koniec 5 s po zniknięciu procesu. Zapis także przy uśpieniu, zamykaniu i `session-end` (`stopGaming`); po `quitting` próbki nie otwierają nowych sesji. Lista `watch` idzie przez `FanManager.watchGames` (jedyne miejsce wysyłające `watch`).
- `renderer/views/Games.tsx`: `Games` (raporty) i `Insights` (panel w Wentylatorach).
- Kalibracja: brak potwierdzenia po 20 s (pierwszy pomiar ok. 7 s, na złączu bez wcześniejszych obrotów ok. 12 s, więc 10 s dawało fałszywy błąd).
- `notify.ts`: zdarzenia wybierane po `EventRecordID`, partie po 200 od najstarszych.
- Test: `node scripts/regression-gaming.cjs` (w `app/`). Do sprawdzenia u użytkownika: prawdziwa gra, Alt+Tab, panel po wybudzeniu.
