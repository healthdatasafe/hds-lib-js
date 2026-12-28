import { localizeText } from './localizeText.ts';
import { cmcText } from './cmc/cmcText.ts';
import * as settings from './settings.ts';
import { pryv, cmc, encryption, delegation, PRYV_DEFAULT_TIMEOUTS, setPryvDefaultTimeouts, getPryvDefaultTimeouts } from './patchedPryv.ts';
import type { PryvTimeouts } from './patchedPryv.ts';
import { HDSModel } from './HDSModel/HDSModel.ts';
import * as appTemplates from './appTemplates/appTemplates.ts';
import * as logger from './logger.ts';
import { HDSService } from './HDSService.ts';
import * as HDSModelInitAndSingleton from './HDSModel/HDSModelInitAndSingleton.ts';
import * as toolkit from './toolkit/index.ts';
import { durationToSeconds, durationToLabel, formatDuration } from './utils/duration.ts';
import { cycleDayAt, eventDayNumber } from './utils/calendarDay.ts';
import { cyclePhaseAt } from './utils/cyclePhase.ts';
import { shiftOf, shiftInCycle, coverlinesOf, temperatureRuleOf, isManualTemperatureRule, TEMPERATURE_RULES } from './utils/temperatureShift.ts';
import { computeReminders } from './HDSModel/reminders.ts';
import { eventToShortText, eventToShortTextWithOrigin, formatEventDate, compositeParts } from './HDSModel/eventToShortText.ts';
import { LAB_RESULT_CODED, LAB_COMPARATORS, labComparatorOf, isExactLabValue, labNumberOf, labUnitText, labResultCodedText, labValueToFhir, labLoincOf, labSeriesKey, isValidLoincCode, checkLabResultCoded, optInItemOfLoinc, labResultThemesOf, labResultThemeOf, codedStreamFor, codedStreamForTheme } from './HDSModel/labResults.ts';
import { ucumUnitKey, sameUcumReading, shiftDecimal, rescaleExponent, findRescale, rescalePrinted, checkRescaledFrom, checkedRescaledFrom, rescaledFromText } from './HDSModel/rescale.ts';
import { NUTRITION_REGIMEN, checkNutritionRegimen, nutritionRegimenState, nutritionRegimenText } from './HDSModel/nutrition.ts';
import { ENCOUNTER_VISIT, PROVIDER_PRACTITIONER, PROVIDER_ORGANIZATION, IDENTIFIER_SYSTEM_GLN, IDENTIFIER_SYSTEM_ZSR, IDENTIFIER_SYSTEM_URI, DOCUMENT_UNIQUE_ID_KEY, contentEventIds, withRelatedMirror, checkRelatedMirror, normalizeDocumentUniqueId, documentUniqueIdKey } from './HDSModel/encounters.ts';
import { GENETIC_VARIANT_CODED, geneticVariantText } from './HDSModel/genetics.ts';
import { IMMUNIZATION_CODED, immunizationText } from './HDSModel/immunization.ts';
import { MEDICATION_INTAKE_TYPES, MEDICATION_PRESCRIPTION_TYPES, medicationIntakeKind, isSkipped, isCodedDrug } from './HDSModel/medication.ts';
import { ENTERABLE_ITEM_TYPES } from './HDSModel/HDSItemDef.ts';
import { MonitorScope } from './MonitorScope.ts';
import { HDSSettings, SETTING_TYPES } from './settings/HDSSettings.ts';
import { HDSProfile, PROFILE_FIELDS } from './settings/HDSProfile.ts';
import { resolveAccountPreference, hasAccountPreference, saveLanguage } from './settings/accountPreferences.ts';
import { HDSModelConversions } from './HDSModel/HDSModel-Conversions.ts';
import { HDSModelConverters } from './HDSModel/HDSModel-Converters.ts';
import { HDSModelPreferred, getPreferredInput, getPreferredDisplay, CERVICAL_FLUID_METHOD_KEY, CERVICAL_FLUID_METHOD_LEGACY_KEY } from './HDSModel/HDSModel-Preferred.ts';
import { HDSModelAppStreams } from './HDSModel/HDSModel-AppStreams.ts';
import { EuclidianDistanceEngine } from './converters/EuclidianDistanceEngine.ts';
import { HDSLibError } from './errors.ts';
import { extractOverloadAsDefinitions } from './HDSModel/overloadExtract.ts';
import * as cmcFormSpec from './cmc/formSpec.ts';
import * as cmcAppScope from './cmc/appScope.ts';
import * as cmcConstants from './cmc/constants.ts';
import * as cmcDataExport from './cmc/dataExport.ts';
import * as cmcScope from './cmc/scope.ts';
import * as cmcDocuments from './cmc/documents.ts';
import * as cmcItemReminders from './cmc/itemReminders.ts';
import * as cmcConversation from './cmc/conversation.ts';
import * as cmcHandOver from './cmc/handOver.ts';
import * as cmcReach from './cmc/reach.ts';
import * as curation from './cmc/curation.ts';
import * as correctionsHelpers from './HDSModel/corrections.ts';
import * as correctionIds from './cmc/correctionIds.ts';
import * as correctionStreams from './cmc/correctionStreams.ts';
import * as appDescription from './appDescription.ts';
import * as readerQuota from './reader/quota.ts';
import * as readerSession from './reader/session.ts';
import * as researchEligibility from './research/eligibility.ts';
import * as researchRelationship from './research/relationship.ts';
export type { Localizable, localizableText } from './localizeText.ts';
export type { FormatEventDateOptions, EventDateSource, ShortTextOrigin, ShortTextResult, CompositePart } from './HDSModel/eventToShortText.ts';
export type { LabComparator, LabFhirValue, LabResultCodedIssue, LabResultThemes, CodedStreamForOptions } from './HDSModel/labResults.ts';
export type { RescaleEntry, RescaledFrom, RescaledValue, PrintedRefRange } from './HDSModel/rescale.ts';
export type { NutritionRegimenIssue, NutritionRegimenState } from './HDSModel/nutrition.ts';
export type { ContentEventIdField, ContentEventId, RelatedMirrorIssue } from './HDSModel/encounters.ts';
export type { MedicationIntakeKind } from './HDSModel/medication.ts';
export type { VocabularyDef, VocabularyValue, VocabularyScale } from './HDSModel/HDSModel-Vocabularies.ts';
export type { DocumentKindDef, DocumentKindCoding } from './HDSModel/HDSModel-DocumentKinds.ts';
export type { MonitorScopeConfig, MonitorScopeCallbacks, MonitorScopeLiveState } from './MonitorScope.ts';
export type { ReminderConfig, PlausibleRange } from './HDSModel/HDSItemDef.ts';
export type { ReminderSource, ReminderStatus } from './HDSModel/reminders.ts';
export type { CyclePhase, CycleBasis, CyclePhaseResult, CycleEventLike } from './utils/cyclePhase.ts';
export type { TemperatureRule, TemperatureRuleId, CalculatedTemperatureRule, ManualTemperatureRule, TemperatureShift, TemperaturePoint, TemperatureSeries, TemperatureShiftOptions, TemperatureShiftInCycle, Coverline } from './utils/temperatureShift.ts';
export type { SettingKey, SettingsValues, DateFormat, UnitSystem, Theme } from './settings/HDSSettings.ts';
export type { ProfileKey, ProfileValues } from './settings/HDSProfile.ts';
export type { AccountPreferenceKey, SaveLanguageResult } from './settings/accountPreferences.ts';
export type { ConverterPack, ConversionResult as ConverterConversionResult, ObservationVector, SourceBlock, MethodDef, TemperatureRuleDef } from './converters/types.ts';
export type { PreferredConfig } from './HDSModel/HDSModel-Preferred.ts';
export type { AppStreamDef } from './HDSModel/HDSModel-AppStreams.ts';
export type { HDSModelOverload } from './HDSModel/HDSModel-Overload.ts';
export type { InitHDSModelOptions } from './HDSModel/HDSModelInitAndSingleton.ts';

