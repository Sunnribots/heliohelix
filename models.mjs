// One source of truth for the editor, SOSSIM imports and the simulation.
// Numerical defaults are hypotheses for comparison, never site calibration.
const field=(key,label,unit,min,max,step,value,hint)=>({key,label,unit,min,max,step,default:value,hint});
const choice=(id,label,description,fields=[])=>({id,label,description,fields});
const model=(sensor,domain,feedback,...options)=>({sensor,domain,feedback,options});
const mirrorCondition=()=>field('mirrorCleanPct','镜面洁净度','%',0,100,.1,100,'仅记录工况，角标污染单独设定');
const approach=()=>field('approachPct','车身近靠比例','%',0,100,1,100,
  '0 沿用原工位，100 优先靠近镜面。仍受车身扫掠、转弯和退刷空间限制');
const cornerFields=()=>[
  approach(),
  field('minCorners','确认所需角点','个',1,4,1,2,'同一角的多条回波只计一次'),
  field('rangeBiasMm','测距零偏','mm',-100,100,1,0,'正值表示测得距离偏远')
];

const pedestrianFields=()=>[
  field('rangeM','周向识别距离','m',15,50,1,24),
  field('marginM','侧向余量','m',.3,1.5,.1,.6),
  field('clearS','连续净空时间','s',.5,5,.1,1)
];
const meetingFields=()=>[
  field('rangeM','会车探测距离','m',25,50,1,36),
  field('gapM','车间净距下限','m',1,5,.1,2),
  field('clearS','连续净空时间','s',.5,5,.1,1)
];

