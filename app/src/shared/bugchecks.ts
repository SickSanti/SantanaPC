/*
  Kody błędów krytycznych (bugcheck / BSOD / live dump) — nazwa i wyjaśnienie prostym językiem.
  Źródło nazw: dokumentacja Microsoft „Bug Check Code Reference”. Wskazówki: typowe przyczyny na PC do gier.
*/

export interface BugcheckInfo {
  name: string;
  plain: string;
  causes: string[];
  /** Główny podejrzany podzespół (do grupowania). */
  part: 'cpu' | 'ram' | 'gpu' | 'disk' | 'driver' | 'power' | 'system';
}

const DB: Record<number, BugcheckInfo> = {
  0x0a: { name: 'IRQL_NOT_LESS_OR_EQUAL', part: 'driver', plain: 'Sterownik odwołał się do pamięci, do której nie powinien.', causes: ['Wadliwy lub stary sterownik', 'Niestabilna pamięć RAM (XMP/EXPO)'] },
  0x1a: { name: 'MEMORY_MANAGEMENT', part: 'ram', plain: 'Błąd zarządzania pamięcią.', causes: ['Niestabilna pamięć RAM lub zbyt agresywny profil XMP/EXPO', 'Uszkodzony moduł RAM', 'Rzadziej: sterownik'] },
  0x1e: { name: 'KMODE_EXCEPTION_NOT_HANDLED', part: 'driver', plain: 'Sterownik spowodował nieobsłużony wyjątek.', causes: ['Wadliwy sterownik', 'Niestabilny procesor lub RAM'] },
  0x3b: { name: 'SYSTEM_SERVICE_EXCEPTION', part: 'driver', plain: 'Wyjątek w kodzie systemowym, zwykle przez sterownik.', causes: ['Sterownik karty graficznej lub antywirusa', 'Niestabilny RAM'] },
  0x50: { name: 'PAGE_FAULT_IN_NONPAGED_AREA', part: 'ram', plain: 'Odwołanie do nieistniejącej pamięci.', causes: ['Uszkodzony RAM', 'Wadliwy sterownik', 'Uszkodzony dysk / plik stronicowania'] },
  0x7a: { name: 'KERNEL_DATA_INPAGE_ERROR', part: 'disk', plain: 'System nie zdołał wczytać danych z dysku do pamięci.', causes: ['Uszkodzony dysk lub sektory', 'Luźny lub wadliwy kabel SATA', 'Rzadziej: RAM'] },
  0x7e: { name: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', part: 'driver', plain: 'Wątek systemowy spowodował nieobsłużony wyjątek.', causes: ['Wadliwy sterownik (nazwa w analizie zrzutu)'] },
  0x7f: { name: 'UNEXPECTED_KERNEL_MODE_TRAP', part: 'cpu', plain: 'Procesor zgłosił nieoczekiwany błąd w jądrze.', causes: ['Niestabilny procesor (podkręcanie, napięcie)', 'Uszkodzony RAM', 'Przegrzanie'] },
  0x9f: { name: 'DRIVER_POWER_STATE_FAILURE', part: 'driver', plain: 'Sterownik nie poradził sobie z usypianiem lub wybudzaniem.', causes: ['Sterownik urządzenia (często USB, Wi-Fi, karty graficznej)', 'Szybkie uruchamianie Windows'] },
  0xc2: { name: 'BAD_POOL_CALLER', part: 'driver', plain: 'Sterownik nieprawidłowo użył pamięci systemowej.', causes: ['Wadliwy sterownik'] },
  0xc5: { name: 'DRIVER_CORRUPTED_EXPOOL', part: 'driver', plain: 'Sterownik uszkodził pamięć systemową.', causes: ['Wadliwy sterownik', 'Niestabilny RAM'] },
  0xd1: { name: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL', part: 'driver', plain: 'Sterownik odwołał się do niedozwolonej pamięci.', causes: ['Sterownik sieciowy, karty graficznej lub dźwiękowej'] },
  0xef: { name: 'CRITICAL_PROCESS_DIED', part: 'system', plain: 'Zakończył się krytyczny proces systemu.', causes: ['Uszkodzone pliki systemu (sfc /scannow)', 'Błędy dysku', 'Niestabilny RAM lub procesor'] },
  0xf4: { name: 'CRITICAL_OBJECT_TERMINATION', part: 'disk', plain: 'Zakończył się krytyczny proces — często przez błędy odczytu dysku.', causes: ['Uszkodzony dysk systemowy', 'Kabel SATA'] },
  0x101: { name: 'CLOCK_WATCHDOG_TIMEOUT', part: 'cpu', plain: 'Jeden z rdzeni procesora przestał odpowiadać.', causes: ['Niestabilny procesor (napięcie, podkręcanie; Intel 13./14. gen — aktualizacja BIOS/mikrokodu)', 'Przegrzanie'] },
  0x109: { name: 'CRITICAL_STRUCTURE_CORRUPTION', part: 'ram', plain: 'Wykryto uszkodzenie kluczowych struktur jądra.', causes: ['Niestabilny RAM', 'Sterownik modyfikujący jądro (niektóre anty-cheaty, stare narzędzia)'] },
  0x113: { name: 'VIDEO_DXGKRNL_FATAL_ERROR', part: 'gpu', plain: 'Krytyczny błąd podsystemu grafiki.', causes: ['Sterownik karty graficznej', 'Karta graficzna'] },
  0x116: { name: 'VIDEO_TDR_FAILURE', part: 'gpu', plain: 'Karta graficzna przestała odpowiadać i nie dała się zresetować.', causes: ['Sterownik karty graficznej (czysta instalacja przez DDU)', 'Podkręcona karta', 'Zasilanie karty (zasilacz, przewody)', 'Przegrzanie'] },
  0x117: { name: 'VIDEO_TDR_TIMEOUT_DETECTED', part: 'gpu', plain: 'Karta graficzna przestała odpowiadać (zresetowana bez niebieskiego ekranu).', causes: ['Sterownik karty graficznej', 'Podkręcona karta', 'Zasilanie karty'] },
  0x119: { name: 'VIDEO_SCHEDULER_INTERNAL_ERROR', part: 'gpu', plain: 'Błąd harmonogramu karty graficznej.', causes: ['Sterownik karty graficznej', 'Niestabilny RAM'] },
  0x124: { name: 'WHEA_UNCORRECTABLE_ERROR', part: 'cpu', plain: 'Sprzęt zgłosił błąd, którego nie dało się naprawić.', causes: ['Niestabilny procesor (napięcie, podkręcanie, Intel 13./14. gen)', 'Przegrzanie', 'Niestabilny RAM', 'Rzadziej: zasilacz'] },
  0x133: { name: 'DPC_WATCHDOG_VIOLATION', part: 'driver', plain: 'Sterownik zbyt długo blokował procesor.', causes: ['Sterownik dysku (SATA/NVMe) albo firmware dysku', 'Sterownik karty graficznej lub sieciowej'] },
  0x139: { name: 'KERNEL_SECURITY_CHECK_FAILURE', part: 'driver', plain: 'Jądro wykryło uszkodzenie danych.', causes: ['Wadliwy sterownik', 'Niestabilny RAM'] },
  0x141: { name: 'VIDEO_ENGINE_TIMEOUT_DETECTED', part: 'gpu', plain: 'Karta graficzna przestała odpowiadać i została zresetowana (bez niebieskiego ekranu).', causes: ['Sterownik karty graficznej', 'Podkręcona karta lub pamięć VRAM', 'Zasilanie karty', 'Przegrzanie'] },
  0x154: { name: 'UNEXPECTED_STORE_EXCEPTION', part: 'disk', plain: 'Błąd odczytu skompresowanej pamięci — często przez dysk.', causes: ['Uszkodzony dysk', 'Niestabilny RAM'] },
  0x193: { name: 'VIDEO_DXGKRNL_LIVEDUMP', part: 'gpu', plain: 'Diagnostyczny zrzut podsystemu grafiki. Windows zapisał go po „czkawce” karty — sam w sobie nie jest awarią.', causes: ['Chwilowe zawieszenie sterownika karty', 'Zmiana trybu ekranu, odłączenie monitora'] },
  0x1a8: { name: 'BUGCODE_WIFIADAPTER_DRIVER', part: 'driver', plain: 'Problem sterownika Wi-Fi (zrzut diagnostyczny).', causes: ['Sterownik Wi-Fi'] },
  0x1b8: { name: 'MINCRYPT_SELF_TEST_FAILURE', part: 'system', plain: 'Błąd samotestu kryptografii.', causes: ['Uszkodzone pliki systemu'] },
};

export function bugcheckInfo(code: string | number | null | undefined): (BugcheckInfo & { code: string }) | null {
  if (code === null || code === undefined || code === '') return null;
  const n = typeof code === 'number' ? code : parseInt(String(code).replace(/^0x/i, ''), 16);
  if (!Number.isFinite(n) || n === 0) return null;
  const hex = '0x' + n.toString(16).toUpperCase().padStart(8, '0');
  const info = DB[n];
  return info ? { ...info, code: hex } : { code: hex, name: `Kod ${hex}`, part: 'system', plain: 'Kod spoza bazy SantanaPC — pełna analiza zrzutu (poziom 2) powie więcej.', causes: [] };
}
