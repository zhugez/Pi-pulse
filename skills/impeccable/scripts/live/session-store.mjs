import fs from 'node:fs';
import path from 'node:path';
import { getLegacyLiveSessionsDir, getLiveSessionsDir, safeSessionId } from '../lib/impeccable-paths.mjs';
import { COMPLETED_SESSION_PHASES, GENERATION_FENCED_SESSION_PHASES } from './vocabulary.mjs';

const COMPLETED_PHASES = new Set(COMPLETED_SESSION_PHASES);
export const GENERATION_FENCED_PHASES = new Set(GENERATION_FENCED_SESSION_PHASES);

// The snapshot file carries two bookkeeping fields the snapshot itself does not
// own: how large the journal was when the snapshot was written, and the next
// sequence number. Both are stripped before a snapshot is handed to a caller.
// The byte count is what makes a cached snapshot verifiable — the journal is
// append-only, so a matching size means no event has landed since.
const META_JOURNAL_BYTES = '__journalBytes';
const META_NEXT_SEQ = '__nextSeq';

// TODO(revision-unification): `checkpointRevision`, `browserCheckpointRevision`,
// and `publicationCheckpointRevision` are three counters for two domains.
// `checkpointRevision` is a compatibility mirror of the browser counter kept for
// older readers. Collapsing them means changing what a resumed browser compares
// its local revision against, so it belongs in a pass that owns resume ordering,
// not in a caching change.

export function createLiveSessionStore({ cwd = process.cwd(), sessionId } = {}) {
  const rootDir = getLiveSessionsDir(cwd);
  const legacyRootDir = getLegacyLiveSessionsDir(cwd);
  fs.mkdirSync(rootDir, { recursive: true });

  // Derived state per session, keyed by what the journal looked like when it was
  // derived. Publisher/complete helpers append from other processes, so the key
  // is the journal's own (path, size, mtime) rather than a trusted local write
  // count: an append this process did not make invalidates the entry and the
  // next read replays. Without the cache every append and every read replayed
  // the whole journal, which made a long session quadratic in its own length.
  /** @type {Map<string, { snapshot: object, nextSeq: number, journalPath: string, size: number, mtimeMs: number }>} */
  const derived = new Map();

  const context = { rootDir, legacyRootDir, sessionId, derived };
  context.readState = (id, opts) => readSessionState(context, id, opts);
  context.persist = (id, snapshot, nextSeq) => persistSessionState(context, id, snapshot, nextSeq);
  return {
    rootDir,
    legacyRootDir,
    appendEvent: (event) => appendSessionEvent(context, event),
    has: (id) => hasSession(context, id),
    getSnapshot: (id = sessionId, opts = {}) => getSessionSnapshot(context, id, opts),
    flush: (id = sessionId) => flushSession(context, id),
    listActiveSessions: () => listActiveSessions(context),
  };
}

function getReadableJournalPath({ rootDir, legacyRootDir }, id) {
  const primary = getJournalPath(rootDir, id);
  if (fs.existsSync(primary)) return primary;
  const legacy = getJournalPath(legacyRootDir, id);
  if (fs.existsSync(legacy)) return legacy;
  return primary;
}

function readSessionState(context, id, { allowSnapshotFile = true } = {}) {
  const journalPath = getReadableJournalPath(context, id);
  const stat = statOrNull(journalPath);
  const size = stat ? stat.size : -1;
  const mtimeMs = stat ? stat.mtimeMs : -1;
  const cached = context.derived.get(id);
  if (isCurrentDerivedState(cached, journalPath, size, mtimeMs)) return cached;
  if (allowSnapshotFile && stat) {
    const hydrated = readSnapshotFile(getSnapshotPath(context.rootDir, id), id, size);
    if (hydrated) return cacheDerivedState(context, id, hydrated, journalPath, size, mtimeMs);
  }
  const rebuilt = rebuildSnapshotFromJournal(journalPath, id);
  return cacheDerivedState(context, id, rebuilt, journalPath, size, mtimeMs);
}

function isCurrentDerivedState(cached, journalPath, size, mtimeMs) {
  return cached && cached.journalPath === journalPath && cached.size === size && cached.mtimeMs === mtimeMs;
}

