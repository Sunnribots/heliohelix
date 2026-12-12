import {channels,resolveFeedback} from './feedback.mjs';

const defaults=resolveFeedback();
const groups=[
  ['图像与环境', ['camera','cameraExposure','mountYawDeg','sunGlarePct','dustPct','mistPct','dewPct','frostPct','lensDirtPct']],
  ['行驶与执行机构', ['speedSlipPct','steeringLagMs','wheelBiasPct','imuDriftDegS','encoderBiasMm','hydraulicLagMs','forceBiasN','latencyMs']],
  ['补给仪表', ['waterBiasL','energyBiasKWh']]
];
const presets=[
  ['dust','扬尘与眩光',{dustPct:35,sunGlarePct:40,lensDirtPct:10}],
  ['mist','水雾与结露',{mistPct:40,dewPct:20}],
  ['slip','松软路面',{speedSlipPct:5,steeringLagMs:120}],
  ['range','侧距中断',{rangeOffline:true}]
];
const [,,modes,modeNames]=channels.find(([key])=>key==='camera');
const node=(tag,text)=>{
  const element=document.createElement(tag);
  if(text!=null)element.textContent=text;
  return element;
};

function describe(settings) {
  const faults=channels.filter(([key,,lo])=>lo===undefined && settings[key]);
  const edits=channels.filter(([key,,lo])=>typeof lo==='number' && settings[key]!==defaults[key]);
  const parts=[modeNames[modes.indexOf(settings.camera)],edits.length?edits.length+' 项参数调整':'默认参数'];
  if(faults.length)parts.push(faults.length===1?faults[0][1]:faults.length+' 项故障');
  return parts.join(' · ');
}

function makeInput([key,label,lo,hi]) {
  const input=node(Array.isArray(lo)?'select':'input');
  input.name=key;
  input.dataset.feedback=key;
  if(Array.isArray(lo)) {
    lo.forEach((id,i)=>input.add(new Option(hi[i],id)));
  } else if(lo===undefined) {
    input.type='checkbox';
  } else {
    input.type='number';
    input.min=lo;
    input.max=hi;
    input.step='any';
    input.required=true;
    input.title=label+'（'+lo+' 至 '+hi+'）';
  }
  return input;
}

export class FeedbackPanel {
  constructor(button,summary) {
    this.button=button;
    this.summary=summary;
    this.saved=new Map();
    this.settings=this.initial=defaults;
    const dialog=this.dialog=node('dialog');
    dialog.id='feedbackDialog';
    dialog.setAttribute('aria-labelledby','feedbackTitle');
    button.type='button';
    button.setAttribute('aria-controls',dialog.id);
    button.setAttribute('aria-haspopup','dialog');
    const form=this.form=node('form');
    form.id='feedbackForm';
    form.innerHTML=`
      <header>
        <div><h2 id="feedbackTitle">传感器与反馈</h2>
        <p>仅对当前场景生效。加载车辆后锁定本轮参数。</p></div>
        <button type="button" class="close" aria-label="关闭">×</button>
      </header>
      <div class="feedback-scroll">
        <section><h3>试验预设</h3><div class="feedback-presets"></div>
          <p>选择预设会替换全部参数。示例值尚未经过现场标定。</p>
        </section>
      </div>
      <footer>
        <p id="feedbackDraft" role="status"></p>
        <button id="feedbackCancel" type="button">取消</button>
        <button id="feedbackSave" class="primary" type="submit">保存配置</button>
      </footer>`;
    const list=form.querySelector('.feedback-scroll');
    this.draft=form.querySelector('#feedbackDraft');
    const choices=form.querySelector('.feedback-presets');
    this.presets=new Map();
    for(const [key,label,values] of [...presets,['initial','场景初值'],['defaults','恢复默认',{}]]) {
      const preset=node('button',label);
      preset.type='button';
      preset.dataset.presetFeedback=key;
      if(key==='defaults')preset.id='feedbackDefaults';
      if(values)this.presets.set(preset,resolveFeedback(values));
      preset.onclick=()=>this.fill(this.presets.get(preset)??this.initial);
      choices.append(preset);
    }
    const sections=groups.map(([title,keys])=>[title,channels.filter(([key])=>keys.includes(key))]);
    const other=channels.filter(([key,,lo])=>lo!==undefined && !groups.some(([,keys])=>keys.includes(key)));
    if(other.length)sections.push(['其他反馈',other]);
    sections.push(['故障注入',channels.filter(([,,lo])=>lo===undefined)]);
    this.inputs=new Map();
    for(const [title,rows] of sections) {
      const fieldset=node('fieldset'),grid=node('div');
      grid.className='feedback-fields';
      fieldset.append(node('legend',title));
      if(title==='故障注入') {
        grid.classList.add('feedback-faults');
        fieldset.append(node('p','勾选后模拟对应故障，可能触发停车、退刷或中止补给。'));
      }
      for(const row of rows) {
        const input=makeInput(row),label=node('label');
        this.inputs.set(input.name,input);
        if(input.type==='checkbox')label.append(input,node('span',row[1]));
        else label.append(node('span',row[1]),input);
        grid.append(label);
      }
      fieldset.append(grid);
      list.append(fieldset);
    }
    dialog.append(form);
    document.body.append(dialog);
    button.onclick=()=>{
      if(button.disabled || dialog.open)return;
      this.fill(this.settings);
      dialog.showModal();
      list.scrollTop=0;
    };
    form.querySelector('.close').onclick=form.querySelector('#feedbackCancel').onclick=()=>dialog.close();
    form.oninput=()=>this.preview();
    form.onsubmit=event=>{
      event.preventDefault();
      if(!dialog.open || button.disabled)return;
      const settings=this.preview();
      if(!settings)return;
      this.settings=settings;
      this.saved.set(this.source,settings);
      this.summary.textContent=describe(settings);
      dialog.close();
    };
  }

  load(source,initialFeedback) {
    if(this.dialog.open)this.dialog.close();
    this.source=source;
    this.initial=resolveFeedback(initialFeedback);
    this.settings=this.saved.get(source)??this.initial;
    this.summary.textContent=describe(this.settings);
  }

  setDisabled(disabled) {
    this.button.disabled=disabled;
    if(disabled && this.dialog.open)this.dialog.close();
  }

  fill(values) {
    for(const [key,input] of this.inputs) {
      if(input.type==='checkbox')input.checked=values[key];
      else input.value=values[key];
    }
    this.preview();
  }

  preview() {
    const values={};
    for(const [key,input] of this.inputs) {
      values[key]=input.type==='checkbox'?input.checked:input.type==='number'?input.valueAsNumber:input.value;
      input.closest('label').classList.toggle('changed',values[key]!==defaults[key]);
    }
    this.draft.classList.remove('feedback-error');
    try {
      const settings=resolveFeedback(values);
      this.draft.textContent=describe(settings);
      for(const [button,data] of this.presets) {
        button.setAttribute('aria-pressed',String(channels.every(([key])=>data[key]===settings[key])));
      }
      return settings;
    } catch(error) {
      for(const button of this.presets.keys())button.setAttribute('aria-pressed','false');
      this.draft.classList.add('feedback-error');
      this.draft.textContent=error.message;
    }
  }
}
