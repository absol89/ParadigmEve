import { startOllamaChatDriver } from './session/ollama-chat.js';
import { getOpenSession } from './session/store.js';
import { findInSession } from './session/find.js';
import { logRendererProviderSwitchMark, markProviderSwitch, traceProviderSwitch } from './provider-switch-trace.js';
import { sendPlanRevision } from './plans.js';
import { applyLoginStartup, supportsLoginStartup } from './window-lifecycle.js';
import { setSessionLocalOnly } from './session/store.js';
import { prepareSessionPrompt } from './session/prompt.js';
import { noteChatOrigin } from './session/recorder.js';
import { REASONING_EFFORTS } from '../shared/session.js';
import { safeExternalLink } from '../shared/external-link.js';
import { openEveBrowserFile, openEveWebLink } from './eve-browser-links.js';
import { wakeBrowserWork } from './browser-wake.js';
import { getChatModels, startChatModelDiscovery, configureChatModelDiscovery } from './chat-models.js';
import { releaseSessionFinish, requestSessionFinishGoal } from './session/finish.js';
import { GOAL_MARKER_INSTRUCTION } from '../shared/goal-templates.js';
import { validateInputImages } from './session/input-images.js';
import { stageInputAttachment, type AttachmentSource } from './session/input-attachments.js';
import { recordDeliveredInput, recordedInputImage, recordedInputImageThumbnail } from './session/input-history.js';
import { admitChatProvider, chatGptCatchUp, providerRoute, providerSwitchPreview } from './session/provider-history.js';
import { listOllamaModels, resolveOllamaEndpoint, remoteOllamaEndpoint } from './ollama-client.js';
import { listLlamaCppModels } from './llamacpp-client.js';
import { echoVision } from './echo-vision.js';
import { PROVIDER_CLI_IDS } from './provider-cli.js';
import { appProviderCliService, cancelTeamworkCli } from './provider-cli-app.js';
import { createEchoApp, ECHO_APP_BUILD } from './echo-app.js';
import { createEchoVoice } from './echo-voice.js';
import { ECHO_PLANNER_PROVIDERS, ECHO_PLANNER_SCREENS, echoPlannerProvidersFor } from '../shared/echo-planner.js';
import { createEchoPlanner } from './echo-planner.js';
import { createEchoPrimeHandoff, reserveEchoInput } from './echo-prime-handoff.js';
import { beginDesktopTeamwork } from './teamwork-desktop-turn.js';
import { chatGptLooksFree, chatGptWithoutScreenshots, retryChatGptScreenshots, echoChatGptHelperSelection, echoPlannerRoute, echoPlannerSettings, stopReadyAntigravity } from './echo-planner-providers.js';
import { beginGeminiAuthorizationChange, invalidateGeminiAuthorization } from './gemini-authorization.js';
import { listOpenRouterModels, openRouterKey, verifyOpenRouterKey } from './openrouter-client.js';
import { copilotHealth, listCopilotModels, renewCopilotAuth } from './copilot-client.js';
import { authorizeCopilotGateway, ensureCopilotGateway } from './copilot-gateway.js';
import {
  clearGeminiCatalogCache,
  geminiStatus,
  launchGeminiCliInstaller,
  listGeminiModels,
  loginGeminiOAuth,
  setGeminiAuthMode,
  signOutGeminiOAuth
} from './gemini-acp-service.js';
import { GEMINI_EFFORT_STEPS, isDirectProviderConversation } from '../shared/session.js';
import { UI_BASE_ZOOM, titleBarOverlayForTheme } from './window-layout.js';
import { clearDisabledUsage, usageOverview } from './session/usage.js';
import { inputArgs, listInputs, editQueuedInput, reorderQueuedInputs, setInputAutomation, configureInputDelivery, pausedBrowserHelpers, cancelFinishInputs, cancelDeletedSessionInputs, scheduleDeliveryText } from './session/input.js';
import { draftOpeningMessage, onGoalChange, nativeGoalFailure } from './goal.js';
import { cancelTaskRequest, runTaskRequest } from './task-request.js';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { startTranscriptionJob, getTranscriptionJob, cancelTranscriptionJob, probeTranscriptionGpu, transcriptionGpuCapability } from './transcription-runner.js';
import { voiceTranscribe, voiceReply, voicePlatoTurn, voiceSynthesize, voiceModels, voiceSetup, cancelLocalVoiceRequest } from './local-voice-lab.js';
import { freefallSetupStatus, downloadLatestFreefall, downloadParakeetV3, importParakeetV3, cancelFreefallDownload, freefallDownloadProgress } from './freefall-setup.js';
import { armLocalVoiceMicrophone, revokeLocalVoiceMicrophonePermission } from './local-voice-mic-permission.js';
import { appendEvent, writeAsset } from './session/store.js';
import { BUILD_FLAVOR } from '../shared/build-flavor.js';
import { classifyResourceDestination } from '../shared/resource-destination.js';
import {
  CONCEPT_PREVIEW_TEXT_SIZES,
  CONCEPT_QUILT_ROWS_MAX,
  CONCEPT_QUILT_ROWS_MIN,
  CONCEPT_TEXT_ROWS_MAX,
  CONCEPT_TEXT_ROWS_MIN
} from '../shared/concept-settings.js';
import { retryGoalBrowserHelper } from './goal.js';
import { requestBrowserPreferences } from './browser-preferences.js';
import { sendDesktopInput, cancelDesktopInput, retryQueuedInputBrowser, forceSendDesktopInput } from './session/start-input.js';
import { wakeBrowserUrl } from './browser-startup.js';
import { registerPluginIpc } from './plugins-ipc.js';
import { editMorningBrief } from './morning-brief.js';
import { readScheduleProjection } from './schedule-projection.js';
import type { ArchiveRuntime } from './archive/archive-runtime.js';
import { verifiedArchiveStaticIndex } from './archive/archive-open.js';
import { focusOpenedArchiveBrowser } from './archive/archive-focus.js';
import {
  archiveRebuildForRenderer,
  archiveStatusForRenderer,
  sanitizeArchiveRendererError,
  type ArchiveRendererOpenResult
} from '../shared/archive-renderer.js';
/**
 * IPC surface.
 *
 * A fixed list of named handlers, each validating its own input with zod. There is no
 * generic "call this method" or "read this file" channel, so a compromised renderer
 * gains only the operations listed below — it can never reach the filesystem or spawn
 * a process directly. Secrets travel one way: the renderer can set or clear the API
 * key but can never read it back.
 */

import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { readUiLanguage, writeUiLanguage } from './ui-language.js';
import { UI_LANGUAGES } from '../shared/ui-language.js';
import { deletePet, importPet, loadPetAsset, petLibraryState, setPetEnabled, setPetFavorite, setPetName } from './pet-library.js';
import { petOverlayControlState, refreshPetOverlayActivities, refreshPetOverlayAppearance, setPetOverlayVisible } from './pet-overlay.js';
import { z } from 'zod';
import {
  CAPABILITIES,
  CHAT_BROWSERS,
  DEFAULT_CORE_CONNECTOR_NAME,
  GOAL_MODES,
  GOAL_PROVIDERS,
  GOAL_REASONING_LEVELS,
  MAX_CORE_CONNECTOR_NAME_CHARS,
  browserExtensionRequired,
  type AppState,
  type Config
} from '../shared/types.js';
import { MAX_GOAL_SYSTEM_PROMPT_CHARS } from '../shared/goal.js';
import { AGENT_BACKEND_IDS, PROVIDER_CLI_MODEL_PATTERN } from '../shared/agent-backends.js';
import { applySettings, connect, disconnect, getStatus, onStatusChange } from './connection.js';
import {
  effectiveCapabilities,
  getConfig,
  updateConfig,
  MAX_MCP_INSTRUCTIONS_CHARS
} from './config.js';
import { clearAllGoalSwitches, draftTaskPlan, listGoalModels, MODEL_PAGE_SIZE, retireGoalDrafts, goalBackendFor, goalSwitchFor, setGoalSwitchNow, setGoalReplyActiveNow, setGoalObjectiveNow } from './goal.js';
import { runDiagnostics } from './diagnostics.js';
import { reconcileChatReviewHeartbeatMode } from './chat-review-heartbeat.js';
import { formatLogAsJson, formatLogForClipboard, getLog, logInfo, logWarn, onLog } from './logger.js';
import { RESERVED_ROOT_NAMES, uniqueRootName, validateNewRoot, SandboxError, resolvePath } from './sandbox.js';
import { addProject, linkNativeProject, listProjects, removeProject } from './projects.js';
import { resolveExpensesDataProject, resolveExpensesProject, startExpensesProject } from './expenses-project.js';
import { archivePlan, backfillSessionPlans, cancelPlan, createPlan, ensureSessionPlan, listPlans, onPlansChange, updatePlan } from './plans.js';
import { reconcileAllRequestPlanThreadSources, reconcileRequestPlanThreadSource } from './plan-source.js';
import { onRequestTrailChange } from './request-trail.js';
import { planArchiveRequestSchema, planCreateSchema, planUpdateRequestSchema } from '../shared/plans.js';
import {
  createEveCronFromUi,
  listEditableEveCronEntries,
  setEveCronStateFromUi,
  updateEveCronFromUi
} from './schedule-mutations.js';
import { readUserSchedule, replaceUserSchedule, type UserScheduleReplaceInput } from './user-schedule-store.js';
import { userScheduleReplaceRequestSchema } from '../shared/schedule-mutations.js';
import {
  createCollection,
  createCollectionInputSchema,
  createPin,
  createPinInputSchema,
  createQuilt,
  createQuiltInputSchema,
  createThread,
  createThreadInputSchema,
  deleteQuilt,
  onPinsChange,
  pinsLibrary,
  starterThreadEntry,
  threadSettingsEntries,
  removePin,
  setPinSticky,
  setPinStickyInputSchema,
  setQuiltCollections,
  setQuiltCollectionsInputSchema,
  setQuiltPrompt,
  setQuiltPromptInputSchema,
  setQuiltState,
  setQuiltStateInputSchema,
  updateQuiltMetadata,
  updateQuiltMetadataInputSchema
} from './pins.js';
import { injectPinsContext } from './pins-context.js';
import { hasSecret, isEncryptionAvailable, secureStorageStatus, setSecret } from './secrets.js';
import {
  DEFAULT_TRANSCRIPTION_SETTINGS,
  TRANSCRIPTION_AVENUES,
  TRANSCRIPTION_CLOUD_PROVIDERS,
  TRANSCRIPTION_PRIORITY_MAX,
  TRANSCRIPTION_PRIORITY_MIN,
  cloneTranscriptionSettings,
  transcriptionSettingsIssue,
  transcriptionCloudKeyRemoved
} from '../shared/transcription.js';
import { getOrCreateLanPeerIdentity } from './lan-peer-identity.js';
import { clearLanGroupKey, generateLanGroupKey, getLanGroupKey, parseLanGroupKey, setLanGroupKey } from './lan-peer-key.js';
import { forgetLanPeerReservations, reserveLanPeerNickname } from './lan-peer-reservations.js';
import { lanPeerRuntimeAvailable, lanPeerRuntimeStatus, onLanPeerRuntimeChange, pauseLanPeerRuntime, refreshLanPeerRuntime } from './lan-peer-runtime.js';
import { bundledVersion, locateBinary } from './tunnel/locate.js';
import { TUNNEL_ID_PATTERN } from './tunnel/index.js';
import {
  bridgeStatus,
  browserChatTabOpen,
  browserPresent,
  browserRouteRecovering,
  reconcileAutomaticCompactionPolicy,
  sessionActivityExpiresAt,
  sessionInputActivity,
  sessionControlsFor, stopSessionTurn, setSessionAutomation, setSessionObjective, compactSession, resumeFromSavedSummary, cancelSessionCompaction,
  cancelWorkerCommands,
  chatUrl,
  onBridgeChange,
  startBridge,
  stopBridge,
  sweepStaleSwarm,
  unpair,
  voiceActive
} from './bridge.js';
import { extensionDir } from './extension-path.js';
import { connectorIconPath } from './connector-assets.js';
import { eveReadiness } from './eve-readiness.js';
import {
  clearAgentConversation,
  currentAgentConversationId,
  onAgentIdentityChange
} from './agent-identity.js';
import {
  deleteSession,
  getSession,
  latestProjectConversation,
  listSessionPage, sessionStorage,
  findSessionByConversation,
  readEvents,
  readRecentEvents,
  readHandoff,
  setSessionComposerPreference, setSessionTeamworkPreference
} from './session/store.js';
import { activeSessionId, forgetSession, onSessionChange } from './session/recorder.js';
import { blockedChatIds, setChatBlocked } from './session/blocked-chats.js';
import {
  clearAgent,
  primeForOwnedConversation,
  onSwarmChange,
  pauseSwarmForDisable,
  persistAgentAuthorityNow,
  resetSwarm,
  swarmState
} from './agents.js';
import { teamworkConsentEpoch, teamworkReviewRequest } from '../shared/teamwork.js';
import { startTeamwork, cancelTeamwork, importTeamworkReview, retryTeamworkDispatch } from './teamwork-service.js';
import { tokenPressure } from '../shared/session.js';
import { forgetWorkspaceRoot, renameWorkspaceRoot } from './workspace.js';
import { hostPlatformInfo } from './platform.js';
import { markInstallOnQuit, onUpdateChange, updateStatus } from './update.js';
import { surfaceDefinition } from './mcp/surfaces.js';
import { onMcpRequestSeen } from './mcp/server.js';
import { onMcpToolCallSeen } from './mcp/tools.js';
import { promoteOnboardingIfReady } from './onboarding.js';
import {
  openSetupAssistantLink,
  openParadigmEveChromeProfile,
  onSetupAssistantChange,
  paradigmeEveBrowserWindowOpen,
  restoreParadigmEveBrowser,
  setupAssistantSnapshot,
  startSetupAssistant,
  stopSetupAssistant,
  SetupAssistantStoppedError
} from './setup-assistant.js';
import {
  getMacOSDesktopAccess,
  onMacOSDesktopAccessChange,
  refreshMacOSDesktopAccess
} from './computer/index.js';
import { retireWindowsComputerContexts } from './mcp/tools-desktop-windows.js';

/** Fixed native Settings destinations; authored chat links use the shared web/mail policy. */
const ALLOWED_LINKS = new Set([
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
]);
/** Local documents a browser renders; the OS association would hand them to a personal profile. */
const EVE_BROWSER_DOCUMENTS = new Set(['.htm', '.html', '.xhtml', '.xht', '.shtml', '.mht', '.mhtml', '.svg', '.pdf']);

const capabilityPatch = z.object(
  Object.fromEntries(CAPABILITIES.map((c) => [c, z.boolean()])) as Record<
    (typeof CAPABILITIES)[number],
    z.ZodBoolean
  >
);

