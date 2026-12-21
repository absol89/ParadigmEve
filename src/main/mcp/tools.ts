/**
 * Builds the MCP server for one surface.
 *
 * There is no "the" tool list any more. Each connector is its own server with its own
 * `tools/list`, because that list is the unit ChatGPT discovers: a no-query discovery pull
 * returns everything one server advertises, so the only real way to bound what a
 * conversation can be handed is to publish less per server (`docs/tool-surface.md` §6.4).
 *
 * The invariant this file enforces is that the boundary is *real*. A server registers the
 * tools its surface names and nothing else, so a Core server has no handler for `computer`
 * and answers a call for it with an unknown-tool error from the protocol layer itself.
 * There is no hidden acceptance of names a server did not advertise, and there is no
 * merged list — those would both be ways of claiming a separation the product does not have.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { toolSchemaJson } from './tool-declarations.js';
import type { PluginToolSchema } from '../../shared/plugin-refresh.js';
import { createRegistrar, type ToolContext } from './kernel.js';
import { registerCoreTools } from './tools-core.js';
import { registerContainedProgramTool, registerProjectCommand } from './contained-program-tool.js';
import { registerProjectSandboxTool } from './project-sandbox-tool.js';
import { registerProviderCliTool } from './provider-cli-tool.js';
import { appProviderCliService } from '../provider-cli-app.js';
import { registerDesktopTools } from './tools-desktop.js';
import { registerPluginTools } from './tools-plugins.js';
import { registerCodeMode } from './code-mode-tool.js';
import { registerWorkContextTool } from './work-context.js';
import { registerExpensesTool } from './expenses-tool.js';
import { registerSkillTools } from './skill-tool.js';
import { CORE_CONNECTOR_NAME, surfaceDefinition, type SurfaceId } from './surfaces.js';
import { serverInstructions } from './instructions.js';
import { APP_VERSION } from './../version.js';
import { toVirtualPath } from '../sandbox.js';
import { logWarn } from '../logger.js';
import { desktopAutomationSupported } from '../platform.js';
import { getConfig } from '../config.js';

export function buildServer(ctx: ToolContext, surface: SurfaceId, observe?: (connectorName: string, version: string, instructions: string, tools: PluginToolSchema[]) => void, liveContext: () => ToolContext = () => ctx): McpServer {
  const definition = surfaceDefinition(surface, getConfig().mcp?.connectorName ?? CORE_CONNECTOR_NAME);
  const instructions = serverInstructions(ctx, surface);
  const server = new McpServer(
    { name: definition.serverName, version: APP_VERSION },
    { capabilities: { tools: {} }, instructions }
  );

  const tools: PluginToolSchema[] = [];
  if (surface === 'plugins') {
    const declarations = registerPluginTools(server);
    observe?.(definition.connectorName, APP_VERSION, instructions, declarations);
    return server;
  }
  const registrar = createRegistrar(server, ctx, surface, observe ? (name, config) => {
    // Match the SDK's Standard Schema conversion target and object-root normalization.
    const schema = toolSchemaJson(config.inputSchema);
    tools.push({
      name,
      description: config.description,
      inputSchema: { type: 'object', ...schema },
      ...(config.outputSchema ? { outputSchema: toolSchemaJson(config.outputSchema, 'output') } : {}),
      ...(config.annotations ? { annotations: { ...config.annotations } } : {}),
      ...(config._meta ? { _meta: { ...config._meta } } : {})
    });
  } : undefined);
  if (surface === 'core') {
    registerCoreTools(registrar);
    if (ctx.containedProgramRuntime && registrar.sandboxProgramsExposed) {
      registerContainedProgramTool(registrar, () => liveContext().containedProgramRuntime ?? null);
    }
    if (ctx.projectSandbox && registrar.sandboxProgramsExposed) {
      registerProjectSandboxTool(registrar, () => liveContext().projectSandbox ?? null);
    }
    if (ctx.projectCommandRuntime && registrar.sandboxProgramsExposed) {
      registerProjectCommand(registrar, () => liveContext().projectCommandRuntime ?? null);
    }
    registerProviderCliTool(registrar, appProviderCliService);
    registerExpensesTool(registrar);
    registerSkillTools(registrar);
    // One ChatGPT app / tunnel owns the normal ParadigmEve experience. Computer use is a
    // permission-gated capability inside that same surface, not a second app the user has to
    // remember to enable in every conversation. Keep the old Desktop surface below only for
    // installs that already have its separate tunnel configured.
    if (desktopAutomationSupported()) registerDesktopTools(registrar);
  } else {
    registerDesktopTools(registrar);
  }
  if (surface === 'core') registerWorkContextTool(registrar);
  const windowsDesktopCodeMode = process.platform === 'win32' && (
    surface === 'desktop' ||
    (surface === 'core' && (
      registrar.exposedCaps.screen ||
      registrar.exposedCaps.control ||
      registrar.exposedCaps.clipboardRead ||
      registrar.exposedCaps.clipboardWrite
    ))
  );
  registerCodeMode(registrar, (name, args, parent) => {
    // Reuse the same registration/validation/handler authority, refreshed for every child
    // so a permission or approved-root change during an awaited script takes effect.
    const nested = createRegistrar(null, liveContext(), surface);
    if (surface === 'core') {
      registerCoreTools(nested);
      registerExpensesTool(nested);
      registerSkillTools(nested);
      if (desktopAutomationSupported()) registerDesktopTools(nested);
      registerWorkContextTool(nested);
    } else {
      registerDesktopTools(nested);
    }
    return nested.invokeNested(name, args, parent);
  }, { windowsDesktop: windowsDesktopCodeMode, surface });

  // Cheap self-check on a property the tests assert and the design depends on: a surface
  // may register fewer tools than it declares — permissions decide that — but it may never
  // register one it does not declare. Logged rather than thrown, because refusing to serve
  // would turn a naming slip into a dead connector for the user.
  const declared = new Set(definition.tools);
  for (const name of registrar.registered()) {
    if (!declared.has(name)) {
      logWarn(`MCP surface ${surface} registered "${name}", which it does not declare — check surfaces.ts`);
    }
  }

  observe?.(definition.connectorName, APP_VERSION, instructions, tools);
  return server;
}

export { toVirtualPath };
export type { ToolContext };
export { chunkText, lastToolCallAt, onMcpToolCallSeen, resetToolClock, transportIdentityStatus } from './kernel.js';