function cacheDerivedState(context, id, state, journalPath, size, mtimeMs) {
  const entry = state.snapshot
    ? { snapshot: state.snapshot, nextSeq: state.nextSeq, journalPath, size, mtimeMs }
    : { ...state, journalPath, size, mtimeMs };
  context.derived.set(id, entry);
  return entry;
}

function persistSessionState(context, id, snapshot, nextSeq) {
  const snapshotPath = getSnapshotPath(context.rootDir, id);
  const journalPath = getReadableJournalPath(context, id);
  const stat = statOrNull(journalPath);
  writeSnapshot(snapshotPath, snapshot, { journalBytes: stat ? stat.size : -1, nextSeq });
  context.derived.set(id, {
    snapshot,
    nextSeq,
    journalPath,
    size: stat ? stat.size : -1,
    mtimeMs: stat ? stat.mtimeMs : -1,
  });
}

function appendSessionEvent(context, event) {
  const { rootDir, legacyRootDir, sessionId, derived, readState, persist } = context;
  const normalized = normalizeEvent(event, sessionId);
  const journalPath = getJournalPath(rootDir, normalized.id);
  const legacyJournalPath = getJournalPath(legacyRootDir, normalized.id);
  if (!fs.existsSync(journalPath) && fs.existsSync(legacyJournalPath)) {
    fs.copyFileSync(legacyJournalPath, journalPath);
    derived.delete(normalized.id);
  }
  const prior = readState(normalized.id);
  const entry = {
    seq: prior.nextSeq,
    id: normalized.id,
    type: normalized.type,
    ts: new Date().toISOString(),
    event: normalized,
  };
  fs.appendFileSync(journalPath, JSON.stringify(entry) + '\n');
  const next = applyEvent(prior.snapshot, entry);
  persist(normalized.id, next, prior.nextSeq + 1);
  return next;
}

function hasSession({ rootDir, legacyRootDir }, id) {
  if (!id || typeof id !== 'string') return false;
  return fs.existsSync(getJournalPath(rootDir, id))
    || fs.existsSync(getJournalPath(legacyRootDir, id));
}

function getSessionSnapshot({ readState }, id, opts) {
  if (!id) throw new Error('session id required');
  const { snapshot } = readState(id);
  if (!opts.includeCompleted && COMPLETED_PHASES.has(snapshot.phase)) return null;
  return snapshot;
}

function flushSession({ readState, persist }, id) {
  if (!id) throw new Error('session id required');
  const state = readState(id, { allowSnapshotFile: false });
  persist(id, state.snapshot, state.nextSeq);
  return state.snapshot;
}

function listActiveSessions({ legacyRootDir, rootDir, readState, sessionId, ...context }) {
  const ids = new Set();
  for (const dir of [legacyRootDir, rootDir]) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.jsonl')) ids.add(name.slice(0, -'.jsonl'.length));
    }
  }
  const getSnapshot = (id) => getSessionSnapshot({ ...context, readState, sessionId }, id, {});
  return [...ids].sort().map(getSnapshot).filter(Boolean);
}

function statOrNull(filePath) {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
}

/**
 * Hydrate derived state from a snapshot file, but only when it provably
 * describes the journal as it stands right now. Anything short of an exact byte
 * match on an append-only file means events landed after the snapshot was
 * written, and the caller replays instead.
 */
function readSnapshotFile(snapshotPath, id, journalBytes) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (parsed[META_JOURNAL_BYTES] !== journalBytes) return null;
  if (!Number.isInteger(parsed[META_NEXT_SEQ])) return null;
  const nextSeq = parsed[META_NEXT_SEQ];
  delete parsed[META_JOURNAL_BYTES];
  delete parsed[META_NEXT_SEQ];
  // The journal owns identity; a snapshot file copied between session ids is
  // not a reason to answer with the wrong id.
  if (parsed.id !== id) return null;
  return { snapshot: { ...baseSnapshot(id), ...parsed }, nextSeq };
}

function normalizeEvent(event, fallbackId) {
  if (!event || typeof event !== 'object') throw new Error('event object required');
  const id = event.id || fallbackId;
  if (!id || typeof id !== 'string') throw new Error('event id required');
  if (!event.type || typeof event.type !== 'string') throw new Error('event type required');
  return { ...event, id };
}