export type { CorrectionKind, ProfessionalRole, EntryLike as CorrectionEntryLike, CorrectionLike, Corrected, CorrectionIssue, BuildCorrectionParams, CorrectionState } from './HDSModel/corrections.ts';
export type { CorrectionOfferIssue } from './cmc/correctionIds.ts';
export type { CorrectionStream } from './cmc/correctionStreams.ts';

export const getHDSModel = HDSModelInitAndSingleton.getModel;
export const initHDSModel = HDSModelInitAndSingleton.initHDSModel;
/** A professional's correction of one entry (data-model 4.43.0 CORRECTIONS.md), and `hdsTextFormat` (markdown text). */
const corrections = { ...correctionsHelpers, ...correctionIds, ...correctionStreams };
export type { Curation, CurationChange, CurationBadge, CurationReason, CurationField, CurateParams } from './cmc/curation.ts';
/** A third party's curation of a value, the earlier value in the event history (data-model 4.59.0, PROVENANCE.md § clientData.hdsCuration). */
export { curation };
export { PRYV_DEFAULT_TIMEOUTS, setPryvDefaultTimeouts, getPryvDefaultTimeouts };
export type { PryvTimeouts };
export { corrections, pryv, cmc, encryption, delegation, settings, HDSService, HDSModel, appTemplates, localizeText, localizeText as l, toolkit, logger, durationToSeconds, durationToLabel, formatDuration, cycleDayAt, eventDayNumber, cyclePhaseAt, shiftOf, shiftInCycle, coverlinesOf, temperatureRuleOf, isManualTemperatureRule, TEMPERATURE_RULES, computeReminders, eventToShortText, eventToShortTextWithOrigin, formatEventDate, compositeParts, LAB_RESULT_CODED, LAB_COMPARATORS, labComparatorOf, isExactLabValue, labNumberOf, labUnitText, labResultCodedText, labValueToFhir, labLoincOf, labSeriesKey, isValidLoincCode, checkLabResultCoded, optInItemOfLoinc, labResultThemesOf, labResultThemeOf, codedStreamFor, codedStreamForTheme, ucumUnitKey, sameUcumReading, shiftDecimal, rescaleExponent, findRescale, rescalePrinted, checkRescaledFrom, checkedRescaledFrom, rescaledFromText, NUTRITION_REGIMEN, checkNutritionRegimen, nutritionRegimenState, nutritionRegimenText, ENCOUNTER_VISIT, PROVIDER_PRACTITIONER, PROVIDER_ORGANIZATION, IDENTIFIER_SYSTEM_GLN, IDENTIFIER_SYSTEM_ZSR, IDENTIFIER_SYSTEM_URI, DOCUMENT_UNIQUE_ID_KEY, contentEventIds, withRelatedMirror, checkRelatedMirror, normalizeDocumentUniqueId, documentUniqueIdKey, GENETIC_VARIANT_CODED, geneticVariantText, IMMUNIZATION_CODED, immunizationText, MEDICATION_INTAKE_TYPES, MEDICATION_PRESCRIPTION_TYPES, medicationIntakeKind, isSkipped, isCodedDrug, ENTERABLE_ITEM_TYPES, MonitorScope, HDSSettings, SETTING_TYPES, HDSProfile, PROFILE_FIELDS, resolveAccountPreference, hasAccountPreference, saveLanguage, HDSModelConversions, HDSModelConverters, HDSModelPreferred, getPreferredInput, getPreferredDisplay, CERVICAL_FLUID_METHOD_KEY, CERVICAL_FLUID_METHOD_LEGACY_KEY, HDSModelAppStreams, EuclidianDistanceEngine, HDSLibError, extractOverloadAsDefinitions, cmcFormSpec, cmcAppScope, cmcConstants, cmcDataExport, cmcScope, cmcDocuments, cmcItemReminders, cmcConversation, cmcHandOver, cmcReach, cmcText, appDescription, researchEligibility, researchRelationship, readerQuota, readerSession };
export type { ReachInviteOptions, AcceptWithReachOptions, AcceptWithReachResult, TurnReachOffResult, ReachTextKey } from './cmc/reach.ts';
/** The Reader's quota state (plan 128 phase Q): what an app may offer now. */
export type { QuotaState as ReaderQuotaState, QuotaStateName as ReaderQuotaStateName, QuotaWhat as ReaderQuotaWhat, QuotaScope as ReaderQuotaScope, ReaderIntake, FetchedQuota as FetchedReaderQuota } from './reader/quota.ts';
/** The Reader session client (plan 128 phase S): the partner service, the session API, a draft as a conversation. */
export type { CostRecord as ReaderCostRecord, DocumentStatus as ReaderDocumentStatus, SessionStatus as ReaderSessionStatus, Envelope as ReaderEnvelope, DraftQuestion, DraftView, AnswerIn as ReaderAnswerIn, Profile as ReaderProfile, ExpectedIdentity as ReaderExpectedIdentity, IdentityResults as ReaderIdentityResults, OpenResults as ReaderOpenResults, SubmitResults as ReaderSubmitResults, StatusResults as ReaderStatusResults, CloseResults as ReaderCloseResults, Source as ReaderSource, WaitOptions as ReaderWaitOptions, ClientOptions as ReaderClientOptions, PartnerClient as ReaderPartnerClient, SessionClient as ReaderSessionClient, SessionConversation } from './reader/session.ts';
export type { AppManifest, AppOpenLinks, CatalogueEntryLike, OAuthClientLike, AppTrust, AppDescription, DescribeAppInput, LocalizedMap } from './appDescription.ts';
export type { EligibilityRequest, EligibilityCriterion, EligibilityRule, EligibilityQuestion, EligibilityAnswerDef, EligibilityAnswers, EligibilityOutcome, EligibilityOutcomes, EligibilityResult, EligibilityBand, EligibilityIssue } from './research/eligibility.ts';
export type { ResearchAlert, ResearchAlertKind } from './research/relationship.ts';
export type { FormSpec, FormSpecRecord, FormSpecItemKeyIssue, FormSpecItemKeyIssueReason, FormSpecSource, FormSpecOpenLink } from './cmc/formSpec.ts';
export type { TemplateScopeDiff, TemplateBump, TemplateToFormSpecResult } from './appTemplates/datasetTemplate.ts';
export type { LoadTemplateFromUrlOptions } from './appTemplates/loader.ts';
export type { DataExportRequest, DataExportRequestParams } from './cmc/dataExport.ts';
export type { ScopePermission, ScopeMessage, ScopeRelationship, ScopeUpdateHds, ScopeChangeOptions, ScopeChangeResult, StopSharingRefusal, StopSharingPlan, PlanStopSharingOptions, SharingNote, ScopeRequestHds, ProposeDataSetUpdateOptions, ProposeDataSetUpdateResult, ScopeRequestRecord } from './cmc/scope.ts';
export type { DocumentAlertKind, ShareDirection, ShareStream, DocumentRelationship, DocumentAlert, ShareDocumentResult, StopSharingDocumentsResult, ReceiveRefusal, DocumentsRelationshipCandidate } from './cmc/documents.ts';
export type { ItemReminder, ReminderSection, ItemReminderRefusal } from './cmc/itemReminders.ts';
export type { ConversationAlertKind, ConversationItemKind, TaskStatus, AnswerAction, ConversationDirection, ConversationStream, ConversationStreams, ConversationRelationship, ConversationItem, ConversationAlert, ProposedValueState, ProposedValueView, QuestionView, AnsweredDate, DocumentConversation, ProposalRefusal, ProfileForMatch, OtherNameForMatch, ValueCorrection, Decision, AnswerWritten, AcceptRefusal, ProposedValuesWritten } from './cmc/conversation.ts';
export type { ReaderCheckConsent, CheckedPerson, HandOverRefusal, HandOverTarget, HandOverSource, EnteredValue, EnteredRefusal } from './cmc/handOver.ts';
export type { PermissionView, PermissionLabelOptions } from './appTemplates/permissionLabels.ts';
export type { LegacyChatSource, LegacyChatEventLike, LegacyChatMessage } from './appTemplates/legacyChat.ts';
export type {
  Delegation, DelegateRecord, ControlledRecord, DelegationRecord, DelegateIdentity,
  RelationshipStatus, DelegationError, DelegationErrorId, TokenResult,
  CreateAccountParams, CreateAccountResult
} from '@pryv/delegation';
// Group membership (@pryv/cmc 3.21): a group account's members and its offboarding sweeps.
export type { MemberRecord, SweepRecord } from '@pryv/cmc';

