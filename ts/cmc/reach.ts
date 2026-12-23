/**
 * Relationship reach (plan 133 Part E2, open-pryv.io 2.0.0-rc.111+, CMC README § "Relationship reach").
 *
 * A practice's data set can be **delegable with reach**: the invite asks `accessType: 'app'` (the grant is delegable)
 * and `features.reach: true`. When the patient accepts with `features.reach: true` too, the practice's connected
 * systems and apps (a FHIR backend client, an EHR app it authorized) may obtain short-lived, read-only accesses on her
 * account through the grant, each named on her access list. She can turn it off later without ending the relationship
 * (a `consent/scope-update-cmc` carrying `features: { reach: false }`); only a new accept turns it on again.
 *
 * This module holds every HDS piece of it: the data-set option, the invite options it gives, the offer check, the
 * accept with reach, the patient's reach off, and the texts both sides show.
 */

import { cmc } from '../patchedPryv.ts';
import { localizeText, type localizableText } from '../localizeText.ts';
import type { FormSpec } from './formSpec.ts';

/** The CMC relationship feature. */
export const REACH_FEATURE = 'reach';

/** The access type a reach invite asks: a delegable grant. */
export const REACH_ACCESS_TYPE = 'app';

/** Event type of the accept trigger and of the patient's scope update. */
const ET_ACCEPT = 'consent/accept-cmc';
const ET_SCOPE_UPDATE = 'consent/scope-update-cmc';

// ---------------------------------------------------------------------------------------------------------------------
// Data set (practice side)
// ---------------------------------------------------------------------------------------------------------------------

/** Whether a data set is delegable with reach (`formSpec.features.reach`). */
export function dataSetOffersReach (formSpec: Pick<FormSpec, 'features'> | null | undefined): boolean {
  return formSpec?.features?.reach === true;
}

/** The data set with the reach option set or removed (a copy; `features` dropped when it ends up empty). */
export function withReachOption<T extends Pick<FormSpec, 'features'>> (formSpec: T, on: boolean): T {
  const features = { ...(formSpec.features ?? {}) };
  if (on) features.reach = true; else delete features.reach;
  const out = { ...formSpec };
  if (Object.keys(features).length > 0) out.features = features; else delete out.features;
  return out;
}

/** What an invite for a data set asks, for `cmcFormSpec.createInviteWithFormSpec`. */
export interface ReachInviteOptions {
  /** `'app'` on a data set with reach; absent otherwise (the plugin's `shared`). */
  accessType?: 'app';
  features: { chat: boolean; reach?: true };
}

/**
 * The invite options of a data set: `chat` always explicit (the patient app does not guess from an absent field), and
 * on a data set with reach a delegable grant with `features.reach: true`. Never delegable otherwise (V2: only a data
 * set the practice made delegable).
 */
export function inviteOptionsFor (formSpec: Pick<FormSpec, 'features'> | null | undefined): ReachInviteOptions {
  const options: ReachInviteOptions = { features: { chat: !!formSpec?.features?.chat } };
  if (dataSetOffersReach(formSpec)) {
    options.accessType = REACH_ACCESS_TYPE;
    options.features.reach = true;
  }
  return options;
}

// ---------------------------------------------------------------------------------------------------------------------
// Offer and relationship
// ---------------------------------------------------------------------------------------------------------------------

/** An offer as `cmc.readOffer` answers it, or the raw offer content (`cmcFormSpec.readOfferWithFormSpec`). */
type OfferLike = {
  accessType?: unknown;
  features?: unknown;
  request?: { accessType?: unknown; features?: unknown } | null;
} | null | undefined;

/** Whether an offer asks reach: a delegable invite (`accessType: 'app'`) with `features.reach: true`. */
export function offerAsksReach (offer: OfferLike): boolean {
  if (offer == null) return false;
  const accessType = offer.request?.accessType ?? offer.accessType;
  const features = (offer.request?.features ?? offer.features) as { reach?: unknown } | null | undefined;
  return accessType === REACH_ACCESS_TYPE && features?.reach === true;
}

