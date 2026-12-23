/*
  Skaner sterowników — logika bez I/O. TYLKO informacja: SantanaPC niczego nie instaluje.
  Źródła (proces główny, bez administratora):
   - Win32_PnPSignedDriver: zainstalowane sterowniki (wersja, data, dostawca),
   - Win32_PnPEntity: urządzenia z problemem (ConfigManagerErrorCode ≠ 0),
   - Windows Update (COM Microsoft.Update.Session): sterowniki czekające do instalacji (w tym opcjonalne),
   - Win32_BaseBoard / Win32_BIOS: płyta i BIOS (link do strony producenta).
  Nie ma jednej bazy „najnowszych wersji” dla wszystkich producentów, więc oceniamy wiek sterownika
  i dajemy link tam, skąd się go pobiera. Karta graficzna: wersja w zapisie producenta (np. NVIDIA 621.47).
*/

export interface RawDriver {
  name: string;
  cls: string;
  provider: string;
  version: string;
  /** yyyy-mm-dd albo null */
  date: string | null;
  inf: string | null;
}

export interface RawProblem {
  name: string;
  code: number;
  cls: string | null;
}

export interface DriverInventory {
  at: number;
  ok: boolean;
  error?: string;
  drivers: RawDriver[];
  problems: RawProblem[];
  board: { maker: string; product: string } | null;
  bios: { version: string; date: string | null } | null;
  cpuVendor: 'intel' | 'amd' | null;
  /** biblioteki uruchomieniowe dla gier i programów (od 1.0.7) */
  runtimes: Runtimes | null;
}

export interface Runtimes {
  /** Visual C++ 2015–2022 (v14), np. „v14.51.36247.00”; null = brak */
  vc64: string | null;
  vc86: string | null;
  /** nazwy starszych pakietów Visual C++ 2005–2013 z listy programów */
  vcOld: string[];
  /** nazwy „Microsoft Windows Desktop Runtime - 8.0.12 (x64)” */
  net: string[];
  /** stary DirectX (d3dx9_43.dll) dla gier 32- i 64-bitowych */
  dx86: boolean;
  dx64: boolean;
}

export interface RuntimeRow {
  key: string;
  name: string;
  /** co jest zainstalowane */
  state: string;
  verdict: DrvVerdict;
  note: string;
  links: DriverLink[];
}

export interface WuDriver {
  title: string;
  cls: string | null;
  provider: string | null;
  date: string | null;
}

export interface WuResult {
  at: number;
  ok: boolean;
  error?: string;
  items: WuDriver[];
}

export type DrvVerdict = 'ok' | 'check' | 'old' | 'info';

export interface DriverLink {
  label: string;
  url: string;
}

export interface DriverRow {
  key: string;
  group: string;
  name: string;
  provider: string;
  version: string;
  /** wersja w zapisie producenta (NVIDIA 621.47), jeśli inna niż windowsowa */
  vendorVersion: string | null;
  date: string | null;
  ageDays: number | null;
  /** ile urządzeń korzysta z tego samego sterownika (np. chipset) */
  count: number;
  verdict: DrvVerdict;
  note: string;
  link: DriverLink | null;
}

export interface ProblemRow {
  name: string;
  code: number;
  cls: string | null;
  severe: boolean;
  text: string;
}

export interface DriverReport {
  rows: DriverRow[];
  problems: ProblemRow[];
  /** liczba sterowników do sprawdzenia (check + old) */
  attention: number;
}

export const VERDICT_TEXT: Record<DrvVerdict, string> = { ok: 'Aktualny', check: 'Sprawdź', old: 'Stary', info: 'Info' };

const DAY = 86_400_000;

const VIRTUAL = /virtual|virtualbox|vb-audio|voicemeeter|hyper-v|xvdd|vmware|wan miniport|tap-windows|wireguard|loopback|npcap|parsec|steam streaming|remote desktop|teamviewer|anydesk|nvidia broadcast/i;
const VIRTUAL_PROVIDERS = /^(xbox|oracle corporation|vb-audio software|vmware.*)$/i;

/** Klasy urządzeń, które mają realny wpływ na stabilność i wydajność. */
const GROUPS: Record<string, string> = {
  DISPLAY: 'Karta graficzna',
  NET: 'Sieć',
  BLUETOOTH: 'Bluetooth',
  MEDIA: 'Dźwięk i multimedia',
  SYSTEM: 'Chipset i płyta główna',
  SCSIADAPTER: 'Kontrolery dysków',
  HDC: 'Kontrolery dysków',
};
const GROUP_ORDER = ['Karta graficzna', 'Chipset i płyta główna', 'Sieć', 'Bluetooth', 'Dźwięk i multimedia', 'Kontrolery dysków', 'BIOS'];

