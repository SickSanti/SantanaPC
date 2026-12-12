import { execFile, spawn } from 'node:child_process';
import { ipcMain, shell } from 'electron';
import { isAllowedLink, type DriverInventory, type RawDriver, type WuResult } from '../shared/drivers';

/*
  Skaner sterowników — tylko odczyt, bez administratora. Dwa osobne wywołania PowerShell:
   - spis (CIM, ~2–3 s): sterowniki, urządzenia z problemem, płyta, BIOS,
   - Windows Update (COM, 10–60 s, wymaga internetu): sterowniki czekające do instalacji.
  Instalacja zawsze po stronie użytkownika: Windows Update (aktualizacje opcjonalne) albo strona producenta.
*/

const PS_INVENTORY = `
$ErrorActionPreference='SilentlyContinue'
$drv=@(Get-CimInstance Win32_PnPSignedDriver | Where-Object { $_.DeviceName -and $_.DriverVersion } | ForEach-Object {
  @{ name=$_.DeviceName; cls="$($_.DeviceClass)"; provider="$($_.DriverProviderName)"; version=$_.DriverVersion;
     date=$(if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { $null }); inf=$_.InfName } })
$prob=@(Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -and $_.ConfigManagerErrorCode -ne 0 } | ForEach-Object {
  @{ name=$(if ($_.Name) { $_.Name } else { $_.DeviceID }); code=[int]$_.ConfigManagerErrorCode; cls=$_.PNPClass } })
$bb=Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$bios=Get-CimInstance Win32_BIOS | Select-Object -First 1
$cpu=(Get-CimInstance Win32_Processor | Select-Object -First 1).Manufacturer
$vc64=Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64'
$vc86=Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x86'
$un=@(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object { $_.DisplayName } | ForEach-Object { "$($_.DisplayName)" })
$rt=@{
  vc64=$(if ($vc64.Installed -eq 1) { "$($vc64.Version)" } else { $null })
  vc86=$(if ($vc86.Installed -eq 1) { "$($vc86.Version)" } else { $null })
  vcOld=@($un | Where-Object { $_ -match 'Visual C\\+\\+ (2005|2008|2010|2012|2013)' })
  net=@($un | Where-Object { $_ -match 'Windows Desktop Runtime - ' })
  dx86=(Test-Path "$env:windir\\SysWOW64\\d3dx9_43.dll")
  dx64=(Test-Path "$env:windir\\System32\\d3dx9_43.dll")
}
[pscustomobject]@{
  runtimes=$rt
  drivers=$drv; problems=$prob
  board=$(if ($bb) { @{ maker="$($bb.Manufacturer)".Trim(); product="$($bb.Product)".Trim() } } else { $null })
  bios=$(if ($bios) { @{ version="$($bios.SMBIOSBIOSVersion)".Trim(); date=$(if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { $null }) } } else { $null })
  cpu="$cpu"
} | ConvertTo-Json -Depth 4 -Compress
`;

const PS_WU = `
$ErrorActionPreference='Stop'
try {
  $s=(New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
  $s.Online=$true
  $r=$s.Search("IsInstalled=0 and Type='Driver' and IsHidden=0")
  $items=@(foreach($u in $r.Updates){ @{ title=$u.Title; cls=$u.DriverClass; provider=$u.DriverProvider;
    date=$(if ($u.DriverVerDate) { ([datetime]$u.DriverVerDate).ToString('yyyy-MM-dd') } else { $null }) } })
  [pscustomobject]@{ ok=$true; items=$items } | ConvertTo-Json -Depth 4 -Compress
} catch {
  [pscustomobject]@{ ok=$false; error=$_.Exception.Message; items=@() } | ConvertTo-Json -Depth 4 -Compress
}
`;

const arr = <T>(x: T[] | T | null | undefined): T[] => (Array.isArray(x) ? x : x ? [x] : []);

function ps(script: string, timeout: number): Promise<{ out: string; err: string | null }> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, maxBuffer: 16 << 20, timeout }, (err, out) =>
      resolve({ out: String(out ?? '').trim(), err: err ? (err.killed ? 'Przekroczony czas.' : err.message.split('\n')[0]) : null }),
    );
  });
}

