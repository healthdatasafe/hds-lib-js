/**
 * Plan 59 Phase 5a/5b — FormSpec helpers for the HDS x CMC integration.
 *
 * The FormSpec is HDS's data-set template (title, description, consent,
 * permissions, sections, custom-field/existing-stream refs, features).
 * It lives independently of CMC, but is consumed at invite-time to
 * derive the CMC `requestedPermissions` and is mirrored as a snapshot
 * onto the per-invite trigger event content (Q-F6 lock: snapshot-frozen).
 *
 * Storage (Q-F5 lock: hds-form-spec/v1 — slash separator required by Pryv events.get types regex):
 * - **Doctor side**: one canonical template event per data-set, stored
 *   on the doctor's `:_cmc:apps:hds-collector:<collectorId>` scope stream.
 * - **Per-invite snapshot**: doctor's `consent/request-cmc` trigger event
 *   carries `content.hdsFormSpec: <full snapshot>` (Candidate C). Q-F2
 *   lock confirms the plugin accepts unknown content keys.
 * - **Patient side**: mirrored to the patient's own `consent/accept-cmc`
 *   event content via `mirrorFormSpecOnAcceptEvent` post-accept (post-
 *   acceptInvite the trigger event becomes unreachable from the patient
 *   side, so the snapshot must live with the patient's accept event).
 *
 * Chat-only data sets (Q-F4 lock): when a FormSpec has no real
 * permissions, `deriveCmcPermissions` injects the `hds-noop` placeholder
 * (`HDS_NOOP_STREAM_ID`) so `cmc.createInvite`'s non-empty-permissions
 * check passes. The patient's hds-webapp provisions `hds-noop` on first
 * launch.
 */

import { cmc, pryv } from '../patchedPryv.ts';
import * as logger from '../logger.ts';
import { getModel as getHDSModel } from '../HDSModel/HDSModelInitAndSingleton.ts';
import { CMC_APP_CODES, CMC_EVENT_TYPES, appSubScope, extractAppSubScopeSuffix } from './constants.ts';
import type { Permission } from '../appTemplates/interfaces.ts';
import type { localizableText } from '../localizeText.ts';
import { cmcText } from './cmcText.ts';
import { ensureProfileShare, profileEndpointOf } from '../appDescription.ts';
import { pryvErrorCode } from './appScope.ts';
import type {
  AppTemplateSection,
  CustomFieldDeclaration,
  ExistingStreamRef
} from '../appTemplates/templateTypes.ts';

/**
 * Event type for the canonical FormSpec template event on the doctor side.
 *
 * Must satisfy Pryv's events.get `types` filter regex
 * `^(series:)?[a-z0-9-]+/(\*|[a-z0-9-]+)$` — i.e. `<category>/<name>` with
 * `/` (not `:`) separator. Original Plan 59 Phase 5a value was
 * `'hds:form-spec-v1'` which `events.create` accepted silently but
 * `events.get` rejected with `invalid-parameters-format` when used in a
 * types filter; corrected to slash form in plan 61 C1.a verification
 * (Round 7, 2026-05-27). No production data was migrated — the only
 * consumer of saveFormSpec was added in C1.a itself.
 */
export const FORM_SPEC_EVENT_TYPE = 'hds-form-spec/v1';

/** The HDS no-op permission stream — see Q-F3/F4 in the FormSpec design brief. */
export const HDS_NOOP_STREAM_ID = 'hds-noop';

/** Permission level used by the chat-only placeholder. Read on an empty stream is a no-op. */
export const HDS_NOOP_PERMISSION: Permission = { streamId: HDS_NOOP_STREAM_ID, level: 'read' };

/**
 * The full HDS FormSpec — what FormBuilder authors, what gets snapshotted
 * onto each `consent/request-cmc` trigger event, and what the patient
 * sees mirrored on their own `consent/accept-cmc` event.
 */