function getJournalPath(rootDir, id) {
  return path.join(rootDir, safeSessionId(id) + '.jsonl');
}

function getSnapshotPath(rootDir, id) {
  return path.join(rootDir, safeSessionId(id) + '.snapshot.json');
}

function baseSnapshot(id) {
  return {
    id,
    phase: 'new',
    pageUrl: null,
    sourceFile: null,
    previewFile: null,
    previewMode: null,
    expectedVariants: 0,
    arrivedVariants: 0,
    visibleVariant: null,
    paramValues: {},
    pendingEventSeq: null,
    pendingEvent: null,
    deliveryLease: null,
    checkpointRevision: 0,
    browserCheckpointRevision: 0,
    publicationCheckpointRevision: 0,
    activeOwner: null,
    sourceMarkers: {},
    fallbackMode: null,
    generationPhase: null,
    generationCompletedAt: null,
    generationTimings: {},
    variantPlan: null,
    generationCanceled: false,
    generationCanceledAt: null,
    cancelReason: null,
    annotationArtifacts: [],
    // Render truth. `arrivedVariants` says what the agent published; these say
    // what the browser actually got on screen. They are kept alongside the
    // published counters rather than replacing them so older readers keep
    // working, but they are the only fields that answer "did the user ever see
    // a variant".
    mountedVariants: [],
    mountFailures: [],
    renderState: null,
    diagnostics: [],
    updatedAt: null,
  };
}

// How many mount failures a session keeps. The card in the browser shows the
// newest one; the agent needs enough history to spot a variant that fails
// every republish, not the whole retry storm.
const MOUNT_FAILURE_HISTORY = 5;

/**
 * `pending` = the agent published and nothing has acked yet, `mounted` = at
 * least one variant reached the DOM, `failed` = the browser reported failures
 * and nothing ever mounted. A single success outranks any number of failures:
 * the user is looking at something.
 */
function deriveRenderState(snapshot) {
  if (snapshot.mountedVariants.length > 0) return 'mounted';
  if (snapshot.mountFailures.length > 0) return 'failed';
  if (snapshot.generationCompletedAt) return 'pending';
  return null;
}

function rebuildSnapshotFromJournal(journalPath, id) {
  let snapshot = baseSnapshot(id);
  const diagnostics = [];
  let nextSeq = 1;
  if (!fs.existsSync(journalPath)) return { snapshot, diagnostics, nextSeq };

  const lines = fs.readFileSync(journalPath, 'utf-8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (!entry || typeof entry !== 'object') throw new Error('entry is not object');
      if (Number.isInteger(entry.seq)) nextSeq = Math.max(nextSeq, entry.seq + 1);
      snapshot = applyEvent(snapshot, entry);
    } catch (err) {
      diagnostics.push({
        error: 'journal_parse_failed',
        line: i + 1,
        message: err.message,
      });
    }
  }
  snapshot.diagnostics = [...snapshot.diagnostics, ...diagnostics];
  return { snapshot, diagnostics, nextSeq };
}

const EVENT_HANDLERS = {
  generate: applyGenerateEvent,
  variant_plan: applyVariantPlanEvent,
  detector_waivers: applyDetectorWaiversEvent,
  agent_phase: applyAgentPhaseEvent,
  variants_ready: applyVariantsReadyEvent,
  agent_done: applyVariantsReadyEvent,
  variant_mounted: applyVariantMountedEvent,
  variant_mount_failed: applyVariantMountFailedEvent,
  checkpoint: applyCheckpointEvent,
  accept: applyAcceptEvent,
  accept_intent: applyAcceptEvent,
  manual_edit_apply: applyManualEditApplyEvent,
  steer: applySteerEvent,
  carbonize_cleanup: applyCarbonizeCleanupEvent,
  steer_done: applySteerDoneEvent,
  discard: applyDiscardEvent,
  discarded: applyDiscardedEvent,
  complete: applyCompleteEvent,
  agent_error: applyAgentErrorEvent,
};