export const MODEL_SPECS=Object.freeze({
  navigation:model('车顶 GNSS / RTK 天线','车身 50 m 内的有限镜面与示例卫星方向。天线坐标以车体原点为基准。','大闭环用定位观测修正循迹航向。靠镜及补给沿规划轨迹限速，定位无解时停车。',
    choice('ideal','轮速惯导递推','从出发点起仅用轮速与惯导递推，不校正累计漂移。保留原方案编号供旧配置对照。'),
    choice('multipath','RTK 镜面多径','GPS L1 单次镜面反射与直射遮挡，按相位偏差估计水平误差。采用固定示例星空，参数未经现场标定，不预测真实固定解概率。',[
      field('antennaX','天线纵向 X','m',-6,6,.01,3.2,'向车头为正'),
      field('antennaY','天线横向 Y','m',-2,2,.01,0,'向左为正'),
      field('antennaZ','天线高度 Z','m',.5,6,.01,3.55,'相对车体参考地面'),
      field('maskDeg','卫星截止仰角','°',0,85,1,10,'低于此角的信号不参与解算'),
      field('skyRotationDeg','星空方位旋转','°',0,360,1,0,'从场景北向顺时针旋转'),
      field('amplitude','反射幅度比','',0,.95,.01,.45,'射频相对振幅。设为 0 仅保留遮挡'),
      field('phaseDeg','反射相移','°',-180,180,1,180),
      field('minSat','正常行驶最少可用星','颗',4,19,1,6,'低于此数时降速，无解时停车'),
      field('slowPct','降速后速度比例','%',5,95,1,50)
    ])),
  nextMirror:model('前向与侧向探测器','在车身周围 50 m 内，按启用传感器的视锥和镜面体素筛选目标。','优先用车身消化横距，余量交给小臂。车镜横距沿镜面水平法向，从车体中心量到镜心所在平面。',
    choice('instant','单帧识别','一帧有效观测即可参与选镜。',[approach()]),
    choice('confirmed','连续回波确认','只将连续可见且在指定距离内的目标交给选镜控制器。',[
      approach(),field('frames','连续确认帧数','帧',2,20,1,3),field('rangeM','车心到镜心上限','m',3,50,.1,16)
    ]),
    choice('lidar','激光雷达','在正面、背面和左右侧边的四角贴漫反射胶带。侧贴法线垂直于镜面法线。按投影面积与角采样间隔估算可见回波，尺寸设为 0 可停用对应贴片。',[
      mirrorCondition(),
      field('tapeClearPct','胶带有效面积占比','%',0,100,.1,100,'正、背、侧贴统一折算。0 表示全部失效'),
      field('frontMm','正面方贴边长','mm',0,500,1,200),
      field('backMm','背面方贴边长','mm',0,500,1,200),
      field('sideMm','侧贴高度','mm',0,500,1,200),
      field('sideWidthMm','侧贴宽度','mm',0,100,1,100,'沿镜框厚度'),
      field('resolutionDeg','角采样间隔','°',.01,2,.01,.3,'水平与垂直采用相同步长'),
      field('minSamples','最小预计采样点数','点',1,100,1,1,'每块贴片单独判断'),
      ...cornerFields()
    ]),
    choice('mmwave','毫米波雷达','四角各装一组全向角反射器。按理想全向响应和相对量程门限模拟，受视场及镜框遮挡限制。实际方向图与量程需现场标定。',[
      mirrorCondition(),
      field('reflectorLossDb','角反射器附加损耗','dB',0,60,.1,0,'所有角标的回波功率损失。10 dB 表示仅剩 10%'),
      field('diameterMm','反射器外径','mm',20,300,1,120),
      field('referenceRangeM','参考检出距离','m',.1,50,.1,20,'以 120 mm 同类反射器为基准，受传感器量程限制'),
      ...cornerFields()
    ])),
  currentMirror:model('镜面测距传感器','已注册的感知域与正面可见的任务镜。','确认当前镜号，为清洗臂提供作业许可。失去镜面观测时禁止继续贴镜。',
    choice('all','多传感器融合','使用参与感知的全部视锥。'),
    choice('gated','近距回波门限','仅用作业侧测距头，至少三个不共线回波才可解算镜面。丢失后停车，重新确认间距。',[
      field('rangeM','作业回波距离','m',1,50,.1,9),
      field('resolutionMm','测距分辨率','mm',.5,10,.5,1)
    ])),
  bow:model('左右弓形触碰探杆','逐段检查双弓扫掠体与镜面边界。','预测下一步进入触碰区时停车。',
    choice('contact','探杆接触','按车体实际探杆半径判断。'),
    choice('margin','提前触发','在机械接触边界外增加可调的虚拟检测余量。',[
      field('marginMm','额外检测余量','mm',1,500,1,80)
    ])),
  ground:model('轮位高程采样','各车轮接地点的地面高度，未提供地形时按平地。','地面起伏越大，作业行驶速度越低。',
    choice('standard','标准路面反馈','沿用原有起伏限速系数 5 /m。'),
    choice('adaptive','可调起伏限速','目标速度除以 1 加上限速系数与起伏量（米）的乘积。',[
      field('gain','起伏限速系数','/m',0,50,.5,12)
    ])),
  telescope:model('伸缩缸行程与速度','小臂全行程、机械限位和接触速度。','位置与速度反馈进入阻尼伺服，受惯量、推力和速度限制。',
    choice('servo','原车惯量伺服','沿用车辆配置中的速度上限。'),
    choice('limited','伸缩速度限制','按比例下调伸缩缸最大速度，保留低速贴镜限制。',[
      field('speedPct','伸缩速度上限比例','%',10,100,1,65)
    ])),
  armParallel:model('刷头到镜面法向测距','滚刷中心与当前镜平面的法向间隙。','据测得间隙调节伸缩行程。覆盖面积仍按物理接触计算。',
    choice('exact','测距无附加零偏','用侧向回波和编码器估算间隙，不附加测距零偏。'),
    choice('offset','测距零偏','在测量端加入固定偏差。正值表示测得距离偏远。',[
      field('biasMm','法向测距偏差','mm',-10,10,.5,3)
    ])),
  brushParallel:model('镜面法向与腕部角度','车体坐标下的镜面法向和刷头姿态。','根据法向观测控制腕部偏航与刷头倾角。',
    choice('exact','法向无附加零偏','用测距点拟合镜面法向，不附加角度零偏。'),
    choice('offset','法向角度偏差','作业调姿时叠加偏航与倾角观测偏差，接触判据保持不变。',[
      field('yawDeg','偏航偏差','°',-3,3,.1,.3),field('tiltDeg','倾角偏差','°',-3,3,.1,0)
    ])),
  pedestrian:model('周向人员识别雷达','依照车速、制动距离、双弓外廓与伸臂侧划定动态警戒区。','人员侵入时停车、保持臂位并暂停清洗。连续净空后重建接触。参数仅供仿真。',
    choice('radar','动态警戒区','按人员雷达的距离、方位和目标外廓判断是否侵入警戒区。',pedestrianFields()),
    choice('predictive','横穿预判','用目标速度矢量外推横穿轨迹，提前停车。',[
      ...pedestrianFields(),field('horizonS','预判时长','s',.2,3,.1,1.2)
    ])),
  meeting:model('周向车辆雷达','按雷达相对位置、速度、通道宽度与车辆外廓判断会车冲突。','窄道本车停车，人工车模拟退让。宽直道有足够侧向净空时才允许人工车从侧方通过。仅模拟配合让行的司机。',
    choice('priority','单道互斥','发现对向车即让行，待雷达确认冲突区清空后再行驶。',meetingFields()),
    choice('predictive','时距避让','按闭合速度和预计相遇时间制动。对方已退让且距离足够时，允许限速跟行。',[
      ...meetingFields(),field('horizonS','会车时距','s',2,8,.5,5)
    ])),
  service:model('电池电量与水箱液位','车辆剩余库存和场景内可达补给位。','入道前估算整道耗水、用电及储备。余量不足先补给，作业中不按储备阈值返站。',
    choice('scene','场景储备阈值','用场景的水电储备量加上整道预计用量判断能否进镜道。'),
    choice('percent','按容量留储备','按电池与水箱容量比例留出储备，再加上整道预计用量。补给时校核往返电量与道路。',[
      field('energyPct','电量储备','%',1,80,1,15),field('waterPct','水量储备','%',1,80,1,8)
    ]))
});

