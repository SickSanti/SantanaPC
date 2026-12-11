// Publikuje sidecar C# jako jeden samowystarczalny plik .exe (u znajomych nie trzeba instalować .NET).
// SDK .NET 10 jest w D:\dotnet (nie w PATH), paczki NuGet w D:\nuget-packages — nic nie trafia na C:.
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const project = path.join(root, 'sidecar', 'SantanaPC.Sidecar', 'SantanaPC.Sidecar.csproj');
const outDir = path.join(root, 'sidecar', 'publish');
export const SIDECAR_EXE = path.join(outDir, 'SantanaPC.Sidecar.exe');

const dotnet = process.env.SANTANA_DOTNET ?? 'D:\\dotnet\\dotnet.exe';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(dotnet)) {
    console.error(`Nie znaleziono .NET SDK: ${dotnet}`);
    process.exit(1);
  }
  const env = {
    ...process.env,
    DOTNET_ROOT: path.dirname(dotnet),
    NUGET_PACKAGES: process.env.NUGET_PACKAGES ?? 'D:\\nuget-packages',
    DOTNET_CLI_HOME: 'D:\\dotnet-home',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
  };
  const r = spawnSync(dotnet, ['publish', project, '-c', 'Release', '-o', outDir, '--nologo'], { stdio: 'inherit', env });
  if (r.status !== 0) process.exit(r.status ?? 1);
  const mb = (statSync(SIDECAR_EXE).size / 1024 / 1024).toFixed(1);
  console.log(`\n✔ Sidecar: ${SIDECAR_EXE} (${mb} MB)`);
}
