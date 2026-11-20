export type CommentSpan = { start: number; end: number; kind: string; raw: string };
export type CommentLayout = {
  line: number;
  standalone: boolean;
  lineStart: number;
  lineEnd: number;
};
export type CommentEdit = CommentLayout & {
  kind: string;
  start: number;
  end: number;
  replacement: string;
};
export function isFirstPartySource(file: string): boolean;
export function scanComments(file: string, source: string): CommentSpan[];
export function commentStartLine(source: string, offset: number): number;
export function commentLayout(source: string, comment: CommentSpan): CommentLayout;
export function removeReviewedComments(
  file: string, source: string, startLines: number[]
): { source: string; edits: CommentEdit[] };
export function removableLineNumbers(source: string, comments: CommentSpan[]): number[];
export function fingerprints(comments: CommentSpan[]): Record<string, number>;
export function newComments(
  current: Record<string, number>, baseline: Record<string, number>
): { hash: string; excess: number }[];
