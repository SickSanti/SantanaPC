import { useEffect, useState } from 'react';
import type { NotifyEntry, NotifyKind, NotifySettings, Settings, TrayTemp } from '../../shared/types';

/*
  Ustawienia: powiadomienia systemowe (per kategoria + „Nie przeszkadzaj w grach”) i dziennik zdarzeń.
*/

const KINDS: { k: NotifyKind; title: string; hint: string }[] = [
  { k: 'whea', title: 'Błędy sprzętowe (WHEA)', hint: 'Procesor, pamięć, PCIe albo kontroler dysku zgłosiły błąd.' },
  { k: 'tdr', title: 'Reset sterownika karty graficznej (TDR)', hint: 'Sterownik GPU przestał odpowiadać i Windows go zrestartował.' },
  { k: 'throttle', title: 'Długotrwałe dławienie', hint: 'Procesor lub karta zwalnia przez temperaturę albo zasilanie dłużej niż 15 s.' },
  { k: 'smart', title: 'Wzrost błędów SMART', hint: 'Przybyło uszkodzonych sektorów albo błędów nośnika na dysku.' },
];

const KIND_LABEL: Record<NotifyKind, string> = { whea: 'WHEA', tdr: 'GPU', throttle: 'dławienie', smart: 'SMART' };

export function SettingsView({ settings, onSettings }: { settings: Settings | null; onSettings: (s: Settings) => void }) {
  const [log, setLog] = useState<NotifyEntry[]>([]);
  useEffect(() => {
    void window.santana.notifyList().then(setLog);
    return window.santana.onNotify((e) => setLog((l) => [e, ...l].slice(0, 200)));
  }, []);

  const n = settings?.notify;
  const set = async (patch: Partial<NotifySettings>) => onSettings(await window.santana.setNotify(patch));
  const clear = async () => {
    await window.santana.notifyClear();
    setLog([]);
  };

  const tray = settings?.trayTemp ?? 'off';
  return (
    <div className="flex flex-col gap-3">
      <section className="panel">
        <div className="label px-4 pt-3 pb-1">Ikona przy zegarze</div>
        <div className="flex flex-wrap items-center gap-4 px-4 pb-3 text-[12px]">
          <span className="flex-1 text-[var(--text-2)]">
            Temperatura na ikonie SantanaPC w zasobniku. Kolor: biały = norma, bursztynowy = ciepło (od 70 °C), czerwony = gorąco (CPU od 85 °C, GPU od 80 °C).
            <span className="block pt-0.5 text-[11px] text-[var(--text-3)]">Jeśli ikony nie widać, przeciągnij ją z ukrytych ikon (strzałka ^) na pasek zadań.</span>
          </span>
          <div className="seg">
            {(['off', 'cpu', 'gpu'] as TrayTemp[]).map((v) => (
              <button key={v} className={`seg-item ${tray === v ? 'seg-on' : ''}`} onClick={async () => onSettings(await window.santana.setTrayTemp(v))}>
                {tray === v && <span className="seg-pill" />}
                <span className="relative">{v === 'off' ? 'Wyłączona' : v.toUpperCase()}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="panel">
        <div className="label px-4 pt-3 pb-1">Powiadomienia systemowe</div>
        <div className="px-4 pb-2 text-[12px] leading-relaxed text-[var(--text-3)]">
          SantanaPC pracuje w tle (zasobnik) i pokazuje dyskretne powiadomienia Windows, gdy dzieje się coś nowego. Wszystkie zdarzenia trafiają też do dziennika poniżej — także te
          bez banera.
        </div>
        {KINDS.map(({ k, title, hint }) => (
          <Toggle key={k} title={title} hint={hint} on={!!n?.[k]} onChange={(v) => set({ [k]: v })} />
        ))}
        <Toggle
          title="Nie przeszkadzaj w aplikacjach pełnoekranowych"
          hint="Podczas gry, filmu na pełnym ekranie albo prezentacji baner się nie pojawi — zdarzenie trafi tylko do dziennika."
          on={!!n?.dnd}
          onChange={(v) => set({ dnd: v })}
        />
        <div className="px-4 py-2.5 text-[11px] text-[var(--text-3)]">
          Powiadomienia o awarii systemu, przegrzaniu (wentylatory na 100%) i powrocie wentylatorów do BIOS-u są zawsze włączone.
        </div>
      </section>

      <section className="panel">
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <span className="label">Dziennik zdarzeń ({log.length})</span>
          {log.length > 0 && (
            <button className="btn btn-ghost h-6 px-2 text-[11px]" onClick={clear}>
              Wyczyść
            </button>
          )}
        </div>
        {log.length === 0 ? (
          <div className="px-4 pb-4 text-[12px] text-[var(--text-3)]">Brak zdarzeń od włączenia powiadomień.</div>
        ) : (
          <div className="flex flex-col pb-2">
            {log.map((e) => (
              <div key={e.id} className="row flex items-start gap-3 border-t border-[var(--line)] px-4 py-2 text-[12px]">
                <span className="num w-[120px] flex-none text-[11px] text-[var(--text-3)]">{new Date(e.at).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'medium' })}</span>
                <span className="num w-[70px] flex-none text-[11px] text-[var(--text-3)]">{KIND_LABEL[e.kind]}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[var(--text)]">{e.title.charAt(0).toUpperCase() + e.title.slice(1)}</div>
                  <div className="text-[var(--text-2)]">{e.body}</div>
                </div>
                <span className="flex-none text-[10px] text-[var(--text-3)]">{e.shown ? 'baner' : e.reason === 'fullscreen' ? 'gra — bez banera' : 'kategoria wyłączona'}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Toggle({ title, hint, on, onChange }: { title: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="row flex w-full items-center gap-4 border-t border-[var(--line)] px-4 py-2.5 text-left" onClick={() => onChange(!on)}>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px]">{title}</span>
        <span className="block text-[11px] text-[var(--text-3)]">{hint}</span>
      </span>
      <span className="switch" data-on={on} />
    </button>
  );
}
