import { useEffect, useState } from 'react';
import type { NotifyEntry, NotifyKind, NotifySettings, Settings, SidecarStatus, TrayTemp, UpdateState } from '../../shared/types';
import type { Mode } from '../../shared/protocol';
import { MODES } from '../components/TitleBar';

/*
  Ustawienia: powiadomienia systemowe (per kategoria + „Nie przeszkadzaj w grach”) i dziennik zdarzeń.
*/

const KINDS: { k: NotifyKind; title: string; hint: string }[] = [
  { k: 'whea', title: 'Błędy sprzętowe (WHEA)', hint: 'Procesor, pamięć, PCIe albo kontroler dysku zgłosiły błąd.' },
  { k: 'tdr', title: 'Reset sterownika karty graficznej (TDR)', hint: 'Sterownik GPU przestał odpowiadać i Windows go zrestartował.' },
  { k: 'throttle', title: 'Długotrwałe dławienie', hint: 'Procesor lub karta zwalnia przez temperaturę albo zasilanie przez większość z 30 s. Krótkie skoki się nie liczą.' },
  { k: 'smart', title: 'Wzrost błędów SMART', hint: 'Przybyło uszkodzonych sektorów albo błędów nośnika na dysku.' },
];

const KIND_LABEL: Record<NotifyKind, string> = { whea: 'WHEA', tdr: 'GPU', throttle: 'dławienie', smart: 'SMART' };

