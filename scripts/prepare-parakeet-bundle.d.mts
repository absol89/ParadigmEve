interface ParakeetManifest {
  model: string;
  repository: string;
  revision: string;
  license: string;
  files: ReadonlyArray<{ name: string; size: number; sha256: string }>;
}
interface StageOptions {
  manifest: ParakeetManifest;
  manifestBytes: Buffer;
  stageDirectory: string;
  cacheDirectory: string;
  fetchImpl?: typeof fetch;
  check?: boolean;
}
interface StageResult { stageDirectory: string; reused: boolean; files: number }
export const PARAKEET_BUNDLE_MANIFEST: ParakeetManifest;
export const PARAKEET_BUNDLE_RELATIVE: string;
export const PARAKEET_ATTRIBUTION_FILE: string;
export function parakeetAttribution(manifest?: ParakeetManifest): string;
export function stageParakeetFiles(options: StageOptions): Promise<StageResult>;
export function parseParakeetBundleArgs(args: readonly string[]): { check: boolean };
export function prepareParakeetBundle(options?: {
  check?: boolean;
  root?: string;
  home?: string;
  fetchImpl?: typeof fetch;
}): Promise<StageResult>;
