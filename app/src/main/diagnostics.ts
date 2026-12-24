import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CdbInfo, DumpConfig, NearEvent, RawEvent, SystemInfo } from '../shared/diag';
import type { DiskMapInput, DiskSeen } from '../shared/disk-map';

/*
  Zbieranie danych do diagnostyki — wszystko BEZ uprawnień administratora:
   - dziennik System i Application (wevtutil, XPath, 90 dni),
   - dane systemu i ustawienia zrzutów (jedno wywołanie PowerShell: CIM + rejestr),
   - lokalizacja debuggera (cdb.exe z Windows SDK albo alias cdbX64.exe paczki WinDbg).
  Wnioski wyciąga shared/diagnose.ts.
*/

function run(file: string, args: string[], maxBuffer = 64 << 20, timeout = 60_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer, timeout }, (err, out) => resolve(err && !out ? '' : out));
  });
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');

export function parseEventXml(xml: string, log: RawEvent['log']): RawEvent[] {
  const out: RawEvent[] = [];
  for (const m of xml.matchAll(/<Event [\s\S]*?<\/Event>/g)) {
    const e = m[0];
    const id = Number(/<EventID[^>]*>(\d+)<\/EventID>/.exec(e)?.[1] ?? 0);
    const provider = /<Provider Name=['"]([^'"]+)['"]/.exec(e)?.[1] ?? '';
    const level = Number(/<Level>(\d+)<\/Level>/.exec(e)?.[1] ?? 4);
    const time = Date.parse(/SystemTime=['"]([^'"]+)['"]/.exec(e)?.[1] ?? '');
    const data: Record<string, string> = {};
    const unnamed: string[] = [];
    for (const d of e.matchAll(/<Data(?: Name=['"]([^'"]*)['"])?\s*(?:\/>|>([\s\S]*?)<\/Data>)/g)) {
      const v = decode(d[2] ?? '');
      if (d[1]) data[d[1]] = v;
      else unnamed.push(v);
    }
    out.push({ log, id, provider, level, time, data, unnamed });
  }
  return out;
}

const SYSTEM_QUERY = (ms: number) =>
  `*[System[TimeCreated[timediff(@SystemTime) <= ${ms}] and (` +
  [
    "(Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=41)",
    "(Provider[@Name='EventLog'] and EventID=6008)",
    "(Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting'] and EventID=1001)",
    "Provider[@Name='Microsoft-Windows-WHEA-Logger']",
    "(Provider[@Name='disk'] and (EventID=7 or EventID=11 or EventID=51 or EventID=153))",
    "(Provider[@Name='storahci' or @Name='stornvme' or @Name='iaStorAVC' or @Name='iaStorVD'] and (EventID=129 or EventID=11))",
    "(Provider[@Name='Ntfs' or @Name='Microsoft-Windows-Ntfs'] and EventID=55)",
    "(Provider[@Name='nvlddmkm' or @Name='amdkmdag' or @Name='amdwddmg' or @Name='igfx'] and (Level=1 or Level=2 or Level=3))",
    "(Provider[@Name='Display'] and EventID=4101)",
    "(Provider[@Name='Microsoft-Windows-Kernel-General'] and EventID=12)",
  ].join(' or ') +
  ')]]';

const APP_QUERY = (ms: number) => `*[System[Provider[@Name='Windows Error Reporting'] and EventID=1001 and TimeCreated[timediff(@SystemTime) <= ${ms}]]]`;

export async function collectEvents(days: number): Promise<RawEvent[]> {
  const ms = days * 86_400_000;
  const [sys, app] = await Promise.all([
    run('wevtutil.exe', ['qe', 'System', `/q:${SYSTEM_QUERY(ms)}`, '/f:xml']),
    run('wevtutil.exe', ['qe', 'Application', `/q:${APP_QUERY(ms)}`, '/f:xml']),
  ]);
  const appEvents = parseEventXml(app, 'Application').filter((e) => /LiveKernelEvent|BlueScreen/i.test(e.data.EventName ?? e.unnamed[2] ?? ''));
  return [...parseEventXml(sys, 'System'), ...appEvents].sort((a, b) => a.time - b.time);
}

