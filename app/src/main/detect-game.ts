import type { TopProcesses } from '../shared/protocol';

const ignore = /launcher|crashreport|anticheat|updater|overlay|bootstrap|webhelper|wallpaper|^wallpaper|^steam\.|^epicgames|^riotclient|^leagueclient|^battle\.net|^gamebar|^discord|^obs(64)?\.|^vlc|^mpv|^stremio|^brave|^chrome|^firefox|^msedge|^opera|^electron|^santanapc|^explorer|^dwm|^blender|^photoshop|^premiere|^resolve|^code\.|^applicationframehost|^video\.|^cefsharp/i;
const known = /^(cs2|dota2|eldenring|cyberpunk2077|gta5(_enhanced)?|rdr2|league of legends|robloxplayerbeta|overwatch|deadlock|witcher3|bf6|destiny2|pathofexile(x64)?|tslgame|minecraft\.windows|cod|r5apex(_dx12)?|rustclient|wow|rocketleague|forzahorizon[45]|poe2|helldivers2|baldursgate3|bg3(_dx11)?|eafc\d+|fc\d+|diablo iv|starfield|hl2|projectzomboid64|warframe\.x64|.+-win(32|64)-shipping)\.exe$/i;
const library = /[\\/](steamapps[\\/]common|xboxgames|gog games|epic games|games|riot games|ubisoft game launcher[\\/]games|rockstar games|battlestate games|ea games|battle\.net[\\/]games)[\\/]/i;

// Read only the path and geometry of the foreground process. Never persist its path.
function initReader() {
  const k=require('koffi'), u=k.load('user32.dll'), kernel=k.load('kernel32.dll');
  const foreground=u.func('intptr_t __stdcall GetForegroundWindow()');
  const pidOf=u.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t, void *)');
  const rect=u.func('int __stdcall GetWindowRect(intptr_t, void *)');
  const open=kernel.func('intptr_t __stdcall OpenProcess(uint32_t, int, uint32_t)');
  const query=kernel.func('int __stdcall QueryFullProcessImageNameW(intptr_t, uint32_t, void *, void *)');
  const close=kernel.func('int __stdcall CloseHandle(intptr_t)');
  return ()=>{
    const h=foreground(), pid=Buffer.alloc(4), bounds=Buffer.alloc(16);
    if (!h || !pidOf(h,pid) || !rect(h,bounds)) return null;
    const processHandle=open(0x1000,0,pid.readUInt32LE());
    if (!processHandle) return null;
    try {
      const buf=Buffer.alloc(65536), len=Buffer.alloc(4);
      len.writeUInt32LE(32768);
      if (!query(processHandle,0,buf,len)) return null;
      return {path:buf.toString('utf16le',0,len.readUInt32LE()*2),width:bounds.readInt32LE(8)-bounds.readInt32LE(0),height:bounds.readInt32LE(12)-bounds.readInt32LE(4)};
    } finally { close(processHandle); }
  };
}
let read:ReturnType<typeof initReader>|undefined;
export function foregroundApp(){
  try { return (read??=initReader())(); } catch { return null; }
}

export class Detector {
  private candidate='';
  private since=0;
  detect(top:TopProcesses|null,t:number,fg:ReturnType<typeof foregroundApp>) {
    const name=fg?.path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
    const gpu=top?.gpu ?? [];
    const usage=gpu.find(p=>p.name.toLowerCase()===name)?.value ?? 0;
    const visible=fg && fg.width>=600 && fg.height>=350 && name.endsWith('.exe') && !ignore.test(name);
    const match=visible && (known.test(name) || library.test(fg.path) || (usage>=12 && fg.width>=960 && fg.height>=540));
    const key=match ? name : '';
    if (key!==this.candidate) { this.candidate=key; this.since=t; }
    const names=new Set<string>();
    if (key && t-this.since >= (known.test(key) || library.test(fg!.path) ? 1500 : 8000)) names.add(key);
    // Some protected games do not expose a path, but appear in the GPU counters.
    for(const p of gpu) if(p.value>=1 && known.test(p.name) && !ignore.test(p.name)) names.add(p.name.toLowerCase());
    return [...names];
  }
}
