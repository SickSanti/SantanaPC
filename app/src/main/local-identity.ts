import os from 'node:os';
import { Sanitizer, type SanitizeContext } from '../shared/sanitize';

/*
  Dane identyfikujące TEN komputer — tylko po to, żeby je wyciąć z eksportu (nigdzie nie są zapisywane).
  Login z os.userInfo() i %USERNAME%, nazwa z os.hostname() i %COMPUTERNAME%, IP i MAC wszystkich kart.
*/

export function localContext(diskKeys: string[]): SanitizeContext {
  let user: string | null = null;
  try {
    user = os.userInfo().username || null;
  } catch {
    user = process.env.USERNAME ?? null;
  }
  const host = os.hostname() || process.env.COMPUTERNAME || null;
  const ips: string[] = [];
  const macs: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.internal) continue;
      ips.push(ni.address.replace(/%.*$/, ''));
      if (ni.mac && ni.mac !== '00:00:00:00:00:00') macs.push(ni.mac);
    }
  }
  return { user, host, ips: [...new Set(ips)], macs: [...new Set(macs)], diskKeys: diskKeys.filter(Boolean) };
}

/** Dodatkowe warianty loginu i nazwy (zmienne środowiskowe potrafią się różnić od os.*). */
export function localSanitizer(diskKeys: string[]): Sanitizer {
  return new Sanitizer(localContext(diskKeys));
}

/** Drugi login/host ze zmiennych środowiskowych, jeśli różni się od os.* (sprawdzane osobno przy kontroli końcowej). */
export function extraIdentities(): SanitizeContext[] {
  const base = localContext([]);
  const out: SanitizeContext[] = [];
  const envUser = process.env.USERNAME;
  const envHost = process.env.COMPUTERNAME;
  if ((envUser && envUser.toLowerCase() !== base.user?.toLowerCase()) || (envHost && envHost.toLowerCase() !== base.host?.toLowerCase()))
    out.push({ user: envUser ?? null, host: envHost ?? null, ips: [], macs: [], diskKeys: [] });
  return out;
}
