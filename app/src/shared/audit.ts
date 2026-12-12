import type { GpuBar, MonitorInfo } from './protocol';

/*
  Audyt konfiguracji („Sprawdź konfigurację”) — najczęstsze błędy w ustawieniach komputera.
  Tylko odczyt. Zbieranie danych: main/audit.ts (PowerShell + powercfg) i sidecar (monitory, ReBAR).
  Ta część to czysta logika: werdykt + wyjaśnienie po ludzku.
*/

export type Verdict = 'ok' | 'warn' | 'info';

export interface AuditItem {
  id: string;
  group: 'ram' | 'monitor' | 'gpu' | 'dumps' | 'faststartup' | 'power';
  title: string;
  verdict: Verdict;
  /** krótko: co jest ustawione */
  value: string;
  /** po ludzku: co to znaczy i co zrobić */
  explain: string;
  /** opcjonalna akcja (jedyna zmieniająca coś — po wyraźnym potwierdzeniu) */
  action?: 'enableDumps';
}

export interface AuditReport {
  at: number;
  items: AuditItem[];
  /** monitory z odświeżaniem (od 1.1.0; do podsumowania sprzętu w paczce .santanapc) */
  monitors?: MonitorInfo[] | null;
}

export const VERDICT_LABEL: Record<Verdict, string> = { ok: 'OK', warn: 'Ostrzeżenie', info: 'Do sprawdzenia' };

export interface RamModule {
  maker: string;
  part: string;
  gb: number;
  /** Win32_PhysicalMemory.Speed — prędkość znamionowa JEDEC z SPD */
  speed: number | null;
  /** ConfiguredClockSpeed — prędkość, z którą pamięć pracuje teraz (MT/s) */
  configured: number | null;
  /** SMBIOSMemoryType: 26 = DDR4, 34 = DDR5 */
  type: number | null;
}

export interface AuditInput {
  ram: RamModule[];
  monitors: MonitorInfo[] | null;
  gpuBars: GpuBar[] | null;
  gpuNames: string[];
  crashDumpEnabled: number | null;
  pagefile: string | null;
  hiberboot: number | null;
  hibernate: number | null;
  powerScheme: { guid: string | null; name: string | null };
  /** minimalny stan procesora na zasilaniu sieciowym, % */
  minCpuAc: number | null;
}

const KNOWN_SPEEDS = [2133, 2400, 2666, 2800, 2933, 3000, 3200, 3333, 3466, 3600, 3733, 3800, 3866, 4000, 4133, 4266, 4400, 4600, 4800, 5000, 5200, 5400, 5600, 6000, 6200, 6400, 6600, 6800, 7000, 7200, 7600, 8000, 8200, 8400];

/**
 * Prędkość „z pudełka” odczytana z numeru katalogowego (np. Corsair CMK32GX5M2B6000C36, G.Skill F5-6000J3038F16G,
 * Kingston KF560C36, Crucial BL2K16G36C16U4B). null = nie da się ustalić.
 */
export function partSpeed(part: string): number | null {
  const p = part.toUpperCase();
  for (const m of p.matchAll(/(\d{4})/g)) {
    const n = Number(m[1]);
    if (KNOWN_SPEEDS.includes(n)) return n;
  }
  const kf = /^KF\d(\d{2})C/.exec(p) ?? /G(\d{2})C\d{2}/.exec(p);
  if (kf) {
    const n = Number(kf[1]) * 100;
    if (KNOWN_SPEEDS.includes(n) || KNOWN_SPEEDS.includes(n + 66) || KNOWN_SPEEDS.includes(n + 33)) return n;
  }
  return null;
}

const ddr = (type: number | null, speed: number | null) =>
  type === 34 ? 'DDR5' : type === 26 ? 'DDR4' : type === 24 ? 'DDR3' : speed && speed >= 4800 ? 'DDR5' : speed ? 'DDR4' : 'RAM';

