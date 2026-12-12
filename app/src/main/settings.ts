import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, type Settings } from '../shared/types';

// Ustawienia w %APPDATA%\SantanaPC\settings.json, zapis atomowy (plik tymczasowy + rename).

const file = () => path.join(app.getPath('userData'), 'settings.json');
let current: Settings = { ...DEFAULT_SETTINGS };

export function loadSettings(): Settings {
  try {
    // Usuwamy BOM: plik zapisany ręcznie (np. Notatnik, PowerShell) potrafi go mieć, a JSON.parse wtedy rzuca błąd.
    const text = fs.readFileSync(file(), 'utf8').replace(/^﻿/, '');
    const raw = JSON.parse(text);
    current = { ...DEFAULT_SETTINGS, ...raw, notify: { ...DEFAULT_SETTINGS.notify, ...(raw?.notify ?? {}) }, updates: { ...DEFAULT_SETTINGS.updates, ...(raw?.updates ?? {}) }, version: 1 };
  } catch {
    current = { ...DEFAULT_SETTINGS };
  }
  return current;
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