/** Historia numerów dysków (Partition/Diagnostic 1006) + to, co jest podłączone teraz. Bez pamięci podręcznej: dysk mógł właśnie zniknąć. */
export async function diskMap(): Promise<DiskMapInput> {
  const [xml, ps] = await Promise.all([
    run('wevtutil.exe', ['qe', 'Microsoft-Windows-Partition/Diagnostic', '/q:*[System[EventID=1006]]', '/f:xml']),
    run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='SilentlyContinue'; @{ disks=@(Get-CimInstance Win32_DiskDrive | ForEach-Object { @{ n=$_.Index; model=\"$($_.Model)\" } }); letters=@(Get-CimInstance Win32_LogicalDisk | ForEach-Object { $_.DeviceID }) } | ConvertTo-Json -Depth 3 -Compress",
      ],
      1 << 20,
      30_000,
    ),
  ]);
  const seen = parseEventXml(xml, 'System')
    .map((e): DiskSeen => ({ n: Number(e.data.DiskNumber), time: e.time, model: (e.data.Model ?? '').trim(), serial: (e.data.SerialNumber ?? '').trim() }))
    .filter((s) => Number.isInteger(s.n) && Number.isFinite(s.time) && s.model && s.model !== 'NULL')
    .sort((a, b) => a.time - b.time);
  try {
    const p = JSON.parse(ps.trim()) as { disks: { n: number; model: string }[]; letters: string[] };
    return { seen, connected: p.disks?.length ? p.disks : null, letters: p.letters?.length ? p.letters.map((l) => l.toUpperCase()) : null };
  } catch {
    return { seen, connected: null, letters: null };
  }
}

/** Czas ostatniego zdarzenia (dowolnego) w dzienniku System przed podanym momentem. */
export async function lastEventBefore(ms: number): Promise<number | null> {
  const iso = new Date(ms).toISOString();
  const xml = await run('wevtutil.exe', ['qe', 'System', `/q:*[System[TimeCreated[@SystemTime<'${iso}']]]`, '/f:xml', '/rd:true', '/c:1'], 1 << 20);
  const t = parseEventXml(xml, 'System')[0]?.time;
  return t && Number.isFinite(t) ? t : null;
}

const NEAR_MS = 5 * 60_000;
const NEAR_MAX = 5;
/** Źródła, które mówią coś o przyczynie awarii — mają pierwszeństwo przed resztą (np. częstym DistributedCOM). */
const NEAR_KEY = /nvlddmkm|amdkmdag|amdwddmg|igfx|^display$|dxgkrnl|whea|kernel-power|bugcheck|SystemErrorReporting|^disk$|stornvme|storahci|iastor|ntfs|volmgr|^application (error|hang)$/i;

/** Błędy i ostrzeżenia z jednego dziennika w podanym czasie, z opisem. null = dziennika nie dało się odczytać w 8 s. */
function readNear(log: RawEvent['log'], from: number, to: number): Promise<NearEvent[] | null> {
  const iso = (t: number) => new Date(t).toISOString();
  const query = `*[System[(Level=1 or Level=2 or Level=3) and TimeCreated[@SystemTime>='${iso(from)}' and @SystemTime<='${iso(to)}']]]`;
  return new Promise((resolve) => {
    // RenderedXml daje gotowy opis, a /uni:true poprawne polskie znaki.
    execFile(
      'wevtutil.exe',
      ['qe', log, `/q:${query}`, '/f:RenderedXml', '/uni:true', '/rd:true', '/c:1000'],
      { windowsHide: true, maxBuffer: 32 << 20, timeout: 8000, encoding: 'utf16le' },
      (err, out) => {
        if (err) return resolve(null);
        resolve(
          [...out.matchAll(/<Event [\s\S]*?<\/Event>/g)].flatMap(([xml]) =>
            parseEventXml(xml, log).map((e) => ({
              time: e.time,
              level: e.level,
              provider: e.provider,
              id: e.id,
              message: decode(/<Message>([\s\S]*?)<\/Message>/.exec(xml)?.[1] ?? '') || [...Object.values(e.data), ...e.unnamed].filter(Boolean).join(', '),
              count: 1,
            })),
          ),
        );
      },
    );
  });
}

/**
 * Najwyżej 5 błędów i ostrzeżeń najbliższych podanej chwili (±5 min), chronologicznie. Powtórzenia są zwinięte do najbliższego.
 * null = nie wiadomo (dziennik nieodczytany i nic nie znaleziono). Nigdy nie rzuca błędu.
 */
export async function eventsNear(at: number): Promise<NearEvent[] | null> {
  try {
    const logs = await Promise.all([readNear('System', at - NEAR_MS, at + NEAR_MS), readNear('Application', at - NEAR_MS, at + NEAR_MS)]);
    const dist = (e: NearEvent) => Math.abs(e.time - at);
    const groups = new Map<string, NearEvent>();
    for (const e of logs.flatMap((l) => l ?? []).sort((a, b) => dist(a) - dist(b))) {
      const key = `${e.provider}|${e.id}|${e.level}`;
      const g = groups.get(key);
      if (g) g.count++;
      else groups.set(key, e);
    }
    const all = [...groups.values()];
    if (!all.length && logs.includes(null)) return null;
    const key = all.filter((e) => NEAR_KEY.test(e.provider));
    const rest = all.filter((e) => !NEAR_KEY.test(e.provider));
    return [...key, ...rest].slice(0, NEAR_MAX).sort((a, b) => a.time - b.time);
  } catch {
    return null;
  }
}

// ---------- system, ustawienia zrzutów, cdb (jedno wywołanie PowerShell) ----------

// Mikrokod („Update Revision”): starsze Windows zapisują 8 bajtów (wersja w drugiej połowie), nowsze kompilacje tylko 4.
const PS_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'
$os=Get-CimInstance Win32_OperatingSystem
$cpu=Get-CimInstance Win32_Processor | Select-Object -First 1
$bb=Get-ItemProperty 'HKLM:\\HARDWARE\\DESCRIPTION\\System\\BIOS'
$cp=Get-ItemProperty 'HKLM:\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0'
$mc=$null; if ($cp.'Update Revision') { $b=[byte[]]$cp.'Update Revision'; if ($b.Length -ge 4) { $at=if ($b.Length -ge 8) { 4 } else { 0 }; $v=[BitConverter]::ToUInt32($b,$at); if ($v) { $mc='0x'+$v.ToString('X') } } }
$ver=Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
$gpu=@(Get-CimInstance Win32_VideoController | ForEach-Object { @{ name=$_.Name; driver=$_.DriverVersion } })
$ram=@(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { @{ maker=$_.Manufacturer; part=($_.PartNumber -as [string]).Trim(); gb=[math]::Round($_.Capacity/1GB); speed=$_.ConfiguredClockSpeed } })
$cc=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\CrashControl'
$mm=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management'
[pscustomobject]@{
  os = "$($ver.ProductName -replace 'Windows 10','Windows 11') $($ver.DisplayVersion) (build $($ver.CurrentBuild).$($ver.UBR))"
  build = [int]$ver.CurrentBuild
  cpu = $cpu.Name.Trim()
  microcode = $mc
  board = "$($bb.BaseBoardManufacturer) $($bb.BaseBoardProduct)"
  bios = "$($bb.BIOSVersion) ($($bb.BIOSReleaseDate))"
  gpus = $gpu
  ram = $ram
  crash = @{ enabled=$cc.CrashDumpEnabled; dir=$cc.MinidumpDir; autoReboot=$cc.AutoReboot }
  pagefile = (@($mm.PagingFiles) -join '; ')
} | ConvertTo-Json -Depth 4 -Compress
`;

interface PsResult {
  os: string;
  build: number;
  cpu: string;
  microcode: string | null;
  board: string;
  bios: string;
  gpus: { name: string; driver: string }[] | { name: string; driver: string };
  ram: { maker: string; part: string; gb: number; speed: number }[] | { maker: string; part: string; gb: number; speed: number };
  crash: { enabled: number | null; dir: string | null; autoReboot: number | null };
  pagefile: string | null;
}

// Pamięć podręczna na 5 min: po aktualizacji sterownika GPU migawka ma pokazać nową wersję bez restartu aplikacji.
let psCache: PsResult | null = null;
let psCacheAt = 0;

async function psInfo(): Promise<PsResult | null> {
  if (psCache && Date.now() - psCacheAt < 5 * 60_000) return psCache;
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_SCRIPT], 4 << 20, 45_000);
  try {
    psCache = JSON.parse(out.trim());
    psCacheAt = Date.now();
    return psCache;
  } catch {
    return null;
  }
}

const arr = <T>(x: T[] | T | null | undefined): T[] => (Array.isArray(x) ? x : x ? [x] : []);

export async function systemInfo(): Promise<SystemInfo> {
  const p = await psInfo();
  const ram = arr(p?.ram);
  const total = ram.reduce((a, r) => a + (r.gb || 0), 0);
  return {
    os: p?.os ?? null,
    cpu: p?.cpu ?? null,
    microcode: p?.microcode ?? null,
    board: p?.board ?? null,
    bios: p?.bios ?? null,
    gpus: arr(p?.gpus).map((g) => ({ name: g.name, driver: g.driver ?? null })),
    ram: {
      totalGB: total || null,
      modules: ram.map((r) => `${r.gb} GB ${(r.maker ?? '').trim()} ${r.part}`.replace(/\s+/g, ' ').trim()),
      speedMTs: ram[0]?.speed ?? null,
    },
  };
}

const DUMP_LABEL: Record<number, string> = {
  0: 'wyłączone',
  1: 'pełny zrzut pamięci',
  2: 'zrzut pamięci jądra',
  3: 'mały zrzut pamięci (minidump)',
  7: 'automatyczny zrzut pamięci',
};

export async function dumpConfig(): Promise<DumpConfig> {
  const p = await psInfo();
  const en = p?.crash?.enabled ?? null;
  const problems: string[] = [];
  if (en === 0) problems.push('Zapisywanie zrzutów pamięci jest wyłączone — po niebieskim ekranie nie da się ustalić przyczyny.');
  const pf = p?.pagefile ?? null;
  if (pf !== null && pf.trim() === '') problems.push('Plik stronicowania jest wyłączony — Windows nie zapisze zrzutu pamięci po awarii.');
  return {
    crashDumpEnabled: en,
    label: en === null ? 'nieznane' : (DUMP_LABEL[en] ?? `tryb ${en}`),
    minidumpDir: p?.crash?.dir ?? null,
    autoReboot: p?.crash?.autoReboot === null || p?.crash?.autoReboot === undefined ? null : !!p.crash.autoReboot,
    pagefile: pf,
    ok: problems.length === 0 && en !== null,
    problems,
  };
}

/**
 * Debugger + folder symboli (na dysku z miejscem — na C: bywa ciasno).
 * Nigdy nie zwracamy ścieżki z Program Files\WindowsApps: Windows blokuje jej uruchomienie. Paczkę WinDbg uruchamia się przez alias.
 */
export function cdbInfo(userData: string): CdbInfo {
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe',
    'C:\\Program Files\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe',
    local ? path.join(local, 'Microsoft', 'WindowsApps', 'cdbX64.exe') : null,
  ].filter((x): x is string => !!x);
  const cdb = candidates.find((c) => {
    try {
      // lstat, nie existsSync: alias to specjalny punkt systemu plików i existsSync zwraca dla niego false.
      fs.lstatSync(c);
      return true;
    } catch {
      return false;
    }
  });
  return { path: cdb ?? null, symbolCache: pickSymbolCache(userData) };
}

function freeGB(root: string): number {
  try {
    const s = fs.statfsSync(root);
    return (s.bavail * s.bsize) / 1e9;
  } catch {
    return 0;
  }
}

function pickSymbolCache(userData: string): string {
  const home = path.join(userData, 'symbols');
  const homeDrive = path.parse(userData).root;
  // Symbole to dziesiątki–setki MB. Przy ciasnym dysku systemowym (< 50 GB wolnego) wolimy inny dysk.
  if (freeGB(homeDrive) >= 50) return home;
  // Mało miejsca na dysku systemowym: inny dysk lokalny z największą ilością wolnego miejsca.
  let best: { root: string; free: number } | null = null;
  for (const l of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${l}:\\`;
    if (!fs.existsSync(root)) continue;
    const f = freeGB(root);
    if (f > 20 && (!best || f > best.free)) best = { root, free: f };
  }
  return best ? path.join(best.root, 'SantanaPC-cache', 'symbols') : home;
}
