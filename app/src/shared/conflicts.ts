/*
  Programy, które mogą nadpisywać obroty wentylatorów (PWM płyty albo krzywą karty graficznej).
  Dwa programy sterujące tym samym wentylatorem „walczą” o niego: obroty skaczą albo ustawienia się nie trzymają.
  Dopasowanie po nazwie pliku procesu (bez rozróżniania wielkości liter).
*/

export interface ConflictApp {
  product: string;
  /** czym zwykle steruje */
  scope: 'board' | 'gpu' | 'both';
  exes: string[];
}

export const CONFLICT_APPS: ConflictApp[] = [
  { product: 'FanControl', scope: 'both', exes: ['FanControl.exe'] },
  { product: 'MSI Afterburner', scope: 'gpu', exes: ['MSIAfterburner.exe'] },
  { product: 'EVGA Precision X1', scope: 'gpu', exes: ['PrecisionX_x64.exe', 'PrecisionX1.exe'] },
  { product: 'ASUS Armoury Crate', scope: 'both', exes: ['ArmouryCrate.exe', 'ArmouryCrate.Service.exe', 'ArmouryCrateControlInterface.exe', 'AsusFanControlService.exe'] },
  { product: 'ASUS AI Suite', scope: 'board', exes: ['AISuite3.exe', 'AI Suite 3.exe'] },
  { product: 'MSI Center', scope: 'both', exes: ['MSI.CentralServer.exe', 'MSI_Central_Service.exe', 'MSI Center.exe'] },
  { product: 'Gigabyte Control Center', scope: 'both', exes: ['GCC.exe', 'GigabyteControlCenter.exe', 'SIV.exe'] },
  { product: 'ASRock A-Tuning', scope: 'board', exes: ['ATuning.exe', 'AsrFanControl.exe'] },
  { product: 'Corsair iCUE', scope: 'both', exes: ['iCUE.exe', 'Corsair.Service.exe'] },
  { product: 'NZXT CAM', scope: 'both', exes: ['NZXT CAM.exe', 'CAM.exe'] },
  { product: 'Lian Li L-Connect', scope: 'board', exes: ['L-Connect 3.exe', 'L-Connect-Service.exe', 'L-Connect.exe'] },
  { product: 'Thermaltake TT RGB Plus', scope: 'board', exes: ['TT RGB Plus.exe'] },
  { product: 'Argus Monitor', scope: 'both', exes: ['ArgusMonitor.exe'] },
  { product: 'SpeedFan', scope: 'board', exes: ['speedfan.exe'] },
  { product: 'OpenRGB (moduł wentylatorów)', scope: 'board', exes: ['OpenRGB.exe'] },
  { product: 'SignalRGB (moduł wentylatorów)', scope: 'board', exes: ['SignalRgb.exe', 'SignalRgbLauncher.exe'] },
];

export const CONFLICT_EXES = CONFLICT_APPS.flatMap((a) => a.exes.map((e) => e.toLowerCase()));

export interface DetectedConflict {
  product: string;
  exe: string;
  scope: ConflictApp['scope'];
}

export function detectConflicts(running: string[]): DetectedConflict[] {
  const set = new Set(running.map((r) => r.toLowerCase()));
  const out: DetectedConflict[] = [];
  for (const a of CONFLICT_APPS) {
    const exe = a.exes.find((e) => set.has(e.toLowerCase()));
    if (exe) out.push({ product: a.product, exe, scope: a.scope });
  }
  return out;
}