const settingsPatch = z.object({
  execution: z.object({
    orchestrator: z.enum(AGENT_BACKEND_IDS),
    worker: z.enum(AGENT_BACKEND_IDS)
  }).strict().optional(),
  agentRuntime: z.object({
    ollama: z.object({
      endpoint: z.string().max(2048),
      model: z.string().max(160),
      chatDirectTools: z.boolean().optional()
    }).strict(),
    openrouter: z.object({ model: z.string().max(160) }).strict().optional(),
    antigravity: z.object({
      executablePath: z.string().max(4096),
      shell: z.enum(['off', 'contained']).optional(),
      authMode: z.enum(['oauth-personal', 'gemini-api-key']).optional()
    }).strict().optional(),
    codex: z.object({ model: z.string().trim().max(80).refine(v => v === '' || PROVIDER_CLI_MODEL_PATTERN.test(v), 'Expected an exact CLI model id'),
      reasoningEffort:z.enum(['none','minimal','low','medium','high','xhigh','ultra']).optional() }).strict().optional(),
    claude: z.object({ model: z.string().trim().max(80).refine(v => v === '' || PROVIDER_CLI_MODEL_PATTERN.test(v), 'Expected an exact CLI model id'),
      reasoningEffort:z.enum(['low','medium','high','xhigh','max']).optional() }).strict().optional()
  }).strict().optional(),
  capabilities: capabilityPatch,
  readOnly: z.boolean(),
  tunnel: z.object({
    pluginsTunnelId: z.string().max(128).refine(v => v === '' || TUNNEL_ID_PATTERN.test(v), 'Expected tunnel_ followed by 32 hex characters').optional(),
    kind: z.enum(['openai', 'cloudflared', 'manual']),
    tunnelId: z
      .string()
      .max(128)
      .refine((v) => v === '' || TUNNEL_ID_PATTERN.test(v), 'Expected tunnel_ followed by 32 hex characters'),
    // Legacy Desktop tunnel kept only for older two-app installs. New setup never asks for it.
    desktopTunnelId: z
      .string()
      .max(128)
      .refine((v) => v === '' || TUNNEL_ID_PATTERN.test(v), 'Expected tunnel_ followed by 32 hex characters'),
    binaryPath: z.string().max(4096)
  }),
  ui: z.object({
    desktopTimingLogs: z.boolean().optional(),
    chatBrowser: z.enum(CHAT_BROWSERS).optional(),
    chatModel: z.string().trim().min(1).max(80).nullable().optional(),
    chatReasoning: z.enum(REASONING_EFFORTS).nullable().optional(),
    ollamaModelPreferences: z.record(
      z.string().trim().min(1).max(160),
      z.object({
        think: z.boolean().optional(),
        numCtx: z.number().int().min(2048).max(1_048_576).optional()
      }).strict()
    ).refine(value => Object.keys(value).length <= 256, 'Too many Ollama model preferences').optional(),
    developerMode: z.boolean().optional(),
    finishTool: z.boolean().optional(),
    planAutoSend: z.boolean().optional(),
    planBackend: z.enum(['chatgpt', 'api']).optional(),
    finishAction: z.enum(['notify', 'goal']).optional(),
    finishLeadMinutes: z.number().int().min(3).max(5).optional(),
    rotateTurnMinutes: z.number().int().min(0).max(120).optional(),
    backgroundChats: z.boolean().optional(),
    browserOnly: z.boolean().optional(),
    autoRefreshPlugins: z.boolean().optional(),
    tabsToKeepOpen: z.number().int().min(1).max(50).optional(),
    conceptQuiltRows: z.number().int().min(CONCEPT_QUILT_ROWS_MIN).max(CONCEPT_QUILT_ROWS_MAX).optional(),
    conceptPinPreviewDensity: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    conceptDescriptionTextSize: z.enum(CONCEPT_PREVIEW_TEXT_SIZES).optional(),
    conceptDescriptionRows: z.number().int().min(CONCEPT_TEXT_ROWS_MIN).max(CONCEPT_TEXT_ROWS_MAX).optional(),
    conceptPromptTextSize: z.enum(CONCEPT_PREVIEW_TEXT_SIZES).optional(),
    conceptPromptRows: z.number().int().min(CONCEPT_TEXT_ROWS_MIN).max(CONCEPT_TEXT_ROWS_MAX).optional(),
    minimizeToTray: z.boolean(),
    showMenuBarIcon: z.boolean().optional(),
    autoConnect: z.boolean(),
    startAtLogin: z.boolean().optional(),
    hardwareAcceleration: z.boolean().optional(),
    privacyScreenshots: z.boolean(),
    theme: z.enum(['light', 'dark'])
  }),
  eveAuthority: z.object({
    allowOtherChats: z.boolean(),
    changeSettings: z.boolean(),
    archiveCompletedWork: z.boolean(),
    controlParadigmEve: z.boolean()
  }).strict().optional(),
  sessions: z.object({
    record: z.boolean(),
    retainDays: z.number().int().min(0).max(3650),
    advisoryTokens: z.number().int().min(10_000).max(4_000_000),
    limitTokens: z.number().int().min(10_000).max(4_000_000)
  }),
  compaction: z.object({
    auto: z.boolean(),
    // Floored well above what a fresh chat holds, so a threshold cannot be set somewhere
    // every conversation is already past the moment it opens.
    autoTokens: z.number().int().min(10_000).max(4_000_000)
  }),
  multiAgent: z.object({
    enabled: z.boolean(),
    teamworkGeneration: z.string().uuid().optional(),
    heartbeatMode: z.enum(['off', 'auditable-chat', 'native-subagent']).optional(),
    workerAccess: z.enum(['read-only', 'read-write']).optional(),
    workerRuntime: z.enum(['chatgpt', 'native', 'openrouter', 'ollama', 'antigravity', 'llamacpp', 'api']).optional(),
    experimentalApiWorkers: z.object({
      enabled: z.boolean(),
      provider: z.enum(['openrouter', 'ollama', 'antigravity', 'llamacpp']).nullable(),
      model: z.string().trim().max(160).nullable()
    }).optional(),
    experimentalNativeDelegation: z.boolean().optional(),
    approvalRouting: z.object({
      humanFacing: z.literal('prime_or_active_human_chat'),
      delegatedWorkers: z.literal('eve_policy'),
      onAdditionalApproval: z.literal('escalate_to_prime'),
      automaticRetryOfUncertainCalls: z.literal(false)
    }).optional(),
    defaultModel: z.string().max(80).optional(),
    defaultReasoning: z.enum(['', ...REASONING_EFFORTS]).optional(),
    maxWorkers: z.number().int().min(1).max(12),
    maxGptWorkers: z.number().int().min(1).max(12).optional(),
    maxOllamaLocalWorkers: z.number().int().min(1).max(12).optional(),
    maxOllamaCloudWorkers: z.number().int().min(1).max(12).optional(),
    allowUnattributedCalls: z.boolean(),
    recoverAgentTabs: z.boolean()
  }),
  mcp: z.object({
    connectorName: z
      .string()
      .trim()
      .min(1)
      .max(MAX_CORE_CONNECTOR_NAME_CHARS)
      .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Connector name cannot contain control characters')
      .optional(),
    instructions: z.string().trim().max(MAX_MCP_INSTRUCTIONS_CHARS)
  }).strict().optional(),
  goal: z.object({
    impulseMinutes: z.number().int().min(0).max(60).optional(),
    includeToolCalls: z.boolean().optional(),
      backend: z.enum(['api', 'chatgpt', 'templates']).optional(),
      loopBackend: z.enum(['api', 'chatgpt']).optional(),
      helperModel: z.string().trim().min(1).max(80).nullable().optional(),
      helperReasoning: z.enum(REASONING_EFFORTS).optional(),
    enabled: z.boolean(),
    // Which of the two standing modes the switch runs. One field, so the renderer has no way
    // to describe a state where Goal and Loop are both on.
    mode: z.enum(GOAL_MODES),
    // Which LLM endpoint Goal/Loop drafts run on, plus the custom endpoint's base URL.
    // The URL is stored verbatim and validated at draft time (see resolveGoalBaseUrl):
    // a shape check here would either duplicate that logic or silently rewrite the address.
    provider: z.object({
      kind: z.enum(GOAL_PROVIDERS),
      baseUrl: z.string().max(2048)
    }),
    // Each provider keeps its own ordered primary + fallback list. OpenRouter ids are shape-
    // checked rather than allow-listed because its catalogue changes independently of the app;
    // custom endpoints own their own id vocabulary. Empty custom is valid durable state until
    // the user configures that endpoint, while OpenRouter always retains a primary.
    models: z.object({
      openrouter: z.array(z.string().trim().min(1).max(160)).min(1).max(16),
      custom: z.array(z.string().trim().min(1).max(160)).max(16)
    }),
    reasoning: z.enum(GOAL_REASONING_LEVELS),
    prompt: z.string().trim().min(1).max(MAX_GOAL_SYSTEM_PROMPT_CHARS),
    objectivePrompt: z.string().trim().min(1).max(MAX_GOAL_SYSTEM_PROMPT_CHARS),
    loopPrompt: z.string().trim().min(1).max(MAX_GOAL_SYSTEM_PROMPT_CHARS)
  }).superRefine((goal, ctx) => {
    for (const [index, model] of goal.models.openrouter.entries()) {
      if (/^~?[a-z0-9._-]+\/[a-z0-9._-]+(:[a-z0-9._-]+)?$/i.test(model)) continue;
      ctx.addIssue({
        code: 'custom',
        path: ['models', 'openrouter', index],
        message: 'Expected an OpenRouter model id like vendor/model'
      });
    }
  })
});

const settingsSave = z.object({ base: settingsPatch, patch: settingsPatch }).strict();
type SettingsSnapshot = z.infer<typeof settingsPatch>;

/**
 * Three-way merge for the renderer's settings form.
 *
 * The Chrome extension is a second writer for Goal/Auto Compact. The renderer previously sent
 * a blind full snapshot for every checkbox/theme edit, so a snapshot captured just before an
 * extension write could land just after it and silently undo that newer value. A field which is
 * unchanged between `base` and `wanted` was not edited by this renderer save and therefore keeps
 * the current main-process value. A field that differs was deliberately edited here and wins.
 */
function mergeSettings(
  current: Config,
  base: SettingsSnapshot,
  wanted: SettingsSnapshot
): Omit<SettingsSnapshot, 'mcp' | 'execution' | 'agentRuntime'> & {
  mcp: Config['mcp'];
  execution: Config['execution'];
  agentRuntime: Config['agentRuntime'];
} {
  const pick = <T>(live: T, before: T, next: T): T => (Object.is(before, next) ? live : next);
  const sameStrings = (left: string[], right: string[]): boolean =>
    left.length === right.length && left.every((value, index) => value === right[index]);
  const pickStrings = (live: string[], before: string[], next: string[]): string[] =>
    sameStrings(before, next) ? live : next;
  const capabilities = Object.fromEntries(
    CAPABILITIES.map((capability) => [
      capability,
      pick(current.capabilities[capability], base.capabilities[capability], wanted.capabilities[capability])
    ])
  ) as Config['capabilities'];
  return {
    execution: wanted.execution ? {
      orchestrator: pick(
        current.execution.orchestrator,
        base.execution?.orchestrator ?? current.execution.orchestrator,
        wanted.execution.orchestrator
      ),
      worker: pick(
        current.execution.worker,
        base.execution?.worker ?? current.execution.worker,
        wanted.execution.worker
      )
    } : current.execution,
    agentRuntime: wanted.agentRuntime ? {
      ollama: {
        endpoint: pick(
          current.agentRuntime.ollama.endpoint,
          base.agentRuntime?.ollama.endpoint ?? current.agentRuntime.ollama.endpoint,
          wanted.agentRuntime.ollama.endpoint
        ),
        model: pick(
          current.agentRuntime.ollama.model,
          base.agentRuntime?.ollama.model ?? current.agentRuntime.ollama.model,
          wanted.agentRuntime.ollama.model
        ),
        chatDirectTools: pick(
          current.agentRuntime.ollama.chatDirectTools,
          base.agentRuntime?.ollama.chatDirectTools ?? current.agentRuntime.ollama.chatDirectTools,
          wanted.agentRuntime.ollama.chatDirectTools ?? current.agentRuntime.ollama.chatDirectTools
        )
      },
      openrouter: {
        model: pick(
          current.agentRuntime.openrouter?.model ?? '',
          base.agentRuntime?.openrouter?.model ?? current.agentRuntime.openrouter?.model ?? '',
          wanted.agentRuntime.openrouter?.model ?? current.agentRuntime.openrouter?.model ?? ''
        )
      },
      antigravity: {
        executablePath: pick(
          current.agentRuntime.antigravity?.executablePath ?? '',
          base.agentRuntime?.antigravity?.executablePath ?? current.agentRuntime.antigravity?.executablePath ?? '',
          wanted.agentRuntime.antigravity?.executablePath ?? current.agentRuntime.antigravity?.executablePath ?? ''
        ),
        shell: pick(
          current.agentRuntime.antigravity?.shell ?? 'off',
          base.agentRuntime?.antigravity?.shell ?? current.agentRuntime.antigravity?.shell ?? 'off',
          wanted.agentRuntime.antigravity?.shell ?? current.agentRuntime.antigravity?.shell ?? 'off'
        ),
        authMode: current.agentRuntime.antigravity?.authMode ?? 'gemini-api-key'
      },
      ...Object.fromEntries((['codex', 'claude'] as const).map(provider => [provider, {
        model: pick(
          current.agentRuntime[provider]?.model ?? '',
          base.agentRuntime?.[provider]?.model ?? current.agentRuntime[provider]?.model ?? '',
          wanted.agentRuntime?.[provider]?.model ?? current.agentRuntime[provider]?.model ?? ''
        ),
        reasoningEffort:pick(current.agentRuntime[provider]?.reasoningEffort,base.agentRuntime?.[provider]?.reasoningEffort,wanted.agentRuntime?.[provider]?.reasoningEffort)
      }]))
    } : current.agentRuntime,
    mcp: wanted.mcp ? {
      connectorName: pick(
        current.mcp.connectorName,
        base.mcp?.connectorName ?? DEFAULT_CORE_CONNECTOR_NAME,
        wanted.mcp.connectorName ?? base.mcp?.connectorName ?? DEFAULT_CORE_CONNECTOR_NAME
      ),
      instructions: pick(current.mcp.instructions, base.mcp?.instructions ?? '', wanted.mcp.instructions)
    } : current.mcp,
    capabilities,
    readOnly: pick(current.readOnly, base.readOnly, wanted.readOnly),
    tunnel: {
        pluginsTunnelId: wanted.tunnel.pluginsTunnelId === undefined ? current.tunnel.pluginsTunnelId ?? ''
          : pick(current.tunnel.pluginsTunnelId ?? '', base.tunnel.pluginsTunnelId ?? '', wanted.tunnel.pluginsTunnelId),
      kind: pick(current.tunnel.kind, base.tunnel.kind, wanted.tunnel.kind),
      tunnelId: pick(current.tunnel.tunnelId, base.tunnel.tunnelId, wanted.tunnel.tunnelId),
      desktopTunnelId: pick(
        current.tunnel.desktopTunnelId,
        base.tunnel.desktopTunnelId,
        wanted.tunnel.desktopTunnelId
      ),
      binaryPath: pick(current.tunnel.binaryPath, base.tunnel.binaryPath, wanted.tunnel.binaryPath)
    },
    ui: {
      desktopTimingLogs: pick(current.ui.desktopTimingLogs, base.ui.desktopTimingLogs, wanted.ui.desktopTimingLogs),
      chatBrowser: pick(current.ui.chatBrowser, base.ui.chatBrowser, wanted.ui.chatBrowser),
      chatModel: pick(current.ui.chatModel, base.ui.chatModel, wanted.ui.chatModel),
      chatReasoning: pick(current.ui.chatReasoning, base.ui.chatReasoning, wanted.ui.chatReasoning),
      ollamaModelPreferences: pick(current.ui.ollamaModelPreferences, base.ui.ollamaModelPreferences, wanted.ui.ollamaModelPreferences),
      developerMode: pick(current.ui.developerMode, base.ui.developerMode, wanted.ui.developerMode),
      finishTool: pick(current.ui.finishTool, base.ui.finishTool, wanted.ui.finishTool),
      planAutoSend: pick(current.ui.planAutoSend, base.ui.planAutoSend, wanted.ui.planAutoSend),
      planBackend: pick(current.ui.planBackend, base.ui.planBackend, wanted.ui.planBackend),
      finishAction: pick(current.ui.finishAction, base.ui.finishAction, wanted.ui.finishAction),
      finishLeadMinutes: pick(current.ui.finishLeadMinutes, base.ui.finishLeadMinutes, wanted.ui.finishLeadMinutes),
      rotateTurnMinutes: pick(current.ui.rotateTurnMinutes, base.ui.rotateTurnMinutes, wanted.ui.rotateTurnMinutes),
      backgroundChats: pick(current.ui.backgroundChats, base.ui.backgroundChats, wanted.ui.backgroundChats),
      browserOnly: pick(current.ui.browserOnly, base.ui.browserOnly, wanted.ui.browserOnly),
      autoRefreshPlugins: pick(current.ui.autoRefreshPlugins, base.ui.autoRefreshPlugins, wanted.ui.autoRefreshPlugins),
      tabsToKeepOpen: pick(current.ui.tabsToKeepOpen, base.ui.tabsToKeepOpen, wanted.ui.tabsToKeepOpen),
      conceptQuiltRows: pick(current.ui.conceptQuiltRows, base.ui.conceptQuiltRows, wanted.ui.conceptQuiltRows),
      conceptPinPreviewDensity: pick(current.ui.conceptPinPreviewDensity, base.ui.conceptPinPreviewDensity, wanted.ui.conceptPinPreviewDensity),
      conceptDescriptionTextSize: pick(current.ui.conceptDescriptionTextSize, base.ui.conceptDescriptionTextSize, wanted.ui.conceptDescriptionTextSize),
      conceptDescriptionRows: pick(current.ui.conceptDescriptionRows, base.ui.conceptDescriptionRows, wanted.ui.conceptDescriptionRows),
      conceptPromptTextSize: pick(current.ui.conceptPromptTextSize, base.ui.conceptPromptTextSize, wanted.ui.conceptPromptTextSize),
      conceptPromptRows: pick(current.ui.conceptPromptRows, base.ui.conceptPromptRows, wanted.ui.conceptPromptRows),
      showMenuBarIcon: pick(current.ui.showMenuBarIcon ?? true, base.ui.showMenuBarIcon ?? true, wanted.ui.showMenuBarIcon ?? base.ui.showMenuBarIcon ?? true),
      minimizeToTray: pick(current.ui.minimizeToTray, base.ui.minimizeToTray, wanted.ui.minimizeToTray),
      autoConnect: pick(current.ui.autoConnect, base.ui.autoConnect, wanted.ui.autoConnect),
      startAtLogin: pick(current.ui.startAtLogin, base.ui.startAtLogin, wanted.ui.startAtLogin),
      hardwareAcceleration: pick(current.ui.hardwareAcceleration, base.ui.hardwareAcceleration, wanted.ui.hardwareAcceleration ?? base.ui.hardwareAcceleration),
      privacyScreenshots: pick(
        current.ui.privacyScreenshots,
        base.ui.privacyScreenshots,
        wanted.ui.privacyScreenshots
      ),
      theme: pick(current.ui.theme, base.ui.theme, wanted.ui.theme)
    },
    eveAuthority: wanted.eveAuthority ? {
      allowOtherChats: pick(
        current.eveAuthority?.allowOtherChats ?? true,
        base.eveAuthority?.allowOtherChats ?? true,
        wanted.eveAuthority.allowOtherChats
      ),
      changeSettings: pick(
        current.eveAuthority?.changeSettings ?? false,
        base.eveAuthority?.changeSettings ?? false,
        wanted.eveAuthority.changeSettings
      ),
      archiveCompletedWork: pick(
        current.eveAuthority?.archiveCompletedWork ?? false,
        base.eveAuthority?.archiveCompletedWork ?? false,
        wanted.eveAuthority.archiveCompletedWork
      ),
      controlParadigmEve: pick(
        current.eveAuthority?.controlParadigmEve ?? false,
        base.eveAuthority?.controlParadigmEve ?? false,
        wanted.eveAuthority.controlParadigmEve
      )
    } : current.eveAuthority,
    sessions: {
      record: pick(current.sessions.record, base.sessions.record, wanted.sessions.record),
      retainDays: pick(current.sessions.retainDays, base.sessions.retainDays, wanted.sessions.retainDays),
      advisoryTokens: pick(
        current.sessions.advisoryTokens,
        base.sessions.advisoryTokens,
        wanted.sessions.advisoryTokens
      ),
      limitTokens: pick(current.sessions.limitTokens, base.sessions.limitTokens, wanted.sessions.limitTokens)
    },
    compaction: {
      auto: pick(current.compaction.auto, base.compaction.auto, wanted.compaction.auto),
      autoTokens: pick(current.compaction.autoTokens, base.compaction.autoTokens, wanted.compaction.autoTokens)
    },
    multiAgent: {
      heartbeatMode: pick(current.multiAgent.heartbeatMode ?? 'off', base.multiAgent.heartbeatMode ?? 'off', wanted.multiAgent.heartbeatMode ?? 'off'),
      workerAccess: pick(current.multiAgent.workerAccess ?? 'read-only', base.multiAgent.workerAccess ?? 'read-only', wanted.multiAgent.workerAccess ?? 'read-only'),
      workerRuntime: pick(current.multiAgent.workerRuntime, base.multiAgent.workerRuntime, wanted.multiAgent.workerRuntime),
      experimentalApiWorkers: pick(current.multiAgent.experimentalApiWorkers, base.multiAgent.experimentalApiWorkers, wanted.multiAgent.experimentalApiWorkers),
      experimentalNativeDelegation: pick(current.multiAgent.experimentalNativeDelegation, base.multiAgent.experimentalNativeDelegation, wanted.multiAgent.experimentalNativeDelegation),
      approvalRouting: pick(current.multiAgent.approvalRouting, base.multiAgent.approvalRouting, wanted.multiAgent.approvalRouting),
      defaultModel: pick(current.multiAgent.defaultModel, base.multiAgent.defaultModel, wanted.multiAgent.defaultModel),
      defaultReasoning: pick(current.multiAgent.defaultReasoning, base.multiAgent.defaultReasoning, wanted.multiAgent.defaultReasoning),
      enabled: pick(current.multiAgent.enabled, base.multiAgent.enabled, wanted.multiAgent.enabled),
      maxWorkers: pick(current.multiAgent.maxWorkers, base.multiAgent.maxWorkers, wanted.multiAgent.maxWorkers),
      maxGptWorkers: pick(
        current.multiAgent.maxGptWorkers ?? current.multiAgent.maxWorkers,
        base.multiAgent.maxGptWorkers ?? base.multiAgent.maxWorkers,
        wanted.multiAgent.maxGptWorkers ?? wanted.multiAgent.maxWorkers
      ),
      maxOllamaLocalWorkers: pick(
        current.multiAgent.maxOllamaLocalWorkers ?? current.multiAgent.maxWorkers,
        base.multiAgent.maxOllamaLocalWorkers ?? base.multiAgent.maxWorkers,
        wanted.multiAgent.maxOllamaLocalWorkers ?? wanted.multiAgent.maxWorkers
      ),
      maxOllamaCloudWorkers: pick(
        current.multiAgent.maxOllamaCloudWorkers ?? current.multiAgent.maxWorkers,
        base.multiAgent.maxOllamaCloudWorkers ?? base.multiAgent.maxWorkers,
        wanted.multiAgent.maxOllamaCloudWorkers ?? wanted.multiAgent.maxWorkers
      ),
      allowUnattributedCalls: pick(
        current.multiAgent.allowUnattributedCalls,
        base.multiAgent.allowUnattributedCalls,
        wanted.multiAgent.allowUnattributedCalls
      ),
      recoverAgentTabs: pick(
        current.multiAgent.recoverAgentTabs,
        base.multiAgent.recoverAgentTabs,
        wanted.multiAgent.recoverAgentTabs
      )
    },
    goal: {
      impulseMinutes: pick(current.goal.impulseMinutes, base.goal.impulseMinutes, wanted.goal.impulseMinutes),
      includeToolCalls: pick(current.goal.includeToolCalls, base.goal.includeToolCalls, wanted.goal.includeToolCalls),
      backend: pick(current.goal.backend, base.goal.backend, wanted.goal.backend),
      loopBackend: pick(current.goal.loopBackend, base.goal.loopBackend, wanted.goal.loopBackend),
      helperModel: pick(current.goal.helperModel, base.goal.helperModel, wanted.goal.helperModel),
      helperReasoning: pick(current.goal.helperReasoning, base.goal.helperReasoning, wanted.goal.helperReasoning),
      enabled: pick(current.goal.enabled, base.goal.enabled, wanted.goal.enabled),
      mode: pick(current.goal.mode, base.goal.mode, wanted.goal.mode),
      provider: {
        kind: pick(current.goal.provider.kind, base.goal.provider.kind, wanted.goal.provider.kind),
        baseUrl: pick(current.goal.provider.baseUrl, base.goal.provider.baseUrl, wanted.goal.provider.baseUrl)
      },
      models: {
        openrouter: pickStrings(current.goal.models.openrouter, base.goal.models.openrouter, wanted.goal.models.openrouter),
        custom: pickStrings(current.goal.models.custom, base.goal.models.custom, wanted.goal.models.custom)
      },
      reasoning: pick(current.goal.reasoning, base.goal.reasoning, wanted.goal.reasoning),
      prompt: pick(current.goal.prompt, base.goal.prompt, wanted.goal.prompt),
      objectivePrompt: pick(
        current.goal.objectivePrompt,
        base.goal.objectivePrompt,
        wanted.goal.objectivePrompt
      ),
      loopPrompt: pick(current.goal.loopPrompt, base.goal.loopPrompt, wanted.goal.loopPrompt)
    }
  };
}

