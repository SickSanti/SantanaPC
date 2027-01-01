import fs from 'node:fs';
import path from 'node:path';
import type { Metrics } from '../shared/metrics';
import type { NotifyEntry } from '../shared/types';

export type Session = {
  name:string; start:number; end:number; gaps:number;
  peakCpu:number|null; peakGpu:number|null; peakRpm:number|null;
  load:number; samples:number; alarms:string[];
  points:[number,number|null,number|null][];
};
export type GameData = { names:string[]; active:Session[]; history:Session[]; error?:string };
const peak = (a:number|null,b:number|null) => b == null ? a : a == null ? b : Math.max(a,b);

export class Gaming {
  data:GameData = {names:[], active:[], history:[]};
  private file:string;
  constructor(dir:string) {
    this.file = path.join(dir,'gaming.json');
    if (fs.existsSync(this.file)) {
      try {
        const {names,history} = JSON.parse(fs.readFileSync(this.file,'utf8'));
        if (!Array.isArray(names) || !Array.isArray(history)) throw Error();
        this.data.names = names.filter(n => typeof n === 'string').slice(0,32);
        this.data.history = history.slice(0,30);
      } catch { this.data.error = 'Nie udało się odczytać historii.'; }
    }
  }
  save() {
    try {
      const {names,history} = this.data;
      fs.writeFileSync(this.file+'.tmp',JSON.stringify({names,history}));
      fs.renameSync(this.file+'.tmp',this.file);
      delete this.data.error;
    } catch { this.data.error = 'Nie udało się zapisać historii.'; }
  }
  finish(s:Session) {
    this.data.active = this.data.active.filter(x => x !== s);
    this.data.history = [s,...this.data.history].slice(0,30);
    this.save();
  }
  stop() { for (const s of this.data.active) this.finish(s); }
  alert(e:NotifyEntry) {
    if (e.kind === 'smart') return;
    for (const s of this.data.active) {
      s.alarms.push(new Date(e.at).toLocaleTimeString('pl-PL')+' · '+e.title);
      if (s.alarms.length > 50) s.alarms.shift();
    }
  }
  watchList() { return [...new Set([...this.data.names,...this.data.active.map(s=>s.name)])]; }
  sample(running:string[]|null,m:Metrics,rpm:number|null,detected:string[]=[]) {
    if (!running) return;
    const present = new Set([...running,...detected]);
    const tracked = new Set([...this.watchList(),...detected]);
    for (const s of this.data.active) {
      if (!present.has(s.name) && m.t-s.end >= 5000) this.finish(s);
    }
    for (const name of tracked) {
      if (!present.has(name)) continue;
      let s = this.data.active.find(x => x.name === name);
      if (!s) {
        s = {name,start:m.t,end:m.t,peakCpu:null,peakGpu:null,peakRpm:null,load:0,samples:0,gaps:0,alarms:[],points:[]};
        this.data.active.push(s);
      }
      if (m.t-s.end > 5000) s.gaps++;
      s.end=m.t;
      s.peakCpu=peak(s.peakCpu,m.cpu.temp);
      s.peakGpu=peak(s.peakGpu,m.gpu.temp);
      s.peakRpm=peak(s.peakRpm,rpm);
      if (m.gpu.load != null) { s.load+=m.gpu.load; s.samples++; }
      const last=s.points.at(-1);
      if (!last || m.t-last[0]>=Math.max(5000,(m.t-s.start)/360)) {
        s.points.push([m.t,m.cpu.temp,m.gpu.temp]);
        if (s.points.length>720) s.points=s.points.filter((_,i)=>i%2===0);
      }
    }
  }
}
