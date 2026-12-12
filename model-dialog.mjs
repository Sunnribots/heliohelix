import {MODEL_SPECS,modelDefaults,checkModel} from './models.mjs';

const el=id=>document.getElementById(id);
const make=(tag,text)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
};
const setText=(node,value)=>{
  if(node.textContent!==value)node.textContent=value;
};
const format=(n,unit='',digits=0)=>Number.isFinite(n)?n.toFixed(digits)+unit:'—';
const mm=n=>format(Number.isFinite(n)?n*1000:null,' mm',1);
const measurements=[
  ['errorM','水平误差',r=>mm(r.errorM)],
  ['peakErrorM','峰值误差',r=>mm(r.peakErrorM)],
  ['echoes','镜面回波',r=>format(r.echoes,' 条')],
  ['echoEpochs','有回波的采样',r=>format(r.echoEpochs)+' / '+format(r.epochs)],
  ['visible','可用卫星',r=>format(r.visible,' 颗')],
  ['blocked','遮挡卫星',r=>format(r.blocked,' 颗')],
  ['maxDelayM','最大附加路程',r=>format(r.maxDelayM,' m',2)],
  ['peakPhaseM','载波相位偏差峰值',r=>mm(r.peakPhaseM)],
  ['hdop','水平精度因子',r=>format(r.hdop,'',2)],
  ['speedScale','车速指令比例',r=>format(Number.isFinite(r.speedScale)?r.speedScale*100:null,'%')],
  ['offset','位置偏差 ΔX / ΔY',r=>mm(r.dx)+' / '+mm(r.dy)],
  ['position','定位坐标 X / Y',r=>format(r.observedX,'',3)+' / '+format(r.observedY,' m',3)]
];

export class ModelDialog {
  constructor({getContext,save}) {
    this.getContext=getContext;
    this.save=save;
    this.dialog=el('modelDialog');
    this.choice=el('modelChoice');
    this.observations=measurements.map(([key,label,read])=>{
      const pair=make('div'),dd=make('dd');
      dd.dataset.observation=key;
      pair.append(make('dt',label),dd);
      el('modelObservations').append(pair);
      return {dd,read};
    });
    this.choice.onchange=()=>{
      if(this.readOnly)return;
      this.drafts.set(this.current.id,this.values());
      // Keep the same conditions when comparing different receivers.
      const draft={...this.drafts.get(this.choice.value)};
      for(const key of ['mirrorCleanPct','approachPct']) {
        const input=this.inputs.get(key);
        if(input?.validity.valid)draft[key]=input.value;
      }
      this.showChoice(this.choice.value,draft);
    };
    el('modelDefaults').onclick=()=>{
      if(!this.readOnly)this.showChoice(this.choice.value);
    };
    el('modelClose').onclick=el('modelCancel').onclick=()=>this.dialog.close();
    el('modelForm').onsubmit=event=>{
      event.preventDefault();
      this.commit();
    };
    this.dialog.onclose=()=>{
      if(this.dialog.open)return;
      this.trigger?.focus({preventScroll:true});
      this.trigger=null;
      this.drafts=null;
    };
  }

  settings(id) {
    return this.getContext().models?.[id]??modelDefaults(id);
  }

  button(spec,workspace) {
    const button=make('button');
    button.type='button';
    button.dataset.modelFor=spec.id;
    button.setAttribute('aria-haspopup','dialog');
    button.setAttribute('aria-controls','modelDialog');
    button.onclick=()=>this.open(spec,button,workspace);
    button.className='model-more';
    button.title=workspace?'模型选择与反馈':'配置交互模型';
    button.setAttribute('aria-label',button.title+' · '+spec.label);
    button.innerHTML='<svg viewBox="0 0 20 20" width="19" height="19" fill="currentColor" aria-hidden="true"><circle cx="10" cy="4" r="1.7"/><circle cx="10" cy="10" r="1.7"/><circle cx="10" cy="16" r="1.7"/></svg>';
    return button;
  }

  option(spec,input) {
    const row=make('div'),label=make('label'),text=make('span'),summary=make('small');
    row.className='model-option';
    summary.dataset.modelName=spec.id;
    text.append(make('span',spec.label),summary);
    label.append(input,text);
    row.append(label,this.button(spec,false));
    return row;
  }

  setDisabled(disabled) {
    const setup=el('interactionOptions');
    for(const button of setup.querySelectorAll('.model-more'))button.disabled=disabled;
    if(disabled && this.dialog.open && !this.workspace)this.dialog.close();
    if(!disabled)this.refresh();
  }

  refresh() {
    for(const node of document.querySelectorAll('[data-model-name]'))
      this.describe(node,node.dataset.modelName);
  }

  describe(node,id) {
    const model=this.settings(id).model;
    node.dataset.model=model;
    const name=MODEL_SPECS[id].options.find(o=>o.id===model).label;
    setText(node,name);
  }

  summary(spec) {
    const line=make('div'),name=make('strong');
    line.className='model-summary';
    name.dataset.modelName=spec.id;
    this.describe(name,spec.id);
    line.append(name,make('span',MODEL_SPECS[spec.id].sensor));
    return line;
  }

