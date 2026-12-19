import { CAPABILITIES, WRITE_CAPABILITIES, type Capability, type Config } from './types.js';

export const ROOTLESS_CAPABILITIES: readonly Capability[] = ['screen', 'control', 'clipboardRead', 'clipboardWrite'];

/** Whether the capabilities that are effective under this config need an approved root. */
export function requiresApprovedFilesystemRoot(
  config: Pick<Config, 'capabilities' | 'readOnly'>
): boolean {
  return CAPABILITIES.some((capability) => {
    if (!config.capabilities[capability]) return false;
    if (config.readOnly && WRITE_CAPABILITIES.includes(capability)) return false;
    return !ROOTLESS_CAPABILITIES.includes(capability);
  });
}
