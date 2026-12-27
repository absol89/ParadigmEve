import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({prime:'pc',caller:{sessionId:'ws',conversationId:'wc'},self:'worker-1',primeProof:null as string|null,run:'run',access:'read-write',state:'active',blocked:'',localOnly:'',ended:'',source:'wc'}));
vi.mock('../src/main/mcp/call-context.js',()=>({currentCaller:()=>h.caller}));
vi.mock('../src/main/codex/contained-program-app.js',()=>({exactPrimeSession:()=>h.primeProof}));
vi.mock('../src/main/agent-identity.js',()=>({currentAgentConversationId:()=>h.prime}));
vi.mock('../src/main/agents.js',()=>({statusForCaller:()=>{
 const worker={id:'worker-1',role:'worker',workerAccess:h.access,conversationId:h.source,runId:h.run,primeConversationId:h.prime,state:h.state};
 return {self:h.self==='prime'?{id:'prime',role:'prime'}:worker,runId:h.run,state:{agents:[worker]}};
}}));
vi.mock('../src/main/session/blocked-chats.js',()=>({isChatBlocked:(id:string)=>id===h.blocked}));
vi.mock('../src/main/session/recorder.js',()=>({sessionIdForConversation:(c:string)=>c==='pc'?'ps':c==='wc'?'ws':null}));
vi.mock('../src/main/session/store.js',()=>({getSession:async(id:string)=>({id,conversationId:id==='ws'?'wc':'pc',endedAt:h.ended===id?1:null,localOnly:h.localOnly===id})}));
import {makeReviewFamily,reviewFamilyCurrent} from '../src/main/mcp/project-review-family.js';
const issuer={sessionId:'ws',workerId:'worker-1'};
beforeEach(()=>Object.assign(h,{prime:'pc',caller:{sessionId:'ws',conversationId:'wc'},self:'worker-1',primeProof:null,run:'run',access:'read-write',state:'active',blocked:'',localOnly:'',ended:'',source:'wc'}));
it('binds worker generation, active conversation and own Prime; foreign or local-only sessions cannot receive the packet',async()=>{
 const ticket=await makeReviewFamily(issuer);expect(ticket).toEqual({primeSessionId:'ps',primeConversationId:'pc',workerConversationId:'wc',runId:'run'});
 expect(await reviewFamilyCurrent(ticket!,issuer)).toBe(false);
 Object.assign(h,{caller:{sessionId:'ps',conversationId:'pc'},self:'prime',primeProof:'ps'});
 expect(await reviewFamilyCurrent(ticket!,issuer)).toBe(true);
 for(const edit of [{primeProof:'other'},{run:'other'},{source:'another'},{access:'read-only'},{state:'finished'},{localOnly:'ps'},{localOnly:'ws'},{blocked:'wc'},{ended:'ps'}]){
 const before={...h};Object.assign(h,edit);expect(await reviewFamilyCurrent(ticket!,issuer)).toBe(false);Object.assign(h,before);
 }
});
it('does not make a handoff for an unbound worker or a local-only origin',async()=>{
 expect(await makeReviewFamily({...issuer,workerId:'worker-2'})).toBeNull();h.localOnly='ws';expect(await makeReviewFamily(issuer)).toBeNull();
});
