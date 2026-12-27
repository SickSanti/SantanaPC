import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, type Settings } from '../shared/types';
import { sanitizeRgbConfig } from '../shared/rgb';

// Ustawienia w %APPDATA%\SantanaPC\settings.json, zapis atomowy (plik tymczasowy + rename).

const file = () => path.join(app.getPath('userData'), 'settings.json');
let current: Settings = { ...DEFAULT_SETTINGS };

export function loadSettings(): Settings {
  try {
    // Usuwamy BOM: plik zapisany ręcznie (np. Notatnik, PowerShell) potrafi go mieć, a JSON.parse wtedy rzuca błąd.
    const text = fs.readFileSync(file(), 'utf8').replace(/^﻿/, '');
    const raw = JSON.parse(text);
    current = { ...DEFAULT_SETTINGS, ...raw, notify: { ...DEFAULT_SETTINGS.notify, ...(raw?.notify ?? {}) }, updates: { ...DEFAULT_SETTINGS.updates, ...(raw?.updates ?? {}) }, rgb: loadRgb(raw?.rgb), version: 1 };
  } catch {
    current = { ...DEFAULT_SETTINGS };
  }
  return current;
}

/** Podświetlenie: każde pole sprawdzane osobno (plik mógł być edytowany ręcznie). */
function loadRgb(raw: unknown): Settings['rgb'] {
  const d = DEFAULT_SETTINGS.rgb;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    config: sanitizeRgbConfig(r.config ?? d.config),
    offOnLock: typeof r.offOnLock === 'boolean' ? r.offOnLock : d.offOnLock,
    offOnSleep: typeof r.offOnSleep === 'boolean' ? r.offOnSleep : d.offOnSleep,
    savedAt: typeof r.savedAt === 'number' && Number.isFinite(r.savedAt) ? r.savedAt : null,
  };
}

export const getSettings = () => current;

export function updateSettings(patch: Partial<Settings>): Settings {
  current = { ...current, ...patch };
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2), 'utf8');
    fs.renameSync(tmp, file());
  } catch (err) {
    console.error('[settings] zapis nieudany', err);
  }
  return current;
}
