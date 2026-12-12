/*
  Wspólny filtr anonimizacji — używa go paczka .santanapc i tekstowy raport („Kopiuj zanonimizowany raport”).
  Czysta logika (bez I/O): proces główny podaje dane tego komputera (login, nazwa, IP, MAC, odciski dysków).

  Zasady:
   - ścieżki profilu: C:\Users\<login>\… → C:\Users\<USER>\…  (także „/”, \\?\ i bez litery dysku),
   - nazwa komputera i login → <PC> / <USER> (dokładne wartości tego komputera, całe słowa, bez względu na wielkość liter);
     login krótszy niż 3 znaki albo ogólny („user”, „admin”…) — tylko w ścieżkach, żeby nie niszczyć zwykłych słów,
   - prawdziwe adresy IP i MAC tego komputera → <IP> / <MAC>, plus każdy tekst w formacie MAC.
     Ogólnego wzorca IPv4 celowo NIE ma: wersje sterowników (10.1.46.5) wyglądają jak adres IP,
   - GUID-y → {GUID-1}, {GUID-2}… (te same w całej paczce, więc powiązania danych zostają),
   - odciski dysków (skrót modelu i numeru seryjnego z sidecara) → dysk-1, dysk-2…,
   - identyfikatory urządzeń (USB\VID_…\<numer seryjny>) → ostatni człon zamieniony na <ID>,
   - linia „Machine Name:” w wyniku WinDbg.
  Na koniec findLeaks() przeszukuje gotowy JSON — jeśli coś zostało, plik się nie zapisze.
*/

export interface SanitizeContext {
  user: string | null;
  host: string | null;
  /** adresy IP tego komputera (bez pętli zwrotnej) */
  ips: string[];
  /** adresy MAC tego komputera (aa:bb:cc:dd:ee:ff) */
  macs: string[];
  /** odciski dysków (Disk.key) znane w chwili eksportu */
  diskKeys: string[];
}

const GENERIC_USERS = new Set(['user', 'users', 'admin', 'administrator', 'administrador', 'owner', 'default', 'public', 'guest', 'pc', 'windows', 'test']);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s: string) => new RegExp(`(?<![A-Za-z0-9_])${esc(s)}(?![A-Za-z0-9_])`, 'gi');