function judgeRam(mods: RamModule[]): AuditItem {
  const base: Omit<AuditItem, 'verdict' | 'value' | 'explain'> = { id: 'ram', group: 'ram', title: 'Pamięć RAM: XMP / EXPO' };
  if (!mods.length) return { ...base, verdict: 'info', value: 'brak danych', explain: 'Windows nie podał informacji o modułach pamięci.' };
  const configured = Math.min(...mods.map((m) => m.configured ?? Infinity));
  const jedec = Math.max(...mods.map((m) => m.speed ?? 0)) || null;
  const rated = mods.map((m) => partSpeed(m.part)).find((x) => x !== null) ?? null;
  const kind = ddr(mods[0].type, jedec);
  const total = mods.reduce((a, m) => a + (m.gb || 0), 0);
  const value = Number.isFinite(configured) ? `${kind} ${configured} MT/s · ${mods.length}× (${total} GB)` : `${kind} · ${total} GB`;
  const mixed = new Set(mods.map((m) => m.part)).size > 1;
  const mixNote = mixed ? ' Moduły mają różne numery katalogowe — mieszane zestawy częściej sprawiają problemy ze stabilnością na profilu XMP/EXPO.' : '';

  if (!Number.isFinite(configured)) return { ...base, verdict: 'info', value, explain: 'Nie udało się odczytać bieżącej prędkości pamięci.' + mixNote };
  if (rated && configured < rated - 100)
    return {
      ...base,
      verdict: 'warn',
      value,
      explain: `Pamięć jest sprzedawana jako ${rated} MT/s, a pracuje z prędkością ${configured} MT/s. Prawdopodobnie w BIOS-ie wyłączony jest profil XMP (Intel) albo EXPO (AMD). Włącz go w BIOS-ie (zwykle zakładka „OC”/„Ai Tweaker”, opcja „XMP”/„EXPO”/„DOCP”) — to darmowe kilka–kilkanaście procent wydajności w grach.${mixNote}`,
    };
  if (jedec && configured > jedec + 100)
    return { ...base, verdict: 'ok', value, explain: `Profil XMP/EXPO jest włączony: pamięć pracuje szybciej (${configured} MT/s) niż standard JEDEC (${jedec} MT/s).${mixNote}` };
  if (rated && configured >= rated - 100)
    return { ...base, verdict: 'ok', value, explain: `Pamięć pracuje z prędkością znamionową (${rated} MT/s).${mixNote}` };
  return {
    ...base,
    verdict: 'info',
    value,
    explain: `Pamięć pracuje z prędkością standardową JEDEC (${configured} MT/s). Jeśli na naklejce modułu albo w specyfikacji jest wyższa wartość (np. ${kind === 'DDR5' ? '6000' : '3600'}), włącz profil XMP/EXPO w BIOS-ie.${mixNote}`,
  };
}

function judgeMonitors(mons: MonitorInfo[] | null): AuditItem[] {
  if (mons === null)
    return [{ id: 'monitor', group: 'monitor', title: 'Odświeżanie monitora', verdict: 'info', value: 'brak danych', explain: 'Czujniki nie działają — uruchom je ponownie i powtórz sprawdzenie.' }];
  if (!mons.length) return [{ id: 'monitor', group: 'monitor', title: 'Odświeżanie monitora', verdict: 'info', value: 'brak monitorów', explain: 'Nie znaleziono aktywnych monitorów.' }];
  return mons.map((m, i) => {
    const base = { id: `monitor-${i}`, group: 'monitor' as const, title: `Monitor: ${m.name}${m.primary && mons.length > 1 ? ' (główny)' : ''}`, value: `${m.width}×${m.height} · ${m.hz} Hz (max ${m.maxHz} Hz)` };
    if (m.maxHz > m.hz + 1)
      return {
        ...base,
        verdict: 'warn' as const,
        explain: `Monitor obsługuje ${m.maxHz} Hz w tej rozdzielczości, a działa na ${m.hz} Hz. Obraz w grach i przewijanie są mniej płynne. Zmień: Ustawienia → System → Ekran → Zaawansowane ustawienia wyświetlania → Wybierz częstotliwość odświeżania → ${m.maxHz} Hz. Jeśli tej opcji nie ma, sprawdź kabel (DisplayPort / HDMI 2.1).`,
      };
    return { ...base, verdict: 'ok' as const, explain: m.maxHz > 60 ? `Monitor działa z najwyższym dostępnym odświeżaniem (${m.hz} Hz).` : 'Monitor działa z najwyższym dostępnym odświeżaniem.' };
  });
}