const sessionIdArg = z.object({ id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i) });
const agentIdArg = z.string().min(1).max(64).regex(/^[0-9a-z-]+$/i);

const renameRoot = z.object({
  name: z.string().min(1).max(32),
  newName: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, 'Lowercase letters, digits, dot, dash and underscore only')
});

function resolvedBinary(config: Config): string | null {
  if (config.tunnel.kind === 'cloudflared') return locateBinary('cloudflared', config.tunnel.binaryPath);
  if (config.tunnel.kind === 'openai') return locateBinary('tunnel-client', config.tunnel.binaryPath);
  return null;
}

/** Packaged: the bundled engine. Development: the staged runtime built by prepare-transcription-runtime. */
function transcriptionEngineRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'transcription-engine')
    : resolve(app.getAppPath(), 'resources', 'packaging', 'transcription', `${process.platform}`, `${process.arch}`, 'transcription-engine');
}

let readContainedProgramsReadiness = () => false;
let readUnsandboxedProgramsReadiness = () => false;

function containedProgramsReady(): boolean {
  try { return readContainedProgramsReadiness() === true; }
  catch { return false; }
}

function unsandboxedProgramsReady(): boolean {
  try { return readUnsandboxedProgramsReadiness() === true; }
  catch { return false; }
}

async function buildState(): Promise<AppState> {
  const config = getConfig();
  const status = getStatus();
  const binary = resolvedBinary(config);
  const [secureStorage, hasApiKey, hasGoalKey, hasCustomProviderKey, hasOllamaKey, hasAntigravityKey, hasTranscriptionKey, bridge, windowOpen, lanGroupKey] = await Promise.all([
    secureStorageStatus(),
    hasSecret('openaiApiKey'),
    hasSecret('openRouterApiKey'),
    hasSecret('customProviderApiKey'),
    hasSecret('ollamaApiKey'),
    hasSecret('antigravityGeminiApiKey'),
    hasSecret('transcriptionGroqApiKey'),
    bridgeStatus(),
    paradigmeEveBrowserWindowOpen(),
    lanPeerRuntimeAvailable() ? getLanGroupKey() : Promise.resolve(null)
  ]);
  const companionBrowser = { windowOpen };
  const readiness = eveReadiness({
    config,
    secureStorage,
    hasApiKey,
    status,
    bridge,
    companionBrowser,
    resolvedBinary: binary
  });
  return {
    config,
    status,
    readiness,
    containedProgramsAvailable: containedProgramsReady(),
    unsandboxedProgramsAvailable: unsandboxedProgramsReady(),
    platform: hostPlatformInfo(),
    loginStartupAvailable: supportsLoginStartup(process.platform, app.isPackaged),
    secureStorage,
    hasApiKey,
    hasGoalKey,
    hasCustomProviderKey,
    hasOllamaKey,
    hasAntigravityKey,
    hasTranscriptionKey,
    transcriptionGpu: transcriptionGpuCapability(),
    ...(lanPeerRuntimeAvailable() ? { lan: lanPeerRuntimeStatus(lanGroupKey !== null) } : {}),
    resolvedBinary: binary,
    bundledTunnelVersion: bundledVersion(),
    bridge,
    companionBrowser,
    update: updateStatus(),
    desktopAccess: getMacOSDesktopAccess()
  };
}

/** Wraps a handler so only the live app renderer can invoke it and errors become UI messages. */
function rendererHandle(getWindow: () => BrowserWindow | null) {
  return function handle<T>(channel: string, fn: (payload: unknown) => Promise<T>, mainFrameOnly = false): void {
    ipcMain.handle(channel, async (event, payload: unknown) => {
      try {
        const window = getWindow();
        if (!window || window.isDestroyed() || event.sender !== window.webContents ||
            (mainFrameOnly && (!event.senderFrame || event.senderFrame !== window.webContents.mainFrame))) {
          throw new Error('IPC request was not sent by the active ParadigmEve window.');
        }
        return { ok: true as const, data: await fn(payload) };
      } catch (err) {
        const message =
          err instanceof SandboxError || err instanceof z.ZodError
            ? err instanceof z.ZodError
              ? (err.issues[0]?.message ?? 'Invalid input')
              : err.message
            : err instanceof Error
              ? err.message
              : String(err);
        return { ok: false as const, error: message };
      }
    });
  };
}

