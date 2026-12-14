import { AppManagingAccount } from './AppManagingAccount.ts';
import { AppClientAccount } from './AppClientAccount.ts';
import { Application } from './Application.ts';
import { CollectorRequest } from './CollectorRequest.ts';
import { Contact } from './Contact.ts';
import { Questionnaire } from './Questionnaire.ts';
export { getOrCreateBridgeAccess, ensureBridgeAccess } from './bridgeAccess.ts';
export type { BridgeAccessOptions, BridgeAccessResult } from './bridgeAccess.ts';

// Catalogue connectors: matching rule, connector access, status; hook executor; offer streams.
export {
  CONNECTOR_STATUS_TYPE,
  CONNECTOR_ACCESS_EXPIRE_AFTER,
  CONNECTOR_ACCESS_REUSE_MIN_SECONDS,
  connectorCmcAppCode,
  connectorIdFromCmcAppCode,
  findConnectorAccesses,
  connectorAccessName,
  syncStatusLeafFor,
  connectorAccessRefusal,
  getOrCreateConnectorAccess,
  disconnectedStatusContent,
  markConnectorDisconnected
} from './connectors.ts';
export type { ConnectorAccessLike, ConnectorConnection, ConnectorStatusContent } from './connectors.ts';
export {
  expand,
  executeHook,
  executeDisconnect,
  userApiUrlOf,
  hookVars,
  HOOK_CAPABILITIES,
  DISCONNECT_TIMEOUT_MS,
  HOOK_NETWORK_ERROR_CODE,
  UnresolvedVariableError,
  HookInitiateError,
  HookOpenUrlError
} from './hookExecutor.ts';
export type {
  HookHttpStep,
  HookOpenStep,
  HookResyncStep,
  HookDescriptor,
  HookContext,
  HookResult,
  DisconnectResult
} from './hookExecutor.ts';
export { offerStreamsToCreate, offerStreamsToApiCalls } from './offerStreams.ts';
export type { ModelStreams, StreamToCreate } from './offerStreams.ts';
export {
  getSectionItemLabels,
  collectItemLabelsFromSections,
  collectItemLabels
} from './itemLabels.ts';
export type {
  ItemLabels,
  ItemCustomization,
  ItemLabelSource,
  ItemLabelsWithSource,
  CollectItemLabelsOptions
} from './itemLabels.ts';
export { LEGACY_CHAT_TYPE, legacyChatStreams, legacyChatSource, legacyChatMessages } from './legacyChat.ts';
export type { LegacyChatSource, LegacyChatEventLike, LegacyChatMessage } from './legacyChat.ts';
export { dataName, permissionView } from './permissionLabels.ts';
export type { PermissionView, PermissionLabelOptions } from './permissionLabels.ts';
export { AppManagingAccount, AppClientAccount, Application, CollectorRequest, Contact, Questionnaire };

// Plan 71 — questionnaire shapes (used by hds-forms-js renderer + dashboards)
export type {
  QuestionScope,
  QuestionSubField,
  QuestionDef,
  AnswerStatus,
  AnswerEntry,
  QuestionnaireRequestContent,
  QuestionnaireRequester,
  QuestionnaireRequestEventContent,
  QuestionnaireAnswerContent
} from './interfaces.ts';

// Plan 71 — Questionnaire coverage check against a CollectorRequest's permissions.
export { checkQuestionnaireCoverage } from './questionnaireCoverage.ts';
export type {
  QuestionCoverage,
  QuestionnaireCoverageReport,
  RequestCoverageLike
} from './questionnaireCoverage.ts';

// Plan 45 — custom-fields resolvers + types.
export {
  buildStreamMap,
  resolveStreamCustomField,
  resolveStreamCustomFieldDetailed,
  streamCustomFieldToVirtualItem,
  customFieldDeclarationToVirtualItem
} from './resolveStream.ts';
export type {
  CustomFieldResolution,
  ResolutionKind,
  VirtualItemDef,
  VirtualItemFieldType
} from './resolveStream.ts';

export { isEmptyDef } from './customFieldTypes.ts';
export {
  loadTemplate,
  loadTemplateFromUrl,
  isCustomFieldDeclaration,
  isExistingStreamRef
} from './loader.ts';
export type { LoadTemplateFromUrlOptions } from './loader.ts';

// Plan 108 — data-set templates published by apps (hds-dataset.json).
export {
  templateScope,
  templateScopeHash,
  scopeHashMatches,
  diffTemplateScope,
  diffFormSpecWithTemplate,
  semverBump,
  templateToFormSpec,
  templateSource,
  withAppPrivatePermissions
} from './datasetTemplate.ts';
export type { TemplateScopeDiff, TemplateBump, TemplateToFormSpecResult } from './datasetTemplate.ts';
export { DATASET_TEMPLATE_FORMAT, APP_PRIVATE_PURPOSE } from './templateTypes.ts';
export type {
  CustomFieldEventType,
  EmptyDef,
  HDSCustomFieldDef,
  HDSCustomField
} from './customFieldTypes.ts';
export type {
  StreamPermission,
  ExistingStreamRef,
  CustomFieldDeclaration,
  AppTemplateSection,
  AppTemplate,
  DatasetTemplate,
  DatasetTemplateApp
} from './templateTypes.ts';
