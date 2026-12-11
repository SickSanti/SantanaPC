import type { Metrics } from './metrics';

/*
  Wykrywanie dławienia i przegrzewania. Reguły są celowo zachowawcze — ostrzeżenie ma znaczyć,
  że coś faktycznie traci wydajność albo grozi uszkodzeniem, a nie straszyć normalną pracą.
*/

export type Level = 'info' | 'warn' | 'crit';

export interface Alert {
  id: string;
  level: Level;
  title: string;
  detail: string;
  part: 'cpu' | 'gpu' | 'ram' | 'disk';
}

/** Bity NVML nvmlClocksEventReasons. */
export const GPU_REASON = {
  idle: 0x1,
  appClocks: 0x2,
  swPowerCap: 0x4,
  hwSlowdown: 0x8,
  syncBoost: 0x10,
  swThermal: 0x20,
  hwThermal: 0x40,
  hwPowerBrake: 0x80,
  displayClocks: 0x100,
} as const;

export const GPU_REASON_LABEL: Record<number, string> = {
  0x1: 'bezczynność',
  0x2: 'taktowanie ustawione przez aplikację',
  0x4: 'limit mocy (normalne w grach)',
  0x8: 'sprzętowe spowolnienie',
  0x10: 'synchronizacja kart',
  0x20: 'limit temperatury (sterownik)',
  0x40: 'przegrzanie (sprzętowe)',
  0x80: 'hamulec zasilania (zasilacz / przewody)',
  0x100: 'taktowanie ekranu',
};

export function gpuReasonList(mask: number | null): string[] {
  if (!mask) return [];
  return Object.entries(GPU_REASON_LABEL)
    .filter(([bit]) => (mask & Number(bit)) !== 0)
    .map(([, l]) => l);
}

