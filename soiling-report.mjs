// Aggregate summaries only. No mirror ID, road or field geometry is included.
import {readFileSync,writeFileSync} from 'node:fs';
import {scenarios} from './soiling-study.mjs';

const key=row=>[row.model,row.mirrorCleanPct,row.tapeClearPct??row.reflectorLossDb].join('/');
function rows(paths) {
  const indexed=new Map();
  for(const path of paths)for(const line of readFileSync(path,'utf8').trim().split('\n')) {
    const row=JSON.parse(line);
    if(indexed.has(key(row)))throw Error('重复工况 '+key(row));
    indexed.set(key(row),row);
  }
  return indexed;
}

const [base,reference,...drives]=process.argv.slice(2);
if(!drives.length)throw Error('用法 node soiling-report.mjs 输出前缀 参考试验.jsonl 闭环试验.jsonl …');
const ref=rows([reference]),drive=rows(drives);
const fmt=(x,d=2)=>x==null?'—':x.toFixed(d);
const records=scenarios.map((s,i)=>{
  const r=ref.get(key(s)),d=drive.get(key(s));
  if(!r || !d || r.total!==23 || d.total!==r.total || r.evaluable!==23 || !r.windowFrames)
    throw Error('缺少完整的德令哈 23 面镜试验 '+key(s));
  return {...s,r,d,kind:i<8?'仅改镜面':'衰减试验',name:s.model==='lidar'?'激光雷达':'毫米波雷达'};
});
const csv=[['试验','传感器','镜面洁净度_pct','胶带有效面积_pct','反射器附加损耗_dB','任务镜数','稳定解算镜数','稳定提前量中位数_m','稳定提前量P10_m','末段有效帧','末段总帧','末段有效_pct','闭环选中','到位','稳定贴镜','洗完','靠镜跟踪有效帧','靠镜跟踪总帧','跟踪有效_pct','最长连续缺测_s','仿真时间_s','到达路线终点','结束状态']];
for(const {r,d,kind,name} of records)csv.push([kind,name,r.mirrorCleanPct,r.tapeClearPct,r.reflectorLossDb,r.total,r.stable,r.medianLeadM,r.p10LeadM,r.validFrames,r.windowFrames,r.validPct,d.locked,d.arrived,d.contact,d.washed,d.trackedFrames,d.approachFrames,d.trackedPct,d.approachFrames?d.maxLostS:null,d.elapsedS,d.finished?'是':'否',d.finished?'到达终点':'提前停止']);
writeFileSync(base+'.csv','\uFEFF'+csv.map(row=>row.join(',')).join('\r\n')+'\r\n');

