import fs from 'node:fs';
import path from 'node:path';
import type { Disk } from '../shared/protocol';
import { applyReading, type SmartDiskHistory, type SmartHistoryFile, type SmartIncrease } from '../shared/smart';

/*
  Historia liczników SMART w %APPDATA%\SantanaPC\smart-history.json.
  Klucz dysku = odcisk z sidecara (skrót modelu i numeru seryjnego) — nie zmienia się po przełożeniu dysku
  do innego portu. Plik zawiera tylko liczniki uszkodzeń i czasy odczytów (kilka KB).
*/

export class SmartHistory {
  private readonly file: string;
  private data: SmartHistoryFile = { version: 1, disks: {} };

  constructor(userData: string) {
    this.file = path.join(userData, 'smart-history.json');
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^﻿/, ''));
      if (raw?.version === 1 && raw.disks && typeof raw.disks === 'object') this.data = raw;
    } catch {
      /* pierwszy start */
    }
  }

  /** Nowy odczyt dysków → lista nowych wzrostów (z nazwą dysku). */
  update(disks: Disk[]): { disk: string; key: string; inc: SmartIncrease }[] {
    const now = Date.now();
    const out: { disk: string; key: string; inc: SmartIncrease }[] = [];
    for (const d of disks) for (const inc of applyReading(this.data, d, now)) out.push({ disk: d.name, key: d.key!, inc });
    this.save();
    return out;
  }

  list(): SmartDiskHistory[] {
    return Object.values(this.data.disks);
  }

  /** „Przyjmuję do wiadomości” — ostrzeżenie znika z paska, wpis zostaje w historii. */
  ack(key: string) {
    const h = this.data.disks[key];
    if (!h) return;
    h.increases = h.increases.map((i) => ({ ...i, acked: true }));
    this.save();
  }

  private save() {
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[smart] zapis nieudany', err);
    }
  }
}
