// One inventory unit is a matched pair of side packs for one truck. Times
// are simulation seconds. Only surplus already allocated to this station
// enters the account. Missing intervals and negative allocations contribute 0.
const demoSource='演示 · 双镜场配电 120 kW';
const record=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const within=(v,low,high)=>Number.isFinite(v) && v>=low && v<=high;
const sum=values=>values.reduce((s,v)=>s+v,0);

function normalizeFields(fields) {
  if(!Array.isArray(fields))throw Error('镜场调节余电 fields 必须为数组');
  const ids=new Set();
  return Array.from(fields,field=>{
    const id=typeof field?.id==='string'?field.id.trim():'';
    if(!id || ids.has(id) || !Array.isArray(field.intervals))throw Error('每个供电镜场需唯一编号和余电时段');
    ids.add(id);
    let last=0;
    const intervals=Array.from(field.intervals,row=>{
      if(!record(row) || !within(row.fromS,last,Number.MAX_SAFE_INTEGER) ||
        !within(row.toS,row.fromS,Number.MAX_SAFE_INTEGER) || row.toS===row.fromS)
        throw Error('同场余电时段需按仿真秒递增，不得重叠');
      const {fromS,toS}=row;
      if(row.allocatedKW!==undefined && row.surplusKW!==undefined)throw Error('请只填写一种配电功率，避免重复计入');
      const surplusKW=row.allocatedKW===undefined?row.surplusKW:row.allocatedKW;
      if(!within(surplusKW,-1e9,1e9))throw Error('请填写分配给本站的功率 allocatedKW（kW）');
      last=toS;
      return {fromS,toS,surplusKW};
    });
    return {id,intervals};
  });
}

// A SOSSIM swap station assigns one charged set to each port. Its rate is
// per port. The optional station-wide chargeKW limits all ports together.
export function normalizeStorage(input={},capacityKWh=240) {
  if(!record(input) || input.kind!==undefined && input.kind!=='swap')throw Error('换电储能站配置无效');
  const accepted=['capacityKWh','initialKWh','efficiency','chargeKW','source','fields','demo',
    'pack_kwh','ports','rate','kind','swap_minutes','id','label','x','y','basis','main_access','site_id'];
  if(Object.keys(input).some(key=>!accepted.includes(key)))throw Error('未知储能字段，请按镜场填写已分配调节余电 fields');
  if(!within(capacityKWh,.01,1e5) || input.pack_kwh!==undefined && input.pack_kwh!==capacityKWh)
    throw Error('备用电池容量与车载电池不匹配');
  const pack=capacityKWh;
  const {capacityKWh:capacity,initialKWh,efficiency=.95}=input;
  const sets=input.ports!==undefined?input.ports:initialKWh!==undefined?initialKWh?.length:
    capacity!==undefined?Math.round(capacity/pack):1;
  if(!Number.isInteger(sets) || sets<1 || sets>64 || capacity!==undefined &&
    (!Number.isFinite(capacity) || Math.abs(capacity-sets*pack)>1e-9))throw Error('站容量应与 1 至 64 套整车电池匹配');
  const stock=initialKWh===undefined?Array.from({length:sets},(_,i)=>i===0 || input.ports!==undefined?pack:0):initialKWh;
  if(!Array.isArray(stock) || stock.length!==sets || !Array.from(stock).every(v=>within(v,0,pack)))
    throw Error('初始库存需逐套给出有效剩余电量（kWh）');
  const chargeKW=input.chargeKW===undefined?(input.rate===undefined?120:input.rate*sets):input.chargeKW;
  const rate=input.rate===undefined?chargeKW:input.rate;
  if(!within(chargeKW,0,1e7) || !within(rate,0,1e7) || !within(efficiency,Number.EPSILON,1))
    throw Error('回充功率需为非负 kW，效率需大于 0 且不超过 1');
  const fallback=input.fields===undefined;
  const demo=fallback || input.demo===true;
  if(input.demo!==undefined && typeof input.demo!=='boolean')throw Error('演示标记应为布尔值');
  if(fallback && (input.source!==undefined || input.demo===false))throw Error('声明供电来源后必须提供镜场余电时段');
  const source=fallback?demoSource:typeof input.source==='string'?input.source.trim():'';
  if(!source)throw Error('镜场余电时序需注明来源');
  const fields=normalizeFields(fallback?
    [80,40].map((allocatedKW,i)=>({id:'演示场 '+(i+1),intervals:[{fromS:0,toS:Number.MAX_SAFE_INTEGER,allocatedKW}]})):input.fields);
  return {source,demo,fields,capacityKWh:sets*pack,pack_kwh:pack,ports:sets,
    chargeKW,rate,efficiency,initialKWh:stock.slice()};
}

