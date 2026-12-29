/**
 * What the scheduler and the API routes ask of the AI. Which provider and
 * model answer, and how a failed call is handled, stays inside this folder
 * (provider.ts holds the few parts others need).
 *
 *  - runChatTurn(input): ReadableStream of SSE bytes following ChatStreamEvent
 *  - generateBriefing / generateWeeklyReview: cached per day or week unless
 *    force; persist via the briefings and reviews repos
 *  - triageInboxItem: fills item.suggestion
 *  - dropHandled: clears waiting items that something has settled since
 *  - listModels / testProvider: what each provider offers right now
 *  - aiConfigured(): true when the active provider, or the backup, has a key
 *  - autoPickModelIfNeeded(): choose newest sensible model when unset
 */
export { runChatTurn } from "@/lib/ai/chat";

export {
  briefingFailure,
  generateBriefing,
  generateJointDigest,
  generateWeekAhead,
  viewpointNames,
  generateTaskBreakdown,
  generateWeeklyReview,
  expireStaleInbox,
  triageInboxItem,
  triageItems,
} from "@/lib/ai/generate";

export { dropHandled, lastFullCheck } from "@/lib/ai/handled";

export {
  aiConfigured,
  lastFallbackEvent,
  refreshFallbackModel,
  autoPickModelIfNeeded,
  listModels,
  testProvider,
} from "@/lib/ai/adapters";
