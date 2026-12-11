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
- Windows 11 Insider 26H2 build 26300. i5-14600K, ASRock B760 Pro RS (SuperIO Nuvoton NCT6796D-R, 7 kanałów wentylatorów), RTX 4070 SUPER, 2× Corsair DDR5-6000 16 GB, NVMe ADATA SX8200 Pro + Goodram PX700, HDD WD Blue. Brak AIO na USB (VID_26CE to tylko RGB ASRock Polychrome).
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

## Etapy
1. **Audyt + szkielet + strumień na żywo w obu trybach**: kod gotowy, czeka na test użytkownika.
2. Dashboard (sparkline, ostrzeżenia o throttlingu) + czarna skrzynka (bufor 2 min) + zdrowie dysków.
3. Diagnostyka: analizator BSOD (nagłówki minidumpów i zdarzenia; poziom 2 przez cdb `!analyze -v`), Kernel-Power 41, WHEA, TDR, oś stabilności, zanonimizowany raport.
4. Wentylatory: kalibracja, krzywe z histerezą, Mix, profile, fail-safe „Przywróć BIOS”.
5. Pakowanie: instalator, autostart przez Harmonogram zadań z najwyższymi uprawnieniami (bez UAC przy każdym starcie).

Po każdym etapie podaj użytkownikowi konkretne kroki testu.
