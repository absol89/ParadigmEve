import type { MessageBoxOptions } from 'electron';
import type { ProjectChangePreview } from './project-change-preview.js';
import type { projectReviewLabels } from './project-review-labels.js';

type Labels = ReturnType<typeof projectReviewLabels>;
type Show = (options: MessageBoxOptions, isCurrent: () => boolean) => Promise<{response:number}>;
export interface ProjectReviewRequest {
  readonly proposalId: string;
  readonly manifestSha256: string;
  readonly baselineSha256: string;
  readonly files: number;
}
export interface HumanProjectReview {
  readonly request: Readonly<ProjectReviewRequest>;
  read(request: Readonly<ProjectReviewRequest>, index: number): Promise<ProjectChangePreview>;
  current(): Promise<boolean>;
  requestAgentReview?():void;
  reviewRecipient?:string;
  reviewOnly?:boolean;
}

export function reviewPages(text: string): string[] {
  const values: string[] = [];
  let page = '', lines = 0;
  for (const line of text.split('\n')) {
    if (page && (page.length + line.length + 1 > 960 || lines >= 15)) {
      values.push(page); page = ''; lines = 0;
    }
    let rest = line;
    while (rest.length > 960) {
      const last = rest.charCodeAt(959);
      const width = last >= 0xd800 && last <= 0xdbff ? 959 : 960;
      values.push(rest.slice(0,width));
      rest = rest.slice(width);
    }
    page += (lines ? '\n' : '') + rest; lines++;
  }
  values.push(page);
  return values;
}

export async function inspectProjectReview(review: HumanProjectReview, labels: Labels, signal: AbortSignal, show: Show): Promise<boolean> {
  const { request } = review;
  const valid = () => !signal.aborted;
  let index = 0, page = 0;
  while (valid() && await review.current()) {
    const file = await review.read(request,index);
    const kind = file.kind;
    const message = kind === 'binary' ? labels.binary : kind === 'oversize' ? labels.oversize :
      kind === 'baseline-unavailable' ? labels.baselineUnavailable : kind === 'content-unavailable' ? labels.contentUnavailable : null;
    const content = message === null ? reviewPages(file.text || '@@ -0,0 +0,0 @@') : [message];
    page = Math.min(page,content.length-1);
    const options: {label:string; action:'back'|'prev-file'|'next-file'|'prev-page'|'next-page'}[] = [
      {label:labels.back,action:'back'},
      ...(page>0 ? [{label:labels.previousPage,action:'prev-page' as const}] : []),
      ...(page+1<content.length ? [{label:labels.nextPage,action:'next-page' as const}] : []),
      ...(index>0 ? [{label:labels.previousFile,action:'prev-file' as const}] : []),
      ...(index+1<request.files ? [{label:labels.nextFile,action:'next-file' as const}] : [])
    ];
    if (!valid() || !await review.current()) return false;
    const answer = await show({
      title:labels.title, type:'info', message:(index+1)+'/'+request.files+'   '+labels[file.operation]+'   '+file.path,
      detail:'SHA-256: '+request.manifestSha256+'\n'+(page+1)+'/'+content.length+'\n\n'+content[page],
      buttons:options.map(x=>x.label), defaultId:0, cancelId:0, noLink:true, normalizeAccessKeys:false, signal
    },valid);
    if (!valid()) return false;
    switch(options[answer.response]?.action) {
      case 'prev-page': page--; break;
      case 'next-page': page++; break;
      case 'prev-file': index--; page=0; break;
      case 'next-file': index++; page=0; break;
      case 'back': return true;
      default: return false;
    }
  }
  return false;
}

export async function presentProjectReview(prompt:{title:string;message:string;detail:string}, review:HumanProjectReview,
  labels:Labels, signal:AbortSignal, show:Show, agentReviewLabel?:string, disclosure?:string):Promise<boolean> {
  while (!signal.aborted && await review.current()) {
    const {response}=await show({type:'warning',title:labels.title, message:review.reviewOnly?(agentReviewLabel??labels.inspect):prompt.message, detail:prompt.detail,
      buttons:[labels.deny,labels.inspect,...(review.reviewOnly?[]:[labels.apply]),...(review.requestAgentReview&&agentReviewLabel?[agentReviewLabel]:[])],defaultId:0,cancelId:0,noLink:true,normalizeAccessKeys:false,signal
    },()=>!signal.aborted);
    if (signal.aborted || !await review.current()) return false;
    if(response===(review.reviewOnly?2:3) && agentReviewLabel && review.requestAgentReview){
      const confirmation=await show({type:'question',title:agentReviewLabel,message:agentReviewLabel,
        detail:[disclosure,review.reviewRecipient,'SHA-256: '+review.request.manifestSha256].filter(Boolean).join('\n\n'),
        buttons:[labels.deny,agentReviewLabel],defaultId:0,cancelId:0,noLink:true,normalizeAccessKeys:false,signal},()=>!signal.aborted);
      if(confirmation.response===1 && !signal.aborted && await review.current())review.requestAgentReview();return false;
    }
    if (!review.reviewOnly && response===2) return true;
    if (response!==1 || !await inspectProjectReview(review,labels,signal,show)) return false;
  }
  return false;
}