export function registerIpc(
  getWindow: () => BrowserWindow | null,
  quitToInstall: () => void,
  archiveRuntime: ArchiveRuntime | null = null,
  syncTray?: () => void,
  getContainedProgramsReadiness: () => boolean = () => false,
  getUnsandboxedProgramsReadiness: () => boolean = () => false
): void {
  readContainedProgramsReadiness = getContainedProgramsReadiness;
  readUnsandboxedProgramsReadiness = getUnsandboxedProgramsReadiness;
  const handle = rendererHandle(getWindow);
  handle('voice:transcribe', payload => voiceTranscribe(payload, transcriptionEngineRoot()));
  handle('voice:armMicrophone', async () => { armLocalVoiceMicrophone(); return true; });
  handle('voice:revokeMicrophone', async () => { revokeLocalVoiceMicrophonePermission(); return true; });
  handle('voice:models', async payload => voiceModels(z.object({ provider: z.enum(['ollama', 'llamacpp']) }).strict().parse(payload).provider));
  handle('voice:setup', async () => voiceSetup(transcriptionEngineRoot()));
  handle('freefall:status', async () => freefallSetupStatus());
  handle('freefall:downloadLatest', async () => downloadLatestFreefall());
  handle('freefall:downloadParakeet', async () => downloadParakeetV3());
  handle('freefall:importParakeet', async () => importParakeetV3(async () => {
    const window = getWindow();
    if (!window || window.isDestroyed()) throw new Error('PARAKEET_IMPORT_WINDOW_UNAVAILABLE');
    const result = await dialog.showOpenDialog(window, {
      title: 'Choose a Parakeet model archive',
      properties: ['openFile'],
      filters: [{ name: 'Parakeet model archive', extensions: ['zip'] }]
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  }));
  handle('freefall:cancelDownload', async () => cancelFreefallDownload());
  const echo = () => echoVision(app.getPath('userData'));
  const providerCli = (payload: unknown) => z.object({ provider: z.enum(PROVIDER_CLI_IDS) }).strict().parse(payload).provider;
  handle('providerCli:signInState', async payload => appProviderCliService().signInState(providerCli(payload)));
  handle('providerCli:signIn', async payload => appProviderCliService().signIn(providerCli(payload)));
  handle('echoVision:status', async () => echo().status());
  handle('echoVision:download', async payload => echo().download(z.object({
    noticeAccepted: z.boolean(), revision: z.string().max(64), lowVramAccepted: z.boolean()
  }).strict().parse(payload)));
  handle('echoVision:cancel', async () => echo().cancel());
  handle('echoVision:start', async payload => echo().start(z.object({ lowVramAccepted: z.boolean() }).strict().parse(payload)));
  handle('echoVision:stop', async () => echo().stop());
  handle('echoVision:remove', async () => echo().remove());
  handle('echoVision:ask', async payload => {
    const { mode, text } = z.object({ mode: z.enum(['describe', 'locate']), text: z.string().trim().max(500) }).strict().parse(payload);
    const window = getWindow();
    if (!window || window.isDestroyed()) throw new Error('ECHO_VISION_WINDOW_UNAVAILABLE');
    const chosen = await dialog.showOpenDialog(window, { properties: ['openFile'],
      filters: [{ name: 'PNG, JPEG, WebP', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    const image = chosen.canceled ? undefined : chosen.filePaths[0];
    return image ? echo().ask(image, { mode, text: text || 'Describe this image.' }) : null;
  });
  const speechReady = async (): Promise<boolean> => (await freefallSetupStatus()).model === 'ready';
  const echoVoice = createEchoVoice({ root: join(app.getPath('userData'), 'local-models', 'echo-voice') });
  let sharedEchoApp: ReturnType<typeof createEchoApp> | null = null;
  const echoPrime=createEchoPrimeHandoff({
    owner: async()=>{
      const id=currentAgentConversationId();
      if(!id || blockedChatIds().includes(id))return null;
      const row=await findSessionByConversation(id,{requireUnique:true});
      if(!row || row.conversationId!==id || row.origin?.kind==='worker' || row.origin?.kind==='helper' || row.provider || row.endedAt!==null || currentAgentConversationId()!==id)return null;
      const cfg=getConfig();
      return {sessionId:row.id,conversationId:id,target:row.title || id, providerStamp:JSON.stringify([row.provider??'chatgpt',row.composerPreference,row.selectedModel?.model,row.selectedModel?.reasoningEffort,echoPlannerSettings()]),
        consentStamp:JSON.stringify([row.teamworkPreference,cfg.multiAgent.enabled,cfg.multiAgent.teamworkGeneration])};
    }, reserve:id=>reserveEchoInput(join(app.getPath('userData'),'state','echo-prime-inputs'),id),
    notify:()=>push('echoPrime:changed'),
  });
  handle('echoPrime:peek',async raw=>echoPrime.peek(sessionIdArg.parse(raw).id),true);
  handle('echoPrime:dismiss',async raw=>{const r=sessionIdArg.extend({inputId:z.string().uuid()}).strict().parse(raw);return echoPrime.dismiss(r.id,r.inputId);},true);
  let primeMic:{id:string;receive:Awaited<ReturnType<typeof echoPrime.bind>>;cancel:AbortController;used:boolean}|null=null;
  handle('echoPrime:beginMic',async raw=>{
    const {id}=sessionIdArg.parse(raw);
    if(await echoPrime.peek(id))throw new Error('ECHO_PRIME_DRAFT_BUSY');
    primeMic?.cancel.abort();primeMic=null;
    const cancel=new AbortController(), receive=await echoPrime.bind(cancel.signal,id);
    const key=randomUUID();
    primeMic={id:key,receive,cancel,used:false};return key;
  },true);
  handle('echoPrime:cancelMic',async raw=>{
    const id=z.string().uuid().parse(raw);
    if(primeMic?.id===id){primeMic.cancel.abort();primeMic=null;cancelLocalVoiceRequest(id);}
    return true;
  },true);
  handle('echoPrime:transcribe',async raw=>{
    const req=z.object({id:z.string().uuid(),audio:z.instanceof(Uint8Array)}).strict().parse(raw), capture=primeMic;
    if(!capture || capture.id!==req.id || capture.used || capture.cancel.signal.aborted)throw new Error('ECHO_PRIME_DRAFT_CHANGED');
    capture.used=true;
    const final=await voiceTranscribe(req,transcriptionEngineRoot());
    if(primeMic!==capture || capture.cancel.signal.aborted)throw new Error('ECHO_PRIME_DRAFT_CHANGED');
    return capture.receive({kind:'final-user-transcript',inputId:req.id,text:final.text});
  },true);
  const echoPlanner = createEchoPlanner({ route: echoPlannerRoute, bindDraft:echoPrime.bind, log: logInfo, ended: stopReadyAntigravity });
  const echoApp = () => sharedEchoApp ??= createEchoApp({ planner: echoPlanner.open, log: logInfo, changed: () => push('echoApp:changed'), root: join(app.getPath('userData'), 'local-models', 'echo-app'),
    parts: { visionFiles: () => echo().installedFiles(), runtimeFolder: () => echo().installedRuntime(), speechReady,
      voiceFolder: () => echoVoice.installed(), language: () => readUiLanguage(app.getPath('userData')),
      releaseCard: () => echo().stop(), card: () => echo().echoCard() } });
  handle('echoApp:status', async () => echoApp().status());
  handle('echoApp:supported', async () => echoApp().supported);
  handle('echoApp:startsWithWindows', async () => echoApp().startsWithWindows());
  handle('echoApp:progress', async () => echoApp().progress() ?? echoVoice.progress() ?? freefallDownloadProgress());
  handle('echoApp:setup', async payload => {
    const { source } = z.object({ source: z.enum(['download', 'file']) }).strict().parse(payload);
    const before = await echoApp().status();
    if (!before.installed && source === 'download') await echoApp().setup(null);
    if (!before.installed && source === 'file') {
      const window = getWindow();
      if (!window || window.isDestroyed()) throw new Error('ECHO_VISION_WINDOW_UNAVAILABLE');
      const chosen = await dialog.showOpenDialog(window, { defaultPath: ECHO_APP_BUILD.name, properties: ['openFile'],
        filters: [{ name: 'ZIP', extensions: ['zip'] }] });
      const archive = chosen.canceled ? undefined : chosen.filePaths[0];
      if (!archive) return null;
      await echoApp().setup(archive);
    }
    if (!before.speech) await downloadParakeetV3();
    return echoApp().status();
  });
  handle('echoApp:start', async payload => echoApp().start(z.object({ controlAccepted: z.boolean() }).strict().parse(payload)));
  handle('echoApp:unconnected', async () => echoApp().unconnected());
  handle('echoApp:restart', async () => echoApp().restart());
  handle('echoApp:remove', async () => {
    await echoApp().remove();
    await echoVoice.remove();
    return echoApp().status();
  });
  handle('echoVoice:download', async payload => {
    if (!echoApp().supported) throw new Error('ECHO_APP_PLATFORM_UNSUPPORTED');
    await echoVoice.download(z.object({ licenseAccepted: z.boolean(), revision: z.string().max(64) }).strict().parse(payload));
    return echoApp().status();
  });
  const plannerView = async () => ({ ...echoPlannerSettings(), providers: echoPlannerProvidersFor(process.platform), helper: echoChatGptHelperSelection(), withoutScreenshots: chatGptWithoutScreenshots(), chatGptFree: chatGptLooksFree(), claudeKey: await hasSecret('anthropicApiKey') });
  handle('echoPlanner:get', async () => plannerView());
  handle('echoPlanner:set', async payload => {
    const echoPlanner = z.object({ provider: z.enum(ECHO_PLANNER_PROVIDERS), model: z.string().trim().max(160), screen: z.enum(ECHO_PLANNER_SCREENS).optional() }).strict().parse(payload);
    if (!echoPlannerProvidersFor(process.platform).includes(echoPlanner.provider)) throw new Error('ECHO_PLANNER_UNSUPPORTED');
    await updateConfig(config => ({ ...config, echoPlanner }), (published, previous) => {
      const old = previous.echoPlanner, next = published.echoPlanner;
      if ((old?.provider === 'antigravity' || next?.provider === 'antigravity') &&
          (old?.provider !== next?.provider || old?.model !== next?.model)) invalidateGeminiAuthorization();
    });
    if (echoPlanner.screen === 'screenshots') retryChatGptScreenshots();
    return plannerView();
  });
  handle('voice:reply', payload => voiceReply(payload));
  handle('voice:platoTurn', payload => voicePlatoTurn(payload));
  handle('voice:synthesize', payload => voiceSynthesize(payload));
  handle('voice:cancel', async payload => cancelLocalVoiceRequest(z.object({ id: z.string().uuid() }).strict().parse(payload).id));
  let setupTask: Promise<void> | null = null;
  registerPluginIpc(handle, getWindow);
  handle('usage:get', () => usageOverview());
  handle('usage:setEnabled', async payload => {
    const enabled = z.boolean().parse(payload);
    await updateConfig(config => ({ ...config, usageStatsEnabled: enabled }), clearDisabledUsage);
    return enabled;
  });

  // Desktop pets. The library validates every package; the overlay only reads it.
  const petIdArg = z.object({ id: z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) }).strict();
  handle('pets:list', async () => petLibraryState());
  handle('pets:overlayState', async () => petOverlayControlState());
  handle('pets:overlayVisible', async payload => {
    const { visible } = z.object({ visible: z.boolean() }).strict().parse(payload);
    return setPetOverlayVisible(visible);
  });
  handle('pets:import', async () => {
    const window = getWindow();
    if (!window) throw new Error('No window');
    logInfo('native picker opened by renderer: pets:import');
    const selected = await dialog.showOpenDialog(window, { title: 'Import a pet folder', properties: ['openDirectory'] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    return importPet(selected.filePaths[0]);
  });
  handle('pets:enabled', async payload => {
    const { id, enabled } = petIdArg.extend({ enabled: z.boolean() }).strict().parse(payload);
    const next = setPetEnabled(id, enabled);
    // Enabling a pet shows the overlay without bringing back pets the user hid on the desktop.
    if (enabled) await setPetOverlayVisible(true, false);
    return next;
  });
  handle('pets:favorite', async payload => {
    const { id, favorite } = petIdArg.extend({ favorite: z.boolean() }).strict().parse(payload);
    return setPetFavorite(id, favorite);
  });
  handle('pets:delete', async payload => deletePet(petIdArg.parse(payload).id));
  // The renderer owns the language; this only tells the main process for the next startup splash.
  handle('ui:setLanguage', async payload => {
    const { language } = z.object({ language: z.enum(UI_LANGUAGES) }).strict().parse(payload);
    writeUiLanguage(app.getPath('userData'), language);
    return true;
  });
  handle('pets:rename', async payload => {
    const { id, name } = petIdArg.extend({ name: z.string().max(200) }).strict().parse(payload);
    return setPetName(id, name);
  });
  handle('pets:asset', async payload => {
    const { id, preview } = petIdArg.extend({ preview: z.boolean() }).strict().parse(payload);
    return loadPetAsset(id, preview);
  });
  handle('state:get', async () => {
    const state = await buildState();
    // Native package smoke uses this as the end-to-end renderer readiness barrier. Unlike
    // `did-finish-load`, it can only happen after the renderer's first IPC request has completed
    // secure-storage availability/decryption probes and the rest of the initial state snapshot.
    logInfo('renderer state ready');
    return state;
  });

  if (lanPeerRuntimeAvailable(BUILD_FLAVOR)) {
    handle('lan:action', async (payload) => {
      const request = z.discriminatedUnion('action', [
        z.object({ action: z.literal('create') }).strict(),
        z.object({ action: z.literal('join'), key: z.string().max(128) }).strict(),
        z.object({ action: z.literal('set-enabled'), enabled: z.boolean() }).strict(),
        z.object({ action: z.literal('forget') }).strict()
      ]).parse(payload);

      if (request.action === 'create') {
        if (!(await isEncryptionAvailable())) {
          throw new Error('Secure OS credential storage is unavailable, so the LAN group key cannot be stored safely.');
        }
        // Establish the installation identity and its local reservation before replacing any
        // existing group secret. Failure leaves the currently joined group/runtime untouched.
        const key = generateLanGroupKey();
        const candidate = parseLanGroupKey(key)!;
        const identity = await getOrCreateLanPeerIdentity();
        await reserveLanPeerNickname(candidate, getConfig().mcp.connectorName, identity.peerId);
        await updateConfig((config) => ({ ...config, lan: { enabled: false } }));
        pauseLanPeerRuntime();
        await setLanGroupKey(key);
        await updateConfig((config) => ({ ...config, lan: { enabled: true } }));
        await refreshLanPeerRuntime();
        logInfo('local network group created and discovery enabled');
        return { state: await buildState(), joinKey: key };
      }

      if (request.action === 'join') {
        if (!(await isEncryptionAvailable())) {
          throw new Error('Secure OS credential storage is unavailable, so the LAN group key cannot be stored safely.');
        }
        // Validate and reserve against already-known durable claims before disabling the current
        // group or replacing its secret. A bad key/name conflict must not tear down a working LAN.
        const candidate = parseLanGroupKey(request.key);
        if (!candidate) throw new Error('LAN group key must be exactly 32 bytes encoded as canonical base64url');
        const identity = await getOrCreateLanPeerIdentity();
        await reserveLanPeerNickname(candidate, getConfig().mcp.connectorName, identity.peerId);
        await updateConfig((config) => ({ ...config, lan: { enabled: false } }));
        pauseLanPeerRuntime();
        await setLanGroupKey(request.key);
        await updateConfig((config) => ({ ...config, lan: { enabled: true } }));
        await refreshLanPeerRuntime();
        logInfo('local network group joined and discovery enabled');
        return { state: await buildState(), joinKey: null };
      }

      if (request.action === 'set-enabled') {
        if (request.enabled) {
          if (!(await isEncryptionAvailable())) {
            throw new Error('Secure OS credential storage is unavailable, so the LAN group cannot be opened safely.');
          }
          const key = await getLanGroupKey();
          if (!key) throw new Error('Create or join a LAN group before turning discovery on.');
          const identity = await getOrCreateLanPeerIdentity();
          await reserveLanPeerNickname(key, getConfig().mcp.connectorName, identity.peerId);
        }
        await updateConfig((config) => ({ ...config, lan: { enabled: request.enabled } }));
        await refreshLanPeerRuntime();
        logInfo(`local network discovery ${request.enabled ? 'enabled' : 'disabled'}`);
        return { state: await buildState(), joinKey: null };
      }

      // Disable first so a failed secret deletion can never leave the socket advertising.
      const forgottenKey = await getLanGroupKey();
      await updateConfig((config) => ({ ...config, lan: { enabled: false } }));
      await refreshLanPeerRuntime();
      await clearLanGroupKey();
      if (forgottenKey) await forgetLanPeerReservations(forgottenKey);
      logInfo('local network group forgotten');
      return { state: await buildState(), joinKey: null };
    });
  }
  handle('readiness:repair', async () => {
    const before = await buildState();
    if (before.readiness.nextAction === 'connect') {
      await connect();
    } else if (before.readiness.nextAction === 'restore-browser') {
      if (browserExtensionRequired(before.config)) {
        const port = await startBridge();
        if (port === null) return buildState();
      }
      await restoreParadigmEveBrowser(browserChatTabOpen);
    } else {
      return before;
    }
    return buildState();
  });

  handle('settings:setContainedProgramsEnabled', async payload => {
    const enabled = z.boolean().parse(payload);
    await updateConfig(config => {
      if (enabled && (!containedProgramsReady() || config.readOnly || config.roots.length === 0)) {
        throw new Error('CONTAINED_PROGRAMS_UNAVAILABLE');
      }
      return { ...config, containedProgramsEnabled: enabled, containedProgramsAutoApprove: enabled && config.containedProgramsAutoApprove === true,
        ...(!enabled ? { unsandboxedProgramsEnabled: false, unsandboxedProgramsAutoApprove: false } : {}) };
    });
    await applySettings();
    return buildState();
  });

  handle('settings:setContainedProgramsAutoApprove', async payload => {
    const enabled = z.boolean().parse(payload);
    await updateConfig(config => {
      if (enabled && (!containedProgramsReady() || !config.containedProgramsEnabled || config.readOnly || config.roots.length === 0)) {
        throw new Error('CONTAINED_PROGRAMS_UNAVAILABLE');
      }
      return { ...config, containedProgramsAutoApprove: enabled };
    });
    return buildState();
  });

  let unsandboxedConsentPending = false;
  async function confirmUnsandboxedPrograms(autoApprove: boolean): Promise<void> {
    const window = getWindow();
    if (!window || window.isDestroyed() || unsandboxedConsentPending) throw new Error('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
    const config = getConfig();
    if (!unsandboxedProgramsReady() || config.readOnly || !config.roots.length ||
        (autoApprove && !config.unsandboxedProgramsEnabled)) throw new Error('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
    unsandboxedConsentPending = true;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'ParadigmEve: unsandboxed terminal',
        message: autoApprove ? 'Let Eve run commands in approved folders without asking each time?' : 'Let Eve run terminal commands unsandboxed?',
        detail: 'Eve and her workers get a full terminal: shell commands, builds, scripts, interactive sessions and the network. Commands are not OS-confined. They run as your user account, and scripts and hooks can read and change files outside approved folders.' +
          (autoApprove ? ' Commands that start in an approved folder will run without a prompt. Commands outside approved folders still ask every time.'
            : ' Eve will ask Run once before each command and each terminal input unless you enable auto-approve separately.'),
        buttons: ['Cancel', autoApprove ? 'Enable auto-approve' : 'Run unsandboxed'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      if (response !== 1 || getWindow() !== window || window.isDestroyed() || getConfig() !== config) {
        throw new Error('UNSANDBOXED_PROGRAMS_CONSENT_NOT_GRANTED');
      }
    } finally {
      unsandboxedConsentPending = false;
    }
  }

  handle('settings:setUnsandboxedProgramsEnabled', async payload => {
    const enabled = z.boolean().parse(payload);
    const current = getConfig();
    if (enabled && !current.unsandboxedProgramsEnabled) await confirmUnsandboxedPrograms(false);
    await updateConfig(config => {
      if (enabled && (config !== current || !unsandboxedProgramsReady() || config.readOnly || config.roots.length === 0)) {
        throw new Error('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      }
      return {
        ...config,
        unsandboxedProgramsEnabled: enabled,
        unsandboxedProgramsAutoApprove: enabled && config.unsandboxedProgramsEnabled === true && config.unsandboxedProgramsAutoApprove === true
      };
    });
    await applySettings();
    return buildState();
  });

  handle('settings:setUnsandboxedProgramsAutoApprove', async payload => {
    const enabled = z.boolean().parse(payload);
    const current = getConfig();
    if (enabled && !current.unsandboxedProgramsAutoApprove) await confirmUnsandboxedPrograms(true);
    await updateConfig(config => {
      if (enabled && (config !== current || !unsandboxedProgramsReady() || !config.unsandboxedProgramsEnabled || config.readOnly || config.roots.length === 0)) {
        throw new Error('UNSANDBOXED_PROGRAMS_UNAVAILABLE');
      }
      return { ...config, unsandboxedProgramsAutoApprove: enabled };
    });
    return buildState();
  });


  handle('settings:save', async (payload) => {
    const request = settingsSave.parse(payload);
    const before = getConfig();
    const next = await updateConfig(async config => {
      const base = request.base.multiAgent, wanted = request.patch.multiAgent;
      if (wanted.enabled !== base.enabled &&
          (base.teamworkGeneration ?? null) !== (config.multiAgent.teamworkGeneration ?? null)) throw new Error('TEAMWORK_CONSENT_CHANGED');
      const proposed = { ...config, ...mergeSettings(config, request.base, request.patch) };
      // If an earlier Off retirement failed, On must retry it before admission.
      if (!config.ui.finishTool && proposed.ui.finishTool) await cancelFinishInputs(false);
      else if (!config.goal.impulseMinutes && (proposed.goal.impulseMinutes ?? 0) > 0) await cancelFinishInputs(true);
      return proposed;
    }, async (published, previous) => {
      if (previous.agentRuntime.antigravity?.executablePath !== published.agentRuntime.antigravity?.executablePath) invalidateGeminiAuthorization();
      if (previous.multiAgent.enabled && !published.multiAgent.enabled) cancelTeamworkCli({all:true});
      if (previous.ui.finishTool && !published.ui.finishTool) await cancelFinishInputs(false);
      else if ((previous.goal.impulseMinutes ?? 0) > 0 && !published.goal.impulseMinutes) await cancelFinishInputs(true);
      if (previous.compaction.auto !== published.compaction.auto) await reconcileAutomaticCompactionPolicy();
      if (previous.multiAgent.heartbeatMode !== published.multiAgent.heartbeatMode) {
        // One existing durable heartbeat owner handles this mode transition. Retire only
        // old-lane pre-Send obligations; an ambiguous Send stays owed and visible.
        try {
          const result = await reconcileChatReviewHeartbeatMode(Date.now(), published.multiAgent.heartbeatMode ?? 'off');
          if (result === 'ambiguous') logWarn('Heartbeat mode changed; an authorized old-lane Send prevents automatic debt retirement.');
        } catch (error) {
          // Settings is already durably published; the existing timer will retry this
          // transition. Do not present a false failed Save or start a second scheduler.
          logWarn(`Heartbeat mode transition is waiting for durable reconciliation: ${String(error)}`);
        }
      }
      if (process.platform === 'win32') {
        const beforeDesktop = effectiveCapabilities(previous);
        const afterDesktop = effectiveCapabilities(published);
        if (beforeDesktop.screen !== afterDesktop.screen || beforeDesktop.control !== afterDesktop.control) {
          // This is the durable settings transition, so it also runs while the MCP endpoint is
          // disconnected. Revocation must not depend on some later registrar happening to observe
          // the intermediate Off state before the user turns Computer Use back on.
          retireWindowsComputerContexts();
        }
      }
    });
    // Renderer palette changes are immediate, so keep OS/Electron-owned chrome in lock-step too.
    // Without this, selecting Dark on macOS left the title bar, menus and file picker in the
    // system theme until restart (and startup still defaulted to system before index.ts applies it).
    nativeTheme.themeSource = next.ui.theme;
    refreshPetOverlayAppearance();
    if (process.platform === 'win32') getWindow()?.setTitleBarOverlay(titleBarOverlayForTheme(next.ui.theme));
    // BrowserWindow's native backing color is fixed at construction unless updated explicitly.
    // Keep it in lock-step too: the default macOS application menu exposes Reload, and after a
    // live theme switch an old opposite background otherwise flashes behind the renderer while it
    // paints again. This is also the color Electron shows during any later renderer reload/failure.
    getWindow()?.setBackgroundColor(next.ui.theme === 'dark' ? '#0e0e11' : '#ffffff');
    if (
      before.goal.enabled !== next.goal.enabled ||
      // The mode is authority too: a draft started as a gate must not be typed after the user
      // asked for a loop, and a loop draft must not be typed after they asked for a gate.
      before.goal.mode !== next.goal.mode ||
      before.goal.models.openrouter.length !== next.goal.models.openrouter.length ||
      before.goal.models.openrouter.some((model, index) => model !== next.goal.models.openrouter[index]) ||
      before.goal.models.custom.length !== next.goal.models.custom.length ||
      before.goal.models.custom.some((model, index) => model !== next.goal.models.custom[index]) ||
      before.goal.backend !== next.goal.backend ||
      before.goal.loopBackend !== next.goal.loopBackend ||
      before.goal.helperModel !== next.goal.helperModel || before.goal.helperReasoning !== next.goal.helperReasoning ||
      before.goal.provider.kind !== next.goal.provider.kind ||
      before.goal.provider.baseUrl !== next.goal.provider.baseUrl ||
      before.goal.reasoning !== next.goal.reasoning ||
      before.goal.includeToolCalls !== next.goal.includeToolCalls ||
      before.goal.prompt !== next.goal.prompt ||
      before.goal.objectivePrompt !== next.goal.objectivePrompt ||
      before.goal.loopPrompt !== next.goal.loopPrompt
    ) {
      retireGoalDrafts();
    }
    // The app-wide switch going off is the master stop, and has to actually stop things. Chats
    // carry their own Goal/Loop answer now, so without this the one control that looks like it
    // governs everything would govern only the chats that never disagreed with it — and a loop
    // somebody wanted stopped would go on running with nowhere obvious to switch it off.
    // Turning it *on* deliberately does not reach into a chat that has said no.
    if (before.goal.enabled && !next.goal.enabled) clearAllGoalSwitches();
    // Do not clear MCP dispatch exposure here. Connector publication independently projects the
    // new desired schema, while handlers already seen by an open ChatGPT conversation remain
    // registered for this process and enforce the new live permissions. Clearing both at once
    // caused the provider-refresh debounce to expose a stale advertised tool as protocol -32602.
    // Order matters, and it used to be wrong. Pausing the run and withdrawing worker browser
    // commands has to happen while the bridge can still cancel those transports; stopping the
    // bridge first left queued worker/revival commands behind for a later restart to deliver.
    let authorityPersistError: Error | null = null;
    if (!next.multiAgent.enabled) {
      // Off pauses execution; it is not the destructive Clear swarm action. Preserve every
      // prime-owned worker history so re-enable/restart can still show and revive exact chats.
      pauseSwarmForDisable();
      cancelWorkerCommands('multi-agent mode was turned off');
      try {
        if (!(await persistAgentAuthorityNow())) {
          throw new Error('Multi-agent teardown has no immediate durable persistence sink.');
        }
      } catch (error) {
        authorityPersistError = error instanceof Error ? error : new Error(String(error));
      }
    }
    // Recording, multi-agent and Computer-use identity all consume the Companion bridge.
    // Share the startup predicate so a settings save cannot silently stop the exact caller
    // proof required by indexed/coordinate desktop input.
    if (browserExtensionRequired(next)) await startBridge();
    else await stopBridge();
    // Computer-use permissions change the primary ParadigmEve tool declaration immediately.
    // A remembered legacy Desktop tunnel may also need its compatibility surface refreshed.
    await applySettings();
    if (before.mcp.connectorName !== next.mcp.connectorName && await getLanGroupKey()) {
      // A live LAN owner must stop advertising its old reservation and claim the new name before
      // the replacement socket starts. Conflicts fail the refresh closed instead of publishing an
      // unreserved alias.
      await refreshLanPeerRuntime();
    }
    if (before.ui.autoRefreshPlugins !== next.ui.autoRefreshPlugins) wakeBrowserWork();
    if (process.platform === 'darwin' && before.ui.showMenuBarIcon !== next.ui.showMenuBarIcon) syncTray?.();
    logInfo('settings updated');
    // The config and runtime side effects above still complete so the app does not stay half-on,
    // but the UI must not be told the pause was safely accepted when its retained authority
    // snapshot failed to cross disk. Startup with the feature off restores and canonicalizes
    // that same history instead of deleting it.
    // Login registration is an independent OS preference. Cosmetic saves do not rewrite
    // it, and its failure cannot interrupt permission publication or Goal/worker teardown.
    let loginStartupError: unknown;
    if ((before.ui.startAtLogin === true) !== (next.ui.startAtLogin === true)) {
      try { applyLoginStartup(app, next.ui.startAtLogin === true); }
      catch (error) { loginStartupError = error; }
    }
    if (authorityPersistError) throw authorityPersistError;
    if (loginStartupError) throw loginStartupError;
    return buildState();
  });
  handle('chatModels:preference', async (payload) => {
    const request = z.object({
      model: z.string().trim().min(1).max(80).nullable(),
      reasoningEffort: z.enum(REASONING_EFFORTS).nullable(),
      sessionId: z.string().regex(/^[0-9a-z-]{8,64}$/i).nullable().optional()
    }).strict().parse(payload);
    if ((request.model === null) !== (request.reasoningEffort === null)) {
      throw new Error('Chat model and reasoning preference must both be native-default or both explicit');
    }
    if (request.sessionId) {
      await setSessionComposerPreference(request.sessionId, request.model, request.reasoningEffort);
    } else {
      await updateConfig(config => ({ ...config, ui: {
        ...config.ui,
        chatModel: request.model,
        chatReasoning: request.reasoningEffort
      } }));
    }
    return buildState();
  });
  handle('ollama:modelPreference', async (payload) => {
    const request = z.object({
      model: z.string().trim().min(1).max(160),
      patch: z.object({
        think: z.boolean().nullable().optional(),
        numCtx: z.number().int().min(2048).max(1_048_576).nullable().optional()
      }).strict()
    }).strict().parse(payload);
    await updateConfig(config => {
      const preferences = { ...(config.ui.ollamaModelPreferences ?? {}) };
      const preference = { ...(preferences[request.model] ?? {}) };
      if (request.patch.think === null) delete preference.think;
      else if (request.patch.think !== undefined) preference.think = request.patch.think;
      if (request.patch.numCtx === null) delete preference.numCtx;
      else if (request.patch.numCtx !== undefined) preference.numCtx = request.patch.numCtx;
      if (Object.keys(preference).length) preferences[request.model] = preference;
      else delete preferences[request.model];
      return { ...config, ui: { ...config.ui, ollamaModelPreferences: preferences } };
    });
    return buildState();
  });

  /** Approves one folder by path. The picker dialog and the drop zone both end here. */
  const approveRoot = async (folderPath: string): Promise<AppState> => {
    let addedName = '';
    await updateConfig(async (config) => {
      const real = await validateNewRoot(folderPath, config.roots);
      const name = uniqueRootName(real, config.roots);
      addedName = name;
      return { ...config, roots: [...config.roots, { name, path: real }] };
    });
    logInfo(`approved folder /${addedName}`);
    return buildState();
  };

  handle('roots:add', async () => {
    const window = getWindow();
    if (!window) throw new Error('No window');
    logInfo('native picker opened by renderer: roots:add');
    const result = await dialog.showOpenDialog(window, {
      title: 'Approve a folder for ChatGPT',
      properties: ['openDirectory']
    });
    if (result.canceled || !result.filePaths[0]) return buildState();
    return approveRoot(result.filePaths[0]);
  });

  handle('projects:list', () => listProjects());
  handle('projects:remove', async (payload) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(payload);
    const project = await removeProject(id);
    push('session:changed');
    return project;
  });
  handle('projects:linkNative', async (payload) => {
    const { id, value } = z.object({ id: z.string().uuid(), value: z.string().max(2048).nullable() }).strict().parse(payload);
    const project = await linkNativeProject(id, value);
    push('session:changed');
    return project;
  });
  const chooseProject = async (expenses: boolean, language = 'en') => {
    const window = getWindow();
    if (!window) throw new Error('No window');
    logInfo(`native picker opened by renderer: ${expenses ? 'expenses:chooseProject' : 'projects:chooseProject'}`);
    const result = await dialog.showOpenDialog(window, { title: expenses ? (language === 'sv-SE' ? 'Välj en tom mapp för utgifter' : language === 'es-419' ? 'Elige una carpeta vacía para Gastos' : 'Choose an empty folder for Expenses') : 'Choose a project folder for ChatGPT', properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    const folder = result.filePaths[0];
    try { await resolvePath(getConfig().roots, folder); }
    catch (error) {
      if (!(error instanceof SandboxError)) throw error;
      const state = await approveRoot(folder);
      push('state:changed', state);
    }
    const project = expenses ? await startExpensesProject(folder) : await addProject(folder);
    push('session:changed');
    return project;
  };
  handle('projects:add', () => chooseProject(false));
  handle('projects:startExpenses', async payload => {
    const { language } = z.object({ language: z.enum(['en', 'sv-SE', 'es-419']).default('en') }).strict().parse(payload ?? {});
    const linked = (await listProjects()).filter(project => project.template?.id === 'expenses');
    if (linked.length > 1) throw new Error('Choose one Expenses project');
    const project = linked[0]
      ? await startExpensesProject(linked[0].path)
      : await chooseProject(true, language);
    if (!project) return null;
    return { project, session: await latestProjectConversation(project.id) };
  });

  handle('plans:list', async () => {
    await backfillSessionPlans();
    await reconcileAllRequestPlanThreadSources();
    return listPlans();
  });
  handle('schedule:read', () => readScheduleProjection());
  const requireArchiveRuntime = (): ArchiveRuntime => {
    if (!archiveRuntime) throw new Error('Archive runtime is unavailable.');
    return archiveRuntime;
  };
  handle('archive:status', async (payload) => {
    z.undefined().parse(payload);
    try {
      return archiveStatusForRenderer(requireArchiveRuntime().status());
    } catch (error) {
      throw new Error(sanitizeArchiveRendererError(error, 'Archive status is unavailable.'));
    }
  });
  handle('archive:rebuild', async (payload) => {
    z.undefined().parse(payload);
    try {
      return archiveRebuildForRenderer(await requireArchiveRuntime().rebuildDerived());
    } catch (error) {
      throw new Error(sanitizeArchiveRendererError(error, 'Archive rebuild failed.'));
    }
  });
  handle('archive:openStatic', async (payload) => {
    z.undefined().parse(payload);
    const traceId = randomUUID().slice(0, 8);
    logInfo('archive open ' + traceId + ': requested');
    try {
      const runtime = requireArchiveRuntime();
      // A full rebuild of a large archive takes minutes (436 chats took over 3 on 2026-10-06), so an
      // existing site opens at once and refreshes behind it. Only a missing site is built first.
      let indexPath = await verifiedArchiveStaticIndex(runtime.staticSiteTarget()).catch((error: unknown) => {
        if (error instanceof Error && error.message === 'Archive static entry point is missing.') return null;
        throw error;
      });
      if (indexPath === null) {
        logInfo('archive open ' + traceId + ': no static site yet, rebuild starting');
        await runtime.rebuildDerived();
        logInfo('archive open ' + traceId + ': rebuild complete');
        indexPath = await verifiedArchiveStaticIndex(runtime.staticSiteTarget());
      } else {
        // Joins a running or queued refresh that covers the newest chats, else queues one site-only
        // refresh; the opened page shows it is updating and reloads into the newer generation.
        const refresh = runtime.refreshStaticSite();
        logInfo('archive open ' + traceId + ': ' + (refresh ? 'opening existing site, refresh under way' : 'site is current'));
        void refresh?.catch((error: unknown) =>
          logWarn('archive open ' + traceId + ': background refresh failed: ' + (error instanceof Error ? error.message : String(error))));
      }
      logInfo('archive open ' + traceId + ': static index verified');
      // Never hand a private local archive to the OS default browser/profile. The
      // dedicated Eve Browser owns the opened archive and any links it opens.
      await openEveBrowserFile(indexPath);
      logInfo('archive open ' + traceId + ': opened in Eve Browser');
      // Bring the Eve Browser window that took the page to the front; best effort and never an error to the user.
      logInfo('archive open ' + traceId + ': browser focus ' + ((await focusOpenedArchiveBrowser()) ? 'done' : 'skipped'));
      return { ok: true as const } satisfies ArchiveRendererOpenResult;
    } catch (error) {
      logWarn('archive open ' + traceId + ': failed: ' + (error instanceof Error ? error.message : String(error)));
      return {
        ok: false as const,
        error: sanitizeArchiveRendererError(error, 'Static archive could not be opened.')
      } satisfies ArchiveRendererOpenResult;
    }
  });
  handle('plans:ensureSession', (payload) => {
    const { id } = z.object({ id: z.string().min(8).max(64) }).strict().parse(payload);
    return ensureSessionPlan(id);
  });
  handle('plans:create', (payload) => createPlan(planCreateSchema.parse(payload)));
  handle('plans:send', (payload) => {
    const { id, revision } = z.object({ id: z.string().uuid(), revision: z.number().int().min(1) }).strict().parse(payload);
    return sendPlanRevision(id, revision);
  });
  handle('plans:update', (payload) => {
    const { id, patch, expectedUpdatedAt } = planUpdateRequestSchema.parse(payload);
    return updatePlan(id, patch, expectedUpdatedAt);
  });
  handle('plans:archive', (payload) => {
    const { id } = planArchiveRequestSchema.parse(payload);
    return archivePlan(id);
  });
  handle('plans:cancel', (payload) => {
    const { id } = planArchiveRequestSchema.parse(payload);
    return cancelPlan(id);
  });

  handle('pins:snapshot', () => pinsLibrary());
  handle('pins:settingsEntries', () => threadSettingsEntries());
  handle('pins:starterThread', (payload) => {
    const { starterId } = z.object({ starterId: z.string().trim().min(1).max(80) }).strict().parse(payload);
    return starterThreadEntry(starterId);
  });
  handle('pins:create', (payload) => createPin(createPinInputSchema.parse(payload)));
  handle('pins:remove', (payload) => {
    const { pinId } = z.object({ pinId: z.string().uuid() }).strict().parse(payload);
    return removePin(pinId);
  });
  handle('pins:setSticky', (payload) => {
    const { pinId, sticky } = setPinStickyInputSchema.parse(payload);
    return setPinSticky(pinId, sticky);
  });
  handle('pins:createQuilt', (payload) => createQuilt(createQuiltInputSchema.parse(payload)));
  handle('pins:createThread', (payload) => createThread(createThreadInputSchema.parse(payload)));
  handle('pins:deleteQuilt', (payload) => {
    const { quiltId } = z.object({ quiltId: z.string().uuid() }).strict().parse(payload);
    return deleteQuilt(quiltId);
  });
  handle('pins:createCollection', (payload) => createCollection(createCollectionInputSchema.parse(payload)));
  handle('pins:updateQuilt', (payload) => updateQuiltMetadata(updateQuiltMetadataInputSchema.parse(payload)));
  handle('pins:openDestination', async (payload) => {
    const { threadId } = z.object({ threadId: z.string().uuid() }).strict().parse(payload);
    const snapshot = await pinsLibrary();
    const thread = snapshot.quilts.find(row => row.id === threadId);
    if (!thread?.link) throw new Error('That Thread has no destination');
    const destination = classifyResourceDestination(thread.link);
    if (!destination) throw new Error('That Thread destination is not allowed');
    if (destination.kind === 'external') {
      await openEveWebLink(destination.url);
      return true;
    }

    // A generic UI click may open a folder/document, but never executes a stored program or script.
    // Chat-authored "run %thread" remains a separate explicit user-intent + tool action boundary.
    const info = await stat(destination.path).catch(() => null);
    if (!info) throw new Error('That local destination does not exist');
    const executableLike = info.isFile() && new Set([
      '.exe', '.com', '.bat', '.cmd', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
      '.msi', '.msp', '.scr', '.cpl', '.reg', '.lnk',
      // Internet shortcuts launch their stored URL in the OS-default (personal) browser.
      '.url', '.website', '.webloc'
    ]).has(extname(destination.path).toLocaleLowerCase());
    if (executableLike) {
      shell.showItemInFolder(destination.path);
      return true;
    }
    // Browsable local documents also belong to Eve's profile; the OS association
    // could otherwise silently open a personal Chrome/Edge profile.
    if (info.isFile() && EVE_BROWSER_DOCUMENTS.has(extname(destination.path).toLowerCase())) {
      await openEveBrowserFile(destination.path);
      return true;
    }
    const error = await shell.openPath(destination.path);
    if (error) throw new Error(error);
    return true;
  });
  handle('pins:setQuiltPrompt', (payload) => {
    const { quiltId, prompt } = setQuiltPromptInputSchema.parse(payload);
    return setQuiltPrompt(quiltId, prompt);
  });
  handle('pins:setQuiltState', (payload) => {
    const { quiltId, state } = setQuiltStateInputSchema.parse(payload);
    return setQuiltState(quiltId, state);
  });
  handle('pins:setQuiltCollections', (payload) => {
    const { quiltId, collectionIds } = setQuiltCollectionsInputSchema.parse(payload);
    return setQuiltCollections(quiltId, collectionIds);
  });

  // A folder dropped onto the Folders card. The renderer never sees a system path itself:
  // the preload turns the dropped File into one, and the same validation the dialog goes
  // through decides whether it is a folder this app may approve at all.
  handle('roots:addPath', async (payload) => {
    const { path: folderPath } = z.object({ path: z.string().min(1).max(4096) }).parse(payload);
    return approveRoot(folderPath);
  });

  handle('roots:remove', async (payload) => {
    const { name } = z.object({ name: z.string().min(1).max(32) }).parse(payload);
    await updateConfig((config) => {
      if (!config.roots.some((root) => root.name === name)) throw new Error(`/${name} is not an approved folder`);
      return {
        ...config,
        roots: config.roots.filter((r) => r.name !== name)
      };
    });
    forgetWorkspaceRoot(name);
    logInfo(`removed folder /${name}`);
    return buildState();
  });

  handle('roots:rename', async (payload) => {
    const { name, newName } = renameRoot.parse(payload);
    if (RESERVED_ROOT_NAMES.has(newName)) {
      throw new SandboxError(`/${newName} is reserved by ParadigmEve and cannot be used as a folder name`);
    }
    await updateConfig((config) => {
      if (!config.roots.some((root) => root.name === name)) throw new Error(`/${name} is not an approved folder`);
      if (config.roots.some((r) => r.name !== name && r.name === newName)) {
        throw new Error(`/${newName} is already used`);
      }
      return {
        ...config,
        roots: config.roots.map((r) => (r.name === name ? { ...r, name: newName } : r))
      };
    });
    renameWorkspaceRoot(name, newName);
    return buildState();
  });

  /**
   * Stores one of the defined provider keys by name.
   *
   * The name is an enum rather than a string, so the renderer can choose *which* credential
   * it is writing but cannot name a slot nobody defined — and the value still only ever
   * travels inwards. Nothing reads a key back out over IPC; the state carries a boolean.
   */
  handle('secret:set', async (payload) => {
    const { value, key } = z
      .object({
        value: z.string().max(500),
        key: z.enum(['openaiApiKey', 'openRouterApiKey', 'customProviderApiKey', 'ollamaApiKey', 'antigravityGeminiApiKey', 'anthropicApiKey', 'transcriptionGroqApiKey']).default('openaiApiKey')
      })
      .parse(payload);
    if (!(await isEncryptionAvailable())) {
      throw new Error('Secure OS credential storage is unavailable, so the key cannot be stored safely.');
    }
    const finishAuthorizationChange = key === 'antigravityGeminiApiKey' ? beginGeminiAuthorizationChange() : null;
    try { await setSecret(key, value); }
    finally { finishAuthorizationChange?.(); }
    // Cloud transcription is only ever on while its key exists. Removing the key turns it off in
    // the same step, so no later job can find Cloud enabled and fail (or worse, retry elsewhere).
    if (value.trim() === '' && transcriptionCloudKeyRemoved(getConfig().transcription ?? DEFAULT_TRANSCRIPTION_SETTINGS, key)) {
      await updateConfig((latest) => {
        const transcription = cloneTranscriptionSettings(latest.transcription ?? DEFAULT_TRANSCRIPTION_SETTINGS);
        transcription.cloud.enabled = false;
        return { ...latest, transcription };
      });
    }
    const activeGoalKey = getConfig().goal.provider.kind === 'custom' ? 'customProviderApiKey' : 'openRouterApiKey';
    if (key === activeGoalKey) retireGoalDrafts();
    if (key === 'antigravityGeminiApiKey') clearGeminiCatalogCache();
    const what = key === 'openRouterApiKey' ? 'openrouter key' : key === 'customProviderApiKey' ? 'custom provider key' : key === 'ollamaApiKey' ? 'ollama key' : key === 'antigravityGeminiApiKey' ? 'antigravity key' : key === 'anthropicApiKey' ? 'anthropic key' : key === 'transcriptionGroqApiKey' ? 'transcription key' : 'api key';
    logInfo(value.trim() === '' ? `${what} cleared` : `${what} stored`);
    return buildState();
  });
  handle('openrouter:verifyKey', async () => {
    await verifyOpenRouterKey();
    return true;
  });

  /**
   * Transcription avenues have a single writer: this handler. No other surface edits them, so
   * the settings form sends the whole section and this boundary validates it as one unit
   * (integers, unique priorities among enabled avenues, Cloud only with a stored key).
   */
  handle('transcription:save', async (payload) => {
    const avenue = z.object({
      enabled: z.boolean(),
      priority: z.number().int().min(TRANSCRIPTION_PRIORITY_MIN).max(TRANSCRIPTION_PRIORITY_MAX)
    }).strict();
    const { settings } = z.object({
      settings: z.object({
        gpu: avenue,
        local: avenue,
        cloud: avenue.extend({ provider: z.enum(TRANSCRIPTION_CLOUD_PROVIDERS) }).strict()
      }).strict()
    }).strict().parse(payload);
    // GPU can only be switched on after the engine's compute probe has proven a usable device.
    const gpu = settings.gpu.enabled ? await probeTranscriptionGpu(transcriptionEngineRoot()) : transcriptionGpuCapability();
    const issue = transcriptionSettingsIssue(settings, await hasSecret('transcriptionGroqApiKey'), await hasSecret('openaiApiKey'),
      gpu.status === 'usable');
    if (issue) throw new Error(issue);
    await updateConfig((latest) => ({ ...latest, transcription: cloneTranscriptionSettings(settings) }));
    logInfo(`transcription order saved: ${TRANSCRIPTION_AVENUES.filter((id) => settings[id].enabled)
      .sort((a, b) => settings[a].priority - settings[b].priority).join(' > ')}`);
    return buildState();
  });

  // The file picker is the authority for the selected recording. Neither its native path nor
  // the model/runtime credentials are ever returned to the renderer.
  handle('transcription:startFile', async payload => {
    const { sessionId } = z.object({ sessionId: z.string().min(8).max(64).nullable() }).strict().parse(payload);
    if (sessionId && !await getSession(sessionId)) throw new Error('The selected conversation is unavailable.');
    logInfo('native picker opened by renderer: transcription:startFile');
    const selection = await dialog.showOpenDialog({
      title: 'Transcribe recording', properties: ['openFile'],
      filters: [{ name: 'Audio and video', extensions: ['wav', 'mp3', 'm4a', 'mp4', 'mov', 'mkv', 'webm', 'ogg', 'flac', 'aac'] }]
    });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const file = selection.filePaths[0];
    const engineRoot = transcriptionEngineRoot();
    const job = await startTranscriptionJob({ audioPath: file, engineRoot,
      outputRoot: join(app.getPath('userData'), 'transcriptions') });
    if (sessionId) {
      // Keep archive ownership in main and store the result with the established session
      // asset/event writer. A finished transcript is saved independently of renderer lifetime.
      const watch = setInterval(() => {
        void (async () => {
          const status = getTranscriptionJob(job.id);
          if (!status || status.state === 'running') return;
          clearInterval(watch);
          if (status.state !== 'completed' || !status.transcript) return;
          const bytes = Buffer.from(JSON.stringify(status.transcript, null, 2), 'utf8');
          const asset = await writeAsset(sessionId, bytes, 'application/json');
          const attachmentId = randomUUID();
          const name = `Transcript - ${(file.split(/[\\/]/).pop() ?? 'recording').replace(/[^\w. -]/g, '_')}.json`;
          const segments = (status.transcript as { segments?: unknown[] }).segments;
          const summary = `Eve generated transcript · ${status.provider ?? status.avenue ?? 'unknown'} · ${Array.isArray(segments) ? segments.length : 0} speaker-labelled segments · ${name}`;
          await appendEvent(sessionId, {
            time: Date.now(), source: 'app', kind: 'user_message',
            messageId: `transcription:${job.id}`,
            message: { text: summary, chars: summary.length, truncated: false },
            attachments: [{ id: attachmentId, name, size: bytes.length, mimeType: 'application/json' }],
            archivedAttachments: [{ attachmentId, asset }]
          });
        })().catch(error => logWarn(`Could not archive transcription job ${job.id}: ${(error as Error).message}`));
      }, 1500);
      watch.unref?.();
    }
    return { id: job.id, name: file.split(/[\\/]/).pop() ?? 'Recording' };
  });
  // Re-run the GPU compute probe (Settings opens it). Returns state with the fresh capability.
  handle('transcription:gpuProbe', async () => {
    await probeTranscriptionGpu(transcriptionEngineRoot(), true);
    return buildState();
  });

  handle('transcription:status', async payload => {
    const { id } = z.object({ id: z.string().uuid() }).strict().parse(payload);
    return getTranscriptionJob(id);
  });
  handle('transcription:cancel', async payload => {
    const { id } = z.object({ id: z.string().uuid() }).strict().parse(payload);
    return cancelTranscriptionJob(id);
  });

  /**
   * The OpenRouter catalogue, newest first, one page at a time.
   *
   * Fetched here rather than in the renderer for the same reason every other network call
   * is: the key that authorises it never crosses this boundary. The page size is the
   * module's own, so the renderer cannot ask for the whole catalogue in one call.
   */
  handle('goal:models', async (payload) => {
    const { offset } = z.object({ offset: z.number().int().min(0).max(2000).default(0) }).parse(payload ?? {});
    return listGoalModels(offset, MODEL_PAGE_SIZE);
  });

  handle('binary:pick', async () => {
    const window = getWindow();
    if (!window) throw new Error('No window');
    logInfo('native picker opened by renderer: binary:pick');
    const result = await dialog.showOpenDialog(window, {
      title: 'Select the tunnel executable',
      properties: ['openFile'],
      ...(process.platform === 'win32' ? { filters: [{ name: 'Programs', extensions: ['exe'] }] } : {})
    });
    if (result.canceled || !result.filePaths[0]) return buildState();
    await updateConfig((config) => ({
      ...config,
      tunnel: { ...config.tunnel, binaryPath: result.filePaths[0]! }
    }));
    // This is a Core transport setting just like changing the method/tunnel id in the form.
    // Apply it immediately when connected rather than saving a path the running child never
    // uses until some unrelated future reconnect.
    await applySettings();
    return buildState();
  });

  handle('connection:connect', async () => {
    await connect();
    return buildState();
  });

  handle('connection:disconnect', async () => {
    await disconnect();
    return buildState();
  });

  handle('diagnostics:run', async () => {
    const report = await runDiagnostics();
    const win = getWindow();
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed() && typeof app.getAppMetrics === 'function') {
      const pid = win.webContents.getOSProcessId();
      const metric = app.getAppMetrics().find(row => row.pid === pid);
      if (metric) report.checks.push({ name: 'Renderer', status: 'pass', ok: true,
        detail: `PID ${pid} | CPU ${metric.cpu.percentCPUUsage.toFixed(1)}% | ${Math.round(metric.memory.workingSetSize / 1024)} MiB | ${win.isVisible() ? 'visible' : 'hidden'}` });
    }
    return report;
  });
  handle('desktop:requestAccessibility', async () => {
    await refreshMacOSDesktopAccess({ promptAccessibility: true });
    return buildState();
  });

  handle('log:get', async () => getLog());
  handle('log:desktopTiming', async payload => {
    const { enabled } = z.object({ enabled: z.boolean() }).strict().parse(payload);
    await updateConfig(config => ({ ...config, ui: { ...config.ui, desktopTimingLogs: enabled } }));
    return buildState();
  });
  handle('log:text', async () => formatLogForClipboard());
  handle('log:json', async () => formatLogAsJson());
  handle('clipboard:write', async (payload) => {
    const { text } = z.object({ text: z.string().max(1_000_000) }).parse(payload);
    clipboard.writeText(text);
    return true;
  });

  // The Install button. The renderer decides nothing about what is installed - it cannot
  // name a file, a version or a path - it only says "now", and only a staged, digest-checked
  // artifact makes that mean anything. The quit is what applies it, at the end of the same
  // shutdown sequence every other quit runs; refusing here is how a press with nothing staged
  // avoids closing the app for no reason.
  handle('update:install', async () => {
    if (!markInstallOnQuit()) throw new Error('There is no downloaded update to install yet');
    logInfo('update: install requested; quitting to hand the update over');
    quitToInstall();
    return true;
  });

  handle('link:open', async (payload) => {
    const { url } = z.object({ url: z.string().max(8192) }).parse(payload);
    // Native Settings deep links are explicitly allowlisted actions, not web pages.
    if (ALLOWED_LINKS.has(url)) {
      await shell.openExternal(url);
      return true;
    }
    if (!safeExternalLink(url)) throw new Error('That link is not allowed');
    await openEveWebLink(url);
    return true;
  });

  // ------------------------------------------------------------- sessions

  handle('sessions:storage', async payload => {
    const { id } = z.object({ id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i) }).parse(payload);
    return sessionStorage(id);
  });
  handle('sessions:list', async (payload) => {
    const { cursor, limit, query } = z
      .object({
        query: z.string().max(400).optional(),
        cursor: z
          .object({
            updatedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
            id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i)
          })
          .optional(),
        // Keep one renderer payload small even when the store can index much more history.
        limit: z.number().int().min(1).max(60).optional()
      })
      .parse(payload ?? {});
    const config = getConfig();
    await listInputs(); // Restore exact helper origins before the first sidebar page.
    const page = await listSessionPage({ cursor, query, limit: limit ?? 60 });
    // Older recordings omitted worker origins' parent IDs. The broker's exact
    // retained owner can repair that presentation without reviving a worker or
    // guessing from reusable names such as worker-1.
    const parents = new Map<string, ReturnType<typeof findSessionByConversation>>();
    const sessions = await Promise.all(page.sessions.map(async (summary) => {
      if (summary.origin?.kind !== 'worker' || summary.origin.fromSessionId || !summary.conversationId) return summary;
      const prime = primeForOwnedConversation(summary.conversationId);
      if (!prime || prime === summary.conversationId) return summary;
      if (!parents.has(prime)) parents.set(prime, findSessionByConversation(prime, { requireUnique: true }));
      const parent = await parents.get(prime);
      return parent && parent.id !== summary.id ? { ...summary, origin: { ...summary.origin, fromSessionId: parent.id } } : summary;
    }));
    return {
      sessions: sessions.map(summary => {
        const activityExpiresAt = sessionActivityExpiresAt(summary);
        return activityExpiresAt === undefined ? summary : { ...summary, activityExpiresAt };
      }),
      total: page.total,
      nextCursor: page.nextCursor,
      activeId: activeSessionId(),
      // Live policy, not session history: a block is keyed by ChatGPT conversation and does
      // not belong in any session's meta.json. It rides the list for the same reason
      // `activeId` and `pressure` do — one paint, one round trip.
      blocked: blockedChatIds(),
      pressure: sessions.map((summary) => ({
        id: summary.id,
        // Pressure belongs to the currently attached ChatGPT context. `estimatedTokens` is
        // deliberately lifetime history and therefore never resets across Compact & Resume;
        // using it here made a fresh B look fuller than the A it had just replaced.
        ...tokenPressure(summary.contextTokens, config.sessions.advisoryTokens, config.sessions.limitTokens)
      }))
    };
  });

  handle('sessions:image', async (payload) => {
    const { id, assetId } = z.object({ id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i), assetId: z.string().max(100).regex(/^[a-f0-9]{8,64}\.(?:bin|png|jpg)$/) }).parse(payload);
    return recordedInputImage(id, assetId);
  });
  handle('sessions:imageThumbnail', async (payload) => {
    const { id, assetId } = z.object({ id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i), assetId: z.string().max(100).regex(/^[a-f0-9]{8,64}\.(?:bin|png|jpg)$/) }).parse(payload);
    return recordedInputImageThumbnail(id, assetId);
  });
  // Find in chat: every message of one chat holding a phrase, read from the whole recording.
  handle('sessions:find', async (payload) => {
    const { id, query } = sessionIdArg.extend({ query: z.string().max(200) }).strict().parse(payload);
    return findInSession(id, query);
  });
  handle('sessions:events', async (payload) => {
    const { id, from, before, limit } = z
      .object({
        id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i),
        from: z.number().int().min(0).max(10_000_000).optional(),
        before: z.number().int().min(1).max(10_000_000).optional(),
        limit: z.number().int().min(1).max(1000).optional()
      })
      .parse(payload);
    const summary = await getSession(id);
    if (!summary) throw new Error('Session not found');
    // The renderer draws a timeline, not the whole log: the tail is what matters and
    // the rest stays one click away rather than being pushed over IPC every refresh.
    // The renderer never paints more than 160 rows. Sending nearly twice that on every first
    // load was pure cloning/IPC work; later refreshes use the sequence cursor below.
    const cap = limit ?? 160;
    if (from === undefined) {
      const events = await readRecentEvents(id, cap, { before });
      const nextFrom = events.reduce((cursor, event) => Math.max(cursor, event.seq + 1), 0);
      return { summary, events, total: summary.events, nextFrom };
    }
    const events = await readEvents(id, { from, limit: cap });
    const nextFrom = events.reduce((cursor, event) => Math.max(cursor, event.seq + 1), from);
    return { summary, events, total: summary.events, nextFrom };
  });

  const stageFiles = async (sources: AttachmentSource[]) => {
    const retained = new Set((await listInputs()).filter(row => !['sent', 'failed', 'cancelled'].includes(row.state)).flatMap(row => row.attachments?.map(file => file.id) ?? []));
    const result = [];
    for (const source of sources) result.push(await stageInputAttachment(source, retained));
    return result;
  };
  handle('sessions:files', async () => {
    logInfo('native picker opened by renderer: sessions:files');
    const chosen = await dialog.showOpenDialog({ title: 'Attach files', properties: ['openFile', 'multiSelections'] });
    if (chosen.canceled) return [];
    if (chosen.filePaths.length > 20) throw new Error('Attach up to 20 files per message');
    return stageFiles(chosen.filePaths);
  });
  handle('sessions:dropFiles', async payload => {
    const { files } = z.object({ files: z.array(z.union([
      z.string().min(1).max(32768),
      z.object({ name: z.string().min(1).max(255), bytes: z.instanceof(Uint8Array).refine(bytes => bytes.byteLength > 0 && bytes.byteLength <= 12 * 1024 * 1024) }).strict()
    ])).min(1).max(20) }).strict().parse(payload);
    return stageFiles(files);
  });
  handle('sessions:attachText', async payload => {
    const { text } = z.object({ text: z.string().min(1).max(4 * 1024 * 1024) }).parse(payload);
    return (await stageFiles([{ text }]))[0]!;
  });
  // ---- Ollama as a chat provider. The chat owns its history; these only read or gate it.
  handle('ollama:models', async () => {
    const endpoint = resolveOllamaEndpoint();
    const models = await listOllamaModels();
    if (endpoint !== resolveOllamaEndpoint()) throw new Error('Ollama endpoint changed. Refresh models.');
    const ollamaEndpoint = remoteOllamaEndpoint(endpoint);
    return models.map((model) => ({ ...model, ...(ollamaEndpoint ? { ollamaEndpoint } : {}), route: model.cloud ? 'ollama-cloud' as const : providerRoute({ id: 'ollama', model: model.id }) }));
  });
  handle('llamacpp:models', async () => listLlamaCppModels());
  // ---- OpenRouter as a chat provider: its public catalog, and whether the shared key is stored.
  handle('openrouter:models', async () => {
    const [models, key] = await Promise.all([listOpenRouterModels(), openRouterKey()]);
    return { models: models.map((model) => ({ ...model, route: 'openrouter' as const })), hasKey: Boolean(key?.trim()) };
  });
  handle('copilot:models', async () => {
    await ensureCopilotGateway();
    return listCopilotModels();
  });
  handle('copilot:health', async () => {
    await ensureCopilotGateway();
    return copilotHealth();
  });
  // Token endpoint and headless profile only. It reaches a running gateway and never starts one,
  // so a passive check in the chat may use it; the Edge window stays `copilot:authorize`.
  handle('copilot:renew', async () => (await renewCopilotAuth()).state);
  // Configuration may display authorization status without implicitly launching Copilot.
  handle('copilot:peek', async () => copilotHealth().catch(() => null));
  handle('copilot:authorize', async () => {
    // Every Eve Copilot entry point uses the same gateway-owned Microsoft Edge
    // profile, never the selected ChatGPT browser or a personal browser session.
    await authorizeCopilotGateway();
    return true;
  });
  handle('gemini:status', async () => geminiStatus());
  handle('gemini:models', async (payload) => {
    const parsed = z.object({ force: z.boolean().optional() }).strict().optional().parse(payload);
    return listGeminiModels({ force: parsed?.force === true });
  });
  handle('gemini:login', async () => loginGeminiOAuth());
  handle('gemini:logout', async () => signOutGeminiOAuth());
  handle('gemini:setAuthMode', async (payload) => {
    const { authMode } = z.object({ authMode: z.enum(['oauth-personal', 'gemini-api-key']) }).strict().parse(payload);
    return setGeminiAuthMode(authMode);
  });
  handle('gemini:installCli', async () => launchGeminiCliInstaller());
  handle('sessions:providerPreview', async (payload) => {
    const { id, provider, traceId } = sessionIdArg.extend({
      provider: z.object({
        id: z.enum(['ollama', 'llamacpp', 'openrouter', 'copilot', 'gemini']),
        model: z.string().trim().min(1).max(160),
        ollamaEndpoint: z.string().max(2048).optional(),
        transport: z.enum(['browser', 'gateway']).optional()
      }).strict().nullable(),
      traceId: z.string().uuid().optional()
    }).parse(payload);
    return traceProviderSwitch(traceId ?? randomUUID(), 'preview', async () => {
      const session = await getOpenSession(id);
      markProviderSwitch('getSession');
      if (!session) throw new Error('This chat no longer exists');
      return providerSwitchPreview(id, provider, session.localOnly === true, session.providerAuthorizations ?? []);
    });
  });
  handle('sessions:setLocalOnly', async (payload) => {
    const { id, localOnly } = sessionIdArg.extend({ localOnly: z.boolean() }).parse(payload);
    await setSessionLocalOnly(id, localOnly);
    logInfo(`session ${id}: local only ${localOnly ? 'on' : 'off'}`);
    return getSession(id);
  });
  handle('sessions:stopTurn', async payload => {
    const { id, expectedTurnId } = sessionIdArg.extend({ expectedTurnId: z.string().min(1).max(256) }).parse(payload);
    return stopSessionTurn(id, expectedTurnId);
  });
  handle('sessions:releaseFinish', async (payload) => {
    const { id, expectedTurnId } = sessionIdArg.extend({ expectedTurnId: z.string().min(1).max(256) }).parse(payload);
    await sessionControlsFor(id);
    await releaseSessionFinish(id, expectedTurnId);
    return sessionControlsFor(id);
  });
  handle('sessions:generateFinishGoal', async payload => {
    const { id, expectedTurnId } = sessionIdArg.extend({ expectedTurnId: z.string().min(1).max(256) }).parse(payload);
    return requestSessionFinishGoal(id, expectedTurnId);
  });
  handle('chatModels:get', async () => getChatModels());
  handle('browser:preferences', async (payload) => requestBrowserPreferences(payload));
  // A model-picker open or Reload is a catalog read, not consent to launch Chrome.
  // Explicit browser and Guided setup actions own browser creation separately.
  handle('chatModels:request', async () => startChatModelDiscovery(false, true));
  // Reading the Agents & Automation model controls never authorizes opening or navigating
  // ChatGPT. Wake only an eligible already-connected Companion document.
  handle('chatModels:refreshPassive', async () => startChatModelDiscovery(false, true));
  handle('sessions:controls', async (payload) => sessionControlsFor(sessionIdArg.parse(payload).id));
  handle('sessions:automation', async (payload) => {
    const { id, automation } = sessionIdArg.extend({ automation: z.enum(['off', 'goal', 'loop']) }).parse(payload);
    return setSessionAutomation(id, automation);
  });
  handle('sessions:objective', async (payload) => {
    const { id, text, mode } = sessionIdArg.extend({ text: z.string().max(16000), mode: z.enum(['goal', 'loop']) }).parse(payload);
    return setSessionObjective(id, text, mode);
  });
  handle('sessions:compact', async (payload) => {
    const { id, focus } = sessionIdArg.extend({ focus: z.string().trim().min(1).max(2000).optional() }).strict().parse(payload);
    return compactSession(id, focus);
  });
  handle('sessions:resumeFromHandoff', async (payload) => {
    const input = sessionIdArg.extend({ handoffId: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i) }).strict().parse(payload);
    return resumeFromSavedSummary(input.id, input.handoffId);
  });
  handle('sessions:cancelCompaction', async (payload) => cancelSessionCompaction(sessionIdArg.parse(payload).id));
  handle('sessions:plan', async (payload) => {
    const { text, backend, requestId } = z.object({ text: z.string().trim().min(1).max(16000), backend: z.enum(['api', 'chatgpt']), requestId: z.string().uuid().optional() }).parse(payload);
    const publish = (progress: import('../shared/task-progress.js').TaskProgressUpdate) => {
      const target = getWindow();
      if (requestId && target && !target.isDestroyed()) target.webContents.send('task:progress', { requestId, ...progress });
    };
    return runTaskRequest(requestId ?? randomUUID(), JSON.stringify(['plan', text, backend]), signal => draftTaskPlan(text, backend, publish, signal), publish);
  });
  handle('sessions:send', async (payload) => {
    const input = inputArgs.parse(payload);
    const intent=z.object({echoDraftId:z.string().uuid().optional(),teamworkIntent:z.object({conversationId:z.string().min(1).max(240),expected:teamworkConsentEpoch}).strict().optional()}).parse(payload);
    if(intent.echoDraftId && (!input.sessionId || intent.echoDraftId!==input.id || input.stages?.length || input.images?.length ||
      input.attachments?.length || input.provider || input.providerConsent || input.mode==='finish'))
      throw new Error('ECHO_PRIME_DRAFT_CHANGED');
    return traceProviderSwitch(input.id, 'send', async () => {
    // Authored template references may select their existing project integration. A selected
    // Thread may do the same only when its durable id is already the exact Thread bound into the
    // Expenses project; arbitrary Thread context still grants no project/filesystem authority.
    const session = input.sessionId ? await getOpenSession(input.sessionId) : null;
    markProviderSwitch('getSession');
    const project = await resolveExpensesProject(input.text, session?.projectId ?? input.projectId, input.contextQuiltId);
    markProviderSwitch('resolveExpensesProject');
    if (project && !input.sessionId) input.projectId = project.id;
    if (project && input.sessionId && session?.projectId !== project.id) throw new Error('Open a new chat with the Expenses Thread to use its local project');
    // Plain #expenses in a fresh, otherwise unbound chat binds the one canonical Expenses project so
    // the chat can answer from the ledger. It never activates the %expenses Thread prompt, never
    // rebinds an existing chat, and abstains when a real #expenses Quilt shadows the alias or the
    // project is ambiguous/invalid. Mutation authority stays with the expenses tool's own checks.
    if (!project && !input.sessionId && !input.projectId) {
      const data = await resolveExpensesDataProject(input.text).catch(() => null);
      if (data) input.projectId = data.id;
    }
    await validateInputImages(input.images ?? []);
    markProviderSwitch('validateInputImages');
    await admitChatProvider(input, session);
    markProviderSwitch('admitChatProvider');
    const echo=intent.echoDraftId ? await echoPrime.accept(intent.echoDraftId,input.text,input.sessionId!) : null;
    const task=intent.teamworkIntent;
    const entry=await sendDesktopInput(input,echo?async conversationId=>conversationId===echo.conversationId && await echo.current():undefined,
      task?row=>beginDesktopTeamwork(row,task,id=>reserveEchoInput(join(app.getPath('userData'),'state','teamwork-turns'),id)):undefined);
    return task?{...entry,teamwork:entry.teamworkAdmission??{blocker:'TEAMWORK_INPUT_ALREADY_SUBMITTED'}}:entry;
    });
  },true);
  // Renderer-side boundaries of the same provider-switch trace (fire-and-forget, bounded).
  handle('diagnostics:providerSwitchMark', async (payload) => {
    const { id, step, ms } = z.object({ id: z.string().uuid(), step: z.string().regex(/^[a-z:-]{1,40}$/), ms: z.number().finite().min(0).max(3_600_000) }).strict().parse(payload);
    logRendererProviderSwitchMark(id, step, ms);
    return true;
  });
  handle('sessions:outbox', async () => (await listInputs()).filter((row) => row.purpose !== 'decision' && row.purpose !== 'attention' && row.purpose !== 'schedule'));
  handle('sessions:reorderInputs', async (payload) => {
    const { sessionId, ids } = z.object({ sessionId: z.string().min(8).max(64), ids: z.array(z.string().uuid()).min(1).max(10000) }).parse(payload);
    return reorderQueuedInputs(sessionId, ids);
  });
  handle('sessions:retryBrowser', async (payload) => retryQueuedInputBrowser(z.object({ id: z.string().uuid() }).parse(payload).id));
  handle('sessions:forceSend', async (payload) => forceSendDesktopInput(z.object({ id: z.string().uuid() }).parse(payload).id));
  handle('sessions:pausedHelpers', async () => pausedBrowserHelpers());
  handle('sessions:retryHelper', async (payload) => {
    const { id, sourceSessionId } = z.object({ id: z.string().uuid(), sourceSessionId: z.string().min(8).max(64) }).parse(payload);
    return retryGoalBrowserHelper(sourceSessionId, id);
  });
  handle('sessions:editInput', async (payload) => { const { id, text, afterTurn } = z.object({ id: z.string().uuid(), text: z.string().trim().min(1).max(16000), afterTurn: z.boolean().optional() }).parse(payload); return editQueuedInput(id, text, afterTurn); });
  handle('sessions:cancelInput', async (payload) => cancelDesktopInput(z.object({ id: z.string().uuid() }).parse(payload).id,true));
  handle('sessions:inputAutomation', async payload => {
    const { id, mode } = z.object({ id: z.string().uuid(), mode: z.enum(['off', 'goal', 'loop']) }).parse(payload);
    return setInputAutomation(id, mode);
  });
  handle('window:getZoom', async () => (getWindow()?.webContents.getZoomFactor() ?? UI_BASE_ZOOM) / UI_BASE_ZOOM);
  handle('window:zoom', async (payload) => {
    const { factor } = z.object({ factor: z.number().min(0.75).max(1.5) }).parse(payload);
    getWindow()?.webContents.setZoomFactor(factor * UI_BASE_ZOOM);
    return factor;
  });

  handle('sessions:openChat', async (payload) => {
    const { id } = sessionIdArg.parse(payload);
    const summary = await getSession(id);
    const conversationId = summary?.conversationId;
    if (!conversationId || !/^[0-9a-z-]{8,64}$/i.test(conversationId)) {
      throw new Error('This session has no valid ChatGPT conversation');
    }
    await openParadigmEveChromeProfile(chatUrl(conversationId));
    return true;
  });

  /**
   * Blocks or releases the ChatGPT conversation this session is attached to.
   *
   * The renderer names a session, never a conversation, for the same reason `sessions:openChat`
   * does: the stored conversation id is re-read and validated here, so a renderer-supplied id
   * can neither invent a conversation nor block one it is not looking at. A session with no
   * conversation has no rogue turn to stop and is refused rather than silently ignored.
   */
  handle('sessions:block', async (payload) => {
    const { id, blocked } = z
      .object({ id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i), blocked: z.boolean() })
      .parse(payload);
    const summary = await getSession(id);
    const conversationId = summary?.conversationId;
    if (!conversationId || !/^[0-9a-z-]{8,64}$/i.test(conversationId)) {
      throw new Error('This session has no valid ChatGPT conversation');
    }
    setChatBlocked(conversationId, blocked);
    refreshPetOverlayActivities();
    try {
      await reconcileAutomaticCompactionPolicy(conversationId, id);
    } catch (error) {
      logWarn(`conversation ${conversationId} automatic compaction did not fully reconcile after ${blocked ? 'Block' : 'Release'} — ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    logInfo(
      blocked
        ? `conversation ${conversationId} blocked; its tool calls are refused until it is released`
        : `conversation ${conversationId} released; its tool calls run again`
    );
    // A blocked worker chat frees its swarm slot now, not on the next 30-second pass: the
    // user pressing Block on a worker is usually about to start something in its place.
    if (blocked) await sweepStaleSwarm().catch(() => undefined);
    return blockedChatIds();
  });

  handle('sessions:delete', async (payload) => {
    const { id } = sessionIdArg.parse(payload);
    // Detach first. The recorder maps live ChatGPT conversations to session ids, so
    // deleting the folder underneath a live one left it appending to a session that no
    // longer existed — the events went to a resurrected half-session with no summary.
    // Forgetting the mapping makes the next observation open a fresh session instead.
    const detached = forgetSession(id);
    // Release first. The block button lives on this row, so a block left behind by the row's
    // deletion would refuse that conversation's tools with nothing left in the app that could
    // ever release it.
    const summary = await getSession(id);
    if (summary?.conversationId) setChatBlocked(summary.conversationId, false);
    const deletedConversationId = summary?.conversationId ?? null;
    if (deletedConversationId && deletedConversationId === currentAgentConversationId()) {
      // Deleting the one Eve/Eva conversation is an explicit owner retirement. Clear that exact
      // identity durably before deleting its local history so the New Chat row becomes the only
      // replacement claim surface. Historical broker families are not promoted in its place.
      await clearAgentConversation(deletedConversationId);
    }
    await deleteSession(id);
    if (archiveRuntime) await archiveRuntime.retireSession(id);
    // Its still-queued messages can never be delivered now; cancel them instead of leaving every
    // browser poll to re-read a session that no longer exists. They are never resent.
    const cancelled = await cancelDeletedSessionInputs(id);
    logInfo(
      (detached.length > 0
        ? `session ${id} deleted; ${detached.length} live conversation(s) will start a new session`
        : `session ${id} deleted`) + (cancelled ? `; ${cancelled} queued message(s) cancelled, not sent` : '')
    );
    return true;
  });

  handle('handoff:get', async (payload) => {
    const { id, handoffId } = z
      .object({
        id: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i),
        handoffId: z.string().min(8).max(64).regex(/^[0-9a-z-]+$/i).optional()
      })
      .parse(payload);
    if (handoffId) return readHandoff(id, handoffId);
    const summary = await getSession(id);
    return summary?.lastHandoffId ? readHandoff(id, summary.lastHandoffId) : null;
  });

  // ---------------------------------------------------------------- bridge

  handle('bridge:unpair', async () => {
    await unpair();
    return buildState();
  });

  /**
   * Opens the folder Chrome should load the extension from.
   *
   * The renderer never learns the path unless it asks for it here, and all it can do
   * with the answer is show it; the open itself happens in the main process against a
   * path the renderer did not choose.
   */
  handle('bridge:openExtensionFolder', async () => {
    const dir = extensionDir();
    if (!dir) {
      throw new Error(
        'The extension folder is missing from this installation. Reinstall the app, or use the extension/ folder from the source checkout.'
      );
    }
    const error = await shell.openPath(dir);
    if (error) throw new Error(`Could not open the extension folder: ${error}`);
    return dir;
  });

  handle('bridge:extensionPath', async () => extensionDir());

  handle('browser:openCompanionTab', async () => {
    if (browserExtensionRequired(getConfig())) {
      const port = await startBridge();
      if (port === null) throw new Error('The ParadigmEve browser connection could not be started.');
    }
    // This is the explicit fresh-tab action. Chrome's single-instance handoff for the dedicated
    // setup profile opens the URL in that profile's existing window when it is already running.
    await openParadigmEveChromeProfile();
    return buildState();
  });

  handle('browser:restoreCompanion', async () => {
    if (browserExtensionRequired(getConfig())) {
      const port = await startBridge();
      if (port === null) throw new Error('The ParadigmEve browser connection could not be started.');
    }
    await restoreParadigmEveBrowser(browserChatTabOpen);
    return buildState();
  });

  // ------------------------------------------------------ guided first-run setup
  // The renderer can start/stop the flow and observe its stage, but never receives the tunnel
  // API key. The setup browser returns that secret only to this main-process owner, which stores
  // it through the same encrypted secret path as the ordinary Settings form.
  handle('setup:status', async () => setupAssistantSnapshot());
  handle('setup:complete', async () => {
    if (!await promoteOnboardingIfReady()) {
      throw new Error('ParadigmEve setup is not fully verified yet. Finish the current setup step and try again.');
    }
    return buildState();
  });
  handle('setup:completeCopilot', async (payload) => {
    const { model } = z.object({ model: z.string().trim().min(1).max(160) }).strict().parse(payload);
    const health = await copilotHealth();
    if (!health.authenticated) throw new Error('Copilot gateway has no usable signed-in session. Finish Microsoft sign-in first.');
    const models = await listCopilotModels();
    if (!models.some((entry) => entry.id === model)) {
      throw new Error('The selected Copilot model is not advertised by this gateway account.');
    }
    // Separate onboarding authority from the ChatGPT tunnel: this is an explicit
    // user-selected, gateway-backed first run, never inferred from a background probe.
    await updateConfig((config) => ({
      ...config,
      onboarding: { complete: true, provider: 'copilot', model }
    }));
    return buildState();
  });
  handle('setup:completeOpenRouter', async (payload) => {
    const { model } = z.object({ model: z.string().trim().min(1).max(160) }).strict().parse(payload);
    if (!getConfig().sessions.record) {
      throw new Error('Enable local session recording before starting a direct OpenRouter chat.');
    }
    await verifyOpenRouterKey();
    const models = await listOpenRouterModels();
    if (!models.some((entry) => entry.id === model)) {
      throw new Error('This model is not in the current OpenRouter catalog. Choose another model and retry.');
    }
    await updateConfig((config) => ({
      ...config,
      onboarding: { complete: true, provider: 'openrouter', model }
    }));
    return buildState();
  });
  handle('setup:completeGemini', async (payload) => {
    const { model, reasoningEffort } = z.object({
      model: z.string().trim().min(1).max(160),
      reasoningEffort: z.enum(GEMINI_EFFORT_STEPS).nullable().optional()
    }).strict().parse(payload);
    if (getConfig().roots.length === 0) {
      throw new Error('Choose at least one approved folder before completing Gemini setup.');
    }
    const status = await geminiStatus();
    if (!status.cliVerified) {
      throw new Error('The official Google Antigravity CLI is not verified yet.');
    }
    if (!status.oauthSignedIn && !status.hasKey) {
      throw new Error('Sign in with Google or add a Gemini API key before completing Gemini setup.');
    }
    const catalog = await listGeminiModels();
    const chosen = catalog.models.find((entry) => entry.id === model);
    if (!chosen) {
      throw new Error('The selected Gemini model is not advertised by this Antigravity CLI.');
    }
    if (reasoningEffort && !chosen.efforts.includes(reasoningEffort)) {
      throw new Error('The selected Gemini thinking effort is not supported for this model.');
    }
    await updateConfig((config) => ({
      ...config,
      onboarding: {
        complete: true,
        provider: 'gemini',
        model,
        ...(reasoningEffort ? { reasoningEffort } : {})
      }
    }));
    return buildState();
  });
  handle('setup:openLink', async (payload) => {
    const { url } = z.object({ url: z.string().max(8192) }).parse(payload);
    if (!setupAssistantSnapshot().running) {
      throw new Error('Start the GPT Guided setup first before opening its browser links.');
    }
    await openSetupAssistantLink(url);
    return true;
  });
  handle('setup:showConnectorIcon', async () => {
    const icon = connectorIconPath();
    if (!icon) throw new Error('The ParadigmEve connector icon is missing. Reinstall ParadigmEve.');
    shell.showItemInFolder(icon);
    return true;
  });
  handle('setup:start', async payload => {
    const { language, automatic } = z.object({ language: z.enum(['en', 'sv-SE', 'es-419']).default('en'), automatic: z.boolean().default(false) }).strict().parse(payload ?? {});
    if (!setupTask && !setupAssistantSnapshot().running) {
      const core = surfaceDefinition('core', getConfig().mcp?.connectorName ?? DEFAULT_CORE_CONNECTOR_NAME);
      const icon = connectorIconPath() ?? '';
      let bridgeStartedForSetup = false;
      const task = startSetupAssistant({
        coreConnectorName: core.connectorName,
        coreConnectorDescription: core.description,
        connectorIconPath: icon,
        browser: getConfig().ui.chatBrowser ?? 'chrome',
        language,
        automatic,
        // The setup run owns this await so Stop and a repeated Start can cancel/fence partial
        // startup before any guide server or Chrome process exists. Remember whether setup was
        // the operation that made the bridge live; only that temporary lifetime is eligible for
        // cleanup when the feature configuration itself does not require the bridge.
        preflight: async (signal) => {
          if (signal.aborted) throw new SetupAssistantStoppedError();
          const before = await bridgeStatus();
          if (signal.aborted) throw new SetupAssistantStoppedError();
          const bridgePort = await startBridge();
          if (!before.running && bridgePort !== null) bridgeStartedForSetup = true;
          if (signal.aborted) throw new SetupAssistantStoppedError();
          if (bridgePort === null) throw new Error('The ParadigmEve Companion bridge could not be started.');
        },
        companionPresent: browserPresent,
        // Capture is deliberately committed before ChatGPT app creation. Besides matching the
        // real dependency chain (the custom app should select an already-live tunnel), this lets
        // the browser guide consume each copied provider value immediately instead of making the
        // user preserve a tunnel ID in the clipboard while creating the one-time API key.
        onCredentials: async ({ tunnelId, apiKey }) => {
          if (!(await isEncryptionAvailable())) {
            throw new Error('Secure OS credential storage is unavailable, so the tunnel key cannot be stored safely.');
          }
          await setSecret('openaiApiKey', apiKey);
          await updateConfig(config => ({
            ...config,
            tunnel: { ...config.tunnel, kind: 'openai', tunnelId }
          }));
          await applySettings();
          await connect();
          logInfo('guided setup stored the ParadigmEve tunnel and connected ParadigmEve');
        }
      }).then(() => {
        logInfo('guided setup completed the ParadigmEve app flow');
      }).catch(error => {
        if (!(error instanceof SetupAssistantStoppedError)) {
          logWarn(`guided setup: ${error instanceof Error ? error.message : String(error)}`);
        }
      }).finally(async () => {
        try {
          if (bridgeStartedForSetup && !browserExtensionRequired(getConfig())) await stopBridge();
        } catch (error) {
          logWarn(`guided setup bridge cleanup: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          if (setupTask === task) setupTask = null;
        }
      });
      setupTask = task;
    }
    return setupAssistantSnapshot();
  });
  handle('setup:stop', async () => {
    const task = setupTask;
    await stopSetupAssistant();
    // If Stop arrived while bridge preflight was still awaiting, the setup owner cannot make that
    // await disappear. Wait for it to observe cancellation and perform its temporary bridge
    // cleanup before telling the renderer the flow is fully stopped.
    if (task) await task;
    return setupAssistantSnapshot();
  });

  // ----------------------------------------------------------------- swarm

  // Worker broker selection is internal compatibility state. The renderer sees only the
  // dedicated one-Eve/Eva owner (or null) from agent-identity.ts.
  const publicSwarmState = () => swarmState(undefined, currentAgentConversationId());

  const twOwner = z.object({ conversationId: z.string().min(1).max(240), runId: z.string().uuid() }).strict();
  const twMutation = twOwner.extend({ id: z.string().uuid(), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();
  const requireTwOwner = (owner: z.infer<typeof twOwner>) => {
    const s = swarmState();
    const matches = s.agents.filter(agent => agent.role === 'prime' && agent.conversationId === owner.conversationId);
    if (owner.conversationId === currentAgentConversationId() && !s.enabled) throw new Error('TEAMWORK_WORKERS_DISABLED');
    if (owner.conversationId !== currentAgentConversationId() || matches.length !== 1 || matches[0]?.runId !== owner.runId) {
      throw new Error('TEAMWORK_OWNER_CHANGED');
    }
  };
  handle('teamwork:preference', async raw => {
    const req = z.object({ sessionId: z.string().regex(/^[0-9a-z-]{8,64}$/i), conversationId: twOwner.shape.conversationId,
      enabled: z.boolean(), expected:teamworkConsentEpoch }).strict().parse(raw);
    const stillOwner = () => {
      if (currentAgentConversationId() !== req.conversationId) return false;
      const cfg = getConfig().multiAgent;
      if (req.enabled) {
        if (!cfg.enabled) throw new Error('TEAMWORK_WORKERS_DISABLED');
        if (!cfg.teamworkGeneration) throw new Error('TEAMWORK_CONSENT_CHANGED');
        return true;
      }
      const run = swarmState().agents.find(a => a.role === 'prime' && a.conversationId === req.conversationId)?.runId;
      const held = run ? swarmState(run).teamwork : undefined;
      if (held?.runId === run && held && ['builder','integration','system'].includes(held.phase)) {
        throw new Error('TEAMWORK_CANCEL_ACTIVE_FIRST');
      }
      return true;
    };
    return setSessionTeamworkPreference(req.sessionId, req.conversationId, req.enabled, req.expected, stillOwner,
      req.enabled ? undefined : ()=>{cancelTeamworkCli({sessionId:req.sessionId});});
  }, true);
  handle('teamwork:start', async raw => {
    const owner = twOwner.extend({ previous: twMutation.pick({ id:true, revision:true }).strict().nullable(), expected:teamworkConsentEpoch }).strict().parse(raw);
    requireTwOwner(owner);
    const previous = swarmState(owner.runId).teamwork;
    if (previous?.id !== owner.previous?.id || previous?.revision !== owner.previous?.revision) throw new Error('TEAMWORK_STATE_CHANGED');
    return startTeamwork(owner.runId,owner.expected);
  }, true);
  handle('teamwork:cancel', async raw => {
    const req = twMutation.parse(raw); requireTwOwner(req);
    return cancelTeamwork(req.runId, req.id, req.revision);
  }, true);
  handle('teamwork:retry', async raw => {
    const req = twMutation.extend({ expected:teamworkConsentEpoch }).strict().parse(raw);
    requireTwOwner(req);
    return retryTeamworkDispatch(req.runId,req.id,req.revision,req.expected);
  }, true);
  handle('teamwork:review', async raw => {
    const req = twMutation.extend({ input: teamworkReviewRequest, expected:teamworkConsentEpoch }).strict().parse(raw);
    requireTwOwner(req);
    return importTeamworkReview(req.runId, req.id, req.revision, req.input, req.expected);
  }, true);
  handle('swarm:get', async () => publicSwarmState());
  handle('swarm:reset', async () => {
    resetSwarm();
    if (!(await persistAgentAuthorityNow())) {
      throw new Error('The cleared run could not be made durable. Retry clearing the swarm.');
    }
    return publicSwarmState();
  });
  /**
   * Clearing one row in the app: the prime ends the run, a worker frees its own slot.
   *
   * The queued bootstrap is withdrawn here rather than from inside the broker. The broker
   * deliberately knows nothing about HTTP or tabs, and `drop()` reaches `failAgent` from
   * inside a delivery — cancelling from there would re-enter it. An IPC call never is.
   * `tidyCommands()` would retire the command on its own at the next poll; doing it now is
   * what stops a tab opening for a slot the user has just cleared.
   */
  handle('swarm:clearAgent', async (payload) => {
    const { id, runId } = z.object({ id: agentIdArg, runId: z.string().min(1).max(200).optional() }).parse(typeof payload === 'string' ? { id: payload } : payload);
    const outcome = clearAgent(id, runId);
    if (outcome.cleared !== 'none') {
      if (!(await persistAgentAuthorityNow())) {
        throw new Error('The agent clear could not be made durable. Retry the clear action.');
      }
      if (outcome.cleared === 'worker') cancelWorkerCommands(outcome.reason, id, runId);
    }
    // The prime's report stays in the main process: the renderer needs the outcome, not
    // the message queued for the prime agent.
    return { cleared: outcome.cleared, reason: outcome.reason, swarm: publicSwarmState() };
  });


  // Push updates so the UI reflects tunnel progress without polling. buildState() crosses
  // async secret/bridge reads, so an older snapshot can otherwise resolve after a newer one and
  // repaint stale config/status. Latest-request-wins makes the push stream monotonic.
  /**
   * Sends to the renderer, if there still is one.
   *
   * A null window was always handled; a *destroyed* one was not. Electron keeps the object
   * alive after the window is gone, so `getWindow()` stays truthy and merely reading
   * `.webContents` off it throws. That is not just a missed repaint: `onLog` runs inside
   * `log()`, synchronously, on the caller's own stack — so once the window was destroyed,
   * every log line written during teardown threw into whatever was writing it. The MCP drain's
   * force-close timer died on its own `logWarn` before it could force anything, and the app
   * sat draining a half-closed tunnel socket forever, with no window, no tray, and the
   * single-instance lock still held.
   */
  const push = (channel: string, ...args: unknown[]): void => {
    const target = getWindow();
    if (!target || target.isDestroyed()) return;
    target.webContents.send(channel, ...args);
  };
  handle('schedule:brief:edit', async raw => {
    const changed = await editMorningBrief(raw);
    if (changed === 'changed') push('schedule:changed');
    return changed;
  });
  handle('schedule:eve:list', () => listEditableEveCronEntries());
  handle('schedule:eve:create', async payload => {
    const entry = await createEveCronFromUi(payload);
    push('schedule:changed');
    return entry;
  });
  handle('schedule:eve:update', async payload => {
    const entry = await updateEveCronFromUi(payload);
    push('schedule:changed');
    return entry;
  });
  handle('schedule:eve:setState', async payload => {
    const entry = await setEveCronStateFromUi(payload);
    push('schedule:changed');
    return entry;
  });
  handle('schedule:user:get', () => readUserSchedule());
  handle('schedule:user:replace', async payload => {
    const request = userScheduleReplaceRequestSchema.parse(payload);
    const record = await replaceUserSchedule(request.schedule as UserScheduleReplaceInput, request.expectedUpdatedAt);
    push('schedule:changed');
    return record;
  });
  configureInputDelivery({
    activity: sessionInputActivity,
    browserRouteRecovering,
    wakeDecision: async (entry, signal) => {
      signal.throwIfAborted();
      if (!await startBridge()) throw new Error('The browser bridge could not start');
      signal.throwIfAborted();
      const marker = `eve-input=${encodeURIComponent(entry.id)}`;
      await wakeBrowserUrl(entry.conversationId ? `https://chatgpt.com/c/${encodeURIComponent(entry.conversationId)}`
        : `https://chatgpt.com/?${entry.lifetime === 'temporary-planner' ? 'temporary-chat=true&' : ''}${marker}#${marker}`);
    },
    bindHelper: async (conversationId, fromSessionId) => {
      const source = fromSessionId ? await getSession(fromSessionId) : null;
      if (source?.conversationId === conversationId || source?.chatIds.includes(conversationId)) return;
      await noteChatOrigin(conversationId, { kind: 'helper', fromSessionId, agentId: null, task: '' });
    },
    changed: () => push('session:changed'),
    recordDelivered: (entry) => getConfig().sessions.record ? recordDeliveredInput(entry) : Promise.resolve(true),
    voiceActive: (conversationId) => voiceActive(conversationId),
    providerCatchUp: (entry, maxChars, imageSlots) => entry.sessionId && getConfig().sessions.record
      ? chatGptCatchUp(entry.sessionId, maxChars, Math.max(0, imageSlots))
      : Promise.resolve(null),
    prepareText: async (entry, limits) => {
      const control = entry.conversationId ? goalSwitchFor(entry.conversationId) : getConfig().goal;
      const mode = entry.automation ?? (control.enabled ? control.mode : 'off');
      const text = mode === 'goal' && goalBackendFor('goal') === 'templates' && !entry.text.includes(GOAL_MARKER_INSTRUCTION)
        ? entry.text + GOAL_MARKER_INSTRUCTION : entry.text;
      // Only the opening user input owns executor setup. Existing chats, queued
      // checkpoints and automatic continuations already have their instructions. A chat that
      // started on Ollama opens its first ChatGPT conversation here too, so it gets the same setup.
      const adopting = !!entry.sessionId && !entry.conversationId &&
        isDirectProviderConversation((await getSession(entry.sessionId))?.conversationId);
      if ((!entry.sessionId || adopting) && !entry.conversationId && !entry.finishOwner && entry.mode !== 'finish') {
        const opening = entry.purpose === 'schedule' ? scheduleDeliveryText({ ...entry, text }) : text;
        const contextual = await injectPinsContext(
          opening,
          limits,
          entry.contextQuiltId ? { quiltId: entry.contextQuiltId } : {}
        );
        return prepareSessionPrompt(contextual, {
          ...entry,
          receiptInputId: !entry.sessionId && entry.transportIntent === 'browser' &&
            entry.requiresAuthorization === true && (entry.purpose === undefined || entry.purpose === 'user')
            ? entry.id : undefined
        }, limits);
      }
      return text;
    },
    applyAutomation: async (conversationId, automation, phase, objective) => {
      // This message supersedes the old final; never pick that old final up merely
      // because the composer enabled Goal for the next turn.
      const mode = automation === 'off' ? goalSwitchFor(conversationId).mode : automation;
      // Reserve switch ordering immediately, before awaiting another ledger write.
      // A user Off arriving during persistence must remain later than this attempt.
      const switchWrite = setGoalSwitchNow(conversationId, mode, automation !== 'off');
      const [held] = await Promise.all([switchWrite, setGoalReplyActiveNow(conversationId, false)]);
      // A fresh chat can finish before its send ACK arrives. Its newest final is
      // this message's own response, so it may be picked up after binding.
      // Objective ownership transfers with delivery even if the user switched Off
      // before the fresh chat acquired its identity. The saved Off row remains the
      // execution authority; retaining authored text must never imply reactivation.
      if (objective !== undefined) await setGoalObjectiveNow(conversationId, objective);
      const live = goalSwitchFor(conversationId);
      if (phase === 'after-send' && held.enabled && live.enabled && live.mode === held.mode) await setGoalReplyActiveNow(conversationId, true);
    }
  });
  // Ollama chat turns: replay rows accepted before a restart and close interrupted turns.
  void startOllamaChatDriver(() => push('session:changed'));

  let statePushGeneration = 0;
  const pushState = (): void => {
    const generation = ++statePushGeneration;
    void promoteOnboardingIfReady().then(() => buildState()).then((state) => {
      if (generation !== statePushGeneration) return;
      push('state:changed', state);
    });
  };
  onStatusChange(pushState);
  onLanPeerRuntimeChange(pushState);
  onBridgeChange(pushState);
  onMcpRequestSeen(pushState);
  onMcpToolCallSeen(pushState);
  // Draft stages belong to session controls; state:changed only refreshes settings.
  onGoalChange(() => push('session:changed'));
  onPlansChange(() => push('plans:changed'));
  onRequestTrailChange(requestId => {
    void reconcileRequestPlanThreadSource(requestId).catch(error => {
      logWarn(`could not reconcile Request Trail Plan source: ${error instanceof Error ? error.message : String(error)}`);
    });
  });
  onPinsChange(() => push('pins:changed'));
  handle('tasks:cancel', async payload => cancelTaskRequest(z.object({ requestId: z.string().uuid() }).parse(payload).requestId));
  handle('sessions:goalOpening', async payload => {
    const { text, mode, requestId } = z.object({ text: z.string().trim().min(1).max(16000),
      mode: z.enum(['goal', 'loop']), requestId: z.string().uuid() }).parse(payload);
    const backend = goalBackendFor(mode);
    const publish = (progress: import('../shared/task-progress.js').TaskProgressUpdate) => push('task:progress', { requestId, ...progress });
    return runTaskRequest(requestId, JSON.stringify(['goal', text, mode]), async signal => {
      if (goalBackendFor(mode) !== backend) throw new Error('task_settings_changed');
      const drafted = await draftOpeningMessage(text, mode, publish, signal);
      if ('error' in drafted) throw nativeGoalFailure(drafted.error, backend, drafted.retryAfterMs);
      signal.throwIfAborted(); publish({ phase: 'ready', text: drafted.reply.slice(-8000) });
      return drafted;
    }, publish);
  });
  configureChatModelDiscovery({ changed: () => push('chatModels:changed', getChatModels()), wake: async (nonce, allowOpen) => {
    if (!await startBridge()) throw new Error('The browser bridge could not start');
    if (allowOpen) await wakeBrowserUrl(`https://chatgpt.com/?cos-model-catalog=${nonce}`, true, true);
  } });
  onUpdateChange(pushState);
  onSetupAssistantChange(snapshot => push('setup:changed', snapshot));
  onMacOSDesktopAccessChange(pushState);
  onLog((entry) => push('log:entry', entry));
  onSessionChange(() => push('session:changed'));
  onSwarmChange(() => push('swarm:changed', publicSwarmState()));
  onAgentIdentityChange(() => push('swarm:changed', publicSwarmState()));
}