const GUID = /\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?/gi;
const MAC_ANY = /(?<![0-9a-f:-])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![0-9a-f:-])/gi;
const USER_PATH = /((?:[A-Za-z]:)?[\\/]+Users[\\/]+)(?!<USER>)([^\\/"'\r\n\t<>|:*?]+)/gi;
const DEVICE_ID = /\b(USB|USBSTOR|HID|PCI|SCSI|SWD|BTHENUM|BTHLE|STORAGE|NVME|IDE|SATA|ROOT|DISPLAY|HDAUDIO|ACPI|UMB|WPDBUSENUM|MMDEVAPI)\\([^\\\s"]+)\\([^\\\s"]+)/gi;
const MACHINE_NAME = /^(\s*Machine Name:).*$/gim;

/** Warianty MAC: aa:bb…, AA-BB…, aabbcc… */
function macVariants(m: string): string[] {
  const hex = m.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (hex.length !== 12 || /^0+$/.test(hex)) return [];
  const pairs = hex.match(/../g)!;
  return [pairs.join(':'), pairs.join('-'), hex];
}

export class Sanitizer {
  private guids = new Map<string, string>();
  private disks = new Map<string, string>();
  private wordRes: { re: RegExp; to: string }[] = [];
  private exact: { s: string; to: string }[] = [];

  constructor(private ctx: SanitizeContext) {
    const host = ctx.host?.trim();
    if (host && host.length >= 2) this.wordRes.push({ re: word(host), to: '<PC>' });
    const user = ctx.user?.trim();
    if (user && user.length >= 3 && !GENERIC_USERS.has(user.toLowerCase())) this.wordRes.push({ re: word(user), to: '<USER>' });
    for (const ip of ctx.ips) if (ip && ip !== '127.0.0.1' && ip !== '::1') this.exact.push({ s: ip, to: '<IP>' });
    for (const m of ctx.macs) for (const v of macVariants(m)) this.exact.push({ s: v, to: '<MAC>' });
    // dłuższe najpierw (IPv6 przed fragmentami)
    this.exact.sort((a, b) => b.s.length - a.s.length);
    ctx.diskKeys.filter(Boolean).forEach((k) => this.diskAlias(k));
  }

  /** Stały zamiennik odcisku dysku w całej paczce. */
  diskAlias(key: string): string {
    let a = this.disks.get(key);
    if (!a) {
      a = `dysk-${this.disks.size + 1}`;
      this.disks.set(key, a);
    }
    return a;
  }

  text(s: string): string {
    if (!s) return s;
    let out = s
      .replace(MACHINE_NAME, '$1 <PC>')
      .replace(USER_PATH, '$1<USER>')
      .replace(DEVICE_ID, (_m, bus: string, dev: string) => `${bus}\\${dev}\\<ID>`);
    for (const { s: v, to } of this.exact) {
      if (!out.toLowerCase().includes(v.toLowerCase())) continue;
      out = out.replace(new RegExp(`(?<![0-9a-f.:])${esc(v)}(?![0-9a-f.:])`, 'gi'), to);
    }
    out = out.replace(MAC_ANY, '<MAC>');
    for (const { re, to } of this.wordRes) out = out.replace(re, to);
    for (const [k, a] of this.disks) if (out.includes(k)) out = out.split(k).join(a);
    out = out.replace(GUID, (g) => {
      const core = g.replace(/[{}]/g, '').toLowerCase();
      let a = this.guids.get(core);
      if (!a) {
        a = `GUID-${this.guids.size + 1}`;
        this.guids.set(core, a);
      }
      return g.startsWith('{') ? `{${a}}` : a;
    });
    return out;
  }

  /** Głęboka kopia z oczyszczonymi tekstami — także kluczami obiektów (np. analizy zrzutów są kluczowane ścieżką). */
  deep<T>(v: T): T {
    if (typeof v === 'string') return this.text(v) as T;
    if (Array.isArray(v)) return v.map((x) => this.deep(x)) as T;
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[this.text(k)] = this.deep(x);
      return o as T;
    }
    return v;
  }

  /** Kontrola końcowa gotowego JSON-a: lista tego, co wyciekło (pusta = OK). */
  findLeaks(json: string): string[] {
    const leaks: string[] = [];
    const lower = json.toLowerCase();
    const host = this.ctx.host?.trim();
    if (host && host.length >= 2 && word(host).test(json)) leaks.push('nazwa komputera');
    const user = this.ctx.user?.trim();
    if (user && user.length >= 3 && !GENERIC_USERS.has(user.toLowerCase()) && word(user).test(json)) leaks.push('nazwa użytkownika');
    // ścieżka profilu z czymkolwiek innym niż <USER> (w JSON-ie ukośniki wsteczne są podwojone)
    if (/[\\/]+Users[\\/]+(?!<USER>|Public|Default)[^\\/"<]{1,64}[\\/"]/i.test(json)) leaks.push('ścieżka z profilem użytkownika');
    for (const { s, to } of this.exact)
      if (lower.includes(s.toLowerCase()) && new RegExp(`(?<![0-9a-f.:])${esc(s)}(?![0-9a-f.:])`, 'i').test(json)) leaks.push(to === '<MAC>' ? 'adres MAC' : 'adres IP');
    if (MAC_ANY.test(json)) leaks.push('adres MAC');
    MAC_ANY.lastIndex = 0;
    for (const k of this.disks.keys()) if (json.includes(k)) leaks.push('odcisk dysku');
    return [...new Set(leaks)];
  }
}

/** Filtr bez danych tego komputera — tylko reguły ogólne (ścieżki, MAC, Machine Name, identyfikatory urządzeń). */
export function genericSanitizer(): Sanitizer {
  return new Sanitizer({ user: null, host: null, ips: [], macs: [], diskKeys: [] });
}
