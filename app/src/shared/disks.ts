import type { Disk } from './protocol';

/*
  Ocena zdrowia dysku na podstawie SMART / NVMe. Zasady jak w CrystalDiskInfo, opisane prostym językiem.
*/

export type Health = 'good' | 'caution' | 'bad' | 'unknown';

export interface Finding {
  level: 'info' | 'warn' | 'crit';
  text: string;
}

export interface DiskVerdict {
  health: Health;
  findings: Finding[];
}

export const HEALTH_LABEL: Record<Health, string> = {
  good: 'Dobry',
  caution: 'Uwaga',
  bad: 'Zły',
  unknown: 'Nieznany',
};

const n = (x: number | null) => x ?? 0;

export function judgeDisk(d: Disk): DiskVerdict {
  const f: Finding[] = [];
  if (!d.smartAvailable) return { health: 'unknown', findings: [{ level: 'info', text: 'Dysk nie udostępnia danych SMART (np. pendrive, dysk przez USB albo RAID).' }] };

  if (d.kind === 'nvme') {
    if (n(d.criticalWarning) !== 0) f.push({ level: 'crit', text: `Dysk zgłasza krytyczne ostrzeżenie (kod ${d.criticalWarning}). Zrób kopię danych.` });
    if (d.availableSparePct !== null && d.availableSpareThresholdPct !== null && d.availableSparePct <= d.availableSpareThresholdPct)
      f.push({ level: 'crit', text: `Skończył się zapas komórek pamięci (${d.availableSparePct}%). Dysk może wkrótce przejść w tryb tylko do odczytu.` });
    if (n(d.mediaErrors) > 0) f.push({ level: 'warn', text: `${d.mediaErrors} błędów integralności danych. Dysk miał problem z odczytem lub zapisem.` });
  }

  if (d.lifeRemainingPct !== null) {
    if (d.lifeRemainingPct <= 10) f.push({ level: 'crit', text: `Zostało tylko ${d.lifeRemainingPct}% żywotności. Planuj wymianę.` });
    else if (d.lifeRemainingPct <= 30) f.push({ level: 'warn', text: `Zostało ${d.lifeRemainingPct}% żywotności.` });
  }

  if (d.kind === 'ata') {
    if (n(d.pending) > 0)
      f.push({ level: 'crit', text: `${d.pending} niestabilnych sektorów (Pending) — miejsca, których dysk nie umie poprawnie odczytać. Dane w nich mogą być już uszkodzone. Zrób kopię ważnych plików.` });
    if (n(d.uncorrectable) > 0) f.push({ level: 'crit', text: `${d.uncorrectable} sektorów nie do odczytania (Uncorrectable). Część danych mogła zostać utracona.` });
    if (n(d.reallocated) > 0)
      f.push({
        level: n(d.reallocated) >= 50 ? 'crit' : 'warn',
        text: `${d.reallocated} uszkodzonych sektorów zostało zastąpionych zapasowymi (Reallocated). Rosnąca liczba oznacza, że powierzchnia dysku się psuje.`,
      });
    if (n(d.crcErrors) > 0) f.push({ level: 'warn', text: `${d.crcErrors} błędów transmisji (CRC). Zwykle winny jest przewód SATA albo port — sam dysk może być w porządku.` });
  }

  if (d.temperature !== null && d.criticalTemperature !== null && d.temperature >= d.criticalTemperature)
    f.push({ level: 'crit', text: `Temperatura ${d.temperature} °C przekracza próg krytyczny (${d.criticalTemperature} °C).` });
  else if (d.temperature !== null && d.warningTemperature !== null && d.temperature >= d.warningTemperature)
    f.push({ level: 'warn', text: `Temperatura ${d.temperature} °C przekracza próg ostrzegawczy (${d.warningTemperature} °C).` });

  // Informacyjnie (nie wpływa na ocenę): nagłe wyłączenia — każdy twardy reset / zanik prądu.
  if (n(d.unsafeShutdowns) > 0)
    f.push({ level: 'info', text: `${d.unsafeShutdowns} nagłych wyłączeń zasilania (twarde resety, zaniki prądu, Kernel-Power 41). Pojedyncze nie szkodzą, ale warto wiedzieć.` });

  const health: Health = f.some((x) => x.level === 'crit') ? 'bad' : f.some((x) => x.level === 'warn') ? 'caution' : 'good';
  return { health, findings: f };
}

export function formatHours(h: number | null): string {
  if (h === null) return '—';
  const days = h / 24;
  if (days >= 365) return `${(days / 365).toFixed(1)} roku (${Math.round(h).toLocaleString('pl-PL')} h)`;
  return `${Math.round(days)} dni (${Math.round(h).toLocaleString('pl-PL')} h)`;
}
