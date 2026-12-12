// Reproduce site comparisons against one frozen, protected DT snapshot.
// Report only aggregate figures. Do not publish field or account data.
import {readFileSync} from 'node:fs';
import {buildNetwork} from './fleet-network.mjs';
import {schedule} from './fleet.mjs';

const input=JSON.parse(readFileSync(process.argv[2],'utf8'));
const km=m=>(m/1000).toFixed(3),hours=s=>(s/3600).toFixed(3);
console.log('\ufeffDT版本,推断连接,车数,其中人工车,站数,每站工位,每站备用套数,车队备用总套数,演示总功率kW,已洗面数,未覆盖面数,重复面数,已洗道数,作业km,转场km,补给往返km,首轮可达任务用时h,车队总工时h,累计排队h,其中等电h,换电次数,补水次数,人员避让,人工车冲突,其他路段等待,站位');
for(const allowInferred of [true,false]){
  const net=buildNetwork(input,{allowInferred});
  const cases=allowInferred?
    [[1,1,12],[2,1,6],[3,1,4],[4,1,3],[1,2,12],[1,3,18],[2,1,9],[1,1,6],[3,1,6],[4,1,6]]:[[2,1,6]];
  for(const [swapSites,swapBays,spareSets] of cases){
    const {config,field,summary:s}=schedule(net,{allowInferred,swapSites,swapBays,spareSets});
    const sites=field.stations.filter(p=>p.kind==='swap');
    console.log([field.revision,allowInferred?'开':'关',config.vehicles,config.manual,sites.length,swapBays,spareSets,sites.length*spareSets,120,
      s.washed,s.unserved,s.duplicateCount,s.laneCount,km(s.workM),km(s.transferM),km(s.serviceM),hours(s.durationS),s.vehicleHours.toFixed(3),
      hours(s.waitS),hours(s.stockWaitS),s.swaps,s.refills,s.workerStops,s.manualStops,s.roadStops,sites.map(s=>s.label).join(' + ')].join(','));
  }
}