// Plan 45 — top-level type re-exports so consumers can `import type { CustomFieldDeclaration } from 'hds-lib'`.
export type {
  CustomFieldEventType,
  EmptyDef,
  HDSCustomFieldDef,
  HDSCustomField
} from './appTemplates/customFieldTypes.ts';
export type {
  StreamPermission,
  ExistingStreamRef,
  CustomFieldDeclaration,
  AppTemplateSection,
  AppTemplate,
  DatasetTemplate,
  DatasetTemplateApp
} from './appTemplates/templateTypes.ts';
export type {
  CustomFieldResolution,
  ResolutionKind,
  VirtualItemDef,
  VirtualItemFieldType
} from './appTemplates/resolveStream.ts';

// also exporting default for typescript to capture HDSLib.. there is surely a nicer way to do
const HDSLib = {
  getHDSModel,
  initHDSModel,
  corrections,
  curation,
  pryv,
  PRYV_DEFAULT_TIMEOUTS,
  setPryvDefaultTimeouts,
  getPryvDefaultTimeouts,
  cmc,
  encryption,
  delegation,
  settings,
  HDSService,
  HDSModel,
  appTemplates,
  localizeText,
  l: localizeText,
  toolkit,
  logger,
  durationToSeconds,
  durationToLabel,
  formatDuration,
  cycleDayAt,
  eventDayNumber,
  cyclePhaseAt,
  shiftOf,
  shiftInCycle,
  coverlinesOf,
  temperatureRuleOf,
  isManualTemperatureRule,
  TEMPERATURE_RULES,
  computeReminders,
  eventToShortText,
  eventToShortTextWithOrigin,
  formatEventDate,
  compositeParts,
  LAB_RESULT_CODED,
  LAB_COMPARATORS,
  labComparatorOf,
  isExactLabValue,
  labNumberOf,
  labUnitText,
  labResultCodedText,
  labValueToFhir,
  labLoincOf,
  labSeriesKey,
  isValidLoincCode,
  checkLabResultCoded,
  optInItemOfLoinc,
  labResultThemesOf,
  labResultThemeOf,
  codedStreamFor,
  codedStreamForTheme,
  ucumUnitKey,
  sameUcumReading,
  shiftDecimal,
  rescaleExponent,
  findRescale,
  rescalePrinted,
  checkRescaledFrom,
  checkedRescaledFrom,
  rescaledFromText,
  NUTRITION_REGIMEN,
  checkNutritionRegimen,
  nutritionRegimenState,
  nutritionRegimenText,
  ENCOUNTER_VISIT,
  PROVIDER_PRACTITIONER,
  PROVIDER_ORGANIZATION,
  IDENTIFIER_SYSTEM_GLN,
  IDENTIFIER_SYSTEM_ZSR,
  IDENTIFIER_SYSTEM_URI,
  DOCUMENT_UNIQUE_ID_KEY,
  contentEventIds,
  withRelatedMirror,
  checkRelatedMirror,
  normalizeDocumentUniqueId,
  documentUniqueIdKey,
  GENETIC_VARIANT_CODED,
  geneticVariantText,
  IMMUNIZATION_CODED,
  immunizationText,
  MEDICATION_INTAKE_TYPES,
  MEDICATION_PRESCRIPTION_TYPES,
  medicationIntakeKind,
  isSkipped,
  isCodedDrug,
  ENTERABLE_ITEM_TYPES,
  MonitorScope,
  HDSSettings,
  SETTING_TYPES,
  HDSProfile,
  PROFILE_FIELDS,
  resolveAccountPreference,
  hasAccountPreference,
  saveLanguage,
  HDSModelConversions,
  HDSModelConverters,
  HDSModelPreferred,
  getPreferredInput,
  getPreferredDisplay,
  CERVICAL_FLUID_METHOD_KEY,
  CERVICAL_FLUID_METHOD_LEGACY_KEY,
  HDSModelAppStreams,
  EuclidianDistanceEngine,
  HDSLibError,
  extractOverloadAsDefinitions,
  cmcFormSpec,
  cmcAppScope,
  cmcConstants,
  cmcDataExport,
  cmcScope,
  cmcDocuments,
  cmcItemReminders,
  cmcConversation,
  cmcHandOver,
  cmcReach,
  cmcText,
  appDescription,
  researchEligibility,
  researchRelationship,
  readerQuota,
  readerSession
};
export default HDSLib;