function applyEvent(snapshot, entry) {
  const event = entry.event || entry;
  const next = createEventSnapshot(snapshot, entry);
  (EVENT_HANDLERS[event.type] || applyUnknownEvent)(next, event, entry);
  return next;
}

function createEventSnapshot(snapshot, entry) {
  return {
    ...snapshot,
    ...copyEventCollections(snapshot),
    ...copyEventArrays(snapshot),
    ...copyEventMetadata(snapshot, entry),
  };
}

function copyEventCollections(snapshot) {
  return {
    paramValues: { ...(snapshot.paramValues || {}) },
    sourceMarkers: { ...(snapshot.sourceMarkers || {}) },
    generationTimings: { ...(snapshot.generationTimings || {}) },
    variantPlan: snapshot.variantPlan || null,
  };
}

function copyEventArrays(snapshot) {
  return {
    annotationArtifacts: [...(snapshot.annotationArtifacts || [])],
    mountedVariants: [...(snapshot.mountedVariants || [])],
    mountFailures: [...(snapshot.mountFailures || [])],
    diagnostics: [...(snapshot.diagnostics || [])],
  };
}

function copyEventMetadata(snapshot, entry) {
  return {
    renderState: snapshot.renderState ?? null,
    updatedAt: entry.ts || new Date().toISOString(),
  };
}


function applyGenerateEvent(next, event, entry) {
  next.phase = 'generate_requested';
  next.pageUrl = event.pageUrl ?? next.pageUrl;
  next.expectedVariants = event.count ?? next.expectedVariants;
  next.pendingEventSeq = entry.seq ?? next.pendingEventSeq;
  next.pendingEvent = toPendingEvent(event);
  next.variantPlan = null;
  next.mountedVariants = [];
  next.mountFailures = [];
  next.renderState = null;
  if (event.screenshotPath) upsertArtifact(next.annotationArtifacts, { type: 'screenshot', path: event.screenshotPath });
}

function applyVariantPlanEvent(next, event) {
  if (!next.generationCanceled && !GENERATION_FENCED_PHASES.has(next.phase)) {
    next.variantPlan = event.plan ?? next.variantPlan;
  }
}

function applyDetectorWaiversEvent(next, event) {
  if (!next.generationCanceled && !GENERATION_FENCED_PHASES.has(next.phase)) {
    next.detectorWaivers = [
      ...(next.detectorWaivers || []),
      ...(Array.isArray(event.waivers) ? event.waivers : []),
    ];
  }
}

function applyAgentPhaseEvent(next, event, entry) {
  next.generationPhase = event.phase ?? next.generationPhase;
  if (event.phase) {
    next.generationTimings[event.phase] = {
      at: event.at ?? (Date.parse(entry.ts || '') || null),
      durationMs: event.durationMs ?? null,
    };
  }
}

function applyVariantsReadyEvent(next, event, entry) {
  if (isLateGenerationEvent(next, event)) {
    next.diagnostics.push({
      error: 'late_generation_event_ignored',
      type: event.type,
      phase: next.phase,
    });
    return;
  }
  applyVariantsReadyValues(next, event, entry);
  if (event.carbonize === true) addCarbonizeDiagnostic(next, event);
  next.renderState = deriveRenderState(next);
}

function applyVariantsReadyValues(next, event, entry) {
  next.phase = event.carbonize === true ? 'carbonize_required' : 'variants_ready';
  next.generationCompletedAt = getGenerationCompletedAt(event, entry);
  applyVariantsReadyFiles(next, event);
  next.arrivedVariants = getArrivedVariants(next, event);
  next.pendingEventSeq = null;
  next.pendingEvent = null;
}

function getGenerationCompletedAt(event, entry) {
  return event.at ?? (Date.parse(entry.ts || '') || Date.now());
}

function applyVariantsReadyFiles(next, event) {
  next.sourceFile = event.sourceFile ?? event.file ?? next.sourceFile;
  next.previewFile = event.previewFile ?? next.previewFile;
  next.previewMode = event.previewMode ?? next.previewMode;
}

function getArrivedVariants(next, event) {
  return event.arrivedVariants ?? (next.expectedVariants || next.arrivedVariants || 0);
}



