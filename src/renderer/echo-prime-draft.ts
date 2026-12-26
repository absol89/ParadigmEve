import type { EchoPrimeDraft } from '../main/echo-prime-handoff.js';
import { onLanguageChange, t } from './i18n.js';
export function createPrimeDraftReview(before:HTMLElement, ui:{
  owner:()=>{id:string;chat:string}|null; busy:()=>boolean; peek:(id:string)=>Promise<EchoPrimeDraft|null>;
  send:(draft:EchoPrimeDraft)=>Promise<unknown>; dismiss:(draft:EchoPrimeDraft)=>Promise<unknown>;
  edit?:(draft:EchoPrimeDraft)=>boolean;
}){
  const doc=before.ownerDocument, panel=doc.createElement('section'), heading=doc.createElement('strong'), text=doc.createElement('pre');
  const message=doc.createElement('p'), send=doc.createElement('button'),edit=doc.createElement('button'),cancel=doc.createElement('button');
  panel.className='echo-prime-draft';panel.setAttribute('aria-live','polite');panel.hidden=true;
  text.style.whiteSpace='pre-wrap';text.style.overflowWrap='anywhere';text.style.maxHeight='8rem';text.style.overflowY='auto';
  for(const button of [send,edit,cancel]){button.type='button';button.className='btn';}
  edit.hidden=!ui.edit;panel.append(heading,text,message,send,edit,cancel);before.before(panel);
  let shown:EchoPrimeDraft|null=null, sequence=0, working=false;
  const owns=(row:EchoPrimeDraft)=>ui.owner()?.id===row.sessionId && ui.owner()?.chat===row.conversationId;
  const paint=()=>{
    panel.hidden=!shown || !owns(shown);if(panel.hidden || !shown)return;
    heading.textContent=t("Echo draft for Prime: {0}",[shown.target+' ('+shown.conversationId+')']);
    text.textContent=shown.text;
    message.textContent=ui.busy()?t("Your draft was kept. Clear it to accept the Echo draft."):t("Review the Echo draft, then press Send.");
    send.textContent=t("Send");edit.textContent=t("Edit");cancel.textContent=t("Cancel");edit.disabled=send.disabled=working || ui.busy();cancel.disabled=working;
  };
  const refresh=async()=>{
    const generation=++sequence,owner=ui.owner();shown=null;paint();
    if(!owner)return;
    const value=await ui.peek(owner.id);
    if(sequence!==generation || !value || !owns(value))return;
    shown=value;paint();
  };
  const act=async(event:MouseEvent,submit:boolean)=>{
    const row=shown;
    if(!event.isTrusted || !row || !owns(row) || working || (submit && ui.busy()))return;
    working=true;paint();
    try{if(submit)await ui.send(row);else await ui.dismiss(row);}
    finally{working=false;void refresh();}
  };
  send.addEventListener('click',e=>void act(e,true));cancel.addEventListener('click',e=>void act(e,false));
  edit.addEventListener('click',async e=>{
    const row=shown;
    if(!e.isTrusted || !row || !owns(row) || working || ui.busy() || !ui.edit)return;
    working=true;paint();
    try {if(await ui.dismiss(row)===true && owns(row) && !ui.busy())ui.edit(row);}
    finally{working=false;void refresh();}
  });
  onLanguageChange(paint);
  return {paint,refresh};
}
