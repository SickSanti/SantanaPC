import { bugcheckInfo } from './bugchecks';
import type { DiagReport } from './diag';
import { judgeDisk, HEALTH_LABEL } from './disks';
import type { Disk, DumpAnalysis, DumpFile } from './protocol';
import { genericSanitizer, type Sanitizer } from './sanitize';

/*
  Zanonimizowany raport tekstowy (Markdown) — do wklejenia na forum / wysłania znajomemu.
  Bez: nazwy komputera, nazwy użytkownika, numerów seryjnych, ścieżek z profilem użytkownika.
*/

const dt = (t: number | null | undefined) => (t ? new Date(t).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : '—');

/** Ten sam filtr co paczka .santanapc (shared/sanitize.ts). Bez kontekstu: tylko reguły ogólne. */
export function anonymize(s: string, san: Sanitizer = genericSanitizer()): string {
  return san.text(s);
}

export function buildTextReport(r: DiagReport, disks: Disk[] | null, dumps: DumpFile[], analyses: Record<string, DumpAnalysis>, san?: Sanitizer): string {
  const L: string[] = [];
  const s = r.system;
  L.push(`# Raport stabilności — SantanaPC`);
  L.push(`Wygenerowano: ${dt(r.generatedAt)} · okres: ostatnie ${r.days} dni`);
  L.push('');
  L.push('## Sprzęt');
  L.push(`- System: ${s.os ?? '—'}`);
  L.push(`- Procesor: ${s.cpu ?? '—'}${s.microcode ? ` (mikrokod ${s.microcode})` : ''}`);
  L.push(`- Płyta główna: ${s.board ?? '—'}, BIOS ${s.bios ?? '—'}`);
  for (const g of s.gpus) L.push(`- Karta graficzna: ${g.name}${g.driver ? ` (sterownik ${g.driver})` : ''}`);
  L.push(`- RAM: ${s.ram.totalGB ?? '—'} GB${s.ram.speedMTs ? ` @ ${s.ram.speedMTs} MT/s` : ''}${s.ram.modules.length ? ` — ${s.ram.modules.join(', ')}` : ''}`);
  for (const d of disks ?? []) {
    const v = judgeDisk(d);
    L.push(
      `- Dysk: ${d.name} (${d.kind === 'nvme' ? 'NVMe' : d.kind === 'ata' ? 'SATA' : 'inny'}${d.capacityGB ? `, ${d.capacityGB} GB` : ''}) — ${HEALTH_LABEL[v.health]}` +
        (d.lifeRemainingPct !== null ? `, życie ${d.lifeRemainingPct}%` : '') +
        (d.reallocated ? `, reallocated ${d.reallocated}` : '') +
        (d.pending ? `, pending ${d.pending}` : '') +
        (d.uncorrectable ? `, uncorrectable ${d.uncorrectable}` : '') +
        (d.crcErrors ? `, CRC ${d.crcErrors}` : '') +
        (d.mediaErrors ? `, media errors ${d.mediaErrors}` : ''),
    );
  }
  L.push(`- Zrzuty pamięci: ${r.dumpConfig.label}`);
  L.push('');

  L.push('## Wnioski');
  if (!r.findings.length) L.push('Brak problemów.');
  for (const f of r.findings) {
    L.push(`- **[${f.level === 'crit' ? 'KRYTYCZNE' : f.level === 'warn' ? 'UWAGA' : 'info'}] ${f.title}** — ${f.body}`);
  }
  L.push('');

  L.push('## Podsumowanie zdarzeń');
  const c = r.counts;
  L.push(`- Awarie (Kernel-Power 41): ${r.crashes.length} (BSOD: ${r.crashes.filter((x) => x.kind === 'bsod').length}, zawieszenia z przyciskiem: ${r.crashes.filter((x) => x.kind === 'freeze').length}, nagłe wyłączenia: ${r.crashes.filter((x) => x.kind === 'power').length})`);
  L.push(`- Błędy karty graficznej / TDR: ${c.gpu}, zrzuty diagnostyczne grafiki: ${c.livedump}`);
  L.push(`- Błędy dysków: ${c.disk}`);
  L.push(`- Błędy WHEA (procesor / RAM / PCIe): ${c.whea}`);
  L.push('');

  if (r.crashes.length) {
    L.push('## Awarie');
    for (const x of r.crashes) {
      const t = x.buttonAt ?? x.lastAliveAt ?? x.bootAt;
      const b = x.before;
      const near = [b.disk && `dysk ${b.disk}`, b.gpu && `GPU ${b.gpu}`, b.whea && `WHEA ${b.whea}`, b.livedump && `zrzuty grafiki ${b.livedump}`].filter(Boolean).join(', ');
      L.push(`- ${dt(t)} — ${x.title}${x.bugcheck ? ` (${x.bugcheck})` : ''}${near ? ` · 30 min wcześniej: ${near}` : ''}`);
    }
    L.push('');
  }

  if (dumps.length) {
    L.push('## Zrzuty pamięci');
    for (const d of dumps.slice(0, 15)) {
      const info = bugcheckInfo(d.code);
      const a = analyses[d.path];
      L.push(
        `- ${dt(d.time ?? d.modified)} — ${d.kind === 'livekernel' ? 'zrzut diagnostyczny' : 'BSOD'} ${info?.name ?? d.code ?? ''} ${d.code ?? ''}` +
          (a?.ok ? ` · moduł: ${a.imageName ?? a.moduleName ?? '?'}${a.processName ? `, proces: ${a.processName}` : ''}${a.failureBucket ? `, bucket: ${a.failureBucket}` : ''}` : ''),
      );
    }
    L.push('');
  }

  L.push('## Oś czasu (najważniejsze, od najnowszych)');
  for (const t of r.timeline.filter((x) => x.severity !== 'info').slice(0, 40)) {
    L.push(`- ${dt(t.time)} — ${t.title}${t.count > 1 ? ` (${t.count}× tego dnia)` : ''}${t.code ? ` ${t.code}` : ''}`);
  }
  L.push('');
  L.push('_Raport nie zawiera nazwy komputera, nazwy użytkownika ani numerów seryjnych._');
  return anonymize(L.join('\n'), san);
}