function isLateGenerationEvent(next, event) {
  return (next.generationCanceled || GENERATION_FENCED_PHASES.has(next.phase))
    && !(event.type === 'agent_done' && event.carbonize === true && next.phase === 'accept_requested');
}

function addCarbonizeDiagnostic(next, event) {
  next.diagnostics.push({
    error: 'carbonize_cleanup_required',
    file: event.file || null,
    message: 'Accepted variant still has carbonize markers that must be folded into source CSS.',
  });
}

function applyVariantMountedEvent(next, event) {
  const variant = Number(event.variant);
  if (!Number.isInteger(variant) || variant < 1) {
    addMalformedMountDiagnostic(next, event);
    return;
  }
  if (!next.mountedVariants.includes(variant)) {
    next.mountedVariants = [...next.mountedVariants, variant].sort((a, b) => a - b);
  }
  next.renderState = deriveRenderState(next);
}

function applyVariantMountFailedEvent(next, event, entry) {
  const variant = Number(event.variant);
  if (!Number.isInteger(variant) || variant < 1) {
    addMalformedMountDiagnostic(next, event);
    return;
  }
  next.mountFailures = [
    ...next.mountFailures,
    {
      variant,
      url: typeof event.url === 'string' ? event.url : null,
      error: typeof event.error === 'string' ? event.error : null,
      at: event.at ?? (Date.parse(entry.ts || '') || Date.now()),
    },
  ].slice(-MOUNT_FAILURE_HISTORY);
  next.renderState = deriveRenderState(next);
  if (!next.pendingEvent) next.pendingEvent = toPendingEvent(event);
}

function addMalformedMountDiagnostic(next, event) {
  next.diagnostics.push({ error: 'malformed_mount_ack', type: event.type, variant: event.variant ?? null });
}

function applyCheckpointEvent(next, event) {
  if (isCheckpointTerminal(next)) {
    next.diagnostics.push({ error: 'checkpoint_after_terminal_ignored', phase: event.phase ?? null, revision: event.revision ?? null });
    return;
  }
  const checkpoint = getCheckpointState(next, event);
  if (isCurrentCheckpoint(event, checkpoint.currentRevision)) {
    applyFreshCheckpoint(next, event, checkpoint.revisionDomain, checkpoint.revisionField, checkpoint.currentRevision);
  } else {
    next.diagnostics.push({ error: 'stale_checkpoint_ignored', revision: event.revision, revisionDomain: checkpoint.revisionDomain });
  }
}

function isCheckpointTerminal(next) {
  return next.generationCanceled || GENERATION_FENCED_PHASES.has(next.phase);
}

function getCheckpointState(next, event) {
  const revisionDomain = getCheckpointRevisionDomain(event);
  const revisionField = revisionDomain === 'publication'
    ? 'publicationCheckpointRevision'
    : 'browserCheckpointRevision';
  const currentRevision = next[revisionField]
    ?? (revisionDomain === 'browser' ? next.checkpointRevision : 0)
    ?? 0;
  return { revisionDomain, revisionField, currentRevision };
}

function isCurrentCheckpoint(event, currentRevision) {
  return (event.revision ?? 0) >= currentRevision;
}


function getCheckpointRevisionDomain(event) {
  return event.revisionDomain === 'publication'
    || (event.reason === 'variants_progress' && !event.owner)
    ? 'publication'
    : 'browser';
}

function applyFreshCheckpoint(next, event, revisionDomain, revisionField, currentRevision) {
  next.phase = event.phase ?? next.phase;
  next[revisionField] = event.revision ?? currentRevision;
  if (revisionDomain === 'browser') applyBrowserCheckpointValues(next, event);
  next.arrivedVariants = event.arrivedVariants ?? next.arrivedVariants;
  next.sourceFile = event.sourceFile ?? next.sourceFile;
  next.previewFile = event.previewFile ?? next.previewFile;
  next.previewMode = event.previewMode ?? next.previewMode;
}

function applyBrowserCheckpointValues(next, event) {
  next.checkpointRevision = event.revision ?? next.checkpointRevision;
  next.activeOwner = event.owner ?? next.activeOwner;
  next.visibleVariant = event.visibleVariant ?? next.visibleVariant;
  if (event.paramValues) next.paramValues = { ...event.paramValues };
}