export interface FormSpec {
  version: 1;
  title: localizableText;
  description: localizableText;
  consent?: localizableText;
  /** Permissions the doctor asks for. May be empty for chat-only data sets. */
  permissions: Permission[];
  /** Sections shown to the patient on the Tasks / Chat pages. */
  sections: AppTemplateSection[];
  /**
   * Optional feature gates (chat is independent — it's CMC-level). `reach`: the data set is delegable with reach, its
   * invites ask `accessType: 'app'` and `features.reach: true` (`cmcReach.inviteOptionsFor`, plan 133 E2).
   */
  features?: { chat?: boolean; reach?: boolean };
  /** Optional provision-new declarations (Plan 45 §2.9 mode-2). */
  customFields?: CustomFieldDeclaration[];
  /** Optional existing-stream-refs (Plan 45 §2.9 mode-3). */
  existingStreamRefs?: ExistingStreamRef[];
  /** Optional HDS-specific app metadata (e.g. requiredBridges). */
  appCustomData?: {
    requiredBridges?: string[];
    [key: string]: any;
  };
  /** Plan 108 — set when the data set was imported from a published data-set template URL. */
  source?: FormSpecSource;
  /** Plan 108 — the data set's permanent (open-link) invite, when one was minted. */
  openLink?: FormSpecOpenLink;
}

/** Provenance of a FormSpec imported from a published data-set template (plan 108). */
export interface FormSpecSource {
  /** HTTPS URL of the template (`hds-dataset.json`). */
  url: string;
  templateId: string;
  /** Template content version (semver) at import / last apply. */
  version?: string;
  /** `templateScopeHash` of the template at import / last apply. */
  scopeHash: string;
  /** Unix seconds of the fetch the FormSpec was last built from. */
  fetchedAt: number;
  publisher?: string;
}

/** A data set's permanent invite: one open-link CMC capability, no expiry (plan 108). */
export interface FormSpecOpenLink {
  inviteEventId: string;
  capabilityUrl: string;
  /** Unix seconds. */
  createdAt: number;
  /** `null` = no expiry. A number means the core minted a bounded link (pre-rc.21 core). */
  expiresAt: number | null;
  /**
   * {@link formSpecFingerprint} of the FormSpec at mint time. The offer carries a frozen
   * snapshot, so when the data set changes later the link keeps sharing the old version
   * until it is regenerated.
   */
  specHash?: string;
}

/**
 * `sha256:<hex>` of a FormSpec's content, excluding `source` and `openLink` (bookkeeping,
 * not part of what an invite shares). Stable under object key order.
 */
