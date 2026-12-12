import { execFile } from 'node:child_process';
import { judgeAudit, type AuditInput, type AuditReport, type RamModule } from '../shared/audit';
import type { SidecarManager } from './sidecar';

/*
  Zbieranie danych do audytu konfiguracji — bez administratora, tylko odczyt:
   - jedno wywołanie PowerShell: moduły RAM (CIM), karty graficzne, rejestr (zrzuty, Fast Startup, hibernacja),
     powercfg (aktywny plan i minimalny stan procesora),
   - sidecar: monitory (tryby wyświetlania) i okno BAR karty NVIDIA.
*/

const PS = `
$ErrorActionPreference='SilentlyContinue'
$ram=@(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { @{ maker=("$($_.Manufacturer)").Trim(); part=("$($_.PartNumber)").Trim(); gb=[math]::Round($_.Capacity/1GB); speed=$_.Speed; configured=$_.ConfiguredClockSpeed; type=$_.SMBIOSMemoryType } })
$gpu=@(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
$cc=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\CrashControl'
$mm=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management'
$pw=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power'
$hb=Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power'
$scheme=(powercfg /getactivescheme) -join ' '
$min=@((powercfg /query SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN) | Select-String -Pattern '0x[0-9a-fA-F]{8}' -AllMatches | ForEach-Object { $_.Matches } | ForEach-Object { $_.Value })
[pscustomobject]@{
  ram = $ram
  gpus = $gpu
  crash = $cc.CrashDumpEnabled
  pagefile = (@($mm.PagingFiles) -join '; ')
  hiberboot = $pw.HiberbootEnabled
  hibernate = $hb.HibernateEnabled
  scheme = $scheme
  minAc = $(if ($min.Count -ge 2) { [Convert]::ToInt32($min[$min.Count-2], 16) } else { $null })
} | ConvertTo-Json -Depth 4 -Compress
`;

interface PsOut {
  ram: Partial<RamModule>[] | Partial<RamModule> | null;
  gpus: string[] | string | null;
  crash: number | null;
  pagefile: string | null;
  hiberboot: number | null;
  hibernate: number | null;
  scheme: string | null;
  minAc: number | null;
}

const arr = <T>(x: T[] | T | null | undefined): T[] => (Array.isArray(x) ? x : x ? [x] : []);

function ps(): Promise<PsOut | null> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS], { windowsHide: true, maxBuffer: 4 << 20, timeout: 45_000 }, (_err, out) => {
      try {
        resolve(JSON.parse(String(out).trim()));
      } catch {
        resolve(null);
      }
    });
  });
}

export async function runAudit(sidecar: SidecarManager): Promise<AuditReport> {
  const wait = sidecar.waitFor('auditInfo', () => true, 15_000);
  const asked = sidecar.send({ cmd: 'auditProbe' });
  const [p, probe] = await Promise.all([ps(), asked ? wait : Promise.resolve(null)]);

  const scheme = p?.scheme ?? '';
  const input: AuditInput = {
    ram: arr(p?.ram).map((r) => ({
      maker: r.maker ?? '',
      part: r.part ?? '',
      gb: Number(r.gb) || 0,
      speed: r.speed ?? null,
      configured: r.configured ?? null,
      type: r.type ?? null,
    })),
    monitors: probe ? probe.monitors : null,
    gpuBars: probe ? probe.gpus : null,
    gpuNames: arr(p?.gpus),
    crashDumpEnabled: p?.crash ?? null,
    pagefile: p ? (p.pagefile ?? '') : null,
    hiberboot: p?.hiberboot ?? null,
    hibernate: p?.hibernate ?? null,
    powerScheme: {
      guid: /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(scheme)?.[1] ?? null,
      name: /\(([^)]+)\)\s*$/.exec(scheme.trim())?.[1] ?? null,
    },
    minCpuAc: typeof p?.minAc === 'number' ? p.minAc : null,
  };
  return { at: Date.now(), items: judgeAudit(input), monitors: input.monitors };
}
