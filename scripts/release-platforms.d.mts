export type ReleasePlatform = 'windows' | 'macos' | 'linux';
export interface PackageEntry { name: string; platform: string; arch: string; runner: string; script: string; artifact: string; files: string }
export const PLATFORMS: ReleasePlatform[];
export const SHARED_ASSETS: string[];
export const CHECKSUMS: string;
export function selectedPlatforms(env?: Record<string, string | undefined>): ReleasePlatform[];
export function packageMatrix(platforms: ReleasePlatform[]): { include: PackageEntry[] };
export function packageAssets(platforms: ReleasePlatform[]): string[];
export function candidateFiles(platforms: ReleasePlatform[]): string[];
export interface CandidateRun { id: number; path?: string; status: string; conclusion: string | null; head_sha: string; repository?: { full_name: string }; head_repository?: { full_name: string } | null }
export function assertCandidateRun(run: CandidateRun, commit: string, repository: string): void;
export function parseChecksums(text: string): Map<string, string>;
export function assertCanAdd(platforms: ReleasePlatform[], releasedNames: string[]): void;
export function publicChecksums(platforms: ReleasePlatform[], candidateText: string, releasedText?: string | null): string;
export function releaseNotes(notes: string, publishedNames: string[]): string;