  open(spec,button,workspace) {
    const context=this.getContext();
    if(!context.scene || this.dialog.open || context.busy || context.loaded!==workspace)return;
    const model=MODEL_SPECS[spec.id],settings=this.settings(spec.id);
    this.id=spec.id;
    this.trigger=button;
    this.workspace=workspace;
    this.readOnly=context.docking;
    this.initial=settings;
    this.scene=context.scene;
    this.drafts=new Map();
    this.dialog.dataset.module=this.id;
    this.dialog.dataset.locked=String(this.readOnly);
    el('modelTitle').textContent=spec.label;
    el('modelKind').textContent=workspace?'模型与反馈':'交互配置';
    el('modelScene').textContent=context.name;
    el('modelSensor').textContent=model.sensor;
    el('modelDomain').textContent=model.domain;
    el('modelFeedback').textContent=model.feedback;
    const lock=el('modelLock');
    lock.hidden=!this.readOnly && !context.state;
    const name=model.options.find(o=>o.id===settings.model).label;
    lock.textContent=this.readOnly?'维护舱对接期间仅可查看模型，请先退出对接试验。':
      '本轮使用「'+name+'」。更换模型或参数需要复位，确认前保留当前进度。';
    el('modelInactive').hidden=workspace || button.closest('.model-option').querySelector('input').checked;
    el('modelSave').hidden=this.readOnly;
    el('modelCancel').textContent=this.readOnly?'关闭':'取消';
    this.choice.replaceChildren(...model.options.map(o=>new Option(o.label,o.id)));
    this.choice.disabled=this.readOnly;
    this.showChoice(settings.model,settings);
    this.dialog.showModal();
    this.dialog.querySelector('.model-body').scrollTop=0;
    this.update(context.state);
    (this.readOnly?el('modelClose'):this.choice).focus({preventScroll:true});
  }

  showChoice(id,draft) {
    this.current=MODEL_SPECS[this.id].options.find(o=>o.id===id);
    this.choice.value=id;
    el('modelDescription').textContent=this.current.description;
    const fields=this.current.fields;
    el('modelDefaults').hidden=this.readOnly || !fields.length;
    this.error('');
    const defaults=modelDefaults(this.id,id);
    const container=el('modelParameters');
    container.hidden=!fields.length;
    container.replaceChildren();
    this.inputs=new Map();
    for(const field of fields) {
      const label=make('label'),input=make('input'),caption=make('span',field.label);
      label.className='model-param';
      if(field.unit)caption.append(make('small',field.unit));
      input.type='number';
      input.dataset.parameter=field.key;
      input.name=field.key;
      input.required=true;
      input.min=field.min;
      input.max=field.max;
      input.step=field.step??'any';
      input.value=draft?.[field.key]??defaults[field.key];
      input.disabled=this.readOnly;
      input.oninput=()=>{this.error('');this.updateDraft();};
      label.append(caption,input);
      if(field.hint)label.append(make('small',field.hint));
      container.append(label);
      this.inputs.set(field.key,input);
    }
    this.updateDraft();
  }

  changed() {
    return this.current.id!==this.initial.model ||
      this.current.fields.some(({key})=>this.inputs.get(key).valueAsNumber!==this.initial[key]);
  }

  updateDraft() {
    const {state}=this.getContext(),changed=this.changed();
    const save=el('modelSave');
    save.textContent=!this.workspace?'保存配置':state && changed?'复位并应用…':'应用模型';
    save.disabled=this.readOnly || (this.workspace && !changed);
    // Readouts describe the active receiver. Don't attribute its echoes to
    // a different draft or to parameters which haven't been applied yet.
    el('modelTelemetry').hidden=!this.workspace || changed || this.id!=='navigation' || this.current.id!=='multipath';
    this.update(state);
  }

  values() {
    return Object.fromEntries([...this.inputs].map(([key,input])=>[key,input.value]));
  }

  error(message) {
    const notice=el('modelError');
    notice.textContent=message;
    notice.hidden=!message;
  }

  commit() {
    if(!this.dialog.open || this.readOnly)return;
    const context=this.getContext();
    if(context.busy || context.docking || context.loaded!==this.workspace || context.scene!==this.scene) {
      this.dialog.close();
      return;
    }
    if(this.workspace && !this.changed())return;
    const settings={model:this.current.id};
    for(const field of this.current.fields) {
      const input=this.inputs.get(field.key);
      if(!input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
        this.error(field.label+'需填写 '+field.min+' 至 '+field.max+' '+(field.unit||'')+
          (input.validity.stepMismatch?'，步长 '+field.step:''));
        input.focus();
        return;
      }
      settings[field.key]=input.valueAsNumber;
    }
    try {
      if(!this.save(this.id,checkModel(this.id,settings)))return;
      this.refresh();
      this.dialog.close();
    } catch(error) {
      this.error(error.message);
    }
  }

  update(state) {
    if(!this.dialog.open || el('modelTelemetry').hidden)return;
    const r=state?.rtk;
    setText(el('modelMode'),r?.mode??'等待采样');
    const reason=el('modelReason');
    reason.hidden=!r?.reason;
    setText(reason,r?.reason??'');
    for(const {dd,read} of this.observations)setText(dd,r?read(r):'—');
    this.showReturns(r);
  }

  showReturns(r) {
    const paths=(r?.signals??[]).filter(signal=>signal.used).flatMap(signal=>signal.returns.map(path=>({signal,path})));
    const panel=el('modelReturns');
    if(!paths.length) {
      setText(panel,r?'本次采样没有参与解算的镜面回波。':'开始推演后可查看镜面回波。');
      return;
    }
    const sorted=paths.sort((a,b)=>Math.abs(b.signal.phaseM)-Math.abs(a.signal.phaseM)).slice(0,3);
    const title=make('p','镜面回波 · 按卫星相位偏差列出前 '+sorted.length+' 条');
    const table=make('table'),head=table.createTHead().insertRow();
    for(const text of ['卫星','反射镜号','附加路程','相位偏差'])head.append(make('th',text));
    const body=table.createTBody();
    for(const {signal,path} of sorted) {
      const row=body.insertRow();
      for(const item of [signal.id,path.mirrorId,format(path.delayM,' m',2),mm(signal.phaseM)])row.insertCell().textContent=item;
    }
    panel.replaceChildren(title,table);
  }
}