/** NVIDIA: 32.0.16.2147 → 621.47 (ostatnia cyfra trzeciej części + czwarta część). */
export function nvidiaVersion(v: string): string | null {
  const p = v.split('.');
  if (p.length !== 4) return null;
  const s = `${p[2].slice(-1)}${p[3].padStart(4, '0')}`;
  if (!/^\d{5}$/.test(s)) return null;
  return `${s.slice(0, 3)}.${s.slice(3)}`;
}

/** „621.47 (32.0.16.2147)” dla NVIDII, dla pozostałych wersja z Windows. */
export function gpuDriverLabel(name: string, driver: string): string {
  const v = vendorOf('', name) === 'nvidia' ? nvidiaVersion(driver) : null;
  return v ? `${v} (${driver})` : driver;
}

function vendorOf(provider: string, name: string): 'nvidia' | 'amd' | 'intel' | 'realtek' | 'other' {
  const s = `${provider} ${name}`.toLowerCase();
  if (s.includes('nvidia')) return 'nvidia';
  if (/\bamd\b|advanced micro devices|radeon/.test(s)) return 'amd';
  if (s.includes('intel')) return 'intel';
  if (s.includes('realtek')) return 'realtek';
  return 'other';
}

export function boardLink(board: DriverInventory['board']): DriverLink | null {
  if (!board || !board.maker) return null;
  const q = `${board.maker} ${board.product} drivers support`.replace(/\s+/g, ' ').trim();
  return { label: `Strona płyty ${shortMaker(board.maker)} ${board.product}`.trim(), url: `https://www.google.com/search?q=${encodeURIComponent(q)}` };
}

function searchLink(provider: string, name: string): DriverLink {
  const q = `${shortMaker(provider)} ${name} driver`.replace(/\s+/g, ' ').trim();
  return { label: `Szukaj: ${shortMaker(provider) || name}`, url: `https://www.google.com/search?q=${encodeURIComponent(q)}` };
}

