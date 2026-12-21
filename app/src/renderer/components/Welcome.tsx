import { motion } from 'motion/react';

/** Powitanie przy pierwszym uruchomieniu: co robi aplikacja i co dzieje się w tle. */
export function Welcome({ onClose }: { onClose: () => void }) {
  const items: [string, string][] = [
    ['Pulpit', 'Temperatury, obciążenie i dławienie na żywo. Ostrzeżenia pojawiają się same.'],
    ['Diagnostyka', 'Czyta dzienniki Windows i mówi po ludzku, co powoduje zawieszenia i niebieskie ekrany.'],
    ['Czarna skrzynka', 'Cały czas zapamiętuje ostatnie 2 minuty. Po awarii zobaczysz, co działo się tuż przed nią.'],
    ['Wentylatory', 'Nadaj wentylatorom role i wybierz profil. Dopóki tego nie zrobisz, steruje nimi BIOS.'],
  ];
  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[rgb(0_0_0/0.6)] backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <motion.div
        className="panel w-[520px] max-w-[92vw] px-6 py-5"
        initial={{ y: 12, scale: 0.98 }}
        animate={{ y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 380, damping: 32 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-title"
      >
        <h2 id="welcome-title" className="text-[18px] font-semibold">
          Witaj w SantanaPC
        </h2>
        <p className="pt-1 text-[13px] leading-relaxed text-[var(--text-2)]">Działa w tle, przy zegarze. Zamknięcie okna nie wyłącza monitorowania.</p>
        <div className="mt-4 flex flex-col gap-3">
          {items.map(([t, d]) => (
            <div key={t} className="flex gap-3">
              <span className="dot mt-1.5" style={{ background: 'var(--series)' }} />
              <div>
                <div className="text-[14px] font-medium">{t}</div>
                <div className="text-[13px] leading-relaxed text-[var(--text-2)]">{d}</div>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 border-t border-[var(--line)] pt-3 text-[12px] leading-relaxed text-[var(--text-3)]">
          Gdy grasz w grę z anti-cheatem i coś nie działa, przełącz u góry na tryb Anti-Cheat. Pokazuje mniej danych, ale nie używa sterownika.
        </p>
        <div className="flex justify-end pt-4">
          <button className="btn" onClick={onClose} autoFocus>
            Zaczynamy
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
