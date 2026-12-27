import type { MessageBoxOptions } from 'electron';
import { expect, it } from 'vitest';
import { inspectProjectReview, presentProjectReview, type HumanProjectReview } from '../src/main/codex/project-review-dialog.js';
import type { projectReviewLabels } from '../src/main/codex/project-review-labels.js';
import type { ProjectChangePreview } from '../src/main/codex/project-change-preview.js';

const labels: ReturnType<typeof projectReviewLabels> = {
  inspect:'inspect', back:'back', previousFile:'previous file', nextFile:'next file', previousPage:'previous page',
  nextPage:'next page', binary:'binary', oversize:'large', baselineUnavailable:'old missing',
  contentUnavailable:'new missing', apply:'apply', deny:'deny', title:'review', add:'added', modify:'edited', delete:'deleted'
};
const files: ProjectChangePreview[]=[
  {path:'long.txt',operation:'modify',kind:'text',text:Array.from({length:42},(_,i)=>'+line'+i).join('\n')},
  {path:'one.bin',operation:'add',kind:'binary',text:''}
];
const request = Object.freeze({proposalId:'id',files:2,manifestSha256:'0'.repeat(64),baselineSha256:'1'.repeat(64)});
const review: HumanProjectReview = { request, read:async(r,i)=>{expect(r).toBe(request);return files[i]!;},current:async()=>true };
const prompt={title:'title',message:'message',detail:'detail'};

it('opens real file hunks, pages and switches files; backing out never applies',async()=>{
  const answers=['inspect','next page','next file','previous file','back','deny'];
  const dialogs:MessageBoxOptions[]=[];
  const ok=await presentProjectReview(prompt,review,labels,new AbortController().signal,async options=>{
    dialogs.push(options);
    expect(options.cancelId).toBe(0);
    const response=options.buttons!.indexOf(answers.shift()!);
    expect(response).toBeGreaterThanOrEqual(0);
    return {response};
  });
  expect(ok).toBe(false); expect(answers).toHaveLength(0);
  expect(dialogs[1]!.detail).toContain('+line0'); expect(dialogs[2]!.detail).toContain('+line15');
  expect(dialogs[3]!.message).toContain('one.bin'); expect(dialogs[3]!.detail).toContain('binary');
  expect(dialogs[1]!.buttons).not.toContain('apply');
});
it('requires a second explicit handoff confirmation and does not apply or expose an Apply option in review-only mode',async()=>{
 for(const accept of [false,true]){
   let issued=false;
   const box={...review,reviewOnly:true,requestAgentReview:()=>{issued=true;},reviewRecipient:'worker / original → Prime / actual'};
   let count=0;
   expect(await presentProjectReview(prompt,box,labels,new AbortController().signal,async o=>{
     expect(o.buttons).not.toContain('apply');expect(o.defaultId).toBe(0);
     if(count++===0)return {response:o.buttons!.indexOf('review with another agent')};
     expect(o.detail).toContain(box.reviewRecipient);expect(o.detail).toContain('read outside');return {response:accept?1:0};
   },'review with another agent','read outside')).toBe(false);
   expect(issued).toBe(accept);
 }
});
it('only the separate apply decision may accept, and never after revocation',async()=>{
  const signal=new AbortController().signal;
  expect(await presentProjectReview(prompt,review,labels,signal,async()=>({response:2}))).toBe(true);
  let live=true;
  expect(await presentProjectReview(prompt,{...review,current:async()=>live},labels,signal,async()=>{
    live=false; return {response:2};
  })).toBe(false);
  expect(await inspectProjectReview(review,labels,AbortSignal.abort(),async()=>{throw new Error('opened');})).toBe(false);
});
