/*
  Który dysk miał dany numer w chwili zdarzenia.
  Dziennik System zapisuje tylko „Harddisk0”, a po wyjęciu dysku numery się przesuwają: stare błędy trafiałyby
  na konto zdrowego dysku, który dostał zwolniony numer. Dziennik Partition/Diagnostic (zdarzenie 1006) zapisuje
  model przy każdym wykryciu dysku, więc da się to odtworzyć. Czysta logika, bez I/O.
  Numery seryjne służą tylko do porównań — nie mogą trafić do raportu.
*/

export interface DiskSeen {
  n: number;
  time: number;
  model: string;
  serial: string;
}

export interface DiskMapInput {
  /** kolejne wykrycia dysków (1006), rosnąco po czasie */
  seen: DiskSeen[];
  /** dyski podłączone teraz; null = nie udało się odczytać */
  connected: { n: number; model: string }[] | null;
  /** litery partycji dostępne teraz („C:”); null = nie udało się odczytać */
  letters: string[] | null;
}

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameModel = (a: string, b: string) => {
  const [x, y] = [squash(a), squash(b)];
  return x === y || (Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x)));
};

export interface ResolvedDisk {
  name: string;
  /** true tylko wtedy, gdy na pewno nie ma go w komputerze */
  gone: boolean;
}

export class DiskMap {
  private readonly present: { model: string; serial: string | null }[] | null;

  constructor(private readonly input: DiskMapInput) {
    // Numer seryjny podłączonego dysku bierzemy z tego samego dziennika (inne źródła zapisują go w innym formacie).
    this.present =
      input.connected?.length
        ? input.connected.map((c) => {
            const last = input.seen.findLast((s) => s.n === c.n);
            return { model: c.model, serial: last && sameModel(last.model, c.model) ? last.serial : null };
          })
        : null;
  }

  private isGone(model: string, serial: string | null): boolean {
    if (!this.present) return false;
    return !this.present.some((p) => sameModel(p.model, model) && (!p.serial || !serial || p.serial === serial));
  }

  /** Dysk o numerze n w chwili t. null = dziennik nic o nim nie mówi. */
  at(n: number, t: number): ResolvedDisk | null {
    const all = this.input.seen.filter((s) => s.n === n);
    let hit = all.findLast((s) => s.time <= t);
    // Zdarzenie starsze niż dziennik: ufamy tylko wtedy, gdy ten numer miał zawsze ten sam dysk.
    if (!hit && all.length && all.every((s) => s.model === all[0].model && s.serial === all[0].serial)) hit = all[0];
    return hit ? { name: hit.model, gone: this.isGone(hit.model, hit.serial) } : null;
  }

  /** Dysk rozpoznany po nazwie (WHEA podaje model, czasem ucięty albo z dodatkowymi spacjami). */
  byName(name: string): ResolvedDisk {
    const model = [...(this.input.connected ?? []).map((c) => c.model), ...this.input.seen.map((s) => s.model)].find((m) => sameModel(m, name)) ?? name;
    return { name: model, gone: this.isGone(model, null) };
  }

  /** Czy dziennik w ogóle był dostępny. */
  get known(): boolean {
    return this.input.seen.length > 0;
  }

  volumeGone(letter: string | null | undefined): boolean {
    return !!letter && /^[A-Z]:$/i.test(letter) && !!this.input.letters?.length && !this.input.letters.includes(letter.toUpperCase());
  }
}