export async function formSpecFingerprint (formSpec: FormSpec): Promise<string> {
  const { source: _s, openLink: _o, ...content } = formSpec;
  const json = JSON.stringify(content, (_k, val) => {
    if (val == null || typeof val !== 'object' || Array.isArray(val)) return val;
    return Object.fromEntries(Object.keys(val).sort().map(k => [k, (val as any)[k]]));
  });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return 'sha256:' + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The copy of a FormSpec that may leave the doctor's account: without `openLink`, whose
 * `capabilityUrl` is the permanent link itself (data-model CUSTOM-FIELDS-AND-SYSTEM.md, 3.41.0).
 * Used for the invite snapshot and the data set carried by a scope request.
 */
export function formSpecForPerson (formSpec: FormSpec): FormSpec {
  const { openLink: _o, ...rest } = formSpec;
  return rest;
}

/** Why a FormSpec item key does not resolve cleanly against the published data-model. */
export type FormSpecItemKeyIssueReason = 'unknown' | 'deprecated' | 'system';

/** One problematic `sections[].itemKeys` entry found by {@link validateFormSpecItemKeys}. */
export interface FormSpecItemKeyIssue {
  /** `sections[].key` the offending entry sits in. */
  sectionKey: string;
  itemKey: string;
  /**
   * `unknown` — the published pack defines no item under this key, so the app
   * cannot render it at all. `deprecated` — it resolves, but to a deprecated
   * item, so data collected through it lands on the legacy shape. `system` —
   * it resolves to a system item (`type: system`, e.g. `sync-status`): state
   * written by software, never a form field, so the app skips it.
   */
  reason: FormSpecItemKeyIssueReason;
  /**
   * The active item to migrate to, when the model determines one unambiguously
   * (exactly one non-deprecated item shares the deprecated item's `streamId`).
   * Never set for `unknown`: a key the pack does not define carries no streamId
   * to trace, so the replacement can only come from whoever authored the spec.
   */
  replacement?: string;
}

/**
 * Check every `sections[].itemKeys` entry of a FormSpec against the published
 * data-model.
 *
 * **Why this exists.** FormSpecs reference item keys *directly*, while events
 * resolve through `forEvent(streamId + eventType)`. An item rename that keeps
 * streamId and eventType therefore orphans nothing in stored events and looks
 * safe — but it silently strands every spec naming the old key. That is exactly
 * how data-model 2.3.0 (`b867215`) withdrew the `fertility-hormone-{fsh,hcg,pdg,e3g}`
 * rename aliases on the reasoning that "no stored event referenced the item key",
 * which was true of events and false of specs. Consumers now skip unresolvable
 * keys rather than throwing (`B-2026-09-03-3`), so the failure is silent: the
 * item simply never appears in the form and the subject cannot enter it.
 *
 * Read-only and model-only — it does not look at stored data. Returns `[]` for a
 * clean spec, so the result doubles as a boolean.
 *
 * @param formSpec The spec to check.
 * @param model Defaults to the initialised singleton. Pass one explicitly in tests.
 */
export function validateFormSpecItemKeys (
  formSpec: FormSpec,
  model?: any
): FormSpecItemKeyIssue[] {
  const m = model ?? getHDSModel();
  const issues: FormSpecItemKeyIssue[] = [];
  const activeByStreamId = new Map<string, string[]>();
  for (const def of m.itemsDefs.getAllActive()) {
    const streamId = def.data?.streamId;
    if (typeof streamId !== 'string') continue;
    const list = activeByStreamId.get(streamId);
    if (list) list.push(def.key); else activeByStreamId.set(streamId, [def.key]);
  }

  for (const section of (formSpec.sections ?? [])) {
    for (const itemKey of ((section as any).itemKeys ?? [])) {
      const def = m.itemsDefs.forKey(itemKey, false);
      if (def == null) {
        issues.push({ sectionKey: (section as any).key, itemKey, reason: 'unknown' });
        continue;
      }
      if (def.isSystem) {
        issues.push({ sectionKey: (section as any).key, itemKey, reason: 'system' });
        continue;
      }
      if (!def.isDeprecated) continue;
      // Only suggest a replacement when it is unambiguous. Several active items
      // can share a streamId (they differ by eventType), and picking one of those
      // would be a guess that changes the unit data is recorded in.
      const candidates = activeByStreamId.get(def.data?.streamId) ?? [];
      const issue: FormSpecItemKeyIssue = { sectionKey: (section as any).key, itemKey, reason: 'deprecated' };
      if (candidates.length === 1) issue.replacement = candidates[0];
      issues.push(issue);
    }
  }
  return issues;
}

/** One-line rendering of an issue, shared by the save-time warning and callers. */
function describeItemKeyIssue (issue: FormSpecItemKeyIssue): string {
  const where = `${issue.sectionKey}/${issue.itemKey}`;
  if (issue.reason === 'unknown') return `${where} (not defined by the published data-model)`;
  if (issue.reason === 'system') return `${where} (system item — not a form field)`;
  return issue.replacement
    ? `${where} (deprecated — use ${issue.replacement})`
    : `${where} (deprecated)`;
}

/**
 * Idempotent upsert of the canonical FormSpec event on the doctor's CMC
 * scope stream. One event per data-set. Re-saving with the same
 * collectorScopeStreamId updates the existing event in place.
 *
 * Item keys are checked against the published data-model and any problem is
 * **logged, not thrown** — a collector re-saving an already-stale spec must not
 * be locked out of their own data set, and the authoring UI is the right place
 * to act on {@link validateFormSpecItemKeys} before it gets this far.
 *
 * @param connection Doctor's master connection.
 * @param collectorScopeStreamId `:_cmc:apps:hds-collector:<collectorId>` (must already exist).
 * @param formSpec The FormSpec to persist.
 * @returns The created or updated event.
 */
export async function saveFormSpec (
  connection: pryv.Connection,
  collectorScopeStreamId: string,
  formSpec: FormSpec
): Promise<pryv.Event> {
  if (formSpec.version !== 1) {
    throw new Error(`saveFormSpec: unsupported FormSpec version ${formSpec.version}`);
  }
  // Advisory only, and skipped outright when the caller never ran initHDSModel:
  // there is nothing to check against, and a save must not depend on it. Any
  // failure inside the validator itself is a real bug and is left to propagate.
  const model = getHDSModel();
  if (model.isLoaded) {
    const issues = validateFormSpecItemKeys(formSpec, model);
    if (issues.length > 0) {
      logger.warn(
        `saveFormSpec: ${issues.length} item key(s) in "${collectorScopeStreamId}" do not resolve ` +
        `cleanly against the published data-model — ${issues.map(describeItemKeyIssue).join(', ')}`
      );
    }
  }
  const existing = await loadFormSpec(connection, collectorScopeStreamId);
  if (existing) {
    return await connection.apiOne('events.update', {
      id: existing.id,
      update: { content: formSpec }
    }, 'event');
  }
  return await connection.apiOne('events.create', {
    streamIds: [collectorScopeStreamId],
    type: FORM_SPEC_EVENT_TYPE,
    content: formSpec
  }, 'event');
}

/**
 * Read the canonical FormSpec event from the doctor's CMC scope stream.
 * Returns null if no event exists yet (fresh data-set).
 */
export async function loadFormSpec (
  connection: pryv.Connection,
  collectorScopeStreamId: string
): Promise<pryv.Event | null> {
  const events = await connection.apiOne('events.get', {
    streams: [collectorScopeStreamId],
    types: [FORM_SPEC_EVENT_TYPE],
    limit: 1
  }, 'events') as any[];
  return (events && events.length > 0) ? events[0] : null;
}

/**
 * A FormSpec persisted on the doctor's `:_cmc:apps:<appCode>:<collectorId>`
 * scope, paired with the raw event id + the parsed collectorId. Returned by
 * `listFormSpecs` and `getFormSpecById`.
 *
 * Phase C (plan 61): replaces the legacy `Collector` runtime as the doctor-
 * side data-set handle. Every record is "published" — there is no draft
 * state in the CMC FormSpec model; `saveFormSpec` writes the canonical event
 * immediately.
 */
export interface FormSpecRecord {
  /** The collectorId suffix of the scope stream (the doctor's data-set id). */
  collectorId: string;
  /** The FormSpec content as authored. */
  formSpec: FormSpec;
  /** The raw `hds-form-spec/v1` event (id, modified, etc.). */
  event: pryv.Event;
}

/**
 * Pure helper: lift a raw `hds-form-spec/v1` event onto its scope-stream
 * `collectorId`. Exported for unit-testing in isolation from the I/O layer.
 *
 * @param event   a `hds-form-spec/v1` event read from a `:_cmc:apps:<appCode>:*` stream.
 * @param appCode defaults to `CMC_APP_CODES.COLLECTOR`.
 */
export function eventToFormSpecRecord (
  event: pryv.Event,
  appCode: string = CMC_APP_CODES.COLLECTOR
): FormSpecRecord {
  const streamIds = ((event as any).streamIds || []) as string[];
  const marker = ':_cmc:apps:' + appCode + ':';
  const subScope = streamIds.find(s => s.indexOf(marker) !== -1) ?? streamIds[0] ?? '';
  const collectorId = extractAppSubScopeSuffix(subScope, appCode);
  return {
    collectorId,
    formSpec: (event as any).content as FormSpec,
    event
  };
}

/**
 * Doctor-side: list every FormSpec the doctor owns under their
 * `:_cmc:apps:<appCode>` scope (one per data-set). Every result is
 * "published" — saveFormSpec writes the canonical event immediately
 * (no draft state in the CMC model).
 *
 * Phase C (plan 61): replaces `appManaging.getCollectors()`.
 */
export async function listFormSpecs (
  connection: pryv.Connection,
  opts?: { appCode?: string; limit?: number }
): Promise<FormSpecRecord[]> {
  const appCode = opts?.appCode ?? CMC_APP_CODES.COLLECTOR;
  const parentStream = cmc.appScope(appCode);
  let events: pryv.Event[];
  try {
    events = await connection.apiOne('events.get', {
      streams: [parentStream],
      types: [FORM_SPEC_EVENT_TYPE],
      limit: opts?.limit ?? 1000
    } as any, 'events') as unknown as pryv.Event[];
  } catch (e) {
    // A fresh account has no `:_cmc:apps:<appCode>` stream yet: no data set (B-2026-12-09-10).
    if (pryvErrorCode(e) === 'unknown-referenced-resource') return [];
    throw e;
  }
  return (events ?? []).map(e => eventToFormSpecRecord(e, appCode));
}

/**
 * Doctor-side: load a single FormSpec by its `collectorId`. Returns null
 * if no FormSpec event exists yet on `:_cmc:apps:<appCode>:<collectorId>`.
 *
 * Phase C (plan 61): replaces `appManaging.getCollectorById()`.
 */
export async function getFormSpecById (
  connection: pryv.Connection,
  collectorId: string,
  opts?: { appCode?: string }
): Promise<FormSpecRecord | null> {
  const appCode = opts?.appCode ?? CMC_APP_CODES.COLLECTOR;
  const subScope = appSubScope(appCode, collectorId);
  const event = await loadFormSpec(connection, subScope);
  if (!event) return null;
  return eventToFormSpecRecord(event, appCode);
}

/**
 * Doctor-side: mint a CMC invite with the FormSpec snapshot embedded on
 * the trigger event content at events.create time.
 *
 * **Critical:** this is the ONLY way to get the snapshot to propagate
 * to the patient's capability access. The CMC plugin's capability-mint
 * hook copies the trigger event content into a separate offer event
 * (under `:_cmc:_internal:offer:<capId>`) AT MINT TIME — once. Later
 * `events.update` on the trigger event does NOT update the offer event,
 * so `cmc.readOffer` (which reads the offer event) won't see anything
 * stamped post-mint. (Verified by `verify-formspec.mjs` 2026-05-21.)
 *
 * Therefore we bypass `cmc.createInvite` (which doesn't accept arbitrary
 * extra content keys) and call `events.create` directly with `hdsFormSpec`
 * already in content. The capability-mint hook fires inside the
 * events.create chain, copies the content (including hdsFormSpec) to
 * the offer event, and stamps capabilityUrl + capabilityAccessId +
 * capabilityExpiresAt on the returned event.
 *
 * @returns the same shape as `cmc.createInvite` for caller compatibility.
 */
export async function createInviteWithFormSpec (
  connection: pryv.Connection,
  params: {
    appCode: string;
    scopeStreamId: string;
    displayName: string;
    requestedPermissions: Permission[];
    formSpec: FormSpec;
    mode?: 'single-use' | 'open-link';
    /** Unix seconds. `null` = no expiry, open-link only (@pryv/cmc ≥ 3.16, core rc.21+). */
    expiresAt?: number | null;
    /**
     * Opt-in (@pryv/cmc ≥ 3.9.1): `'app'` makes the accepted data-grant a
     * delegable app-type access — the approved requester can then mint
     * named, scope-minimised sub-accesses via `accesses.create`.
     * Defaults to the CMC plugin's `'shared'` behavior when omitted.
     */
    accessType?: 'shared' | 'app';
    /**
     * Opt-in (@pryv/cmc ≥ 3.24): the accept is refused
     * (`cmc.errorIds.VERIFIED_EMAIL_REQUIRED`) unless the accepting person's
     * primary email address is verified. Needs core rc.88+
     * (`features.cmcRequireVerifiedEmail` in service info); an older core
     * stores the flag and ignores it. `requestedPermissions` must ask
     * `:system:email` at level `read`, mandatory when `allowUserChoice`.
     *
     * Not a guarantee to the requester: a grant made by hand bypasses the
     * accepting core's check. A requester relying on the address must read
     * the `verification/email` event through the grant each time it uses it.
     */
    requireVerifiedEmail?: boolean;
    title?: localizableText;
    description?: localizableText;
    consent?: localizableText;
    /**
     * `reach: true` (open-pryv.io rc.111+): the practice's connected systems may read through the grant once the
     * patient accepts with reach too. Needs `accessType: 'app'`, else this throws (`cmcReach.inviteOptionsFor` gives
     * both from a data set).
     */
    features?: { chat?: boolean; systemMessaging?: boolean; reach?: boolean };
    requesterMeta?: Record<string, any>;
    /**
     * Opt-in, recommended (APP-DESCRIPTION.md § The requester's profile, plan 147): point the invite at the
     * requester's profile name and picture (`requesterMeta.hdsProfile`). `true` mints or reuses the account's profile
     * share with this connection (`appDescription.ensureProfileShare`); a string is that share's endpoint, kept by the
     * app (a group's members, whose tokens cannot mint it).
     */
    shareProfile?: boolean | string;
    to?: string | null;
  }
): Promise<{ inviteEventId: string; capabilityUrl: string; mode: string; expiresAt: number | null | undefined }> {
  if (params.expiresAt === null && params.mode !== 'open-link') {
    throw new Error('createInviteWithFormSpec: expiresAt null (no expiry) requires mode "open-link"');
  }
  if (params.features?.reach === true && params.accessType !== 'app') {
    throw new Error('createInviteWithFormSpec: features.reach needs accessType "app" (a delegable grant)');
  }
  const requesterMeta: Record<string, any> = Object.assign(
    { displayName: params.displayName, appId: params.appCode },
    params.requesterMeta ?? {}
  );
  if (params.shareProfile) {
    const apiEndpoint = typeof params.shareProfile === 'string'
      ? params.shareProfile
      : await ensureProfileShare(connection as any);
    if (profileEndpointOf({ hdsProfile: { apiEndpoint } })) requesterMeta.hdsProfile = { apiEndpoint };
  }
  const request: any = {
    title: cmcText(params.title ?? params.formSpec.title ?? { en: params.displayName }),
    description: cmcText(params.description ?? params.formSpec.description ?? { en: '' }),
    consent: cmcText(params.consent ?? params.formSpec.consent ?? { en: '' }),
    permissions: params.requestedPermissions
  };
  if (params.features) request.features = params.features;
  if (params.expiresAt === null) request.expiresAt = null;
  else if (params.expiresAt) request.expiresAt = params.expiresAt;
  if (params.accessType) request.accessType = params.accessType;
  if (params.requireVerifiedEmail === true) request.requireVerifiedEmail = true;
  const content: any = {
    to: params.to === undefined ? null : params.to,
    capabilityRequested: true,
    request,
    requesterMeta,
    // HDS-extension: snapshot the FormSpec on the trigger event content
    // so the capability-mint hook copies it into the offer event.
    hdsFormSpec: formSpecForPerson(params.formSpec)
  };
  if (params.mode && params.mode !== 'single-use') {
    content.capability = { mode: params.mode };
  }
  const event = await connection.apiOne('events.create', {
    streamIds: [params.scopeStreamId],
    type: CMC_EVENT_TYPES.INVITE_TRIGGER,
    content
  } as any, 'event') as any;
  return {
    inviteEventId: event.id,
    capabilityUrl: event?.content?.capabilityUrl,
    mode: event?.content?.capability?.mode ?? params.mode ?? 'single-use',
    expiresAt: event?.content?.capabilityExpiresAt ?? event?.content?.request?.expiresAt
  };
}

/**
 * Patient-side: mirror the FormSpec snapshot onto the patient's own
 * `consent/accept-cmc` event content post-accept. Without this the
 * snapshot is unreachable on the patient side (the doctor's trigger
 * event is gone behind the consumed capability).
 *
 * @param connection Patient's master connection.
 * @param acceptEventId The patient's accept event id (from `cmc.acceptInvite`'s return).
 * @param formSpec Snapshot read pre-accept (e.g. via `readOfferWithFormSpec`).
 */
export async function mirrorFormSpecOnAcceptEvent (
  connection: pryv.Connection,
  acceptEventId: string,
  formSpec: FormSpec
): Promise<pryv.Event> {
  const current = await connection.apiOne('events.getOne', {
    id: acceptEventId
  }, 'event') as any;
  const mergedContent = { ...(current?.content || {}), hdsFormSpec: formSpec };
  return await connection.apiOne('events.update', {
    id: acceptEventId,
    update: { content: mergedContent } as any
  }, 'event');
}

/**
 * Patient-side: pre-accept, read the full offer trigger-event content
 * including any `hdsFormSpec` snapshot. The SDK's `cmc.readOffer` filters
 * to a fixed shape and drops HDS-extension fields, so this is a thin
 * variant that returns the raw content.
 *
 * Single-use capabilities consume on accept — call this BEFORE `cmc.acceptInvite`.
 */
export async function readOfferWithFormSpec (
  capabilityUrl: string,
  opts?: { pryv?: any }
): Promise<{ content: any; hdsFormSpec: FormSpec | null }> {
  const pryvMod = (opts && opts.pryv) || (pryv as any);
  const cap = new pryvMod.Connection(capabilityUrl);
  const events = await cap.apiOne('events.get', {
    types: [CMC_EVENT_TYPES.INVITE_TRIGGER],
    limit: 1
  }, 'events') as any[];
  if (!events || events.length === 0) {
    throw new Error('readOfferWithFormSpec: capability offer stream empty');
  }
  const content = events[0]?.content || {};
  return {
    content,
    hdsFormSpec: content.hdsFormSpec ?? null
  };
}

/**
 * Derive the `requestedPermissions` array for `cmc.createInvite` from a
 * FormSpec. If the FormSpec has no real permissions (chat-only data set),
 * inject the `hds-noop` placeholder so the CMC schema's non-empty-
 * permissions check passes (Q-F4 lock).
 *
 * The placeholder grants `read` on an empty patient-side stream — a
 * functional no-op. The patient's hds-webapp provisions `hds-noop` at
 * first launch (Q-F3: patient-only).
 *
 * Note: the stream is plain `hds-noop` (no colon prefix) — `:hds:` is
 * not a registered system-stream namespace on open-pryv.io, so the
 * api-server's streams.create rejects `:hds:noop` with `invalid-request-
 * structure`. A regular user stream works fine.
 */
export function deriveCmcPermissions (formSpec: FormSpec): Permission[] {
  const perms = (formSpec.permissions || []).filter(p => p && p.streamId && p.level);
  if (perms.length > 0) return perms;
  return [{ ...HDS_NOOP_PERMISSION }];
}

/**
 * Patient-side: provision the `hds-noop` stream used by the chat-only
 * placeholder permission. Idempotent — re-runs OK.
 */
export async function provisionHdsNoop (connection: pryv.Connection): Promise<void> {
  try {
    await connection.apiOne('streams.create', {
      id: HDS_NOOP_STREAM_ID,
      name: 'HDS no-op (CMC chat-only placeholder)'
    });
  } catch (e: any) {
    const code = e?.innerObject?.id ?? e?.id;
    if (code === 'item-already-exists') return;
    throw e;
  }
}

/**
 * Doctor-side helper: did the FormSpec produce a chat-only invite (i.e.
 * its only granted permission is `hds-noop`)? Used by listInviteRecordsFor
 * + PatientsTable to surface "chat-only relationship" badges.
 */
export function isChatOnlyFormSpec (formSpec: FormSpec | null | undefined): boolean {
  if (!formSpec) return false;
  const perms = (formSpec.permissions || []).filter(p => p && p.streamId && p.level);
  return perms.length === 0;
}