export function SettingsView({
  settings,
  onSettings,
  status,
  advanced,
  onAdvanced,
  onMode,
}: {
  settings: Settings | null;
  onSettings: (s: Settings) => void;
  status: SidecarStatus | null;
  advanced: boolean;
  onAdvanced: (v: boolean) => void;
  onMode: (m: Mode) => void;
}) {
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
        <button className="flex w-full items-center gap-4 px-5 py-4 text-left" onClick={() => onAdvanced(!advanced)}>
          <span className="flex-1">
            <span className="block text-[16px] font-semibold">Tryb zaawansowany</span>
            <span className="block pt-1 text-[14px] leading-relaxed text-[var(--text-2)]">
              {advanced
                ? 'Włączony: pełne menu (Czujniki, Czarna skrzynka, Migawki…), krzywe wentylatorów, kalibracja, surowe wartości i liczniki SMART.'
                : 'Wyłączony: prosty widok z najważniejszymi informacjami. Włącz, jeśli chcesz ustawiać krzywe wentylatorów albo zajrzeć w szczegóły techniczne.'}
            </span>
          </span>
          <span className="switch" data-on={advanced} />
        </button>
      </section>

      <Sensors status={status} mode={settings?.mode ?? 'full'} onMode={onMode} />

      <Updates settings={settings} onSettings={onSettings} />

      <section className="panel">
        <div className="label px-4 pt-3 pb-1">Ikona przy zegarze</div>
        <div className="flex flex-wrap items-center gap-4 px-4 pb-3 text-[13px]">
          <span className="flex-1 text-[var(--text-2)]">
            Temperatura na ikonie SantanaPC w zasobniku. Kolor: biały = norma, bursztynowy = ciepło (od 70 °C), czerwony = gorąco (CPU od 85 °C, GPU od 80 °C).
            <span className="block pt-0.5 text-[12px] text-[var(--text-3)]">Jeśli ikony nie widać, przeciągnij ją z ukrytych ikon (strzałka ^) na pasek zadań.</span>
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
        <div className="px-4 pb-2 text-[13px] leading-relaxed text-[var(--text-3)]">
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
        <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-[12px] text-[var(--text-3)]">
          <span className="min-w-[240px] flex-1">Powiadomienia o awarii systemu, przegrzaniu (wentylatory na 100%) i powrocie wentylatorów do BIOS-u są zawsze włączone.</span>
          <button className="btn h-8 text-[13px]" onClick={() => void window.santana.notifyTest()} title="Kliknięcie powiadomienia powinno otworzyć SantanaPC na zakładce z dyskami">
            Wyślij powiadomienie testowe
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="flex items-center justify-between px-4 pt-3 pb-2">
          <span className="label">Dziennik zdarzeń ({log.length})</span>
          {log.length > 0 && (
            <button className="btn btn-ghost h-6 px-2 text-[12px]" onClick={clear}>
              Wyczyść
            </button>
          )}
        </div>
        {log.length === 0 ? (
          <div className="px-4 pb-4 text-[13px] text-[var(--text-3)]">Brak zdarzeń od włączenia powiadomień.</div>
        ) : (
          <div className="flex flex-col pb-2">
            {log.map((e) => (
              <div key={e.id} className="row flex items-start gap-3 border-t border-[var(--line)] px-4 py-2 text-[13px]">
                <span className="num w-[120px] flex-none text-[12px] text-[var(--text-3)]">{new Date(e.at).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'medium' })}</span>
                <span className="num w-[70px] flex-none text-[12px] text-[var(--text-3)]">{KIND_LABEL[e.kind]}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[var(--text)]">{e.title.charAt(0).toUpperCase() + e.title.slice(1)}</div>
                  <div className="text-[var(--text-2)]">{e.body}</div>
                  {e.culprit && (
                    <div className="pt-0.5 text-[var(--text-2)]">
                      Najbardziej obciążał: <span className="text-[var(--text)]">{e.culprit}</span>
                    </div>
                  )}
                </div>
                <span className="flex-none text-[12px] text-[var(--text-3)]">{e.shown ? 'baner' : e.reason === 'fullscreen' ? 'pełny ekran — bez banera' : 'kategoria wyłączona'}</span>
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
        <span className="block text-[14px]">{title}</span>
        <span className="block text-[12px] text-[var(--text-3)]">{hint}</span>
      </span>
      <span className="switch" data-on={on} />
    </button>
  );
}

function updateLine(u: UpdateState | null, skip: string | null): string {
  if (!u) return '';
  switch (u.phase) {
    case 'disabled':
      return u.message ?? 'Wyłączone.';
    case 'checking':
      return 'Sprawdzam…';
    case 'available':
      return `Dostępna wersja ${u.latest}${skip === u.latest ? ' (pominięta)' : ''}.`;
    case 'downloading':
      return `Pobieranie wersji ${u.latest}… ${u.percent ?? 0}%`;
    case 'ready':
      return 'Pobrano. Instaluję, SantanaPC uruchomi się ponownie.';
    case 'none':
      return 'Masz najnowszą wersję.';
    case 'error':
      return u.message ?? 'Błąd.';
    default:
      return 'Jeszcze nie sprawdzano.';
  }
}

function Updates({ settings, onSettings }: { settings: Settings | null; onSettings: (s: Settings) => void }) {
  const [u, setU] = useState<UpdateState | null>(null);
  useEffect(() => {
    void window.santana.updateState().then(setU);
    return window.santana.onUpdate(setU);
  }, []);
  const busy = !u || u.phase === 'disabled' || u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'ready';
  const checked = u?.checkedAt ? new Date(u.checkedAt).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : null;
  return (
    <section className="panel">
      <div className="label px-4 pt-3 pb-1">Aktualizacje</div>
      <div className="flex flex-wrap items-center gap-4 px-4 pb-3 text-[13px]">
        <span className="flex-1 text-[var(--text-2)]">
          Wersja <span className="num text-[var(--text)]">{u?.current ?? '…'}</span> · {updateLine(u, settings?.updates.skip ?? null)}
          <span className="block pt-0.5 text-[12px] text-[var(--text-3)]">
            {u?.portable
              ? 'Wersja przenośna: nową wersję pobierasz ze strony wydań.'
              : 'Nowe wersje z GitHuba. Nic nie pobiera się bez twojej zgody.'}
            {checked ? ` Ostatnio sprawdzono: ${checked}.` : ''}
          </span>
        </span>
        {u?.phase === 'available' ? (
          <button className="btn" onClick={() => window.santana.updateAsk()}>
            {u.portable ? 'Pobierz…' : 'Aktualizuj…'}
          </button>
        ) : (
          <button className="btn btn-ghost" disabled={busy} onClick={() => void window.santana.updateCheck().then(setU)}>
            Sprawdź teraz
          </button>
        )}
      </div>
      {u?.phase === 'downloading' && (
        <div className="mx-4 mb-3 h-1 overflow-hidden rounded bg-[var(--line)]">
          <div className="h-full bg-[var(--accent)] transition-[width]" style={{ width: `${u.percent ?? 0}%` }} />
        </div>
      )}
      {u?.phase !== 'disabled' && (
        <Toggle
          title="Sprawdzaj automatycznie"
          hint="Przy starcie i co 6 godzin. Gdy wyjdzie nowa wersja, SantanaPC zapyta, czy zaktualizować."
          on={settings?.updates.auto ?? true}
          onChange={async (v) => onSettings(await window.santana.setUpdateAuto(v))}
        />
      )}
    </section>
  );
}

/** Tryb czujników i stan techniczny (w trybie zwykłym nie ma ich na pasku tytułu). */
function Sensors({ status, mode, onMode }: { status: SidecarStatus | null; mode: Mode; onMode: (m: Mode) => void }) {
  const hello = status?.hello;
  const ac = [...new Set((hello?.antiCheat.filter((a) => a.running) ?? []).map((a) => a.product))];
  const rows: [string, string, 'ok' | 'warn' | 'crit' | ''][] = [
    [
      'Stan',
      status?.phase === 'running' ? 'działają' : status?.phase === 'failed' ? 'zatrzymane' : 'uruchamianie…',
      status?.phase === 'running' ? 'ok' : status?.phase === 'failed' ? 'crit' : 'warn',
    ],
  ];
  if (hello) {
    rows.push(['Uprawnienia', hello.isAdmin ? 'administrator' : 'bez administratora (bez dysków)', hello.isAdmin ? 'ok' : 'warn']);
    rows.push([
      'Sterownik PawnIO',
      hello.pawnIo.installed ? `${hello.pawnIo.version?.replace(/\.0$/, '') ?? ''} · ${hello.mode === 'safe' ? 'nieużywany w trybie Anti-Cheat' : hello.pawnIo.running ? 'działa' : 'nie działa'}` : 'brak',
      hello.pawnIo.installed ? (hello.pawnIo.running || hello.mode === 'safe' ? 'ok' : 'warn') : hello.mode === 'full' ? 'crit' : '',
    ]);
    rows.push(['Anti-cheat', ac.length ? `${ac.join(', ')} (działa razem z PawnIO)` : 'nie wykryto', '']);
  }
  return (
    <section className="panel">
      <div className="label px-5 pt-4 pb-1">Czujniki</div>
      <div className="flex flex-wrap items-center gap-4 px-5 pb-3 text-[14px]">
        <span className="min-w-[260px] flex-1 leading-relaxed text-[var(--text-2)]">{MODES.find((m) => m.id === mode)?.hint}</span>
        <div className="seg">
          {MODES.map((m) => (
            <button key={m.id} className={`seg-item ${mode === m.id ? 'seg-on' : ''}`} onClick={() => onMode(m.id)} title={m.hint}>
              {mode === m.id && <span className="seg-pill" />}
              <span className="relative">{m.label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-2 border-t border-[var(--line)] px-5 py-3.5">
        {rows.map(([k, v, tone]) => (
          <div key={k} className="flex items-center gap-3 text-[14px]">
            <span className={`dot ${tone}`} />
            <span className="w-[150px] flex-none text-[var(--text-2)]">{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