function judgeRebar(bars: GpuBar[] | null, gpuNames: string[]): AuditItem {
  const base = { id: 'rebar', group: 'gpu' as const, title: 'Resizable BAR' };
  const nvidia = bars?.find((b) => b.bar1MB !== null);
  if (nvidia && nvidia.bar1MB !== null) {
    const on = nvidia.bar1MB > 512;
    return on
      ? { ...base, verdict: 'ok', value: `włączony (${nvidia.name})`, explain: `Procesor ma dostęp do całej pamięci karty naraz (okno BAR ${fmtMB(nvidia.bar1MB)}). Część gier działa dzięki temu szybciej.` }
      : {
          ...base,
          verdict: 'warn',
          value: `wyłączony (${nvidia.name})`,
          explain: `Okno BAR ma tylko ${fmtMB(nvidia.bar1MB)}. W BIOS-ie włącz „Above 4G Decoding” i „Re-Size BAR Support” (wymaga trybu UEFI, CSM wyłączony). Zysk zależy od gry: zwykle 0–10%.`,
        };
  }
  const dedicated = gpuNames.find((n) => /radeon|amd|arc/i.test(n));
  return {
    ...base,
    verdict: 'info',
    value: 'nie można sprawdzić',
    explain: dedicated
      ? `Dla tej karty (${dedicated}) automatyczne sprawdzenie nie jest dostępne. AMD: otwórz AMD Software → Wydajność → Smart Access Memory. Intel Arc: Intel Graphics Software → System.`
      : bars === null
        ? 'Czujniki nie działają — uruchom je ponownie i powtórz sprawdzenie.'
        : 'Sprawdzenie działa dla kart NVIDIA (sterownik z NVML).',
  };
}