function applyAcceptEvent(next, event, entry) {
  next.phase = 'accept_requested';
  next.generationCanceled = true;
  next.generationCanceledAt = event.at ?? (Date.parse(entry.ts || '') || Date.now());
  next.cancelReason = 'accept';
  next.visibleVariant = Number(event.variantId ?? next.visibleVariant);
  if (event.paramValues) next.paramValues = { ...event.paramValues };
  next.pendingEventSeq = entry.seq ?? next.pendingEventSeq;
  next.pendingEvent = toPendingEvent(event);
}

function applyManualEditApplyEvent(next, event, entry) {
  next.phase = 'manual_edit_apply_requested';
  next.pageUrl = event.pageUrl ?? next.pageUrl;
  next.pendingEventSeq = entry.seq ?? next.pendingEventSeq;
  next.pendingEvent = toPendingEvent(event);
}

function applySteerEvent(next, event, entry) {
  next.phase = 'steer_requested';
  next.pageUrl = event.pageUrl ?? next.pageUrl;
  next.pendingEventSeq = entry.seq ?? next.pendingEventSeq;
  next.pendingEvent = toPendingEvent(event);
}

function applyCarbonizeCleanupEvent(next, event, entry) {
  next.phase = 'carbonize_cleanup_requested';
  next.sourceFile = event.file ?? next.sourceFile;
  next.pendingEventSeq = entry.seq ?? next.pendingEventSeq;
  next.pendingEvent = toPendingEvent(event);
}

function applySteerDoneEvent(next, event) {
  next.phase = 'steer_done';
  next.sourceFile = event.sourceFile ?? event.file ?? next.sourceFile;
  next.previewFile = event.previewFile ?? next.previewFile;
  next.previewMode = event.previewMode ?? next.previewMode;
  next.message = event.message ?? next.message;
  next.pendingEventSeq = null;
  next.pendingEvent = null;
}

function applyDiscardEvent(next, event, entry) {
  next.phase = 'discard_requested';
  next.generationCanceled = true;
  next.generationCanceledAt = event.at ?? (Date.parse(entry.ts || '') || Date.now());
  next.cancelReason = 'discard';
  next.pendingEventSeq = entry.seq ?? next.pendingEventSeq;
  next.pendingEvent = toPendingEvent(event);
}

function applyDiscardedEvent(next) {
  next.phase = 'discarded';
  next.pendingEventSeq = null;
  next.pendingEvent = null;
}

function applyCompleteEvent(next, event) {
  next.phase = 'completed';
  next.sourceFile = event.sourceFile ?? event.file ?? next.sourceFile;
  next.previewFile = event.previewFile ?? next.previewFile;
  next.previewMode = event.previewMode ?? next.previewMode;
  next.pendingEventSeq = null;
  next.pendingEvent = null;
}

function applyAgentErrorEvent(next, event) {
  if (next.generationCanceled && event.sourceEventType === 'generate') {
    next.diagnostics.push({ error: 'late_generation_event_ignored', type: event.type, phase: next.phase });
    return;
  }
  next.phase = 'agent_error';
  next.pendingEventSeq = null;
  next.pendingEvent = null;
  next.diagnostics.push({ error: 'agent_error', message: event.message || 'unknown agent error' });
}

function applyUnknownEvent(next, event) {
  next.diagnostics.push({ error: 'unknown_event_type', type: event.type });
}


function toPendingEvent(event) {
  const pending = { ...event };
  delete pending.token;
  return pending;
}

function upsertArtifact(artifacts, artifact) {
  if (!artifacts.some((existing) => existing.path === artifact.path && existing.type === artifact.type)) {
    artifacts.push(artifact);
  }
}

function writeSnapshot(snapshotPath, snapshot, meta) {
  const payload = {
    ...snapshot,
    [META_JOURNAL_BYTES]: meta?.journalBytes ?? -1,
    [META_NEXT_SEQ]: meta?.nextSeq ?? 1,
  };
  fs.writeFileSync(snapshotPath, JSON.stringify(payload, null, 2) + '\n');
}