/** Porównanie wersji 1.2.10 > 1.2.9 (części liczbowe). */
export function cmpVersion(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

function shortMaker(m: string): string {
  return m.replace(/\b(Technology|Computer|Co\.?|Ltd\.?|Inc\.?|Corporation|International|INC\.)\b/gi, '').replace(/[,.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const LINKS = {
  nvidia: { label: 'NVIDIA: sterowniki', url: 'https://www.nvidia.com/pl-pl/drivers/' },
  amd: { label: 'AMD: sterowniki', url: 'https://www.amd.com/pl/support/download/drivers.html' },
  intelDsa: { label: 'Intel Driver & Support Assistant', url: 'https://www.intel.com/content/www/us/en/support/detect.html' },
  intelGpu: { label: 'Intel: sterowniki grafiki', url: 'https://www.intel.com/content/www/us/en/download/785597/intel-arc-iris-xe-graphics-windows.html' },
} satisfies Record<string, DriverLink>;

/** Dozwolone adresy do otwarcia z interfejsu (proces główny sprawdza każdy link). */
export const LINK_HOSTS = ['www.nvidia.com', 'www.amd.com', 'www.intel.com', 'www.google.com', 'aka.ms', 'learn.microsoft.com', 'www.microsoft.com', 'dotnet.microsoft.com'];

function age(date: string | null, now: number): number | null {
  if (!date) return null;
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY)) : null;
}

function years(d: number): string {
  const y = d / 365;
  if (y < 1) return `${Math.max(1, Math.round(d / 30))} mies.`;
  const r = Math.floor(y);
  return `${r} ${r === 1 ? 'rok' : r < 5 ? 'lata' : 'lat'}`;
}

export function isKeyDriver(d: RawDriver): boolean {
  if (!GROUPS[d.cls]) return false;
  if (/^microsoft$/i.test(d.provider.trim())) return false;
  if (VIRTUAL.test(d.name) || VIRTUAL_PROVIDERS.test(d.provider.trim())) return false;
  // SYSTEM: tylko chipset/ME/Serial IO producentów platformy — reszta (np. wirtualne magistrale programów) to szum.
  if (d.cls === 'SYSTEM') return /intel|amd|advanced micro devices/i.test(d.provider);
  return true;
}

export function judgeDrivers(inv: DriverInventory, now = Date.now()): DriverReport {
  const rows = new Map<string, DriverRow>();
  const board = boardLink(inv.board);

  for (const d of inv.drivers.filter(isKeyDriver)) {
    const group = GROUPS[d.cls];
    const vendor = vendorOf(d.provider, d.name);
    // Chipset: dziesiątki urządzeń z jednym plikiem INF — jeden wiersz na wersję.
    const chipsetInf = d.cls === 'SYSTEM' && !/management engine|serial io|gna|dptf|dynamic tuning|gpio|thermal/i.test(d.name);
    const key = chipsetInf ? `chipset|${d.provider.toLowerCase()}` : `${d.cls}|${d.name}|${d.version}`;
    const prev = rows.get(key);
    if (prev) {
      prev.count++;
      if (cmpVersion(d.version, prev.version) > 0) prev.version = d.version;
      continue;
    }
    const ageDays = age(d.date, now);
    const realDate = d.date !== null && d.date >= '2006-01-01';
    let verdict: DrvVerdict = 'ok';
    let note = '';
    let link: DriverLink | null = null;

    if (d.cls === 'DISPLAY') {
      link = vendor === 'nvidia' ? LINKS.nvidia : vendor === 'amd' ? LINKS.amd : vendor === 'intel' ? LINKS.intelGpu : board;
      if (ageDays !== null && realDate) {
        if (ageDays > 365) {
          verdict = 'old';
          note = `Sterownik karty ma ${years(ageDays)}. Producenci wydają nowe co kilka tygodni: poprawki do gier i stabilności.`;
        } else if (ageDays > 120) {
          verdict = 'check';
          note = `Sterownik ma ${years(ageDays)} — prawdopodobnie jest nowszy.`;
        } else note = 'Świeży sterownik.';
      }
    } else if (!realDate) {
      verdict = 'info';
      note = chipsetInf
        ? 'Plik INF chipsetu bez prawdziwej daty (tak robi producent celowo). Aktualizuje się pakietem „Chipset” ze strony płyty.'
        : 'Sterownik bez daty.';
      link = board;
    } else {
      // Płyta: chipset, ME, Serial IO i zintegrowany Realtek. Intel Wi-Fi/Bluetooth/LAN: Intel DSA. Peryferia: producent urządzenia.
      if (d.cls === 'SYSTEM' || vendor === 'realtek') link = board;
      else if (vendor === 'intel') link = LINKS.intelDsa;
      else if (vendor === 'nvidia') link = LINKS.nvidia;
      else if (vendor === 'amd') link = LINKS.amd;
      else link = searchLink(d.provider, d.name);
      const limit = /management engine/i.test(d.name) ? 2 * 365 : 3 * 365;
      if (ageDays !== null && ageDays > limit) {
        verdict = 'old';
        note = `Ma ${years(ageDays)}. Jeśli urządzenie działa bez problemów, aktualizacja nie jest konieczna — przy problemach (zrywanie sieci, trzaski dźwięku, BSOD) zacznij od niej.`;
      } else if (ageDays !== null) note = `Ma ${years(ageDays)}`.replace(/\.?$/, '.');
    }
    if (vendor === 'realtek' && verdict !== 'ok')
      note += ' Sterowniki Realtek (dźwięk, sieć) najlepiej brać ze strony płyty — Realtek sam do niej odsyła.';

    rows.set(key, {
      key,
      group,
      name: chipsetInf ? `Sterowniki chipsetu ${vendor === 'amd' ? 'AMD' : 'Intel'} (INF)` : d.name,
      provider: d.provider,
      version: d.version,
      vendorVersion: d.cls === 'DISPLAY' && vendor === 'nvidia' ? nvidiaVersion(d.version) : null,
      date: realDate ? d.date : null,
      ageDays: realDate ? ageDays : null,
      count: 1,
      verdict,
      note,
      link,
    });
  }

  if (inv.bios) {
    const ageDays = age(inv.bios.date, now);
    const old = ageDays !== null && ageDays > 365;
    rows.set('bios', {
      key: 'bios',
      group: 'BIOS',
      name: inv.board ? `BIOS płyty ${shortMaker(inv.board.maker)} ${inv.board.product}` : 'BIOS płyty głównej',
      provider: inv.board ? shortMaker(inv.board.maker) : '',
      version: inv.bios.version,
      vendorVersion: null,
      date: inv.bios.date,
      ageDays,
      count: 1,
      verdict: old ? 'check' : 'ok',
      note: old
        ? `BIOS ma ${years(ageDays!)}. Nowsze wersje przynoszą mikrokod procesora i poprawki stabilności pamięci. Aktualizuj tylko według instrukcji producenta płyty i nie wyłączaj komputera w trakcie.`
        : ageDays !== null
          ? `Ma ${years(ageDays)}`.replace(/\.?$/, '.')
          : '',
      link: board,
    });
  }

  const sorted = [...rows.values()].sort(
    (a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || rank(a.verdict) - rank(b.verdict) || a.name.localeCompare(b.name),
  );
  const problems = inv.problems.map(problemRow).sort((a, b) => Number(b.severe) - Number(a.severe));
  return { rows: sorted, problems, attention: sorted.filter((r) => r.verdict === 'old' || r.verdict === 'check').length };
}

const rank = (v: DrvVerdict) => ({ old: 0, check: 1, ok: 2, info: 3 })[v];

/** Kody Menedżera urządzeń (ConfigManagerErrorCode) po polsku. */
export function problemRow(p: RawProblem): ProblemRow {
  const T: Record<number, [boolean, string]> = {
    1: [true, 'Urządzenie nie jest poprawnie skonfigurowane — zainstaluj sterownik.'],
    3: [true, 'Sterownik może być uszkodzony albo brakuje pamięci.'],
    10: [true, 'Urządzenie nie może się uruchomić — najczęściej zły lub uszkodzony sterownik.'],
    12: [true, 'Konflikt zasobów z innym urządzeniem.'],
    14: [false, 'Wymaga ponownego uruchomienia komputera.'],
    18: [true, 'Sterownik trzeba zainstalować ponownie.'],
    19: [true, 'Uszkodzony wpis w rejestrze — zainstaluj sterownik ponownie.'],
    21: [false, 'Windows usuwa to urządzenie.'],
    22: [false, 'Urządzenie zostało wyłączone (ręcznie albo przez program).'],
    24: [true, 'Urządzenie nie jest obecne albo jest źle zainstalowane.'],
    28: [true, 'Brak sterownika — urządzenie nie działa.'],
    31: [true, 'Windows nie może wczytać sterownika.'],
    32: [false, 'Usługa sterownika jest wyłączona.'],
    37: [true, 'Sterownik zgłosił błąd przy starcie.'],
    39: [true, 'Sterownik jest uszkodzony albo go brakuje.'],
    43: [true, 'Urządzenie zgłosiło problem i zostało zatrzymane (kod 43) — sterownik albo sprzęt.'],
    45: [false, 'Urządzenie nie jest teraz podłączone.'],
    48: [true, 'Sterownik zablokowany, bo znany z problemów — potrzebna nowsza wersja.'],
    52: [true, 'Windows nie może zweryfikować podpisu sterownika.'],
  };
  const [severe, text] = T[p.code] ?? [true, `Problem z urządzeniem (kod ${p.code}).`];
  return { name: p.name, code: p.code, cls: p.cls, severe, text };
}

export function isAllowedLink(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && LINK_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

// ---------- biblioteki dla gier ----------

/** Programy zbudowane nowszym Visual Studio (17.10+) wymagają co najmniej 14.40 — starsze potrafią zamknąć grę bez komunikatu. */
const VC_MIN = '14.40';
const VC_LINKS = {
  x64: { label: 'Pobierz x64 (Microsoft)', url: 'https://aka.ms/vs/17/release/vc_redist.x64.exe' },
  x86: { label: 'Pobierz x86 (Microsoft)', url: 'https://aka.ms/vs/17/release/vc_redist.x86.exe' },
  all: { label: 'Wszystkie wersje (Microsoft)', url: 'https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist' },
  dx: { label: 'DirectX End-User Runtime (Microsoft)', url: 'https://www.microsoft.com/en-us/download/details.aspx?id=35' },
  net: { label: '.NET (Microsoft)', url: 'https://dotnet.microsoft.com/download/dotnet' },
} satisfies Record<string, DriverLink>;

const cleanV = (v: string | null) => (v ? v.replace(/^v/i, '').replace(/(\.0+)+$/, '') : null);

export function judgeRuntimes(rt: Runtimes | null): RuntimeRow[] {
  if (!rt) return [];
  const rows: RuntimeRow[] = [];

  // Visual C++ 2015–2022: najważniejsze — używa ich większość gier i launcherów.
  for (const arch of ['x64', 'x86'] as const) {
    const v = cleanV(arch === 'x64' ? rt.vc64 : rt.vc86);
    const missing = !v;
    const old = !!v && cmpVersion(v, VC_MIN) < 0;
    rows.push({
      key: `vc-${arch}`,
      name: `Visual C++ 2015–2022 (${arch})`,
      state: v ? `wersja ${v}` : 'brak',
      verdict: missing || old ? 'old' : 'ok',
      note: missing
        ? `Brakuje — ${arch === 'x86' ? 'gry i programy 32-bitowe (wiele launcherów)' : 'gry i programy 64-bitowe'} mogą nie startować z błędem „brak VCRUNTIME140.dll / MSVCP140.dll”.`
        : old
          ? `Starsza niż ${VC_MIN} — nowsze gry potrafią się przez to zamykać bez komunikatu. Instalator nadpisze ją nowszą.`
          : arch === 'x86'
            ? 'Potrzebna także na 64-bitowym Windows — dla programów 32-bitowych.'
            : 'Aktualna.',
      links: missing || old ? [VC_LINKS[arch]] : [],
    });
  }

  // Starsze Visual C++ (2005–2013): tylko dla starszych gier. Brak to nie błąd.
  const have = new Set<string>();
  for (const n of rt.vcOld) {
    const y = /(2005|2008|2010|2012|2013)/.exec(n)?.[1];
    if (!y) continue;
    const a = /x64/i.test(n) ? 'x64' : 'x86';
    have.add(`${y} ${a}`);
  }
  const years = ['2005', '2008', '2010', '2012', '2013'];
  const list = years.map((y) => [y, have.has(`${y} x86`), have.has(`${y} x64`)] as const).filter(([, a, b]) => a || b);
  rows.push({
    key: 'vc-old',
    name: 'Visual C++ 2005–2013 (starsze)',
    state: list.length ? list.map(([y, a, b]) => `${y} ${[a && 'x86', b && 'x64'].filter(Boolean).join('+')}`).join(', ') : 'brak',
    verdict: 'info',
    note: list.length
      ? 'Używają ich starsze gry. Nie odinstalowuj — nowsza wersja ich nie zastępuje.'
      : 'Nie ma żadnej. To normalne na świeżym Windows — instaluj tylko, jeśli starsza gra o to poprosi (zwykle robi to sama).',
    links: list.length ? [] : [VC_LINKS.all],
  });

  // DirectX 9–11 „June 2010” (d3dx9_43.dll itp.) — Windows 11 ma DirectX 12, ale nie stare biblioteki pomocnicze.
  const dxOk = rt.dx86 && rt.dx64;
  rows.push({
    key: 'dx',
    name: 'DirectX — starsze biblioteki (9–11)',
    state: dxOk ? 'zainstalowane' : rt.dx86 || rt.dx64 ? `tylko ${rt.dx86 ? 'x86' : 'x64'}` : 'brak',
    verdict: dxOk ? 'ok' : 'check',
    note: dxOk
      ? 'Starsze gry (np. na DirectX 9) mają, czego potrzebują.'
      : 'Windows 11 ma DirectX 12, ale bez starszych plików (d3dx9_43.dll, xinput1_3.dll). Starsze gry mogą zgłaszać ich brak — instalator Microsoftu doinstaluje tylko to, czego brakuje.',
    links: dxOk ? [] : [VC_LINKS.dx],
  });

  // .NET Desktop Runtime — programy zwykle same proszą o konkretną wersję.
  const majors = [...new Set(rt.net.map((n) => /Runtime - (\d+)\./.exec(n)?.[1]).filter((x): x is string => !!x))].sort((a, b) => Number(a) - Number(b));
  rows.push({
    key: 'net',
    name: '.NET Desktop Runtime',
    state: majors.length ? majors.map((m) => `.NET ${m}`).join(', ') : 'brak',
    verdict: 'info',
    note: majors.length
      ? 'Aktualizuje go Windows Update. Kilka wersji naraz to normalne — każdy program używa swojej.'
      : 'Nie ma. Programy, które go potrzebują, same podają link do pobrania.',
    links: majors.length ? [] : [VC_LINKS.net],
  });
  return rows;
}
