import { motion } from 'motion/react';
import type { Hardware, Mode, Sensor } from '../../shared/protocol';
import { CATEGORY_LABEL, TYPE_LABEL, TYPE_ORDER, formatValue, highlights, hwCategory, tempLevel } from '../lib/format';

/** Karta urządzenia: 2–4 najważniejsze wartości, a w trybie „wszystkie czujniki” pełna lista z min/max. */
export function HardwareCard({ hw, raw, mode }: { hw: Hardware; raw: boolean; mode: Mode }) {
  const cat = hwCategory(hw.type);
  const hl = highlights(hw);

  return (
    <motion.section
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 400, damping: 36 }}
      className="panel flex flex-col overflow-hidden"
      style={{ gridColumn: raw && hw.sensors.length > 30 ? 'span 2' : undefined }}
    >
      <div className="flex items-start justify-between gap-3 px-4 pt-3.5">
        <div className="min-w-0">
          <div className="label">{CATEGORY_LABEL[cat] ?? hw.type}</div>
          <div className="truncate pt-0.5 text-[14px] font-medium" title={hw.name}>
            {hw.name.trim()}
          </div>
        </div>
        <span className="label flex-none pt-0.5" title={hw.source === 'windows' ? 'Liczniki Windows (bez sterownika)' : 'LibreHardwareMonitor'}>
          {hw.source === 'windows' ? 'Windows' : 'LHM'}
        </span>
      </div>

      {hl.length > 0 && (
        <div className="grid gap-px px-4 pt-3 pb-3.5" style={{ gridTemplateColumns: `repeat(${Math.min(hl.length, 4)}, minmax(0, 1fr))` }}>
          {hl.map((h) => {
            const lvl = tempLevel(hw, h.sensor);
            return (
              <div key={h.sensor.id} className="min-w-0">
                <div className="truncate text-[11px] text-[var(--text-3)]">{h.label}</div>
                <div className={`num truncate pt-0.5 text-[19px] font-medium tracking-tight v-${lvl}`}>{formatValue(h.sensor, h.sensor.value)}</div>
              </div>
            );
          })}
        </div>
      )}

      {cat === 'cpu' && hw.source === 'windows' && mode === 'safe' && (
        <div className="mx-4 mb-3 rounded-md border border-[var(--line)] px-3 py-2 text-[11px] leading-relaxed text-[var(--text-3)]">
          Temperatury i moc CPU, płyty głównej oraz RAM wymagają trybu Pełnego (sterownik PawnIO).
        </div>
      )}

      {raw && <SensorTable hw={hw} />}
      {!raw && (
        <div className="mt-auto border-t border-[var(--line)] px-4 py-1.5 text-[11px] text-[var(--text-3)]">{hw.sensors.length} czujników</div>
      )}
    </motion.section>
  );
}

function SensorTable({ hw }: { hw: Hardware }) {
  const groups = new Map<string, Sensor[]>();
  for (const s of hw.sensors) groups.set(s.type, [...(groups.get(s.type) ?? []), s]);
  const types = [...groups.keys()].sort((a, b) => {
    const ia = TYPE_ORDER.indexOf(a);
    const ib = TYPE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });

  return (
    <div className="border-t border-[var(--line)] pb-2">
      <div className="num grid grid-cols-[1fr_88px_72px_72px] gap-2 px-4 pt-2 pb-1 text-[10px] tracking-wider text-[var(--text-3)] uppercase">
        <span />
        <span className="text-right">teraz</span>
        <span className="text-right">min</span>
        <span className="text-right">max</span>
      </div>
      {types.map((t) => (
        <div key={t}>
          <div className="label px-4 pt-2 pb-0.5">{TYPE_LABEL[t] ?? t}</div>
          {groups.get(t)!.map((s) => {
            const lvl = tempLevel(hw, s);
            return (
              <div key={s.id} className="row num grid grid-cols-[1fr_88px_72px_72px] gap-2 px-4 py-[3px] text-[12px]">
                <span className="truncate font-[var(--font-ui)] text-[var(--text-2)]" title={s.id}>
                  {s.name}
                </span>
                <span className={`text-right v-${lvl}`}>{formatValue(s, s.value)}</span>
                <span className="text-right text-[var(--text-3)]">{formatValue(s, s.min)}</span>
                <span className="text-right text-[var(--text-3)]">{formatValue(s, s.max)}</span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
