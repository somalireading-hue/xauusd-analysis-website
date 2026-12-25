import { marketSessions } from "./sessions"
import { detectLbmaWindow, isGldMarketActive } from "../gold-intensity/math"

export type Venue = "ctrader" | "comex" | "gld" | "lbma"
export interface AlertSample { source:Venue; time:number; value:number | null; baseline:number[]; trueRange:number | null; atr14:number | null; unit:string; delayedSeconds:number; fresh:boolean; marketOpen:boolean }
export interface ActivityAlert { id:string; source:Venue; kind:"activity"|"volatility"|"benchmark-change"; time:number; value:number; baseline:number; multiple:number; unit:string; delayedSeconds:number; sessions:string[] }
export interface AlertConfig { activityMultiple?:number; rangeMultiple?:number; minObservations?:number; cooldownSeconds?:number }
function median(values:number[]):number { const sorted=[...values].sort((a,b)=>a-b);return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2 }
/** Call separately per provider. Baselines must be prior observations of the
 * same 5-minute UTC slot on distinct days; LBMA has no volume alert. */
export function detectAlerts(samples:AlertSample[], previous:ReadonlySet<string>=new Set(), config:AlertConfig={}): {alerts:ActivityAlert[]; simultaneous:boolean} {
  const alerts:ActivityAlert[]=[]
  for (const s of samples) {
    if (!s.fresh || !s.marketOpen) continue
    if (s.source === "gld" && !isGldMarketActive(s.time*1000)) continue
    if (s.source === "lbma" && !detectLbmaWindow(s.time*1000)) continue
    const slot=Math.floor(s.time/300)*300
    const emit=(kind:ActivityAlert["kind"],value:number,baseline:number,threshold:number,unit:string)=>{
      if (!(baseline>0) || value/baseline<threshold) return
      const id=`${s.source}:${kind}:${slot}`
      if (!previous.has(id)) alerts.push({id,source:s.source,kind,time:s.time,value,baseline,multiple:value/baseline,unit,delayedSeconds:s.delayedSeconds,sessions:marketSessions(s.time*1000)})
    }
    const valid=s.baseline.filter(x=>Number.isFinite(x)&&x>=0).slice(-20)
    if (s.source!=="lbma" && valid.length>=(config.minObservations??5) && s.value!=null) emit("activity",s.value,median(valid),config.activityMultiple??2,s.unit)
    if (s.trueRange!=null && s.atr14!=null && s.source!=="lbma") emit("volatility",s.trueRange,s.atr14,config.rangeMultiple??2,"price")
    // LBMA benchmark change has no common bar volume; caller supplies actual
    // absolute benchmark change and prior same-window changes if available.
    if (s.source==="lbma" && valid.length>=(config.minObservations??5) && s.value!=null) emit("benchmark-change",s.value,median(valid),config.activityMultiple??2,"benchmark price change")
  }
  return {alerts,simultaneous:new Set(alerts.map(a=>a.source)).size>=2}
}