const fmtMB = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(0)} GB` : `${mb.toFixed(0)} MB`);

function judgeDumps(en: number | null, pagefile: string | null): AuditItem {
  const base = { id: 'dumps', group: 'dumps' as const, title: 'Zrzuty pamięci po BSOD (Minidump)' };
  const labels: Record<number, string> = { 1: 'pełny zrzut', 2: 'zrzut jądra', 3: 'mały zrzut (minidump)', 7: 'automatyczny zrzut' };
  if (en === null) return { ...base, verdict: 'info', value: 'nieznane', explain: 'Nie udało się odczytać ustawień zrzutów pamięci.' };
  if (en === 0)
    return {
      ...base,
      verdict: 'warn',
      value: 'wyłączone',
      explain: 'Po niebieskim ekranie Windows nie zapisze żadnego zrzutu — nie da się potem ustalić, który sterownik albo podzespół zawinił. Zalecane: włączyć mały zrzut (kilka MB na awarię).',
      action: 'enableDumps',
    };
  if (pagefile !== null && pagefile.trim() === '')
    return { ...base, verdict: 'warn', value: `${labels[en] ?? `tryb ${en}`}, ale bez pliku stronicowania`, explain: 'Plik stronicowania jest wyłączony, więc Windows nie ma gdzie zapisać zrzutu. Włącz plik stronicowania (zarządzany przez system) na dysku C:.' };
  return { ...base, verdict: 'ok', value: labels[en] ?? `tryb ${en}`, explain: 'Po niebieskim ekranie Windows zapisze zrzut pamięci, który SantanaPC potrafi przeanalizować (Diagnostyka).' };
}

function judgeFastStartup(hiberboot: number | null, hibernate: number | null): AuditItem {
  const base = { id: 'faststartup', group: 'faststartup' as const, title: 'Szybkie uruchamianie (Fast Startup)' };
  if (hiberboot === null) return { ...base, verdict: 'info', value: 'nieznane', explain: 'Nie udało się odczytać ustawienia.' };
  if (hiberboot === 1 && hibernate === 0)
    return { ...base, verdict: 'ok', value: 'nieaktywne (hibernacja wyłączona)', explain: 'Opcja jest zaznaczona, ale nie działa, bo hibernacja jest wyłączona. „Zamknij” wyłącza komputer w pełni.' };
  if (hiberboot === 1)
    return {
      ...base,
      verdict: 'warn',
      value: 'włączone',
      explain:
        '„Zamknij” nie wyłącza w pełni systemu, tylko hibernuje jądro i sterowniki. Przez to sterowniki nie startują od zera, a błędy (np. z wybudzaniem, USB, kartą sieciową) potrafią „przetrwać” wyłączenie. Przy problemach ze stabilnością wyłącz: Panel sterowania → Opcje zasilania → Wybierz działanie przycisków zasilania → odznacz „Włącz szybkie uruchamianie”.',
    };
  return { ...base, verdict: 'ok', value: 'wyłączone', explain: 'Każde „Zamknij” uruchamia sterowniki od zera — najlepsze ustawienie przy diagnozowaniu problemów.' };
}

const POWER_SAVER = 'a1841308-3541-4fab-bc81-f71556f20b4a';
const SCHEMES: Record<string, string> = {
  '381b4222-f694-41f0-9685-ff5bb260df2e': 'Zrównoważony',
  '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c': 'Wysoka wydajność',
  'e9a42b02-d5df-448d-aa00-03f14749eb61': 'Najwyższa wydajność',
  [POWER_SAVER]: 'Oszczędzanie energii',
};

function judgePower(scheme: AuditInput['powerScheme'], minAc: number | null): AuditItem {
  const base = { id: 'power', group: 'power' as const, title: 'Plan zasilania Windows' };
  const guid = scheme.guid?.toLowerCase() ?? null;
  const name = (guid && SCHEMES[guid]) || scheme.name || 'nieznany';
  const value = `${name}${minAc !== null ? ` · min. stan procesora ${minAc}%` : ''}`;
  if (guid === POWER_SAVER)
    return { ...base, verdict: 'warn', value, explain: 'Plan „Oszczędzanie energii” ogranicza wydajność procesora. Na komputerze stacjonarnym wybierz „Zrównoważony”: Panel sterowania → Opcje zasilania.' };
  if (minAc !== null && minAc >= 90)
    return {
      ...base,
      verdict: 'warn',
      value,
      explain: `Minimalny stan procesora to ${minAc}% — procesor nie zrzuca taktowania w spoczynku. Komputer jest przez to cieplejszy i głośniejszy, a zysk w grach jest znikomy. Takie plany często ustawiają programy typu „Booster”. Wybierz plan „Zrównoważony”: Panel sterowania → Opcje zasilania.`,
    };
  return { ...base, verdict: 'ok', value, explain: 'Procesor może zwalniać w spoczynku i przyspieszać pod obciążeniem.' };
}

export function judgeAudit(input: AuditInput): AuditItem[] {
  return [
    judgeRam(input.ram),
    ...judgeMonitors(input.monitors),
    judgeRebar(input.gpuBars, input.gpuNames),
    judgeDumps(input.crashDumpEnabled, input.pagefile),
    judgeFastStartup(input.hiberboot, input.hibernate),
    judgePower(input.powerScheme, input.minCpuAc),
  ];
}
