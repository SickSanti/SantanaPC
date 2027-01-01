import { useEffect, useState } from 'react';
import { PROFILE_LABEL, SOURCE_LABEL, defaultSource, type FanState } from '../../shared/fans';
import type { GameData, Session } from '../../main/gaming';

const fmt = (n:number|null|undefined, unit='°C') => n == null ? '—' : Math.round(n)+unit;
const clock = (t:number) => new Date(t).toLocaleTimeString('pl-PL');
const delta = (a:number|null,b:number|null) => a==null || b==null ? '—' : (a>b?'+':'')+Math.round(a-b)+'°C';

export function Insights({state:s}:{state:FanState|null}){
  const [now,tick]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>tick(Date.now()),1000);return ()=>clearInterval(timer);},[]);
  if (!s?.channels.length) return null;
  return <details className="panel mb-4 p-4 text-sm">
    <summary className="cursor-pointer">Fan Insights · {PROFILE_LABEL[s.profile]} · {s.auto?.trigger || 'wybór ręczny'}</summary>
    {s.channels.map(c=>{
      const src=c.config.source ?? defaultSource(c.config.role ?? 'case');
      const sensors=s.tempSensors.filter(t=>c.config.sensors?.includes(t.id) && t.value!=null).sort((a,b)=>b.value!-a.value!);
      const source=src==='custom' ? (c.config.sensorMode==='avg'?'Średnia · '+sensors.map(x=>x.name).join(', '):sensors[0]?.name || 'Brak odczytu')
        : src==='max' && c.hotter ? c.hotter+' · cieplejszy' : SOURCE_LABEL[src];
      if (!c.sampleAt || now-c.sampleAt>6000) return <p key={c.id}>{c.config.name || c.name} · brak aktualnych danych</p>;
      const diff=(c.target??0)-(c.sentDuty??0);
      return <div key={c.id} className="mt-3 border-t border-white/10 pt-3">
        <b>{c.config.name || c.name} · {fmt(c.rpm,' RPM')}</b>
        <div className="text-sky-300">{s.emergency?'Alarm termiczny':c.calibration?.phase==='error'?c.calibration.message:c.busy?'Kanał zajęty':!c.managed?'Poza sterowaniem krzywą SantanaPC':
          source+' '+fmt(c.sourceTemp)+' po wygładzeniu → cel '+fmt(c.target,'%')+' · wysłano '+fmt(c.sentDuty,'%')+
          (diff>0?' · stopniowe przyspieszanie':diff < -1?' · stopniowe zwalnianie':diff<0?' · mała zmiana pominięta':' · stałe sterowanie')}</div>
      </div>;
    })}
  </details>;
}

function Report({s,previous,live}:{s:Session;previous?:Session;live:boolean}){
  const seconds=Math.round((s.end-s.start)/1000);
  return <article className="panel p-5">
    <div className="flex flex-wrap justify-between gap-2"><b>{s.name}</b>
      <span className="text-sky-300">{live?'● W trakcie':new Date(s.start).toLocaleDateString('pl-PL')} · {clock(s.start)} · {Math.floor(seconds/60)} min {seconds%60} s</span></div>
    <div className="my-4 grid grid-cols-4 gap-3">
      {[['CPU maks.',fmt(s.peakCpu)],['GPU maks.',fmt(s.peakGpu)],['GPU średnio',fmt(s.samples?s.load/s.samples:null,'%')],['Pompa maks.',fmt(s.peakRpm,' RPM')]].map(([k,v])=>
        <div key={k}><div className="label">{k}</div><b className="text-xl">{v}</b></div>)}
    </div>
    {previous && <div>Od poprzedniej sesji · CPU {delta(s.peakCpu,previous.peakCpu)} · GPU {delta(s.peakGpu,previous.peakGpu)} (maksima)</div>}
    <details className="mt-3"><summary className="cursor-pointer">Przebieg sesji · alerty {s.alarms.length} · przerwy {s.gaps}</summary>
      <div className="mt-3"><span className="text-sky-300">CPU</span>　<span className="text-amber-300">GPU</span>　0–120°C · {clock(s.start)} – {clock(s.end)}</div>
      <svg viewBox="0 0 600 120" className="my-2 w-full bg-black/20" aria-label="Temperatura CPU i GPU">
        {[20,60,100].map(y=><path key={y} stroke="#ffffff22" d={'M0 '+y+'H600'}/>)}
        {([1,2] as const).map(k=>{
          let last=-Infinity;
          const d=s.points.map(p=>{
            const v=p[k];
            if(v==null){last=-Infinity;return '';}
            const move=p[0]-last>Math.max(12000,(s.end-s.start)/120);
            last=p[0];
            return (move?'M':'L')+600*(p[0]-s.start)/Math.max(1,s.end-s.start)+' '+(120-v);
          }).join(' ');
          return <path key={k} d={d} stroke={k===1?'#7dd3fc':'#fcd34d'} fill="none" strokeWidth="2"/>;
        })}
      </svg>
      {s.alarms.map((a,i)=><div key={i}>{a}</div>)}
    </details>
  </article>;
}

export function Games(){
  const [data,set]=useState<GameData>({names:[],history:[],active:[]});
  useEffect(()=>{
    const refresh=()=>{void window.santana.gameData().then(set);};
    refresh();const i=setInterval(refresh,2000);return ()=>clearInterval(i);
  },[]);
  async function save(names:string[]){
    await window.santana.gameNames(names);
    set(await window.santana.gameData());
  }
  return <div className="flex flex-col gap-4 text-sm">
    <section className="panel p-5">
      <div className="flex items-center justify-between"><b className="text-lg">Gaming Report</b>
        <button className="btn" disabled={data.names.length>=32} onClick={async()=>{
          const exe=await window.santana.fansPickExe();
          if(exe) await save([...data.names,exe]);
        }}>+ Dodaj wyjątek ręcznie</button></div>
      <p className="my-3 text-zinc-400">Automatyczne wykrywanie włączone. Uruchom grę i graj. Po jej zamknięciu pojawi się raport. Jeśli gra nie zostanie rozpoznana, możesz dodać jej plik .exe.</p>
      {data.error && <p className="text-amber-300">{data.error}</p>}
      <div className="flex flex-wrap gap-2">{data.names.map(n=><button className="btn" key={n} title="Przestań śledzić" onClick={()=>save(data.names.filter(x=>x!==n))}>{n}　×</button>)}</div>
    </section>
    {[...data.active,...data.history].map(s=><Report key={s.name+s.start} s={s} live={data.active.includes(s)} previous={data.history.find(x=>x.name===s.name && x.start<s.start)}/>)}
  </div>;
}