const settings=r=>r.model==='lidar'?r.tapeClearPct+'%':r.reflectorLossDb+' dB';
const metrics=[
  ['稳定识别提前量 · 中位数',({r})=>r.medianLeadM,20,' m',2],
  ['入点前 3 m 有效帧比例',({r})=>r.validPct,100,'%',1],
  ['闭环洗完面数',({d})=>d.washed,23,' 面',0]
];
const stress=records.filter((_,i)=>i===2 || i===3 || i>=8);
// Keep the report readable offline, including on ECS without CJK system fonts.
const font=readFileSync(new URL('./vendor/helio-cjk.woff2',import.meta.url),'base64');
const license=readFileSync(new URL('./vendor/FONT-LICENSE.txt',import.meta.url),'utf8');
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>德令哈 50 MW · 选镜与靠镜对照试验</title>
<style>
/* ${license} */
@font-face{font-family:HelioCJK;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:100 900}
*{box-sizing:border-box}body{margin:0;background:#f2f5f3;color:#17382f;font:15px/1.65 system-ui,"PingFang SC","Microsoft YaHei",HelioCJK,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1210px;margin:auto;padding:32px 3vw}header{background:#16382f;color:white;padding:30px;border-radius:14px}
header small{letter-spacing:1.2px;color:#a0dfc2}h1{margin:8px 0;font-size:clamp(23px,3vw,36px)}h2{font-size:20px;margin:0 0 10px}header p{margin-bottom:0;color:#e0efe8}
section{padding:24px;margin-top:18px;border:1px solid #d7e1dc;border-radius:12px;background:white}
p{margin:6px 0 12px}small,.note{font-size:13px;color:#516b60}a{color:#176554}input{accent-color:#176554;margin:0 6px 0 0}label{display:inline-block;margin:4px 15px 9px 0;cursor:pointer;font-weight:600}
.graph{display:none}#m0:checked~.g0,#m1:checked~.g1,#m2:checked~.g2{display:grid;gap:13px;grid-template-columns:1fr 1fr}
.chart{padding:15px;border:1px solid #d7e1dc;border-radius:8px;--bar:#148061}.chart:last-child{--bar:#385d9e}
h3{margin:0 0 10px;font-size:15px;color:var(--bar)}.bar{display:grid;grid-template-columns:59px 1fr 76px;align-items:center;gap:9px;padding:5px 0;font-size:13px}
.bar b{text-align:right}i{display:block;background:#e9efeb}em{display:block;height:11px;border-radius:2px;background:var(--bar)}
.scroll{overflow:auto}table{width:100%;white-space:nowrap;font-size:13px;border-collapse:collapse;text-align:right}th,td{padding:7px 9px;border-bottom:1px solid #dde6e1}th{background:#edf3ee}tr:nth-child(2n) td{background:#fafbf9}th:first-child,td:first-child{text-align:left}
td strong{color:#a04613}section p:last-child{margin-bottom:0}.note{margin-top:14px}li{margin-bottom:8px}ol{padding-left:22px}
@media(max-width:740px){#m0:checked~.g0,#m1:checked~.g1,#m2:checked~.g2{grid-template-columns:1fr}section,header{padding:16px}main{padding-top:16px}}
@media print{body{background:white}main{padding:0}section{padding:10px;break-inside:avoid}th,td{font-size:9px;padding:3px}header{background:white;color:#16382f}header p,header small{color:#385b50}*{print-color-adjust:exact}}
</style><main>
<header><small>HELIOHELIX　 /　 德令哈 50 MW　 /　 第 58、59 环</small>
<h1>镜面、角标与靠镜能力</h1><p>同一批 23 面任务镜，20 组确定性仿真。先对比相同位置的观测，再看闭环能否选中目标、靠到作业位并完成刷洗。</p></header>
<section><h2>镜面洁净度单独变化</h2>
<p>维持胶带和反射器的初始状态，两套控制器在四档镜面洁净度下的观测相同。当前模型只追踪角标，玻璃洁净度用于标记试验工况。现场灰尘同时覆盖角标时，要另外测量角标的衰减。</p>
<div class="scroll"><table><thead><tr><th>镜面洁净度</th><th>激光提前量</th><th>激光洗完</th><th>毫米波提前量</th><th>毫米波洗完</th></tr></thead><tbody>
${[0,2,4,6].map(i=>'<tr><td>'+records[i].mirrorCleanPct+'%</td>'+records.slice(i,i+2).map(({r,d})=>'<td>'+fmt(r.medianLeadM)+' m</td><td>'+d.washed+' / '+r.total+'</td>').join('')+'</tr>').join('')}
</tbody></table></div></section>
<section><h2>角标衰减试验</h2><p>镜面工况固定为 80%。左图逐步减小胶带有效面积，右图逐步增加毫米波角反射器的回波损耗。各行按模型中的相对信号保留比例配对，实际积尘量没有建立对应关系。</p>
${metrics.map(([label],i)=>'<input name="metric" type="radio" id="m'+i+'" '+(i===0?'checked':'')+'><label for="m'+i+'">'+label+'</label>').join('')}
${metrics.map(([,get,max,suffix,digits],i)=>'<div class="graph g'+i+'">'+['激光雷达 · 胶带有效面积','毫米波雷达 · 附加损耗'].map((name,j)=>'<div class="chart"><h3>'+name+'</h3>'+stress.filter((_,k)=>k%2===j).map(row=>'<div class="bar"><span>'+settings(row)+'</span><i><em style="width:'+Math.min(100,100*get(row)/max)+'%"></em></i><b>'+(get(row)==null?'—':fmt(get(row),digits)+suffix)+'</b></div>').join('')+'</div>').join('')+'</div>').join('')}
<p class="note">提前量只统计稳定识别成功的镜子。横杠表示没有足够的有效样本。请结合下表的稳定识别面数判断。</p></section>
<section><h2>相同轨迹与实际控制器输出</h2><div class="scroll"><table><thead><tr><th>模型</th><th>角标条件</th><th>稳定识别</th><th>中位 m</th><th>P10 m</th><th>末段有效帧</th><th>选中</th><th>到位</th><th>贴镜</th><th>洗完</th><th>靠镜跟踪</th><th>最长缺测</th></tr></thead><tbody>
${stress.map(({name,r,d})=>'<tr><td>'+name+'</td><td>'+settings(r)+'</td><td>'+r.stable+'/23</td><td>'+fmt(r.medianLeadM)+'</td><td>'+fmt(r.p10LeadM)+'</td><td>'+r.validFrames+'/'+r.windowFrames+'</td><td>'+d.locked+'</td><td>'+d.arrived+'</td><td>'+d.contact+'</td><td>'+(d.washed<23?'<strong>'+d.washed+'</strong>':d.washed)+(d.finished?'':' *')+'</td><td>'+(d.trackedPct==null?'—':fmt(d.trackedPct)+'%')+'</td><td>'+(d.approachFrames?d.maxLostS+' s':'—')+'</td></tr>').join('')}
</tbody></table></div>
<p class="note">每行任务上限 23 面。星号表示提前终止，未驶到的镜面也未洗，不将其全部归为选镜失败。跟踪仅统计已选中并正在靠镜的帧。连续缺测最多计入 1.6 s，避免长时间原地等待重复计数。车辆尚未选中任何镜面时没有跟踪分母。</p></section>
<section><h2>试验条件与解释范围</h2>
<ol><li>参考轨迹沿道路中心线每 0.10 m 取一次观测。连续 3 个位置能用至少 2 个独立角点解算镜心且在作业正面，记为稳定识别。提前量从第 3 个位置沿镜宽方向量至清洗入点，入点定义为臂肩到达镜面前缘。P10 是稳定识别样本的第十百分位。最后 3 m 纳入全部镜帧。</li>
<li>闭环按 0.1 s 迭代，按原控制器的门限选镜，经过首段后续洗至末段。关闭补给以隔离转场，沿用车身、伺服、感知、近距作业和遮挡模型。若持续静止 30 s 或仿真达 1800 s 则终止该组。稳定识别的三帧条件只用于参考轨迹统计。</li>
<li>激光模拟前后 200 mm 方贴、侧面 200 × 100 mm 贴片，角采样 0.3°。有效面积比例直接缩放预计命中数。毫米波为 120 mm 理想全向角反射器，参考量程 20 m，损耗 L dB 时回波功率乘以 10<sup>−L/10</sup>。两种模型均已知角标身份、姿态与方向，默认零测距偏置。刷洗阶段另用几何近距反馈。</li>
<li>上述结果只反映这段路线、视锥、门限和角标假设。现场需对每面镜同步记录清洁前后的玻璃反射率、各角贴片可见面积、毫米波实测回波损耗与干湿状态，单独验证斜入射和遮挡。</li></ol>
<p class="note">镜面洁净度采用 <a href="https://elib.dlr.de/189227/1/Document-3_SolarPACES_Soiling-Guideline_V0.1.pdf#page=4">SolarPACES 洁净度定义</a>。<a href="https://www.mdpi.com/1424-8220/25/7/2192">汽车雷达罩污染试验</a>表明干湿状态会改变衰减，该试验不能作为镜场角反射器的标定曲线。</p>
</section></main></html>`;
writeFileSync(base+'.html',html);