const record=v=>v!==null && typeof v==='object' && !Array.isArray(v);
// Legacy truth-based references remain opt-in for controlled comparisons.
const defaults=Object.freeze({navigation:'multipath',nextMirror:'lidar',currentMirror:'gated',
  armParallel:'offset',brushParallel:'offset'});
export function resolveLighting(input={}) {
  if(!record(input))throw Error('光照配置应为对象');
  const {period='day',dayLossDb=1.5,lampKW=.24}=input;
  if(!['day','night'].includes(period)||!Number.isFinite(dayLossDb)||dayLossDb<0||dayLossDb>60 ||
      !Number.isFinite(lampKW)||lampKW<0||lampKW>10)throw Error('请核对昼夜、白昼激光损失（0–60 dB）和灯具功率（0–10 kW）');
  return Object.freeze({period,dayLossDb,lampKW});
}
function optionFor(id,model=defaults[id]) {
  const spec=Object.hasOwn(MODEL_SPECS,id) && MODEL_SPECS[id];
  const option=spec && (model===undefined?spec.options[0]:spec.options.find(row=>row.id===model));
  if(!option)throw Error('未知交互模型 '+id);
  return option;
}
export function modelDefaults(id,model) {
  const option=optionFor(id,model);
  return {model:option.id,...Object.fromEntries(option.fields.map(f=>[f.key,f.default]))};
}
export function checkModel(id,settings) {
  if(!record(settings)||typeof settings.model!=='string')throw Error('交互模型需要方案编号');
  const option=optionFor(id,settings.model), normalized=modelDefaults(id,settings.model);
  for(const key of Object.keys(settings))if(!Object.hasOwn(normalized,key))throw Error('未知模型参数 '+key);
  for(const f of option.fields) {
    const n=Object.hasOwn(settings,f.key)?settings[f.key]:f.default;
    const k=(n-f.min)/f.step;
    if(!Number.isFinite(n)||n<f.min||n>f.max||Math.abs(k-Math.round(k))>1e-6)
      throw Error(f.label+'应在 '+f.min+' 至 '+f.max+' '+f.unit+' 之间，步长 '+f.step);
    normalized[f.key]=n;
  }
  return normalized;
}
export function resolveModels(input={}) {
  if(!record(input))throw Error('交互模型配置应为对象');
  for(const key of Object.keys(input))if(!Object.hasOwn(MODEL_SPECS,key))throw Error('未知交互模块 '+key);
  return Object.freeze(Object.fromEntries(Object.keys(MODEL_SPECS).map(id=>[
    id,Object.freeze(Object.hasOwn(input,id)?checkModel(id,input[id]):modelDefaults(id))
  ])));
}