export async function scanInventory(): Promise<DriverInventory> {
  const at = Date.now();
  const r = await ps(PS_INVENTORY, 60_000);
  try {
    const j = JSON.parse(r.out);
    const cpu = String(j.cpu ?? '').toLowerCase();
    return {
      at,
      ok: true,
      drivers: arr<RawDriver>(j.drivers).map((d) => ({
        name: String(d.name ?? '').trim(),
        cls: String(d.cls ?? '').toUpperCase(),
        provider: String(d.provider ?? '').trim(),
        version: String(d.version ?? ''),
        date: d.date ?? null,
        inf: d.inf ?? null,
      })),
      problems: arr<{ name: string; code: number; cls: string | null }>(j.problems).map((p) => ({ name: String(p.name), code: Number(p.code), cls: p.cls ?? null })),
      board: j.board?.maker ? { maker: j.board.maker, product: j.board.product ?? '' } : null,
      bios: j.bios?.version ? { version: j.bios.version, date: j.bios.date ?? null } : null,
      cpuVendor: cpu.includes('intel') ? 'intel' : cpu.includes('amd') ? 'amd' : null,
      runtimes: j.runtimes
        ? {
            vc64: j.runtimes.vc64 || null,
            vc86: j.runtimes.vc86 || null,
            vcOld: arr<string>(j.runtimes.vcOld).map(String),
            net: arr<string>(j.runtimes.net).map(String),
            dx86: !!j.runtimes.dx86,
            dx64: !!j.runtimes.dx64,
          }
        : null,
    };
  } catch {
    return { at, ok: false, error: r.err ?? 'Nie udało się odczytać listy sterowników.', drivers: [], problems: [], board: null, bios: null, cpuVendor: null, runtimes: null };
  }
}

let wuCache: WuResult | null = null;
let wuRunning: Promise<WuResult> | null = null;

/** Ostatni udany wynik Windows Update z tej sesji (bez nowego zapytania). */
export const cachedWu = (): WuResult | null => wuCache;

export function scanWindowsUpdate(force: boolean): Promise<WuResult> {
  if (!force && wuCache && Date.now() - wuCache.at < 30 * 60_000) return Promise.resolve(wuCache);
  wuRunning ??= (async () => {
    const at = Date.now();
    const r = await ps(PS_WU, 180_000);
    let res: WuResult;
    try {
      const j = JSON.parse(r.out);
      res = {
        at,
        ok: !!j.ok,
        error: j.ok ? undefined : friendlyWuError(String(j.error ?? '')),
        items: arr<{ title: string; cls: string | null; provider: string | null; date: string | null }>(j.items).map((x) => ({
          title: String(x.title ?? ''),
          cls: x.cls ?? null,
          provider: x.provider ?? null,
          date: x.date ?? null,
        })),
      };
    } catch {
      res = { at, ok: false, error: r.err ?? 'Windows Update nie odpowiedział.', items: [] };
    }
    if (res.ok) wuCache = res;
    return res;
  })().finally(() => (wuRunning = null));
  return wuRunning;
}

function friendlyWuError(m: string): string {
  if (/0x8024402C|0x80072EE7|0x80072EFD|0x8024401/i.test(m)) return 'Brak połączenia z Windows Update (internet albo serwer).';
  if (/0x80070422/i.test(m)) return 'Usługa Windows Update jest wyłączona.';
  return `Windows Update zwrócił błąd: ${m.slice(0, 160)}`;
}

export function registerDrivers() {
  ipcMain.handle('drivers:scan', () => scanInventory());
  ipcMain.handle('drivers:wu', (_e, force: unknown) => scanWindowsUpdate(force === true));
  ipcMain.on('drivers:open', (_e, target: unknown) => {
    if (target === 'wu-optional') void shell.openExternal('ms-settings:windowsupdate-optionalupdates');
    else if (target === 'wu') void shell.openExternal('ms-settings:windowsupdate');
    else if (target === 'devmgmt') spawn('mmc.exe', ['devmgmt.msc'], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    else if (typeof target === 'string' && isAllowedLink(target)) void shell.openExternal(target);
  });
}