export class SwapStorage {
  constructor(config,capacityKWh=240) {
    this.config=normalizeStorage(config,capacityKWh);
    this.stock=this.config.initialKWh.slice();
    this.elapsedS=this.receivedKWh=this.unusedKWh=this.issuedKWh=this.returnedKWh=this.swaps=0;
    this.indices=this.config.fields.map(()=>0);
    this.feeds=this.config.fields.map(({id})=>({id,allocatedKW:0,receivedKWh:0}));
    this.updateSupply();
  }
  get ready() {return this.stock.includes(this.config.pack_kwh);}
  updateSupply() {
    this.availableKW=0;
    this.nextS=Infinity;
    this.config.fields.forEach(({intervals},i)=>{
      while(intervals[this.indices[i]]?.toS<=this.elapsedS)this.indices[i]++;
      const row=intervals[this.indices[i]];
      this.feeds[i].allocatedKW=0;
      if(!row)return;
      const active=row.fromS<=this.elapsedS;
      if(active) {
        this.feeds[i].allocatedKW=Math.max(0,row.surplusKW);
        this.availableKW+=this.feeds[i].allocatedKW;
      }
      this.nextS=Math.min(this.nextS,active?row.toS:row.fromS);
    });
  }
  get inputKW() {
    const c=this.config;
    const incomplete=this.stock.filter(v=>v<c.pack_kwh).length;
    return Math.min(this.availableKW,c.chargeKW,c.rate*incomplete);
  }
  // Split even a fast-forward at every power change and pack completion.
  // Fill the fullest set first; two half-full sets cannot release a truck.
  step(dt) {
    if(!within(dt,0,Number.MAX_SAFE_INTEGER-this.elapsedS))throw Error('储能积分时长应为非负仿真秒');
    const end=this.elapsedS+dt,{rate,efficiency,pack_kwh:pack}=this.config;
    while(this.elapsedS<end) {
      const boundary=Math.min(this.nextS,end);
      let seconds=boundary-this.elapsedS;
      let power=this.inputKW;
      const active=[];
      if(power>0) {
        this.stock.sort((a,b)=>b-a);
        for(let i=0;i<this.stock.length && power>0;i++) {
          if(this.stock[i]===pack)continue;
          const kw=Math.min(rate,power);
          const fullS=(pack-this.stock[i])*3600/(kw*efficiency);
          active.push({i,kw,fullS});
          seconds=Math.min(seconds,fullS);
          power-=kw;
        }
      }
      let received=0;
      for(const {i,kw,fullS} of active) {
        const kWh=kw*seconds/3600;
        received+=kWh;
        const filled=this.stock[i]+kWh*efficiency;
        // Millijoule-scale integration roundoff at the end of a supply window
        // must not leave an otherwise full set waiting for another window.
        this.stock[i]=seconds>=fullS || (kWh>0 && pack-filled<1e-9)?pack:filled;
      }
      // Share the accepted input proportionally when the station is power-limited.
      if(received>0)for(const feed of this.feeds)feed.receivedKWh+=received*feed.allocatedKW/this.availableKW;
      this.receivedKWh+=received;
      this.unusedKWh+=Math.max(0,this.availableKW*seconds/3600-received);
      this.elapsedS=seconds===boundary-this.elapsedS?boundary:this.elapsedS+seconds;
      if(this.elapsedS>=this.nextS)this.updateSupply();
    }
  }
  exchange(oldKWh) {
    const pack=this.config.pack_kwh;
    if(!within(oldKWh,0,pack))throw Error('交回电池的剩余电量无效');
    const index=this.stock.indexOf(pack);
    if(index<0)return null;
    this.stock[index]=oldKWh;
    this.returnedKWh+=oldKWh;
    this.issuedKWh+=pack;
    this.swaps++;
    return pack;
  }
  snapshot() {
    const {source,demo,capacityKWh,pack_kwh:packKWh,chargeKW,efficiency}=this.config;
    const {elapsedS,availableKW,inputKW,receivedKWh,unusedKWh,issuedKWh,returnedKWh,swaps}=this;
    return {source,demo,capacityKWh,packKWh,chargeKW,efficiency,sets:this.stock.length,
      feeds:this.feeds.map(feed=>({...feed})),
      readySets:this.stock.filter(v=>v===packKWh).length,storedKWh:sum(this.stock),
      elapsedS,availableKW,inputKW,receivedKWh,chargedKWh:receivedKWh*efficiency,
      lossKWh:receivedKWh*(1-efficiency),unusedKWh,issuedKWh,returnedKWh,swaps};
  }
}
