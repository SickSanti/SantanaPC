# SantanaPC

Monitoring podzespołów, sterowanie wentylatorami i diagnostyka awarii dla Windows 11.

## ⬇️ [Pobierz najnowszą wersję](https://github.com/SickSanti/SantanaPC/releases/latest)

Na stronie wydania, w sekcji **Assets**, wybierz jeden plik:

- **`SantanaPC-Setup-<wersja>.exe`**: instalator. **Polecany.** Startuje z Windows i sam się aktualizuje.
- `SantanaPC-<wersja>-portable.exe`: wersja przenośna, bez instalacji. Nie startuje z Windows i nie aktualizuje się sama.

Pozostałe pliki (`latest.yml`, `.blockmap`) służą aktualizatorowi. Nie trzeba ich pobierać.

## Instalacja

1. Pobierz `SantanaPC-Setup-<wersja>.exe` i uruchom go.
2. Windows może pokazać niebieskie okno **„System Windows ochronił ten komputer”**, bo aplikacja nie jest podpisana płatnym certyfikatem. Kliknij **Więcej informacji**, potem **Uruchom mimo to**.
3. Zgódź się na uprawnienia administratora. Instalacja trwa kilka sekund i SantanaPC uruchamia się sama.
4. Żeby widzieć temperatury procesora, płyty i RAM, w aplikacji kliknij **Zainstaluj PawnIO**. To podpisany sterownik, który działa razem z anti-cheatami (Vanguard, EAC).

## Aktualizacje

SantanaPC sama sprawdza, czy jest nowa wersja, i pyta, czy zaktualizować. Ręcznie: **Ustawienia → Aktualizacje → Sprawdź teraz**.

## Co potrafi

- Pulpit z temperaturami, obciążeniem i ostrzeżeniami o dławieniu CPU i GPU.
- Czarna skrzynka: ostatnie 2 minuty przed awarią komputera, razem z listą procesów.
- Diagnostyka awarii: niebieskie ekrany, Kernel-Power 41, błędy sprzętowe WHEA, resety sterownika karty. Daje wnioski po polsku i zanonimizowany raport na forum.
- Zdrowie dysków (SMART) z alarmem, gdy przybywa uszkodzeń.
- Wentylatory: kalibracja, krzywe, profile, automatyczne profile pod gry. Bezpieczny powrót do BIOS-u.
- Migawki „Przed / Po” i audyt konfiguracji (XMP, ReBAR, odświeżanie monitorów, zrzuty pamięci).