export function detectAlerts(m: Metrics): Alert[] {
  const out: Alert[] = [];
  const { cpu, gpu } = m;

  // ---------- CPU ----------
  if (cpu.tjDistance !== null && cpu.tjDistance <= 2) {
    out.push({
      id: 'cpu-thermal',
      part: 'cpu',
      level: 'crit',
      title: 'Procesor dławi się termicznie',
      detail: `Rdzeń jest ${cpu.tjDistance.toFixed(0)} °C od granicy (TjMax). Procesor obniża taktowanie, żeby się nie przegrzać. Sprawdź chłodzenie i pastę termoprzewodzącą.`,
    });
  } else if (cpu.temp !== null && cpu.temp >= 95) {
    out.push({
      id: 'cpu-thermal',
      part: 'cpu',
      level: 'crit',
      title: 'Procesor na granicy temperatury',
      detail: `${cpu.temp.toFixed(0)} °C — przy tej temperaturze procesor zaczyna zwalniać.`,
    });
  } else if (cpu.temp !== null && cpu.temp >= 88) {
    out.push({
      id: 'cpu-hot',
      part: 'cpu',
      level: 'warn',
      title: 'Wysoka temperatura procesora',
      detail: `${cpu.temp.toFixed(0)} °C. Jeszcze bez dławienia, ale niewiele zostało.`,
    });
  }

  const busy = (cpu.load ?? 0) >= 50;
  if (busy && cpu.limitPct !== null && cpu.limitPct < 95) {
    out.push({
      id: 'cpu-limit',
      part: 'cpu',
      level: cpu.limitPct < 80 ? 'crit' : 'warn',
      title: 'Procesor ograniczany przez płytę główną / Windows',
      detail: `Dostępne ${cpu.limitPct.toFixed(0)}% wydajności. Typowe przyczyny: temperatura (VRM albo CPU), limit mocy w BIOS-ie, plan zasilania.`,
    });
  }
  if ((cpu.load ?? 0) >= 70 && cpu.perfPct !== null && cpu.perfPct < 90) {
    out.push({
      id: 'cpu-underclock',
      part: 'cpu',
      level: 'warn',
      title: 'Procesor pracuje poniżej taktowania bazowego',
      detail: `Pod obciążeniem ${cpu.load!.toFixed(0)}% taktowanie to tylko ${cpu.perfPct.toFixed(0)}% bazowego. Coś go hamuje: temperatura, limit mocy albo zasilanie.`,
    });
  }

  // ---------- GPU ----------
  const r = gpu.reasons ?? 0;
  if (r & GPU_REASON.hwThermal) {
    out.push({
      id: 'gpu-hw-thermal',
      part: 'gpu',
      level: 'crit',
      title: 'Karta graficzna przegrzewa się',
      detail: 'Sprzętowe zabezpieczenie termiczne obniża taktowanie. Sprawdź wentylatory karty i przepływ powietrza w obudowie.',
    });
  } else if (r & GPU_REASON.swThermal) {
    out.push({
      id: 'gpu-sw-thermal',
      part: 'gpu',
      level: 'warn',
      title: 'Karta graficzna zwalnia przez temperaturę',
      detail: 'Sterownik obniża taktowanie, bo karta osiągnęła limit temperatury.',
    });
  }
  if (r & GPU_REASON.hwPowerBrake) {
    out.push({
      id: 'gpu-power-brake',
      part: 'gpu',
      level: 'crit',
      title: 'Hamulec zasilania karty graficznej',
      detail: 'Karta sygnalizuje problem z zasilaniem (zasilacz, przewód 12VHPWR / PCIe). Przy częstym występowaniu sprawdź podłączenie przewodów.',
    });
  } else if (r & GPU_REASON.hwSlowdown && !(r & GPU_REASON.hwThermal)) {
    out.push({
      id: 'gpu-hw-slowdown',
      part: 'gpu',
      level: 'warn',
      title: 'Sprzętowe spowolnienie karty graficznej',
      detail: 'Karta obniżyła taktowanie z powodu temperatury albo zasilania.',
    });
  }
  if (gpu.hotspot !== null && gpu.hotspot >= 105) {
    out.push({ id: 'gpu-hotspot', part: 'gpu', level: 'crit', title: 'Bardzo gorący punkt GPU (hot spot)', detail: `${gpu.hotspot.toFixed(0)} °C. Duża różnica względem temperatury rdzenia może oznaczać wyschniętą pastę.` });
  } else if (gpu.temp !== null && gpu.temp >= 84) {
    out.push({ id: 'gpu-hot', part: 'gpu', level: 'warn', title: 'Wysoka temperatura karty graficznej', detail: `${gpu.temp.toFixed(0)} °C. Karty NVIDIA zaczynają zwalniać około 83–87 °C.` });
  }
  if (gpu.memJunction !== null && gpu.memJunction >= 100) {
    out.push({
      id: 'gpu-vram-hot',
      part: 'gpu',
      level: gpu.memJunction >= 105 ? 'crit' : 'warn',
      title: 'Gorąca pamięć karty graficznej',
      detail: `Pamięć VRAM ma ${gpu.memJunction.toFixed(0)} °C. Limit dla GDDR6X to około 110 °C.`,
    });
  }

  // ---------- RAM / dyski ----------
  if (m.ram.temp !== null && m.ram.temp >= 70) {
    out.push({ id: 'ram-hot', part: 'ram', level: 'warn', title: 'Gorące moduły RAM', detail: `${m.ram.temp.toFixed(0)} °C. DDR5 powyżej ~70–85 °C może tracić stabilność (błędy, BSOD).` });
  }
  for (const d of m.disks) {
    if (d.temp !== null && d.warn !== null && d.temp >= d.warn) {
      out.push({ id: `disk-hot-${d.id}`, part: 'disk', level: 'warn', title: `Gorący dysk: ${d.name}`, detail: `${d.temp.toFixed(0)} °C — powyżej progu ostrzegawczego producenta (${d.warn.toFixed(0)} °C). Dysk może zwalniać.` });
    }
  }
  return out;
}
