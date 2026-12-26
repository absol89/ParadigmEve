import { describe, expect, it } from 'vitest';
import { createEchoPrimeHandoff } from '../src/main/echo-prime-handoff.js';

const id='bb376764-415a-48b6-9f4b-6e63f2f117cc';
const owner={sessionId:'2026-12-26-1234', conversationId:'11111111-2222-4333-8444-555555555555', providerStamp:'chatgpt:1', consentStamp:'off', target:'Eve'};
const input={kind:'final-user-transcript',inputId:id,text:'Run my tests.'} as const;
function fixture(){
  let current:typeof owner|null=owner;
  const spent=new Set<string>();
  const make=()=>createEchoPrimeHandoff({owner:async()=>current, reserve:async key=>{if(spent.has(key))return false;spent.add(key);return true;}, notify:()=>{}});
  return {make,move:()=>{current={...owner,conversationId:'bbbbbbbb-2222-4333-8444-555555555555'};},changeConsent:()=>{current={...owner,consentStamp:'on'};}};
}
describe('Echo offers a final human instruction; only the owner renderer can accept it',()=>{
  it('rejects partial, model, image and planner-approval data; nothing goes to Prime',async()=>{
    const h=fixture().make(), receive=await h.bind(new AbortController().signal);
    for(const bad of [{...input,kind:'partial'},{...input,kind:'interpret'},{...input,images:['x']},{...input,do:'approve'}]){
      await expect(receive(bad)).rejects.toThrow();
    }
    expect(await h.peek(owner.sessionId)).toBeNull();
  });
  it('requires exact owner and frozen consent, rejects a closed launch and replays across restarts',async()=>{
    const f=fixture(), h=f.make(), controller=new AbortController(), receive=await h.bind(controller.signal);
    await receive(input);
    expect(await h.peek('other')).toBeNull();
    expect((await h.peek(owner.sessionId))?.text).toBe(input.text);
    await expect(h.accept(id,'different',owner.sessionId)).rejects.toThrow();
    const accepted=await h.accept(id,input.text,owner.sessionId);
    expect(accepted.inputId).toBe(id);
    await expect(h.accept(id,input.text,owner.sessionId)).rejects.toThrow();
    const restored=f.make(), again=await restored.bind(new AbortController().signal);
    await again(input);
    await expect(restored.accept(id,input.text,owner.sessionId)).rejects.toThrow();
    controller.abort(); await expect(receive({...input,inputId:'0b376764-415a-48b6-9f4b-6e63f2f117cc'})).rejects.toThrow();
  });
  it.each(['move','changeConsent'] as const)('does not retarget after %s',async action=>{
    const f=fixture(),h=f.make(),receive=await h.bind(new AbortController().signal);
    await receive(input); f[action]();
    expect(await h.peek(owner.sessionId)).toBeNull();
    await expect(h.accept(id,input.text,owner.sessionId)).rejects.toThrow();
  });
  it('pins local recording consent at press, but an idle remote launcher may propose a later instruction under the new checkbox choice',async()=>{
    const f=fixture(),h=f.make(),signal=new AbortController().signal;
    const local=await h.bind(signal,owner.sessionId),external=await h.bind(signal);
    f.changeConsent();await expect(local(input)).rejects.toThrow('ECHO_PRIME_DRAFT_CHANGED');
    await external(input);
    await expect(external({...input,inputId:'deaba04b-7266-4d58-b677-0ce6223472ca',text:'replace silently'})).rejects.toThrow('ECHO_PRIME_DRAFT_BUSY');
    expect(await h.peek(owner.sessionId)).toMatchObject({inputId:id,text:input.text});
  });
});