/**
 * Whether a relationship has reach on, from its resolved features: a grant's `clientData.cmc.features`, the accept
 * trigger's or the inbox arrival's `features`. Absent is off.
 */
export function featuresHaveReach (features: { reach?: unknown } | null | undefined): boolean {
  return features?.reach === true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Accept (patient side)
// ---------------------------------------------------------------------------------------------------------------------

/** `cmc.acceptInvite`'s options, plus the patient's reach choice. */
export interface AcceptWithReachOptions {
  scopeStreamId: string;
  accessName?: string;
  grantedPermissions?: Array<{ streamId: string; level: string; [k: string]: unknown }>;
  waitForCompletion?: boolean;
  completionTimeoutMs?: number;
  completionPollIntervalMs?: number;
  /**
   * The patient's choice on the reach line: `true` sends `features.reach: true`, only when the offer asks it
   * ({@link offerAsksReach}); `false` or absent sends nothing (reach off).
   */
  reach?: boolean;
  /** The offer already read (`cmc.readOffer`), to spare a second read. */
  offer?: Awaited<ReturnType<typeof cmc.readOffer>> | null;
  /** Explicit pryv module for the offer read. */
  pryv?: any;
}

export interface AcceptWithReachResult {
  acceptEventId: string;
  dataGrantAccessId: string | null;
  counterparty: { username: string | null; host: string | null; displayName?: string };
  features: Record<string, unknown>;
  status?: string;
  /** Whether the accept sent `features.reach: true`. */
  reach: boolean;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Poll a trigger until the core marks it `completed` or `failed`; the last content read on timeout. */
async function pollTrigger (conn: any, eventId: string, timeoutMs: number, intervalMs: number): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let content: any = null;
  for (;;) {
    try {
      const ev = await conn.apiOne('events.getOne', { id: eventId }, 'event');
      content = ev?.content ?? content;
    } catch {
      // keep the last read; the core may not have stored it yet
    }
    if (content?.status === 'completed' || content?.status === 'failed') return content;
    if (Date.now() >= deadline) return content;
    await sleep(intervalMs);
  }
}

/**
 * Accept an invite, with reach when the offer asks it and the patient left it on. Same options and result as
 * `cmc.acceptInvite`, plus `reach`.
 *
 * `@pryv/cmc` 3.29.0's `acceptInvite` writes only `chat` / `systemMessaging` in the accept trigger, so with reach this
 * writes the trigger itself, the way `acceptInvite` does (offer read first, consumed or withdrawn link refused before
 * anything is written, `features` resolved from the offer, completion polled, a failed trigger thrown as `CmcError`).
 * Swap to `cmc.acceptInvite(conn, url, { ...opts, features: { reach: true } })` once `@pryv/cmc` 3.30.0 ships its
 * `opts.features.reach`: this function is the only place to change.
 */
export async function acceptInvite (conn: any, capabilityUrl: string, opts: AcceptWithReachOptions): Promise<AcceptWithReachResult> {
  const { reach: wanted, offer: givenOffer, pryv: pryvMod, ...cmcOpts } = opts;
  if (!cmcOpts.scopeStreamId) throw new Error('cmcReach.acceptInvite: opts.scopeStreamId is required');
  let offer = givenOffer ?? null;
  if (wanted === true && offer == null) {
    try {
      offer = await cmc.readOffer(capabilityUrl, pryvMod ? { pryv: pryvMod } : undefined);
    } catch {
      offer = null;
    }
  }
  if (wanted !== true || !offerAsksReach(offer)) {
    const res: any = await cmc.acceptInvite(conn, capabilityUrl, cmcOpts as any);
    return { ...res, reach: false };
  }
  // offer is set and asks reach from here
  const o = offer as NonNullable<typeof offer>;
  if (o.capabilityState === 'consumed') {
    throw new cmc.CmcError('CMC accept refused: the capability was already accepted', cmc.errorIds.CAPABILITY_CONSUMED);
  }
  if (o.capabilityState === 'invalidated') {
    throw new cmc.CmcError('CMC accept refused: the capability was withdrawn by the requester', cmc.errorIds.CAPABILITY_INVALIDATED);
  }
  const offerFeatures = (o.features ?? {}) as { chat?: boolean; systemMessaging?: boolean };
  const features = {
    chat: offerFeatures.chat !== false,
    systemMessaging: offerFeatures.systemMessaging !== false,
    reach: true
  };
  const content: Record<string, unknown> = { capabilityUrl, features };
  if (cmcOpts.accessName) content.accessName = cmcOpts.accessName;
  if (cmcOpts.grantedPermissions != null) content.grantedPermissions = cmcOpts.grantedPermissions;
  const event = await conn.apiOne('events.create', { streamIds: [cmcOpts.scopeStreamId], type: ET_ACCEPT, content }, 'event');
  const counterparty = {
    username: o.requester?.username ?? null,
    host: o.requester?.host ?? null,
    displayName: o.requester?.displayName
  };
  if (cmcOpts.waitForCompletion === false) {
    return {
      acceptEventId: event.id,
      dataGrantAccessId: event?.content?.dataGrantAccessId ?? null,
      counterparty,
      features: o.features ?? {},
      status: event?.content?.status ?? 'pending',
      reach: true
    };
  }
  const fc = await pollTrigger(conn, event.id, cmcOpts.completionTimeoutMs ?? 10000, cmcOpts.completionPollIntervalMs ?? 200) ?? {};
  if (fc.status === 'failed') {
    const reason = fc.failure?.reason ?? 'cmc-handler-threw';
    throw new cmc.CmcError('CMC accept failed: ' + reason, reason, fc.failure);
  }
  if (fc.status !== 'completed') {
    throw new cmc.CmcError('CMC accept did not complete in time', cmc.errorIds.CAPABILITY_TIMEOUT, fc);
  }
  return {
    acceptEventId: event.id,
    dataGrantAccessId: fc.dataGrantAccessId ?? null,
    counterparty,
    features: (o.features ?? fc.features ?? {}) as Record<string, unknown>,
    reach: true
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reach off (patient side)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The stream the patient writes her reach off on: the relationship's collectors stream on her account, under the
 * requester's app code (`:_cmc:apps:<requester appCode>:collectors:<counterparty slug>`).
 */
export function reachOffStreamId (requesterAppCode: string, counterpartySlug: string): string {
  return cmc.collectorStreamUnder(cmc.appScope(requesterAppCode), counterpartySlug);
}

export interface TurnReachOffResult {
  updateEventId: string;
  status: string;
}

/**
 * Turn reach off on a relationship, keeping the relationship: a `consent/scope-update-cmc` carrying
 * `features: { reach: false }` on its collectors stream ({@link reachOffStreamId}); her core deletes the reach accesses
 * of the grant first. Needs her personal token. Only a new invitation turns it on again. Throws `CmcError` when the
 * core marks the update failed (`err.id` its reason).
 */
export async function turnReachOff (
  conn: any,
  collectorStreamId: string,
  opts: { waitForCompletion?: boolean; completionTimeoutMs?: number; completionPollIntervalMs?: number } = {}
): Promise<TurnReachOffResult> {
  const event = await conn.apiOne('events.create', {
    streamIds: [collectorStreamId],
    type: ET_SCOPE_UPDATE,
    content: { features: { reach: false } }
  }, 'event');
  if (opts.waitForCompletion === false) return { updateEventId: event.id, status: event?.content?.status ?? 'pending' };
  const fc = await pollTrigger(conn, event.id, opts.completionTimeoutMs ?? 20000, opts.completionPollIntervalMs ?? 200) ?? {};
  if (fc.status === 'failed') {
    const reason = fc.failure?.reason ?? 'cmc-handler-threw';
    throw new cmc.CmcError('CMC reach off failed: ' + reason, reason, fc.failure);
  }
  return { updateEventId: event.id, status: fc.status ?? 'pending' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------------------------------------------------

/** The texts of reach, shown by the patient's apps and the practice's dashboard. `{name}`: the practice's name. */
export const REACH_TEXTS = {
  /** Patient, at accept: the separate line (a checkbox, on by default when offered). */
  acceptLine: {
    en: 'Connected systems and apps of {name} may read this data',
    fr: 'Les systèmes et applications connectés de {name} peuvent lire ces données',
    es: 'Los sistemas y aplicaciones conectados de {name} pueden leer estos datos',
    it: 'I sistemi e le app collegati di {name} possono leggere questi dati',
    'pt-BR': 'Os sistemas e aplicativos conectados de {name} podem ler estes dados'
  },
  /** Patient, at accept: under the line. */
  acceptHint: {
    en: 'For example the practice\'s medical records system. Each one is listed on your account. You can turn this off later without ending the connection.',
    fr: 'Par exemple le dossier médical du cabinet. Chacun est indiqué sur votre compte. Vous pourrez le désactiver plus tard sans mettre fin à la connexion.',
    es: 'Por ejemplo, el sistema de historias clínicas de la consulta. Cada uno aparece en su cuenta. Puede desactivarlo más tarde sin poner fin a la conexión.',
    it: 'Ad esempio la cartella clinica dello studio. Ognuno è indicato sul suo account. Potrà disattivarlo più tardi senza terminare la connessione.',
    'pt-BR': 'Por exemplo, o prontuário eletrônico do consultório. Cada um aparece na sua conta. Você pode desativar isso depois sem encerrar a conexão.'
  },
  /** Patient, on the relationship: reach on. */
  statusOn: {
    en: 'Connected systems and apps of {name} may read',
    fr: 'Les systèmes et applications connectés de {name} peuvent lire',
    es: 'Los sistemas y aplicaciones conectados de {name} pueden leer',
    it: 'I sistemi e le app collegati di {name} possono leggere',
    'pt-BR': 'Os sistemas e aplicativos conectados de {name} podem ler'
  },
  /** Patient, on the relationship: reach off. */
  statusOff: {
    en: 'Connected systems and apps of {name}: off',
    fr: 'Systèmes et applications connectés de {name} : désactivé',
    es: 'Sistemas y aplicaciones conectados de {name}: desactivado',
    it: 'Sistemi e app collegati di {name}: disattivato',
    'pt-BR': 'Sistemas e aplicativos conectados de {name}: desativado'
  },
  /** Patient: the action that turns reach off. */
  stopAction: {
    en: 'Stop connected systems of {name} reading',
    fr: 'Empêcher les systèmes connectés de {name} de lire',
    es: 'Impedir que los sistemas conectados de {name} lean',
    it: 'Impedire ai sistemi collegati di {name} di leggere',
    'pt-BR': 'Impedir que os sistemas conectados de {name} leiam'
  },
  /** Patient: confirmation of the action. */
  stopConfirm: {
    en: 'They lose access at once. The connection with {name} stays. Only a new invitation from {name} can turn this on again.',
    fr: 'Ils perdent l\'accès immédiatement. La connexion avec {name} reste. Seule une nouvelle invitation de {name} pourra le réactiver.',
    es: 'Pierden el acceso de inmediato. La conexión con {name} se mantiene. Solo una nueva invitación de {name} puede volver a activarlo.',
    it: 'Perdono l\'accesso subito. La connessione con {name} resta. Solo un nuovo invito di {name} può riattivarlo.',
    'pt-BR': 'Eles perdem o acesso na hora. A conexão com {name} continua. Só um novo convite de {name} pode reativar isso.'
  },
  /** Patient: an invitation that updates an existing connection (re-invite). */
  updateLine: {
    en: 'This invitation updates your connection with {name}. Your current connection ends once you accept it.',
    fr: 'Cette invitation met à jour votre connexion avec {name}. Votre connexion actuelle prend fin dès que vous l\'acceptez.',
    es: 'Esta invitación actualiza su conexión con {name}. Su conexión actual termina en cuanto la acepte.',
    it: 'Questo invito aggiorna la sua connessione con {name}. La connessione attuale termina non appena lo accetta.',
    'pt-BR': 'Este convite atualiza sua conexão com {name}. Sua conexão atual termina assim que você aceitar.'
  },
  /** Practice: the data-set option. */
  dataSetOption: {
    en: 'Connected systems and apps of the practice may read this data',
    fr: 'Les systèmes et applications connectés du cabinet peuvent lire ces données',
    es: 'Los sistemas y aplicaciones conectados de la consulta pueden leer estos datos',
    it: 'I sistemi e le app collegati dello studio possono leggere questi dati',
    'pt-BR': 'Os sistemas e aplicativos conectados do consultório podem ler estes dados'
  },
  /** Practice: under the option. */
  dataSetOptionHelp: {
    en: 'For the systems you connect (FHIR backend services, bulk export, EHR apps). Each patient is asked separately, may say no and may turn it off later. Patients already connected keep their current consent until they accept an updated invitation.',
    fr: 'Pour les systèmes que vous connectez (services FHIR, export en masse, applications de dossier médical). Chaque patient est consulté séparément, peut refuser et le désactiver plus tard. Les patients déjà connectés gardent leur consentement actuel jusqu\'à ce qu\'ils acceptent une invitation mise à jour.',
    es: 'Para los sistemas que conecte (servicios FHIR, exportación masiva, aplicaciones de historia clínica). A cada paciente se le pregunta por separado, puede negarse y desactivarlo más tarde. Los pacientes ya conectados conservan su consentimiento actual hasta que acepten una invitación actualizada.',
    it: 'Per i sistemi che collega (servizi FHIR, esportazione in blocco, app di cartella clinica). A ogni paziente viene chiesto separatamente, può rifiutare e disattivarlo più tardi. I pazienti già collegati mantengono il consenso attuale finché non accettano un invito aggiornato.',
    'pt-BR': 'Para os sistemas que você conecta (serviços FHIR, exportação em massa, aplicativos de prontuário). Cada paciente é consultado separadamente, pode recusar e desativar isso depois. Pacientes já conectados mantêm o consentimento atual até aceitarem um convite atualizado.'
  },
  /** Practice: a patient whose relationship has reach on. */
  patientReachOn: {
    en: 'Connected systems may read',
    fr: 'Lisible par les systèmes connectés',
    es: 'Legible por los sistemas conectados',
    it: 'Leggibile dai sistemi collegati',
    'pt-BR': 'Legível pelos sistemas conectados'
  },
  /** Practice: send an updated invitation to a patient connected before the option. */
  reinviteAction: {
    en: 'Send updated invitation',
    fr: 'Envoyer une invitation mise à jour',
    es: 'Enviar invitación actualizada',
    it: 'Invia invito aggiornato',
    'pt-BR': 'Enviar convite atualizado'
  },
  /** Practice: under the action. */
  reinviteHelp: {
    en: 'The current connection stays until the patient accepts the updated invitation, then it ends.',
    fr: 'La connexion actuelle reste jusqu\'à ce que le patient accepte l\'invitation mise à jour, puis elle prend fin.',
    es: 'La conexión actual se mantiene hasta que el paciente acepte la invitación actualizada; después termina.',
    it: 'La connessione attuale resta finché il paziente non accetta l\'invito aggiornato, poi termina.',
    'pt-BR': 'A conexão atual continua até o paciente aceitar o convite atualizado; depois ela termina.'
  },
  /** Practice: a re-invite sent, not accepted yet. */
  updatePending: {
    en: 'Update pending',
    fr: 'Mise à jour en attente',
    es: 'Actualización pendiente',
    it: 'Aggiornamento in sospeso',
    'pt-BR': 'Atualização pendente'
  }
} as const satisfies Record<string, localizableText>;

export type ReachTextKey = keyof typeof REACH_TEXTS;

/** A reach text in the preferred locale (or `opts.locale`), `{name}` replaced. */
export function reachText (key: ReachTextKey, opts: { name?: string; locale?: string } = {}): string {
  const texts = REACH_TEXTS[key] as Record<string, string>;
  const text = (opts.locale != null ? texts[opts.locale] : undefined) ?? localizeText(texts);
  return opts.name != null ? text.split('{name}').join(opts.name) : text;
}
