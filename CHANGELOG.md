# Changelog

## [Unreleased]

## [2.148.1] - 2026-12-30

### Changed

- `[RSC-V4]` matches a printed unit against the unit each option stores (a scaled-quantity `{unit, factor}` with factor 10^k shifts the rendered reading by +k), so the data-model 4.106.0 body-height vectors (`175 cm` rescaled, `1.75 m` stored as printed) pass. Test only.

## [2.148.0] - 2026-12-30

### Changed

- **`ucumUnitKey` reads the metre (data-model 4.106.0, body-height cm → m rescale):** `m` joins the atoms read with a
  prefix (`cm` reads `10^-2 m/`, `cm` and `10*-2.m` read as one unit, a bare `m` is the metre, `mm` the millimetre);
  `min`, `mm[Hg]`, `m2`, `[mi_i]` still read as written. The rescale test tolerates scaled-quantity units
  (`fhir.value.units` values `{ unit, factor }`).

## [2.147.0] - 2026-12-28

### Added

- **Opt-in analytes kept aside (data-model 4.104.0, B-2026-12-28-4):** `optInItemOfLoinc(code)` gives the opt-in item
  a LOINC code follows (the active item that owns it or guards it in `references.loincGuard`, when its stream or an
  ancestor is `consentOptIn`); `HDSModelItemsDefs.forLoincGuard(code)`; `HDSModelStreams.isConsentOptIn(streamId)`.
  `checkLabResultCoded` warns `opt-in-on-coded-stream` on a coded result whose analyte follows an opt-in item (owned,
  guarded or item-coded): it belongs on the item or is kept aside. `codedStreamFor` throws
  `lab-result-opt-in-kept-aside` for such a code instead of returning the residual stream (a writer that relied on it
  for an opt-in analyte now has to keep the result aside).

## [2.146.0] - 2026-12-28

### Changed

- **`checkLabResultCoded`, a result with no figure (data-model 4.103.0, B-2026-12-26-1):** a `lab-result/coded-v1`
  event with no `value` (`valueText` alone, `< LOQ`) of an analyte an item owns stays coded for good: no
  `owned-by-item` any more. The HDS item coding (`https://hds.ngo/fhir/CodeSystem/item`) of an active item whose unit
  options state two or more LOINC codes counts as its code (no `no-loinc`); any other item coding does not. It still
  gets `owned-on-theme-stream` on a theme stream (its place is the residual stream). A result with a `value` warns
  `owned-by-item` as before, with or without `valueText` (it moves to the item). The `consentOptIn` keep-aside rule
  is not checked here.

## [2.145.0] - 2026-12-24

### Added

- **A value rescaled by its item, step 2 (data-model 4.101.0 `clientData.hdsRescaledFrom`):** the conversation,
  hand-over, curation and correction writers carry the key.
  - `cmcConversation.correctionInPrintedUnit(pvItem, figure)`: her `correct` typed in the printed unit ("1.9" for a
    print in g/L): the item's entry applied on the digits, the `ValueCorrection` to pass as `Decision.correction`, with
    `hdsRescaledFrom` rewritten to her figure and the printed unit kept; null when the proposal carries no key that
    passes the check; throws `rescale-not-a-decimal` on a figure that is not dot decimal.
  - `curation.staleRescaledFromOf(event, update)`: `{ hdsRescaledFrom: null }` for an `events.update` that changes
    `type`, `content` or `streamIds` of an event carrying the key (for her app's apply of a `change` and its form edits).
  - `corrections.buildCorrection({ ..., rescaledFrom })` on an `add` with `extraction`; `ADD_PROVENANCE_KEYS` lists
    `hdsRescaledFrom`; the writer's `checkCorrection` refuses the key without `hdsExtraction`, beside a `corrected`
    extraction (`field-for-kind`) or failing the invariant against `corrected` (`rescaled-from`).

### Changed

- **R9:** `proposalRefusal` (so `acceptProposedValues` and `handOverRefusal`) refuses a proposal whose
  `hdsRescaledFrom` fails `checkRescaledFrom`, with the new `ProposalRefusal` `rescaled-from` (an x100 misapplied value,
  a unit the item does not list, a type that is not the entry's `to`, a key on an item stored as printed);
  `checkConversationItem` (the contact's writer, so `writeProposedValues`) refuses it too.
- **Writing a value:** `valueEventOf` copies the proposal's `hdsRescaledFrom` only under the check; after a `correct`,
  only the correction's own key from `correctionInPrintedUnit` (same item and printed unit, passing the check), never
  the proposal's: a correction on the stored scale or of the item or type writes none. A correction carrying any other
  key is refused `rescaled-from`.
- **Hand-over:** `correctionOfProposedValue` puts the proposal's key on the `add` of a value sent as proposed, beside
  `hdsExtraction`, under the check; none when sent corrected. `addProvenanceOf` copies it only with a contact's
  `hdsExtraction` and when it passes the check against `corrected`, else drops it and copies the rest.
  `provenanceAdded` counts it (an add sent without it is superseded).
- **Stale key:** `curationUpdateOf` / `curateValue` write `hdsRescaledFrom: null` on a change of `type`, `content` or
  `streamIds` (not listed in `changed`), and a refused curation's rollback writes it back; `plainEditClientData` nulls
  it the same way; `restoreUpdateOf` / `restoreValue` write her version's key back (or null when it carried none).
- Tests `[CNVRS1]`-`[CNVRS3]`, `[HOV19]`-`[HOV21]`, `[CURA12]`-`[CURA14]`.

## [2.144.0] - 2026-12-24

### Added

- **A value rescaled by its item (data-model 4.101.0, `number.rescale` / `clientData.hdsRescaledFrom`):**
  `ucumUnitKey(unit)` (data-model `fhir.ucumUnitKey`, the importer's UCUM reading) and `sameUcumReading(a, b)`;
  `shiftDecimal(value, k)` (the decimal point moved on the digits, exponent forms accepted, never a float product)
  and `rescaleExponent(factor)`; `HDSItemDef.rescaleEntries`, `findRescale(itemDef, printedUnit)` (by reading) and
  `rescalePrinted(itemDef, value, printedUnit, { refRange })` (`{ eventType, content, hdsRescaledFrom, hdsRefRange? }`,
  the unit kept as printed); the reader's check `checkRescaledFrom(itemDef, eventType, content, hdsRescaledFrom)`
  (PROVENANCE.md, CONVERSATION.md R9) and `checkedRescaledFrom(itemDef, event)`; `rescaledFromText(itemDef, event)`,
  the "printed 1.85 g/L" display form from the key, only after the check (`ug/L` reads `µg/L`). Tests `[RSC-*]` run
  every case of `https://model.datasafe.dev/test-vectors/rescale.json` against the live pack.
- Not yet: the conversation writer (`hdsRescaledFrom` in the proposal clientData it copies, the R9 confirmability
  check, the `add` apply copy, stale-key nulling, a correction typed in the printed unit). No engine may write the key
  before that lands (data-model 4.101.0 release order).

## [2.143.0] - 2026-12-24

### Changed

- **`@pryv/cmc` 3.30.0** (from 3.29.0, open-pryv.io rc.112+): `cmcReach.acceptInvite` now accepts through
  `cmc.acceptInvite(..., { features: { reach: true } })` instead of writing the accept trigger itself, and
  `cmcReach.turnReachOff` through `cmc.turnReachOff`. Same signatures. Reach is still sent only when the patient chose it
  and the offer asks it (not on a membership); otherwise the plain accept, `reach: false`. `cmc.acceptInvite` reads the
  offer again (`opts.pryv` is now passed to it) and throws `cmc-reach-not-offered`, writing nothing, when its read does
  not confirm reach. `turnReachOff` returns cmc's result (`reachOff`, `dataGrantAccessId`, `peerNotified`, ...), returns
  reach accesses not deleted yet as `childrenLeft` + `retrying` instead of throwing, throws
  `cmc-scope-update-not-applied` / `cmc-scope-update-outcome-unknown` instead of returning a non-final status, and
  refuses a stream that is not a collectors stream.

## [2.142.0] - 2026-12-23

### Added

- **`cmcReach`, relationship reach (plan 133 E2, open-pryv.io rc.111+):** a data set delegable with reach
  (`FormSpec.features.reach`, `dataSetOffersReach`, `withReachOption`, `inviteOptionsFor` → `accessType: 'app'` +
  `features.reach: true`), `offerAsksReach(offer)`, `featuresHaveReach(features)`, `acceptInvite(conn, url, { ...,
  reach })` (the accept trigger with `features.reach: true`, written by hds-lib until `@pryv/cmc` 3.30.0 carries it),
  `turnReachOff(conn, collectorStreamId)` and `reachOffStreamId(appCode, slug)` (the patient's
  `consent/scope-update-cmc` `features: { reach: false }`), and `REACH_TEXTS` / `reachText` for both sides' consent
  wording (en, fr, es, it, pt-BR). Tests `[CRCH1]`-`[CRCH7]`, live `[CRCL1]` on demo.

### Changed

- `createInviteWithFormSpec` takes `features.reach` and throws when it comes without `accessType: 'app'`.

## [2.141.0] - 2026-12-23

### Changed

- **Default request timeouts on every pryv `Connection` (B-2026-12-04-4):** pryv ≥ 3.24.0 can cut a request but leaves
  it off, so a core that never answered held a call for the runtime's own limit (about 300 s on Node). hds-lib's
  patched `pryv` now applies `PRYV_DEFAULT_TIMEOUTS`: **60 s** per HTTP request for API calls (`api`, `apiOne`,
  `accessInfo`, ...), **10 min** for uploads (`createEventWithFile`, `createEventWithFileFromBuffer`,
  `createEventWithFormData`) and **5 min** for `getEventsStreamed`, since pryv's timeout counts the whole transfer, not
  idle time. A timed-out request rejects with `pryv.TimeoutError`. Patched on the prototype, so connections built inside
  pryv (`Service.login`, `connectFromKey`) are covered; `HDSService` passes the API default to its own calls.
  A call's own `{ timeoutMs }` always wins (0 turns it off for that call), and a connection's own `options.timeoutMs`
  wins for API calls (hds-reader-engine's 60 s keeps working). Same defaults in browsers and Node.
  **Consumers to check:** a call that can legitimately run longer than 60 s outside uploads and streams (a very large
  `events.get` page, a big batch) must pass its own `timeoutMs`.

### Added

- `setPryvDefaultTimeouts({ api, upload, stream })` (ms, 0 = none; applies to connections already created),
  `getPryvDefaultTimeouts()`, `PRYV_DEFAULT_TIMEOUTS`, type `PryvTimeouts`. Tests `[PRTO1]`-`[PRTO9]` (a local server
  that never answers, a stalled body, per-call and connection overrides, a slow upload and a slow stream not cut, and a
  guard that fails if a pryv bump renames the private methods the patch wraps).

## [2.140.0] - 2026-12-23

### Added

- **Plausibility envelopes on number items (data-model `number.plausible`, site-agents#94):**
  `HDSItemDef.plausibleRange(eventType?)` (`{ min, max }`, bounds included, on the stored scale; default the item's
  own eventType, a variation item needs one passed), `isPlausible(value, eventType?)` (null without an envelope) and
  `plausibleEventTypes(value)` (the eventTypes whose envelope holds the value, declared order). Advisory only: a
  consumer may pre-select a unit when exactly one eventType matches, never assign it silently. Type `PlausibleRange`
  exported. Every item answers "no envelope" (null / `[]`) on a pack without the field (model 4.95.x today). Doc in
  `docs/hds-model.md`; tests `[PLAU]` in `tests/plausibleRange.test.js`.

### Fixed

- **`eventToShortText` / `labValueToFhir`: a `number.display.suffix` on a variation item names the unit of the
  variation it matches** (hds-lib-js#224 follow-up). 2.139.1 kept the suffix for "the item's own eventType" only, but a
  variation item has none (the model refuses `eventType` beside `variations.eventType`), so the suffix never showed on
  any variation item. Now `displaySuffixOf(eventType, itemDef, model?)` keeps it for an event whose option label or
  eventType symbol equals the localized suffix (case and whitespace ignored): a `mg/dL` suffix reads `99 mg/dL` on a
  `concentration/mg-dl` event and `5.5 mmol/L` on a `concentration/mmol-l` one, in the short text and in FHIR
  `valueQuantity.unit`. A suffix matching no variation is never shown on a variation item; an item without variations
  keeps its suffix always. No published item has a suffix and variations today. Tests `[LABR-SUFX2]`, `[LABR-SUFX3]`
  in `tests/labResults.test.js`.

### Changed

- **`HDSModelOverload`: an existing item's `number` block is immutable** (it holds `display` and the advisory
  `plausible` envelopes, both model-owned). An identical restatement now loads; a divergent one is refused as
  `cannot override immutable field "number"` (before: `unknown overlay field "number"`, whatever the value). Test
  `[OVBP]`.

## [2.139.1] - 2026-12-22

### Fixed

- **`eventToShortText` / `labValueToFhir`: a `number.display.suffix` no longer names the unit of an event in another
  unit variation** (hds-lib-js#224, B-2026-12-22-18). On an item with both a suffix and `variations.eventType`, the
  suffix applies only to an event in the item's own `eventType`; an event in another variation reads with that
  variation's option label or its eventType symbol, as on an item without a display (`5.5 mmol/L` and `< 5.5 mmol/L`,
  no longer `5.5 mg/dL`). No published item has this combination today (model 4.95.3). Test `[LABR-SUFX]` in
  `tests/labResults.test.js`.

## [2.139.0] - 2026-12-21

### Added

- **`Contact.aggregateCmc(accesses, accepts, scope, { ended: true })`** (plan 161, closed connections in hds-webapp):
  builds contacts from the **deleted** counterparty accesses only (`accesses.get { includeDeletions: true }` →
  `accessDeletions`), the inverse of the default call's skip. Each is matched to its own accept as today, and its chat
  and collectors streams and `grantedPermissions` derive from the deleted grant's permissions and `clientData.cmc`. The
  default call is unchanged.
- **`withdrawal`** on `CmcAcceptedRelationship` and `CmcRelationship` (`CmcWithdrawal`: `@pryv/cmc`'s
  `RelationshipWithdrawal` plus `replacedBy`), the core's `content.withdrawal` record of how a relationship ended
  (`at`, `by`, `accessId`, `revokeEventId`, `relId`). Copied from the accept onto an ended relationship; null on a live
  one. Tests in `[CTEN]` of `tests/contact.test.js`.

## [2.138.0] - 2026-12-21

### Added

- **`handOver.sentEntries(conv, corrections, streamId)`** (B-2026-12-21-4): what a professional typed and sent for a box
  with no proposal (D77 `entries`: not read, an ask, a box outside the photo), by candidate: the current `add`s on her
  corr- child on that box (grid and page), matched as `sentCandidates` matches them. Such a box's sent value lives only
  there; hosts pass it as `handOver.entered` so hds-forms-js 0.101.0 / hds-reader-ui 0.31.0 draw it on its day as sent.
  Pure. Test in `[HOV13]` of `tests/cmcHandOver.test.js`.

## [2.137.0] - 2026-12-18

### Added

- **Lab result themes (data-model 4.91.0, BLOOD-CHEMISTRY.md § Which coded stream):** writers follow
  `pack.labResultThemes`. `codedStreamFor(residualStream, loinc, { classTheme }?)` gives the stream a coded result
  goes to: the stream of the theme the table lists for its code (`infection`, `immunity`, `drugs`) beside the
  specimen's residual coded stream; a code an item owns stays on the residual stream; an unlisted code takes the
  writer's LOINC class-rule theme (`classTheme`), and the closed `immunity` is refused there. `codedStreamForTheme` for a
  result with no LOINC code, `labResultThemeOf` (several codings: the theme of any; two themes throw), `labResultThemesOf`
  (null on an older pack, which leaves every answer on the residual stream). Errors are `HDSLibError` with an
  `innerObject.code` (`lab-result-themes-conflict`, `-closed-theme`, `-unknown-theme`, `-not-coded-stream`).
- **`checkLabResultCoded` holds writers to the table**, for each coded stream the event is on: `wrong-theme-stream`
  (with `expectedStreamId`), `owned-on-theme-stream`, `themes-conflict`, `closed-theme-unlisted`. A write-time check:
  results written before 4.91.0 stay where they are. `no-loinc` no longer stops the other checks.
- **Prescribed nutrition (data-model 4.92.0, NUTRITION.md):** `checkNutritionRegimen` (`diet-says-nothing`,
  `normal-not-alone`, `opposite-diets`, `diets-not-on-diet`, `unknown-time-precision`), `nutritionRegimenState`
  (`in-force`, `ended`, `end-unknown`, `planned`; a date-only start or end compared by calendar day), and the short
  text of a line in `eventToShortText` (`nutritionRegimenText`): "Diet — Low-microbial", "Formula X (Tube feeding) —
  800 kcal/day" instead of the raw kind.

## [2.136.0] - 2026-12-18

### Changed

- **pryv lib-js 3.26.0** (`pryv`, `@pryv/socket.io`, `@pryv/monitor`, `@pryv/encryption`; `@pryv/cmc` 3.29.0 and
  `@pryv/delegation` 3.24.0 unchanged, all resolve the one `pryv` 3.26.0). No breaking change. On a multi-core platform
  with path-style endpoints, `Service.login` / `apiEndpointFor` reach the account's home core (register lookup, one
  guarded `421` retry). A `Connection` call answered `421` now rejects with a `PryvError` of id `wrong-core`
  (`pryv.ERRORS.WRONG_CORE`) instead of a "Cannot find .meta" error. The `events.get` parameter typings are fixed
  (`includeDeletions`, every parameter optional, no `tags`).

## [2.135.0] - 2026-12-16

### Added

- **A box outside the picture, reason `not-visible`** (data-model 4.93.0, B-2026-12-15-11): `cmcConversation.REASON_NOT_VISIBLE`
  and `cmcConversation.isNotVisible(content)`. A `not-visible` proposed value (status `unmapped`, `printed.label`, `grid`
  and `anchor` only) is a box of a dated grid the contact could not see. It is answered `skip` only: `proposalRefusal`
  (so `acceptProposedValues` and `handOverRefusal`) refuses it as `status`, and `checkAnswerFor` refuses a `confirm`,
  `correct`, `request-item` or `duplicate` on it; a `request-item` from an app before 4.93.0 reads as a skip. It is no
  box of its row: `gridRows` leaves it out of `lastColumn` / `lastRead` (still listed in `values`, so her app can show
  the day as not visible on the photo), and a row's span leaves it out, so it never moves a pre-filled day
  (`suggestedRowDays`), never makes a day `after-today` and never makes an overlap (`rowDayRefusal`). It stays until
  answered (R10), as a `not-read`. A value typed for that day is an entry, as for a `not-read` box (`enteredRefusal`,
  `sentCandidates`). Writers: `checkConversationItem` holds it to its shape, and `writeProposedValues` to being the only
  item of its box.

### Fixed

- **Profile share of an access updated in place** (open-pryv.io rc.108, pryv#184): its access-info id is now
  `<base>:<serial>` while its own audit stream stays `:_audit:access-<base>`. The profile-share check built the audit
  stream from the raw id, so that `read` entry counted as an extra permission and the share was refused (requester
  name and picture not read). It now uses the base id, like `connectors.ts` and `shareIds.ts`.

## [2.134.0] - 2026-12-15

### Added

- **`DisconnectResult.unrevoked`** (B-2026-12-14-40): `executeDisconnect` now passes the partner's `unrevoked` count
  (a whole number > 0, else absent). The EHR bridge (0.11.0+) answers it when it forgot a connection past its 7-day cap
  without her portal confirming the revocation: HDS has no access left, but her portal may still list it, so the app
  can tell her to remove it there. It can come with `revoked: false` when other connections are still held.

## [2.133.0] - 2026-12-15

### Fixed

- **Tests** (B-2026-12-14-33): in a `git worktree add` checkout, the dev-API suites ([HDSP], [HDSDL], [ACCLL], [APAX]…)
  failed their "before all" hook (16 failing) because the gitignored `.hds-test-demo` opt-in has no copy there; this
  was taken for a flaky [HDSDL] hook. The opt-in of the clone's main checkout now counts for its worktrees. Tests only:
  the library is unchanged.

## [2.132.0] - 2026-12-15

### Fixed

- **`eventToShortText` writes numbers in the preferred language** (HDS6, plan 157): `64,2 kg` in French, `64.2 kg` in
  English (decimal separator only: no grouping, no rounding beyond float noise; `precision` and slider displays keep
  their decimals). Before, the unit-symbol path printed the raw JS number (`64.2`) in every language.
- **`mass/kg` reads `kg`, not `Kg`** (B-2026-10-26-15): `eventTypes.getEventTypeSymbol` corrects the mirrored pryv
  symbol (`SYMBOL_FIXES`); the data-model pack cannot override a mirror `extras` key. Drop the entry once the mirror
  carries `kg`.

## [2.131.0] - 2026-12-14

### Changed

- **Dependencies**: `pryv`, `@pryv/socket.io`, `@pryv/monitor`, `@pryv/encryption` 3.23.0 → 3.25.0 (`@pryv/delegation`
  3.24.0 and `@pryv/cmc` 3.29.0 unchanged, already current). hds-lib's own code is unchanged.
  - 3.24.0, additive: request timeout and cancellation (pryv/lib-js#88, UPSTREAM B-2026-12-04-4):
    `connection.options.timeoutMs` / `signal`, a last `{ signal, timeoutMs }` argument on `api`, `get`, `post`,
    `getEventsStreamed`…, `new pryv.Service(url, customizations, { timeoutMs, signal })`, `pryv.TimeoutError`. Off by
    default: nothing changes until a caller sets it (hds-lib sets none). Fixes `getEventsStreamed()` from a
    `SignedConnection` (sent no DPoP proof) and a multi-byte character split between two chunks.
  - 3.25.0, **behaviour change for sign-in**: the sign-in button and `AuthController` now send a poll proof (RFC 7636
    `S256` `pollChallenge`) with every access request; on a core that supports it (open-pryv.io 2.0.0-rc.106 or later)
    the access is delivered only to a poll that shows the verifier, which the button keeps in this page (and in
    `sessionStorage` across a `returnURL` redirect). `pryv.connectFromKey(state.key, …)` in the page that ran the
    button finds it on its own, so the HDS apps' pattern keeps working, provided the app uses the `pryv` hds-lib
    re-exports (one copy of `pryv` in the bundle: the verifier is held per module instance). A flow that hands
    `state.key` to another process (a backend calling `connectFromKey`) gets `PryvError` `poll-verifier-required`: set
    `authRequest.pollProof: 'none'`, or start the request with `service.startAccessRequest(…, { pollProof: true })` and
    pass `pollVerifier` along. `Service.startAccessRequest` / `pollAccessRequest` without options are unchanged
    (opt-in). New error ids in `pryv.ERRORS`: `invalid-poll-verifier`, `poll-verifier-required`, `poll-url-mismatch`,
    `poll-challenge-required`.

## [2.130.0] - 2026-12-14

### Changed

- **`rowDayRefusal`** (B-2026-12-02-17, rows that overlap on paper): no longer refuses a row whose days overlap the tail of
  the nearest dated row above or the head of the row below. It refuses a row that does not start after the row above starts,
  and a row below that does not start after it starts (a row's start: the day of its column 1); `after-today` and
  `invalid-day` as before, the codes unchanged. A chart row may run on past the next row's first days: the contact judges such
  an overlap from the dates written on the rows and hands the day back when they do not back it. `suggestedRowDays` still
  never pre-fills a day that overlaps a neighbour (4.72.0, its own stricter check). Apps showing `overlaps-row-above` /
  `overlaps-row-below` may want new wording ("starts before the row above starts").
- **A hand-over says what it sent** (B-2026-12-09-15, plan 156 A-3; data-model 4.87.0, CONVERSATION.md § A value handed
  over): `handOverProposedValues` answers the values it sent `skip` with `basis: handed-over` (a `confirm` decision: sent as
  proposed) or `handed-over-corrected` (a `correct` decision, or a value typed for a box not read, `entries`), one answer per
  basis, instead of one plain `skip`. The state stays `skipped`, so the Reader still finishes the document. It returns
  `answers` (every answer written) beside `answer` (the first). With `conversation` (a Reader session's draft) nothing is
  answered, as before (`answers: []`). What the check leaves open is untouched (the partner app's plain `skip`). On a
  loaded pack that does not list the bases (before 4.87.0; `handOverBasesKnown()`, checked before any add is written), one
  plain `skip` as before, still conformant.
- `BASES.HANDED_OVER`, `BASES.HANDED_OVER_CORRECTED`, `handOverBasesKnown()`; `conversationOf` counts them on a `skip` of
  proposed values only (`basisFits`), and `ProposedValueView.handedOver` (`'as-proposed' | 'corrected' | null`) says which:
  among the value's counting skips, the latest with a hand-over basis (a later plain skip, an end-of-check sweep or an older
  device, does not take it back); null when none.
  `checkConversationItem` / `checkAnswerFor`: only with `skip`, on candidates, on proposed values (an `ask` included: a hand-over
  sends a checked ask's box), never on a question or a proposed document. `answerProposedValues` takes them as `basis`; its
  resume over `ANSWER_MAX` candidates matches the basis too (a plain skip is not a hand-over's).
- **Release order** (R8: a version before this one does not count an unknown basis, so the value stays open and the document
  never reaches `done`): data-model 4.87.0 on the cores, then the readers (hds-reader-engine re-pinned on this release, then
  the apps), and only then the hand-over writers (Mater Fecunda, Easy-Monitor re-pinned).

## [2.129.0] - 2026-12-14

### Added

- **`ensureBridgeAccess(…, { updateIfDifferent: true, addOnly: true })`** (B-2026-12-11-11): adds the requested
  permissions to those the access holds on the server, read just before the update (and again on a stale-id retry),
  instead of replacing them. A grant added elsewhere (another device or app) after the caller read the access is kept.
  Nothing held is removed or lowered: a stream in both gets the higher level (`create-only` with `read` gives
  `contribute`), a requested stream that `*` or a data-model ancestor already allows at its level is not added (a
  child's permission overrides its parent's), a held feature keeps its setting. Nothing to add: no update. Without
  `addOnly` the access is set to exactly the permissions given, as before (how a caller removes a grant).
- `MonitorScope.liveState` and the callback `onLiveState(state, error?)` (type `MonitorScopeLiveState`): `idle`,
  `connecting`, `live`, `retrying` (with the error), `paused`, `stopped`. Config `liveRetryMs` (default 5 000) and
  `liveRetryMaxMs` (default 300 000).

### Fixed

- `MonitorScope` checks that its live updates opened (B-2026-12-09-7). With `@pryv/monitor` 3.23.0 the socket update
  method's opening failure is only emitted as `error` once someone listens to it (MonitorScope does), so `start()`,
  `resume()` and `refresh()` resolved with no socket and no live update ever came. Now a socket that did not open, or
  whose transport gave up later (`reconnect_failed`), drops that monitor and opens a new one after a wait (`liveRetryMs`,
  doubling up to `liveRetryMaxMs`, reset once live), whose first read catches up what changed meanwhile. The error still
  goes to `onError`; `liveState` is `retrying` meanwhile. `pause()` and `stop()` end a planned retry; `refresh()` opens
  at once. A read error while live is still only reported. `stop()` no longer throws on a monitor still starting, and a
  monitor started by an attach that `pause()` / `refresh()` / `stop()` replaced meanwhile is stopped once started.
- Hook bodies are expanded at any depth (B-2026-12-14-5): `executeHook` / `executeDisconnect` expanded the top-level
  strings of a step's `body` only, so `{ a: { b: '${apiEndpoint}' } }` was sent literally. Strings in nested objects and
  arrays are expanded now; numbers, booleans and `null` are unchanged, an unresolved nested variable is
  `UnresolvedVariableError` before any request, and a `__proto__` key in the body stays data.

### Tests

- Browser test page: no more `Uncaught TypeError: self[opt] is not a function` at load (`mocha.setup({ ignoreLeaks })`,
  an option mocha dropped; leak checking is off by default) nor the `favicon.ico` 404.
- `tests/connectors.test.js` imports from `../ts/index.ts` (`appTemplates`), as the other suites do. [CH22], [CH23]: nested
  body expansion. [MSL1]-[MSL6]: MonitorScope live updates with the real `@pryv/monitor` Monitor and Socket update
  method on stubbed reads and socket.

## [2.128.0] - 2026-12-14

### Added

- **Hook variable `${userApiUrl}`** (plan 133 G8): the account's API URL without its token, from the apiEndpoint through
  `new URL` (user info, query and hash dropped, path kept with a trailing slash): `https://alice.api.datasafe.dev/`, or
  `https://demo.datasafe.dev/alice/` on a dnsLess platform. Expanded in the initiate / disconnect `url`, `auth` and body
  strings and the open params, by `executeHook` and `executeDisconnect`. The path is the parser's (`..` resolved, a
  default port dropped, an IDN host in punycode). An apiEndpoint that is not http(s), or has an `@` outside its user info
  (in the path once the user info is cleared, `\@` included, or anywhere without user info) gives none
  (`UnresolvedVariableError('userApiUrl')` only where a template uses it).
- `appTemplates.userApiUrlOf(apiEndpoint)`: the same value, for apps that expand a hook URL themselves (the webapp's
  `lastSyncService`, the account app). Throws a `TypeError` with a fixed message, never the input nor a part of it (a
  scheme-less `token:pw@host/` parses with the token as its scheme).
- `appTemplates.hookVars(apiEndpoint, extra?)`: the variables `executeHook` / `executeDisconnect` use (`extra`, then
  `apiEndpoint` and `userApiUrl`, which `extra` cannot override), for an app expanding a template with `expand`.
- `appTemplates.HOOK_CAPABILITIES` (`{ hookUserApiUrl: true }`, frozen, typed `{ readonly hookUserApiUrl: true }`):
  merged by an app into the capabilities it checks against a catalogue entry's `requiresCapability`, so builds on an older
  hds-lib never offer an entry that needs `${userApiUrl}`.
- `HookInitiateError.code` and `.status`: a non-OK initiate keeps the server's error id (a bridge's `errorObject.id`, the
  core's `error.id` such as `wrong-core` / `api-unavailable`, or a top-level `code`), only when it matches
  `^[a-z0-9-]{1,64}$`; the server's message is never kept. A fetch that rejects (offline, or the core's own 421/5xx,
  which carry no CORS headers) has `code: 'network'` (`appTemplates.HOOK_NETWORK_ERROR_CODE`). `reason` is unchanged.

### Changed

- `executeDisconnect` resolves a `DisconnectResult` `{ ok, revoked?, code?, status? }` instead of `undefined`, read from
  the answer (`revoked`, the error id; on a 2xx a bare `error` id such as the EHR bridge's `ehr-revocation-pending`).
  It still never throws and still logs failures, so a caller that ignores the result behaves as before. Apps should
  show `revoked: false` with `ehr-revocation-pending` / `ehr-disconnect-pending` as "disconnecting", not disconnected.
- `executeDisconnect` is bounded in time: the request and its answer body abort after `HookContext.timeoutMs` (a finite
  number > 0, rounded, at most 2 minutes; anything else means `appTemplates.DISCONNECT_TIMEOUT_MS`, 30 s), with an
  `AbortController` and a timer (no `AbortSignal.timeout`, missing in older WebViews; no bound where `AbortController`
  is missing), so a stalled partner never delays the local disconnect. A request with no answer, or an answer whose body
  cannot be read (cut, or the timeout), gives `{ ok: false, code: 'network' }` (with the `status` when there was one);
  an empty or non-JSON body read in full is no body, and `ok` follows the status (bridges answering 200 without a body).

### Fixed

- `expand` reads own variables only: `${constructor}`, `${toString}`, `${__proto__}` … were expanded from
  `Object.prototype` (`function Object() …`, `[object Object]`); they are now `UnresolvedVariableError`.
- `expand` refuses a non-string own value (`UnresolvedVariableError`), matching its declared `Record<string, string>`:
  a number, `null`, an object or an array was coerced into the text (`5`, `null`, `[object Object]`).

### Security

- `ws` raised to 8.23.x under `engine.io-client` through an npm `overrides` entry (GHSA-37g9-w4hg-h9qr; was 8.21.3).
  An override only applies where this package is the install root: consumers resolve their own `ws`.
- Dev dependency `brace-expansion` updated within its ranges (1.1.22, 2.1.8, 5.1.4).

## [2.127.0] - 2026-12-11

### Fixed

- `acceptProposedValues` (B-2026-12-11-19, plan 128 D120 gate g132): a value whose stream she does not have (an opt-in item she
  never turned on, such as `fertility-sexual-activity` for the intercourse mark I) or her app may not write (`forbidden`) is
  refused `stream-unavailable` alone (new `AcceptRefusal`); the rest of the batch and every batch after it are written. It used
  to stop the call with `write-failed` at that value, on every retry. Any other failure still throws `write-failed`.

## [2.126.0] - 2026-12-11

### Added

- **`readerSession` `read(session, documentId, { fresh: true })`** (HDS Reader engine 0.86.0, plan 128 READ-CACHE.md): asks the
  engine to read with the provider again, never from its stored reads (a trainer key on a library document). The body
  `{ fresh: true }` is sent only when `fresh` is true; without it the request is unchanged.
- `DraftView.cache` (`{ calls, live }`, engine 0.86.0: a trainer read served from stored reads) and `DraftView.changes.handedBack`
  (engine 0.82.0: the row-date questions an answer confirmed that are open again), typed as the engine gives them.

## [2.125.0] - 2026-12-10

### Changed

- Reads cervical-fluid converter **v4** (`SUPPORTED_CONVERTER_VERSIONS['cervical-fluid']` `v3` → `v4`): data-model's
  `pack-v4.json` adds Marquette `L` / `H` / `P` (Low / High / Peak) as read-only options (`produce: false`,
  `offer: false`), so a stored or imported `L` / `H` / `P` converts to a vector. A model that publishes up to v3 only
  is still read from `pack-v3.json`. Published by data-model 4.85.0.

## [2.124.1] - 2026-12-10

### Fixed

- **`appDescription.ensureProfileShare` no longer keeps or mints a profile share every reader refuses**
  (B-2026-12-09-3). A share created by an access with forced streams (open-pryv.io >= 2.0.0-rc.102 hands them down)
  or `forbidden` restrictions carries those entries, fails the exact-permissions binding, and (forced streams) reads
  none of the profile. Now: a minter whose `access-info` shows such entries is refused before anything is created; a
  share that comes back with entries of its own is deleted and it throws; a same-name share every reader refuses is
  deleted before minting (its name blocked a new one); a name held by a share this access cannot see gets a clear
  error. The binding itself is unchanged (any extra entry already failed it), now said explicitly, and the audit entry
  it ignores is the access's own `:_audit:access-<id>` when the id is known.

### Tests

- [RQPF7] inherited `forcedStreams` / `webhooks: forbidden` on the created share: deleted, throws. [RQPF8] the minter's
  `access-info` passes entries on: refused before any call. [RQPF9] a stale share deleted first, then minted; a name
  held by an unseen share. [RQPF3] a share with a `forcedStreams` entry reads nothing.

## [2.124.0] - 2026-12-10

### Fixed

- **`cmcFormSpec.listFormSpecs` returns `[]` on a fresh account** whose `:_cmc:apps:<appCode>` stream does not exist yet, instead of throwing `unknown-referenced-resource` (B-2026-12-09-10).

### Changed (open-pryv.io 2.0.0-rc.101: a single-use invite pairs exactly once)

- **Dependencies**: `@pryv/cmc` 3.28.0 → 3.29.0 (`pryv`, `@pryv/encryption` stay 3.23.0, `@pryv/delegation` 3.24.0: the same
  release train, unchanged). Additive: `cmc.errorIds` mirrors the whole server catalogue, among them the requester-side retry
  reasons of rc.101 (`cmc-incoming-accept-unfinished`, `cmc-incoming-accept-link-claimed`,
  `cmc-incoming-accept-capability-unreadable`, retryable) and `CAPABILITY_ACCESS_NOT_FOUND` (`cmc-capability-access-not-found`;
  cores up to rc.101 recorded `capability-access-not-found`); `CmcErrorId` holds every value. No code change here:
  `corrections.isDefiniteAcceptFailure` still reads `cmc-capability-consumed` as not sure (from rc.101 it also answers an accept
  retried on a single-use link another accept took; the grant her app made stays until the requester ends it). A test keeps the
  ids it reads equal to `@pryv/cmc`'s.

## [2.123.0] - 2026-12-08

### Changed (plan 128 D116, data-model 4.79.0: a yellow stamp proposed as any other, per relationship)

- **A `yellow` or `yellow-baby` stamp is confirmable as any other.** `proposalRefusal` no longer returns `status` for it, and
  `checkConversationItem` no longer refuses it: it is shown, and confirmed only once shown (`stampsShown`), as any stamp. Her
  app reads no setting. Reverses 2.122.0's refusal.
- **The per-relationship switch, on the writer's side: `writeProposedValues(conn, streams, about, contents, { stampsYellow })`.**
  A contact proposes them only in a relationship where it turned them on (data-model 4.79.0, a setting of the contact, not on
  the wire). Without `stampsYellow: true`, a batch holding one is refused `stamp-not-on`, with an error that names no box and
  no colour (a log of it never tells a day); the writer leaves such stamps out before it calls. Other stamps need no setting.
- **`STAMPS_PER_RELATIONSHIP`** (`yellow`, `yellow-baby`). `STAMPS_NEVER_PROPOSED` stays as a deprecated alias of it.

## [2.122.0] - 2026-12-08

### Added (plan 128 D97, data-model 4.78.0: a box's stamp, proposed by a contact; reason `stamp-differs`)

- **`cmcConversation.REASON_STAMP_DIFFERS`** (`stamp-differs`), **`STAMP_ITEM_KEY`** (`fertility-cycles-chart-stamp`),
  **`STAMPS_NEVER_PROPOSED`** (`yellow`, `yellow-baby`), **`isStamp(content)`**, **`stampsNotShown(conv, ids, stampsShown)`**.
- **`acceptProposedValues(…, { stampsShown })`**: her app never confirms a stamp it does not show. A stamp is written (confirm
  or correct) only when the caller names it in `stampsShown` (shown with its colour and its box's crop in the act answered);
  otherwise refused `stamp-not-shown` and the rest written, so a row's or a day's confirm of the codes never covers one.
  **`handOverProposedValues`** and **`handOverRefusal`** take `stampsShown` the same way (a professional's chart check).
- **A box asked `stamp-differs` is confirmed whole**: `askCoverRefusal(conv, ids, { action: 'confirm' })` returns
  `not-whole-box` unless the ids name every open part of the box; a `correct` covers one part, the others stay asked.
  `acceptProposedValues` and `handOverProposedValues` refuse such a confirm (or a confirm mixed with a correct of the same
  box) `not-whole-box`; `checkAnswerFor` refuses the answer. Without `action`, `askCoverRefusal` is as in 2.121.x.
- **Writer checks** (`checkConversationItem`, `writeProposedValues`): a stamp is on a dated grid with its box, `printed.value`
  its id, never `yellow` or `yellow-baby`, status `check` or `ask` with `stamp-differs` (never `clear`); `stamp-differs` on an
  `ask` with its `proposal` and box; one stamp per box; `stamp-differs` on every part of a box that holds a stamp; no stamp in a
  box asked `marked-unsure`.
- **`proposalRefusal`**: a stamp proposed `clear`, or a yellow one, is `status` (not confirmable).
- `gridRows`: a proposed stamp is a part that was read (`lastColumn`, `lastRead`, so the row's pre-filled day counts it), as
  4.78.0 says; no code change, tested.

## [2.121.1] - 2026-12-08

### Fixed (plan 128: items the contact deleted stayed on partner and delegate pages)

- **Incremental reads (`createReadCache`) under an access that reads only part of the account.** The platform sends deletion
  records only to an access that reads the whole account (personal, or `*`); 2.120.0 assumed items were deleted only by her own
  access, but the contact deletes them too (the undated candidate when a row is dated, the superseded ones, R10 at `done`). Under a
  partner's app or a delegate, those items stayed until the hourly whole read or a reload. Now a read of the items is whole once a
  read of the conversation alerts through the same cache (`listConversationAlerts`, `listDocumentAlerts`) saw a new or changed
  alert since, when the access gets no deletion records (`access-info`, asked once per connection, only once an alert changed).
  Every such deletion comes with an alert of the contact. A read with nothing changed stays one request per stream; a personal
  access reads as before. Read the alerts before the items (as `useDocumentConversations` does), or the items catch up on the
  next read.
- **`askBoxOf`**: once a box is proposed on its day, its undated asks (the first read's) are left out, the asked one too when it is
  one of them.

## [2.121.0] - 2026-12-07

### Added (plan 128 D110, data-model 4.77.0: a value the document marks unsure, status `ask`)

- **`cmcConversation.STATUS_ASK`** (`ask`), **`REASON_MARKED_UNSURE`** (`marked-unsure`), **`isAsk(content)`**.
- **`askBoxOf(conv, pv)`**: the open or skipped asks of `pv`'s box (same attachment, page and grid), `pv` first; outside a grid
  `pv` alone. What one card asks and one `confirm` may cover.
- **`askCoverRefusal(conv, candidateIds)`**: `ask-not-alone` when a `confirm` or `correct` would cover an ask with anything but the
  asks of its own box (outside a grid: exactly one), `no-proposal` when one of them has none; null otherwise.
- **`proposalRefusal(pv, engines, { ask })`**: an `ask` is `status` (not confirmable) unless `ask: true`, which only the card that
  asks its one box passes; with it an ask without `proposal` is `no-proposal`. `CONFIRMABLE_STATUSES` stays `clear`, `check`: no
  row, day or batch confirm, and no automatic answer, reaches an ask.
- **`cmcHandOver.handOverRefusal(conv, decision, { ask })`**: as `proposalRefusal`; `HandOverRefusal` gains `ask-not-alone`.

### Changed

- **`checkConversationItem`**: an `ask` carries `reason` and `printed.value`, no `requestKey`, on a grid `anchor` with its `bbox`;
  `marked-unsure` only on an `ask`.
- **`checkAnswerFor`**: a `confirm` or `correct` covering an ask names the asks of its box only, each with a `proposal`; no answer
  with a `basis` covers an ask; `request-item` never answers one (as before: its status).
- **`acceptProposedValues`**: writes an ask only when every decision is an ask of its one box (one answer, as any confirm;
  `correct` writes `hdsExtraction.corrected`); mixed with anything else each ask is refused `ask-not-alone` and the rest is written.
  The "?" is never written: the value is hers once confirmed.
- **`cmcHandOver.handOverProposedValues`**: the same rule for a professional's check (D70): an ask is sent only when the call's
  decisions are the asks of its one box, else refused `ask-not-alone` and the rest sent.
- **`writeProposedValues`**: a box with an ask is asked whole in the batch (no `check`, `clear` or `not-read` beside it), and an ask
  without `proposal` is alone in its box.
- **`cmcHandOver.enteredRefusal` / `sentCandidates`**: an ask without `proposal` is a box to type a value for, as a `not-read` one
  (D77): the entry is a plain add, never a confirmed reading. An ask with a `proposal` is not typed.
- **`cmcHandOver.existingValueMatches`**: only values with a confirmable status (`clear`, `check`); never an ask or an unknown
  status (it had no status check).

Unchanged and relied on: `autoMarkDuplicates` never marks an ask (`proposalRefusal`); `gridRows` counts an ask as a part that was
read (`lastRead`); an ask with a proposal of an undated row is an undated value (`isUndatedGridValue`, deleted at `done` with its
row's question); one without stays after `done` until she answers it, as a `not-read` box. `counts` are the contact's to write
(an ask with a proposal in `proposed`, one without in `notRead`): no hds-lib code computes them.

## [2.120.0] - 2026-12-07

### Added (plan 128: a page that reads its alerts again and again no longer reads the whole stream each time)

- **`cmcConversation.createReadCache({ wholeEveryS?, overlapS? })`**: a cache a caller keeps between reads. Passed as `cache` to
  `listConversationAlerts`, `listConversationItems` and `cmcDocuments.listDocumentAlerts`, the first read is whole and the next ones
  read only what changed since (`modifiedSince` a minute before the last read, `state: 'all'`, `includeDeletions`), merged into what
  was kept: one request when nothing changed, the result a whole read gives. Whole again every `wholeEveryS` (an hour), on
  `whole: true`, and after a read that failed. `cache.requests` counts the requests. A query with `limit`, `fromTime` or
  `modifiedSince` is read as asked. Before, a page that read the conversation on each alert read every page of the stream
  (24,000 alerts: 25 requests) each time.
- **`cmcDocuments.listDocumentAlerts`**: `fromTime`, `modifiedSince` (as `listConversationAlerts`); with `cache`, every alert, not
  the newest 500, and one read with `listConversationAlerts` of the same stream.

### Changed

- **`readerQuota.fromRelationship`** reads incrementally by default (a cache per connection): polled, it sends one request when
  nothing changed instead of every page of the stream and the newest 500 alerts again. Its reading of what she took back covers
  every alert, not the newest 500. `cache`: one of the caller's, or null to read whole each time as before; `whole: true`.

Not seen until the next whole read: an event moved out of the query (alerts and items are never moved), and one trashed then
deleted between two reads under an access the platform gives no deletion records to (one that does not read the whole account;
alerts are not deleted, items are, by her own access).

## [2.119.0] - 2026-12-07

### Changed (open-pryv.io 2.0.0-rc.100: a scope update makes a new version of the grant, `<id>:<serial>`)

- **Dependencies**: `@pryv/cmc` 3.27.0 → 3.28.0, `@pryv/delegation` 3.23.0 → 3.24.0 (`pryv` stays 3.23.0). cmc:
  `revocationMatches` and `listSweeps({ membershipAccessId })` compare the access, not its version; new error ids
  `stale-access-id` (`SCOPE_UPDATE_TARGET_STALE`), `cmc-scope-update-narrowing-incomplete`, `cmc-peer-host-not-allowed`;
  `acceptScopeUpdate` returns `dataGrantAccessRef`; `counterpartySlug` escapes a `--` inside a name instead of throwing.
  delegation: `detachDelegate({ keepAccessIds })` takes each grant by its current id.

### Fixed

- **`cmcScope`** (`stopSharingStream`, `shareStreamsAgain`, `changeSharedLevel`, `replaceSharedStream`): the scope update names
  the grant by its base id, so a relationship read before another update (a stale `:<serial>`) no longer fails with
  `stale-access-id`.
- **Connector access check**: the core's own `:_audit:access-<id>` permission is recognised on an updated access too (it names
  the base id), so an updated exact access is no longer refused as broader.
- **`isCurationTrusted`**: compares the curator's access by its base id (and ignores a caller id after a space), so a curation
  written before or after an update of that access stays trusted.

## [2.118.0] - 2026-12-04

### Added (plan 128, B-2026-12-02-1 and B-2026-12-01-42: a partner names a document; needs the hds-reader-engine after 0.63.0)

- **`readerSession.partnerClient`**: `read(session, documentId, source)` reads another document of the check's file (two reports in
  one PDF), reads one again after a hold or an error, or goes on with a step that ended `needs-document`; `check(session, documentId)`
  is that document's draft. Every draft carries `severalDocuments` (`PartnerDocument`, `PartnerEnvelope`) when there is more than one
  to read: `openCheck` lost it while it polled.
- `answer` polls the document it answered (it polled the check's first one), and goes on by itself, once, when the step ends
  `needs-document` after the request.

## [2.117.0] - 2026-12-04

### Changed

- **Dependencies**: `pryv`, `@pryv/socket.io`, `@pryv/monitor`, `@pryv/delegation`, `@pryv/encryption` 3.22.0 → 3.23.0;
  `@pryv/cmc` 3.26.0 → 3.27.0. Additive: new CMC error ids (counterparty identity check, `cmc-protected-stream-grant`,
  `cmc-counterparty-not-author`, …), group settings typings (`account.getGroupSettings` / `setGroupSettings`,
  `memberAttribution`), delegation `createAccount` `invitationToken` / `emailProof` and new error ids.
- **For a host reading chat**: `ChatMessageContent.sentBy` is now `ChatSentBy`, the member's account **or** `{ pseudonym }`
  (a group in `pseudonym` mode), or absent (`none`): do not assume `sentBy.username`. hds-lib reads no `sentBy` itself.
  The revoke helpers still wait for the outcome by default (as in 3.26.0).

## [2.116.0] - 2026-12-04

### Security

- pryv 3.22.0: stricter apiEndpoint parsing.

### Changed

- **Dependencies**: `pryv`, `@pryv/socket.io`, `@pryv/monitor`, `@pryv/delegation`, `@pryv/encryption` 3.21.0 → 3.22.0;
  `@pryv/cmc` 3.25.0 → 3.26.0.
- **For a host**: `pryv.utils.extractTokenAndAPIEndpoint` / `new pryv.Connection(apiEndpoint)` now throw
  `Invalid apiEndpoint: ambiguous URL` on an endpoint other parsers could read differently (more than one `@`, a query or
  fragment, a backslash or white space, a token with `:`, `%` or `@`); only `http` and `https`. `pryv.utils.buildAPIEndpoint`
  refuses a token it cannot place. `Service` login and endpoint building refuse usernames other than letters, digits and `-`.
  hds-lib builds no such endpoint itself; no API change in hds-lib.

## [2.115.1] - 2026-12-03

### Fixed (plan 128: 2.115.0's batches never half written in silence)

- **`cmcConversation.answerProposedValues` over 200 candidates**: the batches go in order, and one that fails stops the run and
  **rejects** with `innerObject.reason` `partly-answered`: `answered` (each answer written, with its `candidateIds`), `left` (the
  candidates not answered), `cause`. The first batch's own failure is thrown as it is (nothing written). **Calling again with the same
  candidates is safe**: those already answered with this action are left out, her note is written once, nothing left writes nothing.
- **For a host** that sets aside every open value of a document, then deletes its copy (a "Done"): **do not swallow the rejection**. On
  any error, call again with the same candidates (or read the document again) before deleting the copy; delete it only once the call
  resolved. Up to 200 candidates, nothing changes.
- Tests `[CNV41k]` (237), `[CNV41l]`, `[CNV41m]` (200 and 201, a failure at batch 2, the retry).

## [2.115.0] - 2026-12-03

### Fixed (plan 128: two findings of the engine v0.62.0 gate)

- **`readerQuota`: a hold ends with its document.** `fromConversation` derived `limited` until the day's end from an `on-hold` of a
  document taken back since. New options `documentAlerts` (`cmcDocuments.listDocumentAlerts` of the same stream) and `gone`; new
  `readerQuota.fromRelationship(connection, collectorStreamId)`, which reads the conversation, what she took back, and whether the
  documents that hold it still exist. **A host that calls `fromConversation` itself passes `documentAlerts`, or calls
  `fromRelationship`.** What the Reader says (`service-state`) stays the authority.
- **`cmcConversation.answerProposedValues` over 200 candidates**: one answer for each 200 (`ANSWER_MAX`, the contract's limit; before,
  refused whole: a chart of 237 boxes could not be set aside at once). Up to 200 nothing changes. The first answer is returned, the
  others in `more`; a failure after it carries `answers`. `autoMarkDuplicates` and a check's hand-over go through it.
- **No change for a host** for the second one.

## [2.114.0] - 2026-12-03

### Added (plan 128 phase Q, Q2: the Reader's state said in its conversation; data-model 4.75.0)

- **The conversation alert kind `service-state`**: `CONVERSATION_ALERT_KINDS.SERVICE_STATE`, its schema and the MUSTs the
  schema cannot say (`checkConversationAlertHds`: `busy` never a reason, `what` and `until` with `limited` only, nothing but
  the version with `available`), its fixed words, `SERVICE_STATES`, `SERVICE_WHATS`, `SERVICE_SCOPES`; read back with
  `serviceStateOf(alerts)`, the highest `version` whatever the order. `listConversationAlerts` returns them (duplicates by
  version): a consumer that lists every kind skips this one, it is no line of the conversation.
- **`readerQuota.fromConversation` reads it**: `available` (trusted 10 min), `limited` (until its `until`, else 25 h),
  `paused` (25 h); a hold later than the state still counts, an earlier one never again. `AVAILABLE_TRUST_S`.
- **`readerQuota.merge`**: `available` from the conversation stands beside sources that know nothing (her managed store
  with room, or none): the state covers every limit (`QuotaState.whole`, left out of what `merge` returns).

## [2.113.0] - 2026-12-03

### Added (plan 128 phase Q, Q1: the Reader's quota state, said up front)

- **`readerQuota`**: what may be asked of the Reader now, so that an app does not offer what would only wait. `fetch` (the
  sessions server's `GET /state`, with its ETag), `fromEnvelope` (`Envelope.quota`), `fromManaged` (her month and a pause,
  from her own managed store), `fromConversation` (derived from the holds said about her documents), `merge`, `allows(state,
  'chart' | 'picture' | 'pdf')`, and `parse`, `current`, `newer`, `unknown`, `nextReset`. Nothing derived is ever
  `available`; `unknown` (an older engine, no answer, an expired state) offers the actions; a PDF is always allowed. Types
  `ReaderQuotaState`, `ReaderIntake`, `FetchedReaderQuota`.
- **`readerSession`**: `Envelope.quota`, `OpenResults.intake`, `wouldHold` on listed documents, `partnerClient.state(source)`
  (her consent's refusals throw; an engine without the route answers `unknown`). All optional: an older engine sends none.

### Fixed

- `SessionStatus` and `StatusResults` have the `preparing` status the engine sends since its S6 (types only).

## [2.112.0] - 2026-12-03

### Fixed (B-2026-12-03-6: a written row's day is never handed back)

- **`cmcConversation.rewriteQuestion` refuses a row with a written value** (`invalid-item`, `written`: the row's
  candidateIds her app wrote), as CONVERSATION.md § "A day handed back" says: once a value of the row is in an answer's
  `written`, its question is not rewritten and her day stays. Before, only the engine guarded it (a written row is
  frozen there), so another contact, or an engine bug, could void her answer on a row whose values she had saved.
- Test `[CNVW17]`: a row with a written value refused, nothing written, her answer still counts; the row below, with
  none, handed back.
- Not covered: a new answer of hers between the re-read and `events.update` can still be voided (the platform has no
  conditional update).

## [2.111.0] - 2026-12-03

### Fixed (plan 128: alerts beyond 500)

- **`cmcConversation.listConversationAlerts` reads every alert**, page after page as `listConversationItems` does (1000
  a page, the first alone, then four together, each alert once, the platform's order kept). Before, one request of the
  newest 500: past 500 alerts on a collectors stream, an older `task-status` or notice was silently left out (a
  document's state read from an earlier status, a notice about no document lost). Every caller that passes no `limit`
  gets them all (`useDocumentConversations`, `removeNotes`, the engines).
- `limit` keeps its meaning: one request of that many, the newest. New option `modifiedSince` (seconds), beside
  `fromTime`, for a caller that only needs the recent alerts; neither is set by default.
- Test `[CNV10p]`: 1,200 alerts, a `task-status` and a notice returned after the first 1,197 still parsed; `limit` one
  request; `fromTime` / `modifiedSince` passed on.

## [2.110.0] - 2026-12-03

### Changed (plan 128: a page about one document loaded in a few requests, not every page of the relationship)

- **`cmcConversation.listConversationItems` asks the platform for a document's items** when given `about`: an
  `events.get` content query on `clientData.related.<about>` (`exists`, R1: every conversation item carries it), so a
  document is one request instead of every page of the relationship's two children (open-pryv content queries; a
  platform that refuses them, `invalid-parameters-format` or `invalid-operation`, is read whole and filtered here as
  before, and not asked again on that connection). Every per-document function that reads the conversation
  (`acceptProposedValues`, `answerQuestion`, `answerProposedValues`, `autoConfirmIdentity`, `autoMarkDuplicates`,
  `acceptProposedDocument`, `skipProposedDocument`, `autoSettleProposedDocuments`, `removeNotes`, …) reads this way. The
  items are those a whole read gives for the document, provided its items follow R1: one written without
  `clientData.related.<about>` (an R1 breach, no hds-lib writer does it) is no longer read on a platform with content
  queries.
- **New option `abouts`** (`listConversationItems(connection, streams, { abouts: [id, …] })`): those documents' items,
  one query per document, the queries together (`about` and `abouts` together: the union; `abouts: []`: none, no
  request).
- **Pages of 1000** (was 500); after the first page, the next four are asked together, and an event repeated across
  pages (a write moving a boundary) is kept once.
- **`autoMarkDuplicates` reads her events by range:** the days of one stream at most a week apart are read in one
  `events.get` (every page), the ranges together; each day is still compared on its own window (the day − 14 h to the
  day + 36 h). Before: one request per stream and day, one after the other, each its newest 500 events only (a day with
  more of her events on one stream now has them all compared). Test `[CNVX5d]`.
- Tests `[CNV48]` (pages), `[CNV48b]` (`about`, `abouts`: the items of a whole read), `[CNV48c]` (a platform without
  content queries). The conversation test accounts filter `clientData` conditions (`exists`, `eq`) as the platform does,
  so every conversation test now reads through the content query.
- Synthetic check page (3,040 items over 8 documents, 400 alerts, 800 ms a request, hds-forms-js
  `useDocumentConversations` with `abouts: [one document]`, 0.82.0): 62 requests / 49.8 s before, 7 / 4.1 s after;
  every document (no `abouts`): 17 / 10.5 s. The shown document's conversation is the same.

## [2.109.0] - 2026-12-03

### Changed (data-model 4.73.2, CONVERSATION.md § A dated grid, "A day handed back"; plan 128) — signature change

- `cmcConversation.rewriteQuestion(connection, streams, about, questionId, judged, mismatches?)`: a new required
  `judged: { answerId }`, her answer on the question the contact read and could not keep (exported type
  `RewriteJudged`), before `mismatches`. The conversation is read again before writing, and the rewrite is refused
  (`invalid-item`) when `judged` is missing, when the answer is not hers on this question, or when a later answer of
  hers on it exists (`newer`: their ids): the contact rewrites only after reading her latest answer on the question.
  Before, it voided whichever `confirm` counted, so a contact that judged an older answer could void her newer one.
  Returns false (nothing written) when the judged answer is not a `confirm` that counts. The only caller,
  hds-reader-engine (`DraftConv.rewriteQuestion`, `withRewrite`, `session/draft.ts`), passes the answer its row state
  was built from when it moves to this version. Test `[CNVW16]`; `[CNVW6]` and `[CNVW9]` pass the judged answer.

## [2.108.1] - 2026-12-02

### Fixed (data-model 4.73.0, CONVERSATION.md § A dated grid, "A row's pre-filled day", "The printed day and month"; plan 128 C-8)

- `cmcConversation.suggestedRowDays`: the first asked row, the one `firstDay` pre-fills and on whose attachment only
  `firstDay` gives a printed day's year, is the first asked row of page 1, the rows in order (page, then row) whatever
  their attachment; on one row of two attachments, the attachment id decides. When page 1 of no attachment has an asked
  row, `firstDay` gives nothing. Before (2.108.0), it was the first asked row of the attachment whose id sorts first, on
  whichever page: an attachment whose rows were all on page 2 took `firstDay` for its page-2 row 1 (a first row of
  another page, never pre-filled), and the attachment holding page 1 got nothing from it. Test `[CNVW15]`; a `[CNVW12]`
  case that relied on the id order updated.

## [2.108.0] - 2026-12-02

### Changed (data-model 4.73.0, CONVERSATION.md § A dated grid, "The printed day and month", R3, § Question codes; plan 128 C-8)

- `cmcConversation.suggestedRowDays`: the year of a printed day and month chains from the nearest row before it that
  has a day, on the same attachment, the rows in order (page, then row), whichever its page: her day when her `confirm`
  counts and was kept, else the day pre-filled for that row in the same pass (printed or deduced); a row with no day
  is passed over. With no such row, from `firstDay`, on the attachment of the first asked row only; else nothing. The
  100-day bound applies to whichever day gives the year (2.107.1's 366 days from `firstDay`, which could never fail, is
  gone), and the row must start after the last box of the row that gives the year (its asked box and proposed values).
  After a drop, no other year and no row further up. Before (2.107.1), every row without a kept row directly above, a
  page-2 row included, took the year from `firstDay`: a chart longer than a year got its later rows in its first year,
  and a page-2 row ignored page 1's days. With an `answered` re-suggestion, her day, not the offered one, gives the
  year to the rows after it. The doc comment no longer says a host may re-answer rows itself (R3: her app never sends a
  `which-row-date` `confirm` by itself).
- `cmcConversation.rowDayRefusal`: a dated row's span is its asked box and its proposed values, as the row's own
  (before, its values only, so a dated row with no proposed value never blocked an overlap).
- `cmcConversation.writeQuestion` refuses a second `is-this-yours` for the document while one exists, answered or not
  (`invalid-item`, `question is-this-yours: the document has one`), as it refuses a second `which-row-date` for one row;
  once it is gone (R10) it may be asked again. A contact's re-read must look for the existing one first.
- Tests `[CNVW12]` (Fable's cases: a 15-row chart over two pages and two years, passed-over rows, the 100 days, the
  anchor row's last box, attachments, no `firstDay`, a deduced link, an answered row), `[CNVW13]`, `[CNVW14]`; `[CNVW8]`
  and `[CNVW11]` cases that relied on the page-local anchor or the 366 days updated.

## [2.107.1] - 2026-12-02

### Fixed (plan 128 C-8)

- `cmcConversation.suggestedRowDays` gave an older chart this year's dates. With a `printedDate` and no kept row above,
  the year came from today (the latest such date not after today), so a chart started in 2025 was pre-filled with 2026
  days (rows printed 24.06, 20.07, 13.08, 07.09 → 2026-06-24, 2026-07-20, 2026-08-13, 2026-09-07), and row 1's printed
  day beat `firstDay` with today's year. Now, with no kept row above, the year comes from `firstDay`: the first date with
  that day and month on or after it, only when within 366 days of it, then the same 2.107.0 drops (a box after today,
  an overlap with the nearest dated row above or below). Without `firstDay`, nothing is pre-filled from the printed
  date. With a kept row above, and for rows without a printed date, nothing changes. Test `[CNVW11]`; the `[CNVW8]` and
  `[CNVW10]` cases with no row above now pass `firstDay`.

## [2.107.0] - 2026-12-02

### Changed (data-model 4.72.0, CONVERSATION.md § A dated grid, "The printed day and month"; plan 128 C-8)

- `cmcConversation.suggestedRowDays` never pre-fills a day her app would refuse. From a `printedDate`, nothing is
  pre-filled when, with that day, a box of the row (its asked box or one with a proposed value) would fall after
  `today`, when the row would overlap the nearest row above or below that has her day (same attachment and page), or
  when the date is more than 100 days after her day for the row above's asked box. No other year is tried, and the day
  after the row above is not pre-filled in its place: the question stays asked. Before, with a row above, the year rule
  could give a day after today (row above 2026-11-20, a printed 15.11 → 2027-11-15), a row overlapping the row above or
  below, or a date a year after the row above. Every day it returns, printed or deduced, is one `rowDayRefusal`
  accepts (the deduced day was already checked against `today`; it is now also checked against the row below). With
  `answered`, the same drops. Test `[CNVW10]` (Fable's 14 cases), `[CNVW8]` updated.
- `cmcDocuments.documentsGrantNote` in it and pt-BR (`pt` reads pt-BR, the model's Portuguese); they read English
  before (a pt-BR consent page showed the note in English). Test `[CDOC76]`.

### Fixed

- Tests: the second `[CNVW7]` in `tests/cmcConversationGridRows.test.js` is `[CNVW9]` (two tests had one id).

## [2.106.0] - 2026-12-02

### Added (data-model 4.69.0, CONVERSATION.md § A dated grid, "The printed day and month"; plan 128 C-8 (1b))

- `cmcConversation.suggestedRowDays`: a `which-row-date` with `context.printedDate` is pre-filled from it, the year
  computed as every app computes it: the first date with that day and month on or after her day for the row above's
  asked box (same attachment and page, her `confirm` that counts and was kept), else the latest such date not after
  `today`. Nothing when that day does not exist in the year found (a 29.02 outside a leap year, a misread 31.04), and
  then not the day after the row above either. It wins over the day after the row above and over `firstDay`. On a
  handed-back question the printed day is pre-filled, never the day that was not kept; with `answered`, an answered row
  is offered it when it is another day than hers. No other year is ever inferred. Without `printedDate`, as before.
  Test `[CNVW8]`.
- `readerSession` (engine 0.57.0, data model 4.69.0 C-9): `Envelope.progress?: { step, done?, total? }`, on a `reading`
  envelope while a chart is read, absent before the first progress and once the step is over. `WaitOptions.onPoll`
  (so also `ClientOptions`, per call over per client): called with each `reading` envelope a verb that starts a step
  receives while it polls (the first one included), before it polls again; never with the envelope it returns nor with
  `timeoutMs` 0; a callback that throws or rejects never breaks the wait. Test `[RSC5]`.

### Fixed

- `cmcConversation.suggestedRowDays`: a row with no proposed value was never pre-filled; it is now, checked against
  `today` by its asked box (data-model 4.66.0, § A row's pre-filled day: "when row n has no proposed value, its asked
  box"). Test `[CNVW8]`.

## [2.105.0] - 2026-12-02

### Fixed

- `readerSession.sessionClient().submit` (B-2026-12-02-14): bytes made in another realm (an iframe, a worker, a test
  DOM's `TextEncoder`) were refused with `bad-request`, because of `instanceof Uint8Array`. Any typed array, `DataView`
  or `ArrayBuffer` of any realm is now sent (`ArrayBuffer.isView`, the `ArrayBuffer` tag); anything else is still
  `bad-request`. Type `bytes: ArrayBufferView | ArrayBuffer`. Test `[RSC4]`.
- `cmcConversation.parseConversationAlerts` (data-model 4.69.0, CUSTOM-FIELDS-AND-SYSTEM.md): the `task-status`
  duplicate key adds `progress.step` and `progress.done` (absent without `progress`), so each step of a reading's
  progress in one attempt shows; a true duplicate (two devices) still shows once. Of two alerts with one key the latest
  by `time` is kept for every kind (before, `question`, `answer` and `proposed-values` kept the first). Tests `[CNV12]`,
  `[CNV12b]`.

## [2.104.1] - 2026-12-02

### Fixed

- **`getOrCreateConnectorAccess`: the connector's `<id>-connect` access expires** (B-2026-11-19-27). It was created with
  no expiry and never deleted, so every connect, abandoned or finished, left a lasting `read` access on the account that
  the Connections list never shows. It is now created with `expireAfter: CONNECTOR_ACCESS_EXPIRE_AFTER` (one hour: the
  connector reads it once, at `hook.initiate`; bridge-mira's OAuth state lives 10 minutes and keeps only the username).
  An existing one is reused only with `CONNECTOR_ACCESS_REUSE_MIN_SECONDS` (10 minutes) left. Leftovers are deleted
  first, best-effort: an expired `<id>-connect[-<4 hex>]`, and one granting exactly `read` on the leaf that never expires
  (created before this release) or is near its end. A live access granting anything else is still left alone.
  `connectorAccessRefusal` also refuses `never expires` and `expires in less than 600 s`. Tests `[CA01]`-`[CA06]`.

## [2.104.0] - 2026-12-02

### Added (data-model 4.69.0, plan 128 C-8, C-9, C-10)

- `cmcConversation`: a `which-row-date` may carry `context.printedDate` (`{ dayOfMonth, month }`, the asked box's written
  date, no year) and, once handed back, `context.mismatches`; a `not-read` box may carry `mismatch` (refused on any other
  value); one mismatch per column. `rewriteQuestion(…, mismatches?)` sets them on the rewrite (the content unchanged but
  for `context.mismatches`, checked). `rowMismatchesOf(conv, questionId)`: the mismatches to show, only while the voided
  `confirm` is her latest answer. Type `RowMismatch`.
- `cmcConversation`: `task-status.progress` `{ step, done?, total? }` in the alert schema copy, with `reading` only;
  `grid-found` carries `total`, `rows-read` `done` and `total`, `done` below `total`. `PROGRESS_STEPS`, `progressOf(alert)`
  (tolerant reader). `ERROR_CODES.NOT_ACCEPTED` (`not-accepted`). `NOTICE_CODES.PICTURE_TOO_SMALL` (`picture-too-small`,
  data-model 4.70.0: a picture under the contact's floor, nothing read, ends the work).
- `corrections`: kind `annotate` (a remark on an entry): `CORRECTION_KINDS`, `checkCorrection` (`entryId`,
  `entryModified` and a 1 to 4000 character `comment` required, no `corrected`, no grid or `hdsExtraction`),
  `buildCorrection` takes the entry, `correctionState` never `applied` (`open`, `outdated`, `entry-gone`).
  `isApplicable(correction)` (change, add, remove only) and `isAnnotation(correction)`: a remark is never offered to apply
  and never counted as a correction.
- `cmcHandOver.annotationOfEntry(entry, { streamId, authorRole, itemKey, comment, markdown?, source?, box? })`: the
  `annotate` for one of her entries, `about` and the anchor on her attachment from `source`.
- Tests `[CNVW7]`, `[CNVP1]`, `[CORR-BLD-5]`, `[CORR-STA-6]`, `[HOV-C10]`.

## [2.103.2] - 2026-12-02

### Fixed

- `cmcHandOver.handOverProposedValues` (B-2026-12-02-19, Easy-Monitor): with `source`, every add names `about`. A re-run
  reused an add already on her child that had no `about` (sent without `source`), because `provenanceAdded` only looked at
  `hdsExtraction` and `hdsSourceAnchor`: it now supersedes it too. A `source` without a string `about` throws `bad-request`;
  a non-empty `source.attachments` matching none of the sent values' attachment ids (keys are the copy's ids, as
  `anchor.attachmentId`) throws `source-attachments-mismatch` before anything is written, instead of dropping every anchor
  silently. Test `[HOV15]`.

## [2.103.1] - 2026-12-02

### Fixed

- `cmcHandOver.enteredRefusal` (D77): `row-not-dated` only for a box of an **asked** row whose day is not given or not kept. A
  row with no question (nothing read in it to date, or its question gone after `done`) keeps the caller's day, as before
  2.101.0. Since 2.101.0 a chart read with every box `not-read` (no row question asked) could not be sent at all (Easy-Monitor,
  2026-12-02, a real handwritten chart). Test `[HOV12]`.

## [2.103.0] - 2026-12-02

### Added

- `cmcConversation.HOLD_CODES.MONTHLY_LIMIT` (`monthly-limit`, data-model 4.67.0): a monthly reading allowance of her
  account is reached, reset with the calendar month. `HOLD_CODE_ORDER` is now `paused`, `monthly-limit`, `daily-limit`,
  `busy` (plan 128 D87). Test `[CNV10h]`.

## [2.102.0] - 2026-12-02

### Added

- `cmcConversation.suggestedRowDays(conv, { today, firstDay?, answered? })`: with `answered: true`, an answered row
  (`checking` or `dated`) none of whose values is confirmed or written is also suggested when the rule now gives another
  day than hers (the row above changed), so a host that answers rows itself follows the row above without its own copy of
  the rule (Easy-Monitor's ask, plan 128 C-5). Without the option, as 2.101.x. Test `[CNVW7]`.

## [2.101.1] - 2026-12-02

### Fixed

- `gridRows`: a row from a contact before 4.66.0 reads as `day-not-kept` only when two or more of its boxes became
  `not-read` after her answer. A kept row turns one box at most (its own day in doubt) and keeps it after `done`, once
  its dated values are written and deleted: it read as "day not kept" and lost its start date (found by the hds-forms-js
  0.77.0 build). Test `[CNVW2]`.

## [2.101.0] - 2026-12-02

### Added: a dated grid read in one pass (data-model 4.66.0, plan 128 D84, C-5)

- `cmcConversation.isUndatedGridValue(content)`: a box read whose row's day is not given yet (`grid`, a `proposal`
  without `time`). Every confirm path already refused it (`no-date`); nothing changes there.
- `cmcConversation.gridRows(conv)` (pure): each row of a dated grid with its question, its state (`asked`,
  `checking`, `dated`, `day-not-kept`, `set-aside`, `unasked`), its asked and last columns, her day and the day not
  kept. A contact before 4.66.0 that wrote a row's boxes `not-read` after her answer reads as `day-not-kept`.
- `cmcConversation.suggestedRowDays(conv, { today, firstDay? })` (pure): the day to pre-fill in each open row
  question (§ A row's pre-filled day): the day after the last box of the row above, or `firstDay` (the day of column 1)
  for the first asked row of the first page; never across pages, over a gap row, after a row ending on a box not read,
  past today, or the day that was not kept. A pre-filled day is never an answer.
- `cmcConversation.rowDayRefusal(conv, questionId, day, today)` (pure): `invalid-day`, `after-today`,
  `overlaps-row-above`, `overlaps-row-below`, `unknown-question`, or null.
- `cmcConversation.rewriteQuestion(connection, streams, about, questionId)` (contact side): hands a row's day back by
  rewriting its `which-row-date` in place, unchanged, which voids her `confirm` (R3); false when no `confirm` counts.

### Changed

- `writeProposedValues`: a value of a dated grid may be undated (no `proposal.time`, no `hdsTimePrecision`); a dated
  one needs her `confirm` that counts on its row's question, and her day by its column (as `which-page-date` values).
- `itemsToDeleteAtDone`: an undated value goes at `done` with its row's question.
- `cmcHandOver.enteredRefusal` (D77): a value typed for a `not-read` box is refused `row-not-dated` unless its row has
  her day, kept by the contact (`checking` or `dated`), and `day-differs` unless its `time` is that day by the box's
  column (the caller's day was trusted before). Tests `[CNVW1-6]`, `[HOV12-13]`.

## [2.100.0] - 2026-12-01

### Added

- **The Reader session client** (plan 128 phase S, S4-MIGRATION.md § "The hds-lib session client"): `readerSession`,
  for a partner's backend or an application that drives HDS Reader's sessions server (hds-reader-engine 0.47.0+).
  `readerSession.partnerClient({ baseUrl, partnerKey })`: `openCheck(source)` (`POST /partner/v1/checks` with the
  partner's own grant on her account, then the check's GET polled while `reading`), `check`, `answer(session,
  documentId, source, answers)`, `close`. `readerSession.sessionClient({ baseUrl, key })`: `open`, `submit`, `read`,
  `draft`, `answer`, `identify`, `settleIdentity`, `status`, `close`. A verb that starts a step polls the draft every
  `pollMs` (5 s) for at most `timeoutMs` (10 min), then throws `still-reading` with the last envelope. A refusal throws
  `HDSLibError` with `innerObject.reason` the server's code and `status` the HTTP status; a key goes only in the
  `Authorization` header. Types `DraftView`, `DraftQuestion`, `SessionConversation`, `Reader*` (envelope, answers,
  profile, results, options).
- `readerSession.toDocumentConversation(view, about, { at? })` (pure): a session's draft as a `DocumentConversation`
  (values → proposed values with the view's state, questions with `answer: null`, the proposed document, the notice
  codes; identity `not-asked`), so hds-forms' review components take it as today's conversation.
- `cmcHandOver.handOverProposedValues(null, null, { …, conversation })`: hands over the values of a given
  conversation (a session's draft) without a Reader account; no answer is written (`answer: null`). Without
  `conversation` it reads the professional's conversation as before. No data-model change. Tests `[RSN1-4]`,
  `[RSC1-3]`, `[HOV14]`, on drafts generated by the engine's session library (`tests/test-utils/readerSessionDrafts.js`).

## [2.99.0] - 2026-12-01

### Added

- **Vaccinations read** (data-model 4.65.0, plan 133 Part C). `eventToShortText` reads an `immunization/coded-v1`
  event as its vaccine, then its lot when the record has one: "MMR (lot AB123)". The vaccine's label, else its first
  coding's display; never the bare code. New exports `IMMUNIZATION_CODED`, `immunizationText`. Tests `[IMMZ]`.

## [2.98.0] - 2026-12-01

### Added

- **A value typed for a box HDS Reader did not read** (plan 128 D77, perki "Go, hds-lib only"; Easy-Monitor's flow:
  check the unsure boxes, correct, send). `cmcHandOver.handOverProposedValues({ entries })` takes `EnteredValue`s
  (`{ candidateId, value, time }`: a `not-read` box of a dated grid, the value typed for it, its day at 12:00 UTC from
  the caller); each becomes a plain `correction/entry-v1` `add` pointing at the box (with `source`: `about`, the anchor on
  her attachment, the grid), **no `hdsExtraction`** (the program did not read it), no `sourceKey`; her app applies it as
  a plain add. New pure `enteredRefusal` (a not-read box, open or skipped, not changed since shown, the engine vouched,
  a valid value, a day at 12:00 UTC, the day of the box's read part when it has one) and `correctionOfEnteredValue`.
  `sentCandidates` marks such a box sent (an add on its grid and page). Types `EnteredValue`, `EnteredRefusal`. No
  data-model change. Tests `[HOV12]`, `[HOV13]`.

## [2.97.3] - 2026-12-01

### Fixed

- **The Reader's done-cleanup keeps the row dates still needed** (B-2026-12-01-29, plan 128 D70, Easy-Monitor's walk):
  `cmcConversation.itemsToDeleteAtDone` deleted every answered question at `done`, a row's `which-row-date` too, while a
  box of that row (a not-read box) was still open: the row then had no first day and its days could not be saved. An
  answered row date now stays while an open value of its row remains. Test `[CNV-DONE]`. Takes effect in
  hds-reader-engine once it ships this version (lib-bridge-js `cleanupDocument`).

## [2.97.2] - 2026-12-01

### Fixed

- **An add sent before D76 no longer hides the provenance** (B-2026-12-01-24, plan 128 D76, Mater Fecunda's re-walk):
  `cmcHandOver.handOverProposedValues` reused an earlier add of the same value (`sameAddCorrection`) even when it had no
  `hdsExtraction` or anchor, so she saved the value without its box. Such an add is now superseded (CORRECTIONS.md
  § Lifecycle): the new add names it in `replaces` and `related`, then the old one is trashed. New pure
  `cmcHandOver.provenanceAdded(existing, event)`. A value she already saved from the old add keeps no box: her app
  adds the trace only.

## [2.97.1] - 2026-12-01

### Fixed

- **Her Reader-check consent could not be withdrawn** (B-2026-12-01-20, plan 128 D70):
  `cmcHandOver.setReaderCheckConsent(conn, corr, false)` left `readerCheck` out of the `clientData` it sent, and a Pryv
  core merges `clientData` key by key on `streams.update`, so the consent stayed. It now sends `readerCheck: null`. The
  test's fake core merges `clientData` as the core does.

## [2.97.0] - 2026-12-01

### Added

- **A value handed over by a contact says who read and checked it** (plan 128 D76, data-model 4.64.0, CORRECTIONS.md
  § A value a contact checked). `cmcHandOver.correctionOfProposedValue` writes `hdsExtraction` (`confirmedBy: 'contact'`,
  `corrected` with a correction) on every `add`, and with `source: { about, attachments }` (her original chart, the
  copy's attachment id → hers) `about`, the anchor on her attachment and the grid beside it; never a `sourceKey`.
  `handOverProposedValues({ source })` passes it. New pure `cmcHandOver.addProvenanceOf(correction, { document, counts })`:
  what her app copies on the entry when she applies a checked `add` (`related`, `about` when she reads her document, the
  anchor and grid only when she reads its attachment, `hdsExtraction` as is, `hdsCuration` `confirm` / `appliedBy:
  person` / `basedOn`); anything but a contact's valid extraction is a plain `add` (never `person` from a correction).
  Type `HandOverSource`.
- `corrections.buildCorrection({ grid, extraction })` (an `add` only; never a grid without an anchor);
  `checkCorrection({ writer: true })` refuses the provenance keys on a `change` or `remove` (a reader tolerates them).
- `curation.curationBadgeOf`: `confirm` with `appliedBy: person` reads `checked` ("Checked by {role}").

### Fixed

- `cmcConversation.markPrintedIn` never names a document the value's `related` already names (data-model 4.64.0).

## [2.96.0] - 2026-12-01

### Added

- **The CMC requester's profile, name and picture from its own account** (plan 147, data-model APP-DESCRIPTION.md
  § The requester's profile; opt-in, recommended, on in every HDS app). Requester side: `appDescription.ensureProfileShare
  (connection)` mints or reuses one `shared` read access on `profile-display-name` and `profile-avatar`, and
  `cmcFormSpec.createInviteWithFormSpec({ shareProfile: true | <endpoint> })` puts it in the invite
  (`requesterMeta.hdsProfile`). Person side: `appDescription.readRequesterProfile(endpoint, counterparty, { pryv })`
  returns `{ displayName, pictureUrl }`, read once per session, binding-checked (host, `access-info` username, a
  `shared` access reading exactly the two streams) and raster-only (PNG, JPEG, WebP, at most 512 KB; `picture/url` and
  SVG refused); `mirrorRequesterMetaOnAcceptEvent(..., { profileBound: true })` mirrors it as `content.hdsProfile`;
  `CmcAcceptedRelationship.profileEndpoint` → `CmcRelationship.profileEndpoint`. `profileEndpointOf`,
  `PROFILE_SHARE_NAME`, `PROFILE_SHARE_STREAMS`, `MAX_PROFILE_PICTURE_BYTES`. `[RQPF1-6]`, `[RQPF-D1]` (demo).

### Changed

- `CmcRelationship.counterpartyApiEndpoint` documented as identity only: since open-pryv.io 2.0.0-rc.94 it carries no
  token, so nothing can be read through it (`cmcChatStreams` doc too). No behaviour change.

### Development

- Lint toolchain: eslint 10, neostandard 0.14.1 and typescript-eslint 8.74 (dev only, no release). neostandard 0.14
  no longer ships `eslint-plugin-import-x`, so the two `import-x/export` disable directives in `ts/patchedPryv.ts` are
  gone (comment-only change). `npm audit` goes from 16 findings to 9.

## [2.95.2] - 2026-12-01

### Fixed

- **`cmcHandOver.handOverProposedValues` refuses an empty engine list at once** (`no-vouched-engine`, B-2026-12-01-13,
  plan 128 D70): a hand-built Reader relationship without its `appCode` gave `vouchedEnginesFor` nothing, and every value
  was refused one by one (R9) with nothing said but a count. Nothing is written. `[HOV8]`.

## [2.95.1] - 2026-12-01

### Fixed

- **`cmcHandOver.requestedRelationshipsOf` no longer lists a group membership as a person followed** (B-2026-12-01-8,
  plan 128 D70): an accepted membership request (the account asked to join a group) is left out, by the accept's
  `membership: true` stamp or by the account's own invite (`request.membership: true`). Found in Mater Fecunda's walk:
  the researcher's "Read a chart for someone you follow" offered only its group. `[HOV7]`.

## [2.95.0] - 2026-12-01

### Changed: pryv 3.21.0, @pryv/cmc 3.25.0

- **`pryv` 3.21.0** with `@pryv/socket.io`, `@pryv/monitor`, `@pryv/delegation` and `@pryv/encryption` 3.21.0 (exact
  pins, in lockstep). The `streams.delete` / `events.delete` typings are fixed upstream (pryv/lib-js#83), so the three
  `as any` casts around them are gone (`deleteForGood`, the correction and share stream deletions). `authRequest` takes
  the typed `requesterDisplay` (`AuthRequesterDisplay`), passed on by `startAccessRequest` and the sign-in button;
  cores ignore it until open-pryv.io rc.94. New typings: `AccountInformation.emails` and delegation records' `origin`.
- **`@pryv/cmc` 3.25.0**: errorIds `ACCEPT_WITHDRAWN` and `INCOMING_ACCEPT_SUPERSEDED`, reached as before through
  `cmc.errorIds`.

## [2.94.0] - 2026-12-01

### Added: a professional hands a Reader draft to the person (plan 128 D70, the partner demonstrator)

- **`cmcHandOver`**, no data-model change. A professional's own HDS account talks to the HDS Reader as any person does;
  the values it checks go to her as `correction/entry-v1` `add`s on its `corr-` child of her account, which she saves
  herself. `handOverProposedValues(readerConnection, readerRel, { about, decisions, shownAt, engines, to })` reads the
  conversation again, refuses as her app would (`handOverRefusal`: changed since shown, `not-mine`, R9, no day; no
  identity gate, the professional bound the picture to her), writes one `add` per value (none twice:
  `sameAddCorrection`), then answers `skip` on the professional's side (nothing written there). `[HOV3]`, `[HOV4]`.
- **Pure helpers** (the conversation, her events or corrections, the pack; never a connection):
  `correctionOfProposedValue` (the `add` for a proposed value or her correction, on its day, no `about`),
  `sameAddCorrection`, `sentCandidates` (what a screen marks "sent"), `existingValueMatches` (§ A value she already
  has, over her events read through a contact's grant). `[HOV1]`, `[HOV5]`.
- **Her one-time consent** on the contact's `corr-` child, app key `readerCheck` (not a data-model key; the provenance
  minor documents or replaces it): `setReaderCheckConsent` (her own session only, a delegate gets
  `owner-grant-required`), `readerCheckConsentOf`, and the contact's check before each share,
  `checkReaderCheckConsent` (`person-consent-required`, `no-correction-child`). `[HOV2]`.
- **`requestedRelationshipsOf(connection, cmc)`**: the people who accepted this account's invites (its `:_cmc:inbox`
  accepts, less those revoked), with their data grant; `handOverStreamOf(contactConnection)`. `[HOV6]`.

## [2.93.1] - 2026-12-01

### Fixed

- **No failed call in the audit trail of an account that never saved its profile.** `HDSProfile` read `events.get
  { streams: ['profile'] }` on every hook and reload even when the account had no `profile` stream; the core refused it
  ("Unknown referenced stream") and logged it in the account's audit trail, where the person sees it (6 errors after
  two sign-ins on a new account). It now checks the stream tree first (one `streams.get`, shared with the root-stream
  heal of B-2026-11-12-3) and reads nothing when `profile` is absent: the values are the defaults, nothing stored, as
  before. `[HDSP-H3]`.

## [2.93.0] - 2026-11-30

### Added

- **Who wrote a conversation item** (plan 128 D69): `ConversationItem.createdBy` (the event's `createdBy`, when the
  platform gives it) and `cmcConversation.delegateOfAccess(access)`, the account delegate an access of hers stands for
  (`clientData.delegation.kind: 'delegate-pat'`, from her `accesses.get`), so her app can say "Your delegate … confirmed"
  instead of "You confirmed" for a delegate's answer. `[CNV-DLG6]`.

## [2.92.1] - 2026-11-30

### Fixed

- **`HDSSettings` loads every settings event**, page by page (200 at a time, `skip`), instead of the first 200 only: past
  that, the oldest settings were silently not loaded, and each dynamic prefix adds one event per item (found by the
  Fable review of B-2026-11-21-12). `[HDSD6c]`.

## [2.92.0] - 2026-11-30

### Added: a delegate confirms in the Reader's conversation (data-model 4.63.0; plan 128, D69)

- **`acceptProposedValues(..., { actingAs: { role } })`.** On a delegated access (`access-info.delegation`) each value
  is written `hdsExtraction.confirmedBy: 'delegate'` with `hdsCuration` `{ activity: 'confirm', role, appliedBy:
  'curator', accessId: <the delegate's access>, recorded, changed: [] }`; a correction keeps `corrected: true`. The
  guard is in the lib: a delegated access with no `actingAs` throws `managed-session` and writes nothing; `actingAs`
  on her own access throws `not-delegated`; an unknown role `invalid-role`. `valueEventOf` takes `actingAs`
  (`{ role, accessId }`) and `now`.
- **`answerQuestion` `not-mine` by a delegate** once a value of the document is written throws `delegate-not-mine`
  and writes nothing (a third party never removes her values). `writtenValueIdsOf(conv)`.
- **Her one-time grant:** `prepareForDelegates(connection, rel)` creates and grants, in one scope update, the
  conversation children and the `shared` child (refused with `owner-grant-required` on a delegated access);
  `delegatesReady(rel)` says whether a delegate can work with that contact. `delegatedAccessOf(connection)`.
- **A grant written with a delegated token** (`consent/scope-update-cmc`, refused by the platform) throws
  `owner-grant-required` instead of the platform's error, from every scope change (`shareDocument`,
  `ensureConversationStreams`, …).
- **curation:** `CURATION_ACTIVITIES` gains `confirm`; `confirmCurationOf(role, accessId, now?)`; `curationOf` keeps no
  `reason` on a confirm (`Curation.reason` is optional); the badge `confirmed`; `isCurationTrusted` trusts a confirm
  when the event's `createdBy` is its `accessId`; `originalVersionOf` stops at a confirm version (none for the confirm
  itself); `keepValue(connection, eventId)`, her "It is right" (`hdsCuration: null` only).
- Tests `[CNV-DLG1..5]`, `[CURA-C1..4]`.

### Changed

- `Curation.reason` is optional (absent on a `confirm`); `CurationBadge` gains `confirmed`.

## [2.91.0] - 2026-11-30

### Added

- **`HDSSettings` dynamic prefix `preferred-instrument-<itemKey>`** (data-model 4.62.0, `settings/preferred-instrument`):
  the instrument an item is measured with by default, its value an instrument id (`clientData.hdsInstrument.id`,
  PROVENANCE.md). Read on load, written and cleared with `setDynamic`, listed with `getDynamic('preferred-instrument-')`.
  `setDynamic` does not check the value: a writer passes only an id (B-2026-11-21-12). `[HDSD6b]`.

## [2.90.0] - 2026-11-30

### Added

- **Vocabularies bound by codings, with scales** (data-model 4.50.0 `lab-result`; plan 128 SUB-F, D68):
  `VocabularyDef.codings` (`eventType`, `path`, `system`) and `scales` (`VocabularyScale`: `values`, `ranked?`) are
  typed; `vocabularies.forCoding(eventType, path)`, `keyOfCoding(key, coding)` (a SNOMED CT Coding to its value key) and
  `scale(key, name)`. Test `[VOCB1..3]`.

### Changed

- `VocabularyDef.binds` is optional: a vocabulary bound by codings only has none (it was typed required).

## [2.89.0] - 2026-11-30

### Added

- **Her "Restore my value"** (data-model 4.59.0 PROVENANCE.md § Restore my value; plan 128 SUB-F, D68):
  `curation.curationHistoryOf(connection, eventId)` (the event, its history, her value before any curation),
  `curation.restoreUpdateOf(event, original)` (only what differs, `hdsCuration: null`, other clientData keys left), and
  `curation.restoreValue(connection, eventId)` (refuses `not-curated` and `no-original`). Tests `[CURA10]`, `[CURA11]`.

## [2.88.0] - 2026-11-30

### Added

- **Why a document is on hold** (data-model 4.60.0 `task-status.holdCode`, B-2026-11-30-12, plan 128 SUB-F):
  `cmcConversation.HOLD_CODES` (`daily-limit`, `busy`, `paused`), `HOLD_CODE_ORDER` (the longest wait first),
  `holdCodeOf(alert)` (null unless `on-hold` with a code; an unknown code returned as it is). The alert schema copy
  carries `holdCode`; `checkConversationAlertHds` refuses it on any other status. Test `[CNV10h]`.

## [2.87.1] - 2026-11-29

### Fixed

- `computeReminders` reads a day-precision event (`hdsTimePrecision` `day`, 12:00 UTC) on its UTC date, like the cycle
  helpers since 2.86.0: the reference event of a cycle-relative reminder, the cooldown's last entry, and the
  "never entered this cycle" test (now by day). From UTC+12 eastward a Mira, FEMM, RYB or Cyclefem cycle start read
  as the next day, so cycle-day reminders fired a day late. `shiftInCycle` / `coverlinesOf` do the same for a
  temperature reading that carries `clientData` (`TemperaturePoint.clientData`, optional). Tests `[CDA7]`, `[CDA8]`,
  `[TSHI5]` (B-2026-11-27-56).

## [2.87.0] - 2026-11-29

### Added

- **`curation`**: a third party's curation of a value (data-model 4.59.0, PROVENANCE.md § `clientData.hdsCuration`;
  plan 128 SUB-F, D66). `curateValue(connection, eventId, change, { role, reason })` writes the corrected version with
  `hdsCuration` (`appliedBy: curator`, `replacesModified`), reads the history once and, on a platform that keeps none,
  writes the value back and throws `no-history`; never trashes. `curationOf` reads the key tolerantly,
  `curationBadgeOf` (`corrected` / `changed` / `checked`), `isCurationTrusted` (the access that wrote it, or the
  correction in `related`), `originalVersionOf` (her value before any curation, through the history),
  `plainEditClientData` (`hdsCuration: null` on a plain edit of a curated value), `curationUpdateOf`,
  `changedFieldsOf`. Tests `[CURA1..9]`.

## [2.86.4] - 2026-11-29

### Fixed

- German (`de`) is a supported locale (B-2026-11-28-12): data-model 4.56+ carries German texts, and an app asking for
  German got another language for item and stream labels. `getSupportedLocales()` now ends with `de`, `matchLocale('de-CH')`
  gives `de`, and `localizableText` accepts a `de` entry (test `[LOSD]`).
- Tests: the shared test service `init()` retries its `service.info()` call on a network blip (B-2026-11-28-16, the
  `[HDSP]` before hook failed once that way).

## [2.86.3] - 2026-11-28

### Fixed

- `eventToShortText` leaves an option marked `unspecified: true` out of the nearest-option match (a select between
  hooks, a composite field between stops). data-model 4.58.0 adds `body-vulva-bleeding` option `0.5` "Bleeding (amount
  not stated)": a device value of 0.45 to 0.52 read as that option, now as the nearest grade (Moderate or Light). A
  stored 0.5 still reads "Bleeding (amount not stated)" (plan 133 step 7).
- Tests follow the data-model 4.58.0 stream labels: `body-vulva-mucus` "Cervical fluid", `body-vulva-mucus-inspect`
  "Cervical fluid observations". `[CPHP12]` pins bleeding 0.5 as a period day in `cyclePhaseAt`.

## [2.86.2] - 2026-11-28

### Fixed

- `permissionView` (`dataName` with `qualified`) names a root by its own stream label first, then by the item filed
  there: a grant on a root covers the stream, not one entry. The documents root alone read "Medical document and
  everything under it", now "Medical documents and everything under it". The other roots carrying both an item and a
  label change the same way: `condition` "Condition", `finding` "Finding", `entry-corrections` "Corrections from your
  contacts", `other-names` "Other names" (were "Condition (coded)", "Finding (coded)", "Correction of an entry",
  "Other name"). Without `qualified`, `dataName` is unchanged (plan 144).

## [2.86.1] - 2026-11-28

### Fixed

- A single-component observation stored as a one-key object under another field name is read as its value, in the
  converter (`toVector`, lookup and assembly methods) and in its `eventToShortText` label. Older Cyclefeminin imports
  wrote sympto-thermal days as `{ mucus: 'creamy' }` though the method's field is `observation`: the label was empty and
  a conversion threw "Unknown sympto-thermal observation" (B-2026-11-23-2). New export of the converter module:
  `singleComponentValue`.

## [2.86.0] - 2026-11-28

### Fixed

- Cycle helpers (`cyclePhaseAt`, the bleeding days, `coverlinesOf`, the disturbed days of the temperature shift) read a
  date-only event (`clientData.hdsTimePrecision` `day`, `month`, `year` or `approx`) on its UTC date, as data-model
  PARTIAL-DATES.md requires, and any other event in the patient's zone as before (B-2026-11-27-56). A date-only event
  is written at 12:00 UTC, which a zone at UTC+12 or beyond (New Zealand, Fiji) put on the next day. Needed before the
  importers write their date-only fertility days at 12:00 UTC.

### Added

- `eventDayNumber(event, timeZone?, at?)`: the calendar day of an event, honouring `hdsTimePrecision`.

## [2.85.3] - 2026-11-28

### Fixed

- `appTemplates.dataName(…, { qualified: true })` (so `permissionView`): the parent of a "Parent › Child" name is named
  by its own stream label first, then as before. The item filed on a parent names one entry, not the stream: a documents
  class read "Medical document › Clinical documents", now "Medical documents › Clinical documents" (data-model 4.55.1
  gives the `documents` root its label). The root named alone keeps its item's label (plan 144 Bug C).

## [2.85.2] - 2026-11-27

### Changed

- `.npmignore` (the `.gitignore` rules without `/js/`): a git install no longer warns `npm warn gitignore-fallback`.
  The packed files are the same 385 as 2.85.1 (`npm pack --dry-run` lists compared), `js/` included.

## [2.85.1] - 2026-11-27

### Fixed

- `HDSSettings.setDynamic` throws on a key with nothing after its prefix (`preferred-display-`, `preferred-input-`),
  for a value and for null, before any write. Such a call wrote an event with `itemKey: ''`, which `load()` skips, so
  every call left one more orphan event.

## [2.85.0] - 2026-11-27

data-model 4.51.0 (plan 128 SUB-F): `clientData.hdsSourceGrid`, the box of a dated grid a confirmed value was read from.

### Added

- `cmcConversation.valueEventOf` (so `acceptProposedValues`, on `confirm` and `correct`): when it writes
  `hdsSourceAnchor`, it also writes `hdsSourceGrid = { row, column }` from the proposed value's `grid` (integers from 1;
  a malformed box is not copied, only `row` and `column` are). Never without the anchor (none when the anchor is missing
  or dropped for naming another document). `sourceKey` is unchanged, and a value found by its `sourceKey` on a retry is
  left as it is.
- `cmcConversation.sourceGridOf(event)`: `{ row, column }`, or null when the event has no `hdsSourceAnchor` or a
  malformed box.
- Corrections keep it: `corrected.clientData` may not hold `hdsSourceGrid` (refused as before), and `correctionState`
  ignores it on the live entry. hds-lib does not apply a correction to an entry itself.

## [2.84.0] - 2026-11-27

data-model 4.49.0 (plan 128 SUB-F): a document dated per page, question `which-page-date` (CONVERSATION.md § A document
dated per page).

### Added

- `QUESTION_CODES.WHICH_PAGE_DATE` (`which-page-date`): answered `confirm` (a day at 12:00 UTC, `timePrecision: day`) or
  `skip`.
- `cmcConversation.isDatedPerPage(conv)`: a `which-page-date` was asked, so a value's day is its `proposal.time` only
  (`answeredDateOf` gives none, as on a dated grid or a table read per column).

### Changed

- `checkConversationItem`: `which-page-date` carries no `candidateId`, no `options`, and a context of `anchor` only, with
  `attachmentId` and `page` (`bbox` optional; `eventId`, when present, = `about`).
- `checkAnswerFor`: a `which-page-date` `confirm` is a day at 12:00 UTC with `timePrecision: day`, and not a day later
  than today. The lib knows no zone, so it refuses only a day that has begun nowhere yet (UTC+14); her app checks her
  own today.
- `writeQuestion`: one `which-page-date` per attachment and page; none on a document with a `which-date`,
  `which-row-date` or `which-column-date`, and none of those three on a document with a `which-page-date`.
- `writeProposedValues`, on a document dated per page: each value carries `anchor` (`attachmentId`, `page`), never
  `grid` or `column`, and a proposal's `time` at 12:00 UTC with `hdsTimePrecision: day`; on an asked page, only once
  she has confirmed it, with a day she gave.
- R10 needs no change: `itemsToDeleteAtDone` already deletes every question answered or skipped.

## [2.83.1] - 2026-11-27

### Changed

- `cmcDocuments.documentsGrantNote('documents', …)` returns null: the model description of `documents` already says it
  covers every medical document, filed or not, so the note only repeated it.
- `cmcDocuments.documentsGrantNote` writes the whole note in one language: when a class stream label it uses has none
  in the requested language, the note and its labels are English, never a sentence mixing two languages.
- `cmcDocuments.documentsRelationshipOf`: among those that hold a share child, one holding a `received` child (she
  allowed sending) comes before one holding only a `shared` child, so a contact allowed to send on a newer data set is
  not moved to an older one that only shares. `createdAt` is the accept time, else the invite event's `created`; null
  counts as the newest.

## [2.83.0] - 2026-11-27

data-model 4.47.0 (plan 128 SUB-F, L6): her other names in the profile match, a date's anchor, `pages-not-read`.

### Added

- `cmcConversation.profileMatch` / `autoConfirmIdentity`: `ProfileForMatch.otherNames?: OtherNameForMatch[]`
  (`{ given?, family?, use? }`, CONVERSATION.md R3, PROFILE.md § Other names). The printed name also matches an other
  name: its `given` else her profile's, with its `family` else her profile's, normalised as before (whole token-set
  equality). `use` `nickname` or a value not in `OTHER_NAME_USES_MATCHED` never matches; an absent `use` does. A pair
  with a part empty after normalisation never matches (no fallback to the profile's). The birth date condition is
  unchanged. The answer is the same `confirm` with `basis: profile-match`, whichever name matched.
- `cmcConversation.otherNamesOf(connection)`: her non-trashed `contact/other-name-v1` events on the `other-names` root,
  for the app to pass as `otherNames`; `[]` when the root does not exist or is not granted (`unknown-referenced-resource`,
  `unknown-resource`, `forbidden`). Constants `OTHER_NAMES_STREAM_ID`, `OTHER_NAME_ITEM_KEY`, `ET_OTHER_NAME`,
  `OTHER_NAME_USES_MATCHED`; type `OtherNameForMatch`.
- `NOTICE_CODES.PAGES_NOT_READ` (`pages-not-read`): a document read page by page has a page not read; the work goes on.

### Changed

- `cmcConversation.checkConversationItem`, the anchor rows of § What a writer MUST include: a `context.dates[]` entry
  with `anchor` (4.47.0) needs its `bbox`, `anchor.eventId` = `about`, and no `label`; a question's `context.anchor` and
  a proposed value's `anchor`, when they carry `eventId`, carry `about` (as a proposed document's already did).
- The CMC `*` expansion masks `other-names` with a pack ≥ 4.47.0: it reads the marked roots from the pack, no change.

## [2.82.0] - 2026-11-27

### Changed

- Reads cervical-fluid converter v3 (data-model 4.46.0, plan 136): `SUPPORTED_CONVERTER_VERSIONS['cervical-fluid']` is
  `v3`, so `pack-v3.json` is fetched. Creighton model v3 changes which codes a conversion produces: never one of the 11
  incomplete codes, and `6CL`, `8KL`, `8CKL`, `6PY` may now be produced (no conversion that was peak-type becomes
  non-peak or dry). A conversion into Creighton may land on another code than with 2.81.0, so a reader on 2.81.0 and
  one on 2.82.0 can show the same event differently: release the apps together. Stored events do not change.

## [2.81.0] - 2026-11-27

### Added

- `cmcDocuments.MAX_DOCUMENT_BYTES`: 50 MB, all files of one document (B-2026-11-25-6), one limit for every app.
- `cmcDocuments.documentsGrantNote(streamId, locale)`: for a consent, what a grant on a documents stream covers or
  leaves out, built from the model tree. `documents`: "Every document, filed or not."; a stream under it: "Not included:
  documents not filed yet, …" with the other documents streams. en, fr, es; it and pt-BR read English (no reviewed
  wording yet, though the pack has the labels); null for any other stream.
- `appTemplates.permissionView(…).description`: the model stream's `description`, in the same language as `name`
  (`fr-CH` reads `fr`; an unsupported locale, the preferred ones), null when it has none. `permissionView` now reads a
  regional locale as its language for the name too.
- `cmcDocuments.documentsRelationshipOf(rels)`: the relationship documents go through with a contact, one rule for the
  person's app and the contact's (they picked differently): of those with the system channel, the oldest that reads
  every document, else one that holds a share child, else one that reads a documents class stream, else the newest.
  `createdAt` is the accept time (`acceptedAt`; a contact without one takes the invite event's `created`); unknown
  counts as the newest.
- `cmcDocuments.openRelationshipsOf(streamIds, shareStreams)`: the relationships that can still change a filed document
  (a `received` share child it carries, by its mark; a document not received yet is not open).

### Changed

- `cmcDocuments.shareDocument` refuses a document another contact can still change (an uploader's `received` child on
  it): `HDSLibError` with `{ reason: 'open-document', eventId, relationships }`, nothing written. The person's app
  freezes it first (`freezeDocument`). Open to the contact it is shared with: allowed. A document not received yet (no
  documents stream) is refused first with `not-received`. Mode `all` is unchanged.
- `cmcConversation.notesToRemove` (B-2026-11-25-2): a `task-status` `error` still the contact's latest status 24 h after
  it was sent ends the work for her notes, as a `done` does (each answer's own 24 h still applies); a later status
  supersedes it.

## [2.80.0] - 2026-11-27

### Added

- Notice codes of data-model 4.45.0 (CONVERSATION.md § Notice and error codes, plan 128 SUB-F) in `NOTICE_CODES`:
  `SEVERAL_RESULT_COLUMNS`, `LINES_MAY_BE_MISSING`, `GRID_NOT_LOCATED`, `KIND_NOT_READ`; and the two that were missing,
  `READY` (4.27.0) and `COLUMNS_NOT_READ` (4.39.0).

### Fixed

- A notice speaks of one read (data-model 4.45.0): `parseConversationAlerts` keeps the latest of a repeated notice
  (it kept the earliest, so a document shared again showed the first read's notice and dropped the new one), and drops
  a notice about a document that is earlier than the contact's latest `received` about it, in the same direction.

## [2.79.0] - 2026-11-27

### Changed

- `researchRelationship.researchInvitePermissions()` also asks `read` on the person's email (`:system:email`, exported
  as `RESEARCH_EMAIL_STREAM_ID`), next to `read` on `hds-research`: the research invite is created with
  `requireVerifiedEmail`, which needs that permission. A grant checked for the research root (`some(streamId ===
  'hds-research')`) is unaffected; a comparison with the whole list is not.

## [2.78.0] - 2026-11-27

### Added

- The person's side of the corrections children (data-model 4.43.0 CORRECTIONS.md § The child), in `corrections`:
  `checkOfferedCorrections` (before an accept or a scope request, against the account),
  `withoutCorrectionsAsk` and `correctionsAskRefusal` (the minted ask is never granted: accepted without it, refused
  when the offer allows no choice, makes it mandatory, or asks nothing else), `ensureCorrectionStream` (the
  relationship's child created, marked and granted `contribute` by scope update, never the root),
  `markOfferedCorrectionStreams` (a child a single-use offer names), `checkGrantedCorrections` (what the platform
  applied, the root above `read` included), `releaseUnclaimedCorrectionStreams` with `existingCorrectionStreamIds` and
  `isDefiniteAcceptFailure` (a child created for an accept that definitely failed, taken by nobody, is deleted),
  `listCorrectionStreams`, `correctionStreamFor`, `ensureCorrectionsRoot`, `namesCorrectionStreams`.

## [2.77.0] - 2026-11-27

### Changed

- Reads cervical-fluid converter v2 (data-model 4.44.0, plan 136): `SUPPORTED_CONVERTER_VERSIONS['cervical-fluid']` is
  `v2`, so `pack-v2.json` is fetched (Creighton model v2: the frequency annotation has `notFor: ['0']`). Conversions
  are unchanged (v2 = v1 plus that entry rule). The rule is applied by hds-forms-js 0.57.0; an older forms keeps
  asking a frequency with `0`.

## [2.76.0] - 2026-11-27

### Added

- **`corrections`**: a professional's correction of one entry (data-model 4.43.0, CORRECTIONS.md). `buildCorrection`
  (time and `entryModified` from the entry, ids mirrored in `related`, anchor, markdown; throws with `issues`),
  `checkCorrection` (the writer's MUSTs and the reader's checks; `writer: true` adds the role check; content validated
  only through a `validateContent` callback, hds-lib compiles no schema at runtime), `currentCorrections` (a trashed
  replacement still supersedes), `correctionsByEntry`, `correctionState` (`applied`, `outdated`, `entry-gone`, `open`;
  values compared as the conversation's `holdsProposedValue`), `professionalRoleLabel`, `isMarkdown` and
  `formattedText` (`clientData.hdsTextFormat`), and for the `corr-` children `isCorrectionStreamId`,
  `newCorrectionStreamId`, `asksForCorrections`, `checkOfferedCorrectionStreams`.
- `itemsDefs.forEvent` resolves a `corr-` child, which the model does not hold, to `entry-corrections`; a pack without
  that root resolves nothing, as before.
- `offerStreamsToCreate` creates a granted `corr-` child under `entry-corrections`, named by its id.

## [2.75.0] - 2026-11-27

### Fixed

- A child item folded into its parent item is created at consent (B-2026-11-24-12). `authorizations.forItemKeys` keeps
  the minimal set, so a request for `body-vulva-bleeding` and `body-vulva-bleeding-browndark` names only the parent; a
  consent then created the parent alone, and a reader naming the child got `unknown-referenced-resource`.
  `offerStreamsToCreate` now also creates, for each granted item stream, the item streams the model has under it (never
  for a `level: 'none'` mask). New `HDSModelStreams.itemStreamsUnder(streamId)`; `ModelStreams.itemStreamsUnder` is
  optional, so a slice without it behaves as before. A stream no item writes to (`body-blood`) brings no subtree, so a
  `preRequest` on such a grouping still folds its items without creating them.

### Changed

- Tests: a JSON GET answered with an HTML page is retried, and the last try names URL, status and body (B-2026-11-26-9).

## [2.74.0] - 2026-11-26

### Added

- data-model 4.39.0 (R8, plan 128 PER-COLUMN-READING.md § 9): `QUESTION_CODES.WHICH_COLUMN_DATE` (`which-column-date`), answered
  `confirm` (a day at 12:00 UTC, `timePrecision: day`) or `skip`; `checkConversationItem` requires `context.column` and the
  heading's `context.anchor.bbox`, no date and no candidate; `writeQuestion` refuses a column asked twice and a `which-date` beside
  it; `writeProposedValues` requires `column` and the value's day on such a table; `isTableByColumn`, and `answeredDateOf` never
  dates a value of such a table from a `which-date`.

## [2.73.2] - 2026-11-26

### Fixed

- **`eventToShortText` shows what was recorded with a convertible's observation in its own method**
  (`source.annotations`, the Creighton frequency of plan 131): "6C — … · X2 (Creighton)"; it was dropped, so a diary
  row read as the bare code. Not shown after a value converted into another method. Test `[EST21f]`.

## [2.73.1] - 2026-11-26

### Fixed

- **`HDSModel.loadFromObject` (and so `load`) drops the parts read on demand from the previous pack**: after a second
  load, `itemsDefs`, `streams`, `documentKinds` and the others answered from the first one. Test `[MODR]`.

### Tests

- A GET of the tests to `*.datasafe.dev` (the model site, the demo service) is retried twice on a network failure or a
  5xx (`tests/test-utils/fetchRetry.js`, loaded by `.mocharc.json`), so a short outage of either no longer turns CI
  red. The library's own fetches are unchanged.

## [2.73.0] - 2026-11-26

### Added

- **`createInviteWithFormSpec({ requireVerifiedEmail: true })`** (pryv/open-pryv.io#173): the offer asks that the
  accepting account's primary email address be proved; the accept is refused with
  `cmc.errorIds.VERIFIED_EMAIL_REQUIRED` until it is. Pass-through only: needs a core at 2.0.0-rc.88 or later
  (`features.cmcRequireVerifiedEmail` in service info; an earlier core stores the flag and ignores it), and
  `requestedPermissions` must ask `:system:email` at `read`, mandatory when `allowUserChoice`. Not a guarantee to the
  requester: a grant made by hand bypasses the accepting core's check, so read `verification/email` through the grant
  each time the address is used. Tests `[CFS63]`, `[CFS64]`.

## [2.72.0] - 2026-11-26

### Added

- **The research relationship (`researchRelationship`, data-model RESEARCH.md, needs the data-model release with
  `hds-research`):** `CMC_APP_CODES.RESEARCH` (`hds-research`); `researchInvitePermissions` (one `read` on the
  `explicitGrantOnly` root, so `*` never reaches it: the existing marker handling covers it); `ensureResearchStreams`;
  topics (`researchTopicKeys` from the model vocabulary, `readResearchTopics`, `saveResearchTopics`: one event, updated
  in place, unknown keys refused on write and dropped on read, except a choice made only of unknown keys, returned as
  written so it never reads as "none chosen"); `deleteEligibilityBands` (expired requests, or all on
  opt-out); the two alert kinds (`RESEARCH_ALERT_HDS_SCHEMA` mirroring `hds-research-alert.json`,
  `buildResearchAlertContent`, `readResearchAlert`, `researchAlertKey`). Tests `[RESR-*]`.

### Changed

- **pryv 3.20.0** (with `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor` and `@pryv/socket.io` 3.20.0) and
  **`@pryv/cmc` 3.24.0**. Seen through the `pryv` this library re-exports: the sign-in button's custom HTML is filtered,
  `Browser.serviceInfoFromUrl()` returns `undefined` for a value that is not an absolute http(s) URL (new option
  `allowedServiceInfoUrls`), and a sign-in is stored per platform, so a sign-in stored by an earlier version is asked once more
  on a page whose address names a platform. `@pryv/cmc` refuses an `authUrl` that is not http(s), and adds
  `createInvite({ requireVerifiedEmail })`, `readOffer().requireVerifiedEmail` and `errorIds.VERIFIED_EMAIL_REQUIRED`
  (enforced only by a core at 2.0.0-rc.88 or later). No API change in this library for these bumps.

## [2.71.0] - 2026-11-25

### Added

- **Spanish, Italian and Brazilian Portuguese** (plan 138, machine drafts, native review to follow): the texts of
  encounters, medications, event short texts, permission labels, conversation alerts, chart stamps and the converter engine.
  Alerts travel through `cmcText`, so `pt-BR` reaches the core as `pt`.

## [2.70.0] - 2026-11-25

### Added

- **A dated grid (a paper cycle chart, data-model 4.36.0, plan 128):** `QUESTION_CODES.WHICH_ROW_DATE`, `REASON_NOT_READ`, the count
  `notRead`, `isDatedGrid`, `answeredDateOf`, and the writer checks (a box not read carries its box and nothing read; a row asked
  once; no `which-date` and no value without its day on such a document). **A `which-date` answer never dates a value of a
  dated grid**: `acceptProposedValues` and `autoMarkDuplicates` read `answeredDateOf`. A value with no content (`null`) she
  already has is recognised.

### Fixed

- **A document's index of values (`hdsDocumentValues`) on a long document (plan 128).** The index was read entry by entry at each
  confirm (a 157-value chart: 16,732 requests in all) and two confirms at once lost entries. Each write now checks at most a few
  entries on a long document, so a confirm costs the same at the end as at the start; the writes of one document's index go one
  after the other, waiting 10 s at most for the one before; an entry that an answer lists and the index lost is restored when its event is still there. Dangling
  entries are dropped: all of them on a document of up to 20 entries, as before, 5 in turn on a longer one.
- **`autoMarkDuplicates` when she has no stream for an item yet (plan 128):** the whole check stopped
  (`unknown-referenced-resource`) and nothing was recognised as already in her record. It now means "nothing there" for that item.
  Any other error is still thrown.

### Changed

- **`acceptProposedValues` answers 20 values at a time (plan 128).** A run of confirmations used to write every value and one answer at
  the end: when a write failed in the middle, the values already written had no answer, and a later `not-mine` did not delete
  them. Each batch of 20 decisions now writes its values, then its answer (`inReplyTo` the first of the batch), reading the
  document again before the next one; the values of a batch that stops are answered. A failed alert no longer stops the next batches:
  `alert-not-posted` is thrown at the end, with `answers`, `refused` and `notPosted` on its `innerObject`. Up to 20 confirmations give one answer, as before. On a retry, the candidates
  already answered come back as `refused: answered`.
- **`autoMarkDuplicates` / `holdsProposedValue` compare a convertible value by its reading (plan 128):** the method, what was read and
  its annotations (a Creighton frequency), and any other field the content carries. The vectors and the engine and model versions, which a newer converter writes differently for
  the same reading, and the order of the keys, no longer hide a value she already has. The contract text is in
  data-model 4.36.0 (CONVERSATION.md § A value she already has, "Same type").

### Added

- `researchEligibility`: the eligibility test of a study, run on the person's device. Publish check, a
  weight of half or more refused; rules read on the account, only the items they name; questions for what is
  missing; weighted score, and the band (`0-49` or `50-100`) as the only thing written (`research/eligibility-band-v1`).
  Data-model documentation/ELIGIBILITY.md.
- Converter texts in the other languages (plan 138): `converters/{itemKey}/l10n-{locale}.json`, published by data-model beside
  its frozen packs, is read with the pack for the languages preferred to English, and when they change
  (`converters.loadTexts()`, awaitable). Without the file, the pack's own texts. No such file is published yet.

## [2.69.0] - 2026-11-25

### Fixed

- **Her note removed after `done`, whatever came after it (plan 128).** `removeNotes` looked at the contact's latest
  `task-status`: after `done`, a document shared again and then read, or on hold for days, kept a note until the next `done`.
  It looks at the latest `done` (`cmcConversation.latestDoneOf`, new), and at the latest status for the 24 h rule: an answer
  written while the work is in progress again waits for the next `done`. **An app that calls `notesToRemove` itself (hds-forms-js
  does) passes `latestDoneOf(alerts, about)`, and `current: taskStatusOf(alerts, about)`.** An older caller is unchanged.

## [2.68.0] - 2026-11-25

### Fixed

- Stream ids are read in canonical form in permissions: `permissionView`, `readsDocument`, `shareStreamsOf`,
  `sharesAllDocuments`, `scopeDiff`, `personPermissions`, `shareStreamsAgain`, `toolkit.StreamTools.permissionsRead`,
  `Contact`.

### Added

- `cmcDocuments.canonicalPermissions`, `cmcDocuments.namesAliasedStreams`.

## [2.67.0] - 2026-11-25

### Added

- **`task-status` `on-hold` (plan 128, data-model 4.33.0).** `TASK_STATUSES` and the mirrored alert schema hold it: a contact
  posts it for a document it has and cannot work on now. Reading is unchanged: an app that does not know it already shows
  it as in progress. `CNV10` compares with the published schema, so it needs data-model 4.33.0.

## [2.66.0] - 2026-11-24

### Added

- **Document kinds with a `detail` code (plan 141, data-model 4.32.0).** A kind no CH Term pair names has the class and
  type of another kind plus `detail`, a Coding of an HDS code system, written as the second entry of `type`. The pack
  lists them in `documentKinds.detailKinds`, which an earlier version does not read: it never offers one, and reads a
  stored one as the other kind. `documentKinds.getAll`, `forKey` and `label` include them. `documentKinds.forContent`
  gives such a kind only when its `detail` is in the document's `type`, else the kind without one.
  `documentKinds.codingsFor(key)` gives the `class` and whole `type` to write: use it in place of `[kind.type]`, which
  loses the kind. `documentUpdateOf`, `documentEditOf` and `pendingDocumentEvent` do. Inert on an earlier pack. **A
  consumer that offers `getAll()` and writes `[kind.type]` itself moves to `codingsFor` with this version.**
- `eventToShortText` of a charted stamp (`fertility/chart-stamp-v1`): "Yellow with a baby"; it read the charting method.

## [2.65.0] - 2026-11-24

### Added

- **Documents filed by access class, and uploaders (plan 140).** Filing is inert on data-model 4.31.0, which has no stream
  under `documents` and no `stream` on a document kind. No app may grant `contribute` on a share child while an older
  hds-lib still runs on the account: it can take that child for the shared one.
  - `cmcDocuments.readsDocument(perms, document)`: whether a grant reads a document, as the platform decides.
    `sharesAllDocuments` only knows `documents` and `*`.
  - `cmcDocuments.fileDocument`, `filedStreamIds`, `isDocumentsStream`, `model.documentKinds.streamFor(key)`: a document
    filed under one documents stream, first in `streamIds`, every share id kept. `acceptProposedDocument` takes `file`
    and returns `filed`.
  - A `received` share child may be granted at `contribute` (`allowDocumentsFrom` `level`, `cmcScope.changeSharedLevel`):
    the sender lists, corrects and removes its own. `receiveDocument` takes `streamId` and `permissions` (its received id
    stays on the document), `freezeDocument` ends it.
  - Group uploaders: `newUploaderOffer`, `offeredShareIssues` (before accepting), `ensureOfferedShareStreams` (after).
    `offeredShareIssues` reads `:local:<id>` as `<id>`, as the platform does; `namesShareStreams`, `canonicalStreamId`. `checkOfferedShares` runs it on
    the account, ids without a mark included.

### Changed

- `shareStreamsOf`: a share child at `contribute` is the received one, never the shared one (`manage`: neither).
- `unshareDocument` returns `stillReads`, with no alert (`alertEventId: null`), when the contact reads the document anyway
  through its own grant; it announced a take-back that had not happened.
- `stopSharingDocuments` with an uploader grants a new empty `shared` child in place of the stopped one.
- `ensureShareStream`: an ungranted `received` child is reused only when empty.
- `cleanupDocumentShares` keeps where a document is filed and the other contacts' share ids; it wrote `['documents']`. With
  `permissions` it also finds offered children never marked; `cleanupOrphanDocumentShares` removes those no access names.
- `offerStreamsToCreate` puts a granted `share-…` id under `document-shares`, named by its id.
- `itemsDefs.forEvent` walks up from every stream of the event in order, not only the first: an event whose first stream
  is unknown and whose next is a child of an item's stream now resolves.

## [2.64.0] - 2026-11-24

### Added

- Locales `it`, `pt` (European Portuguese) and `pt-BR` (plan 138). `settings.matchLocale(tag)` gives the supported locale
  of a language tag (`fr-CH` is `fr`, `pt-PT` is `pt`, `pt-BR` stays `pt-BR`). A text missing in one Portuguese is read
  in the other before another language. The browser default keeps the region when it is a supported locale.

### Changed

- Label tables typed for every supported locale: `SPECIMEN_CODES` (`en`, `fr`, `es` still required), encounter kinds,
  permission texts.
- Invites and CMC alerts send a regional locale under its language (`pt-BR` as `pt`): the core refuses any other key, and
  with it the whole event. `cmcText` is exported for a caller of `cmc.createInvite`.
- `setPreferredLocales` ignores a locale it does not support (before: it threw, and the supported locales listed with it
  were lost). With no supported entry the order does not change.

- `labValueToFhir` on a `lab-result/coded-v1` result follows the FHIR blocks of data-model 4.31.0 (plan 133;
  BLOOD-CHEMISTRY.md § Cross-system): `valueQuantity.unit` is the unit as printed (`unitText`), else the UCUM code
  itself (before: a readable form of it), so the value reads back unchanged; a semi-quantitative result also returns
  `printedResult` `{ coding?, text }` (its `valueCodes` were dropped before), for the `printed-result` extension,
  beside the readable `note`. No other library code calls it.

## [2.63.2] - 2026-11-23

### Fixed
- **`formatEventDate` / `formatEventDateTime` / `eventToShortText` read `hdsTimePrecision: unknown`** (data-model
  4.19.0, PARTIAL-DATES.md § A date nobody knows): "date unknown" ("date inconnue", "fecha desconocida"), never the
  recording moment `time` holds, and no time of day. Before, an unknown-dated event showed its recording moment as its
  date (B-2026-11-21-15).
- **The "about" word of an `approx` date follows `opts.locale`** when it is given (its language for a regional tag
  such as `fr-CH`), like the month name and the weekday; it came from the preferred locales only, so
  `{ locale: 'fr' }` read "about printemps 1998" in an English app (B-2026-11-21-19).

## [2.63.1] - 2026-11-23

### Fixed

- `eventToShortText`: a no known allergy (`allergy/none-known-v1`, data-model 4.28.0) reads as its scope's localized option label ("Medications", "Médicaments") instead of the raw value (`medication`); the value as written when the item is not loaded (plan 133).

## [2.63.0] - 2026-11-21

Requests from plan 135 (the person's side of data-model 4.26.0). No contract change.

### Added
- **`skipProposedDocument(conn, rel, { about, candidateId, shownAt?, note? })`.** Her tapped "Later" on a proposed
  document, or her comment alone (a `skip` with a `note`). `answerProposedValues` finds proposed values only. The
  proposal stays, and she may confirm it later.
- **`pendingDocumentEvent({ title, language?, streamIds?, documentKind?, time?, timePrecision?, now? })`.** The
  `events.create` params of a document added without its date or kind. The fields she gives are written, and the
  others go in `hdsDocumentPending`: kind `other`, the moment added, no `hdsTimePrecision`. There is no `creation`:
  it's never the upload date. The caller attaches the file.
- **`documentEditOf(document, { documentKind?, time?, timePrecision? })`.** Her own edit of a document's date or kind.
  It writes the fields whether they are pending or not, and removes each one from the flag (`null` when none is
  left). No contact's proposal then overrides it.
- **`listDocumentValues(conn, documentId)` → `{ source, matched }`.** The document view's values:
  - `source` from its `hdsDocumentValues` index and from the item values whose `related` names the document;
  - `matched` from `hdsPrintedIn`.

  Dangling ids, trashed events, conversation items and alerts are left out.

### Fixed
- Stale `:hds:noop` mentions in `formSpec.ts` and a test title: the placeholder stream is `hds-noop`.

## [2.62.0] - 2026-11-21

Needs data-model 4.26.0 (live at model.datasafe.dev): the new kind, answer fields and basis are checked against the
loaded model before any write.

### Added (plan 128): a document's date and kind in the conversation
- **Reading.** `parseConversationItems` keeps `proposed-document` on `received`. `conversationOf` adds
  `proposedDocuments` (`open`, `confirmed`, `corrected`, `skipped`, `not-pending`, `replaced`, with `applied`) and
  `documentAnswers` (her `which-document-kind` / `which-document-date` answers, by candidate).
- **The document.** `pendingFieldsOf(document)` reads `hdsDocumentPending`, minus a stale entry. `documentKindRefusal`,
  `proposedFieldsOf`, `documentProposalRefusal` (R9 for a proposed document) and `documentUpdateOf` (the one
  `events.update`: content with the pack's class and type, time and precision, the flag reduced or `null`).
- **Her app.**
  - `acceptProposedDocument(conn, rel, { about, candidateId, correction?, shownAt, note? })` applies only the pending
    fields, then answers `confirm` / `correct` with `applied`, never `written`. A retry after the update went through
    writes the answer.
  - `autoSettleProposedDocuments` answers `skip` with `basis: 'not-pending'` when nothing is left to apply.
- **The contact.**
  - `writeProposedDocument(personConn, streams, content)`: checked, written only while the document waits for a
    proposed field, idempotent per candidate. One open at a time: `replaces` is set, and the stale one is deleted.
  - `writeQuestion` accepts the two document codes, naming a proposed document and only while the field is pending.
  - `proposedDocumentItemsToDelete` (R10). `itemsToDeleteAtDone` leaves the document questions with their proposal.
- **Constants.** `ITEM_KINDS.PROPOSED_DOCUMENT`, the two question codes, `BASES.NOT_PENDING`,
  `NOTICE_CODES.SEVERAL_SAMPLING_DATES` / `NOTE_NOT_READ`, `ERROR_CODES.READING_FAILED`, `SPECIMEN_CODES` (with en,
  fr, es labels), `DOCUMENT_PENDING_KEY`, `DOCUMENT_VALUES_KEY`, `PRINTED_IN_KEY`.

### Added (plan 128): her note, the document's values
- **`note`** on `acceptProposedValues` (first answer), `answerQuestion`, `answerProposedValues` and
  `acceptProposedDocument`. `notesToRemove(conv, taskStatus, { now, unshared })` and `removeNotes(conn, rel, …)` remove
  it after `done`, or 24 h after the answer when the work was already done, on `not-mine` or unshare.
- **`hdsDocumentValues`.** `acceptProposedValues` adds the values written to the document's index as `source`
  (`indexDocumentValues`, best effort, dangling entries dropped).
- **`hdsPrintedIn`.** `autoMarkDuplicates` marks each matched event of hers with the document (`markPrintedIn`), and
  returns `matchedEventIds`. Nothing is written on the document.
- **`not-mine`** removes both, after deleting the written values.

Tests: `tests/cmcConversationDocument.test.js` (`[CNVD*]`, 8 cases), on an in-memory account that merges `clientData`
on update and filters `events.get` on it.

## [2.61.0] - 2026-11-21

Needs data-model 4.25.0 (live at model.datasafe.dev): the new answer basis and anchor field are checked against the
loaded model before any write.

### Added (plan 128): a value she already has, `cmcConversation.autoMarkDuplicates`
- **What it does.** `autoMarkDuplicates(conn, rel, { about, engines })` is her app's automatic `duplicate`, with
  `basis: 'existing-value'`, on the document's proposed values she already holds (CONVERSATION.md § A value she
  already has).
  - It runs for any contact's proposals; it takes no app code.
  - Only on proposals she could confirm (`proposalRefusal` null for `engines`), and only while no `is-this-yours` is
    open or `not-mine`.
  - It writes one answer per run. Returns `{ answerEventId, alertEventId, candidateIds, … }`, or null when nothing
    matched.
- **What counts as already there.**
  - The item's stream, its types, never a value written from this document (`sourceKey`).
  - Day D at `day` precision only, from `proposal.time` or her `which-date` answer.
  - Her day-precision events on UTC day D. Her exact-time events in `[D − 14 h, D+1 + 12 h)`, or on day D in their
    `hdsTimeZone`.
  - The same value (`holdsProposedValue`): the same type to 12 significant digits with its comparator; another type
    through `HDSModelConversions` (metric / imperial) within the printed digit's half unit, scaled; coded results by
    `system` + `code`.
  - One for one per document, with the contract's tie-break; candidates already answered keep their events.
  - Exported helpers: `onComparedDay`, `holdsProposedValue`, `BASES`.
- **Answers.**
  - `answerProposedValues` takes `basis`.
  - A `duplicate` stays confirmable (`proposalRefusal` null), so she can add it anyway; a later `confirm` writes it
    and settles it for good.
  - `conversationOf` counts a basis only on its own target (`profile-match` on an `is-this-yours` confirm,
    `existing-value` on a `duplicate` of proposed values). `checkConversationItem` and `checkAnswerFor` check each.
  - `autoConfirmIdentity` is no longer blocked by an `existing-value` answer.

### Changed (plan 128)
- **Self-contained anchor.** `valueEventOf` writes `hdsSourceAnchor.eventId` = the document (data-model 4.25.0), and
  drops an anchor that names another document (R11).
- **Profile match.** `profileMatch` ignores commas ("DUPONT, MARIE-CLAIRE", printed by some labs).
- **Tests.** `tests/cmcConversationExisting.test.js` (`[CNVX*]`): the comparison's vectors (window edges, time
  zone, comparator, conversion, coded), one for one, the identity gate, add anyway, the basis rules, the anchor.
  `HDS_TEST_MODEL_BASE` points the conversation tests at a local data-model build before it is published.

## [2.60.0] - 2026-11-21

The converter changes are needed to read the Creighton notation of data-model's cervical-fluid converter v1
(data-model 4.23.0, plan 131).

### Added
- **Versioned converter packs.** `converters.ensureEngine(itemKey)` fetches
  `{modelBaseUrl}/converters/{itemKey}/pack-{v}.json`, v the highest of the converter index's `versions` this hds-lib
  supports (`SUPPORTED_CONVERTER_VERSIONS`: cervical-fluid v1, mood v0, any other v0; `packVersionFor`). A newer
  version is never fetched, so a future pack shape cannot reach this release. A model without `versions` (published
  before the versioned packs), or a missing file (404, logged), reads `pack-latest.json` as before; any other failure
  throws. data-model keeps `pack-latest.json` frozen at the v0 pack, so hds-lib before this version keeps reading the
  codes it understands.
- **`source.modelVersion` is the method's model version** (`MethodDef.modelVersion`, set by data-model on every method
  of a pack). It was the converter version: in the cervical-fluid v1 pack Creighton is model v1 and every other
  method model v0. An explicit `modelVersion` argument to `convertMethodToEvent` still wins; a pack without it falls
  back to the converter version.
- **Option flags** on `ComponentOption`: `produce: false` options convert to a vector but `fromVector` never returns
  them (single-component methods); `offer: false` is for pickers, the engine does not read it; `parts`, the parsed
  code of a notation (Creighton).
- `toVector` accepts a single-component observation stored as `{ <field>: value }` (`{ mucus: '10KL' }`, the shape
  bridges store).
- **Allergies read as their allergen** (data-model 4.21.0, plan 133): `eventToShortText` gives `allergy/coded-v1` the
  chosen allergen's label and `allergy/basic-v1` its name, then a status that is not active and a high criticality
  ("Peanut — Resolved, high risk"); the composite path read the first string field, the raw status. `compositeParts`
  now shows a `datasource-search` field as the entry's label and a `multi-select` field as its options' labels (both
  were left out). Tests `[EST30a]` to `[EST30h]`.

### Fixed
- `eventToShortText` labels a code stored in another case (Creighton `6ck`) for a case-insensitive method, and a
  `{ <field>: value }` observation, like the option itself.

## [2.59.0] - 2026-11-21

### Added
- **`cmcConversation`**, the standard conversation of a CMC relationship (data-model 4.22.0,
  `documentation/CONVERSATION.md`, plan 128 P1): questions, proposed values and answers between the person and a
  contact, the items on her account in two children of `conversation-items`, the pointers over CMC as five
  `notification/alert-cmc` kinds.
  - The person's app: `ensureConversationStreams` (children `conv-<12 base36>`, `contribute` on `received`, `read` on
    `sent`, one scope update), `listConversationItems` + `conversationOf` (R2, the void rule of R3, `replaces`,
    `which-date` and `is-this-yours` settled), `proposalRefusal` (R8 / R9, engine bound to the relationship's app
    through `vouchedEnginesFor`), `acceptProposedValues` (her app writes the values she confirmed or corrected, looked
    up by `sourceKey` first, then the answers with `written`, then their alerts), `answerQuestion` (`not-mine` deletes
    what was written), `answerProposedValues`, `autoConfirmIdentity` + `profileMatch` (`basis: profile-match`),
    `cleanupConversationStreams`, `cleanupOrphanConversationStreams`.
  - A contact, through its grant: `writeProposedValues` (idempotent per `candidateId`, R5), `writeQuestion`,
    `postConversationAlert`, `deleteConversationItems`, `itemsToDeleteAtDone` (R10).
  - Both: `checkConversationItem` / `checkAnswerFor` (the pack's schema and § What a writer MUST include),
    `checkConversationAlertHds` against `CONVERSATION_ALERT_HDS_SCHEMA` (the published `hds-conversation-alert.json`,
    a test compares them), `buildConversationAlertContent` (fixed words), `parseConversationAlerts` (duplicate keys
    per kind), `taskStatusOf` (R4), `conversationStreamLabel`.
  Tests `[CNV1]`..`[CNV50]`, among them a round trip `[CNV40]`.
- **`utils/schemaCheck.ts`**: a JSON Schema checker for the pack's portable subset, interpreted at run time (no
  generated code, so no `unsafe-eval` under a CSP).
- **`cmcScope.shareStreamsAgain`** takes `levels` (a level per stream), so several streams are granted at different
  levels in one scope update.

## [2.58.0] - 2026-11-20

### Added
- **`CMC_APP_CODES.BRIDGE_READER`** = `hds-bridge-reader`, the HDS Reader engine (plan 128), by the catalogue rule
  (`connectorCmcAppCode('bridge-reader')`). Tests `[CCS01]`, `[CCS02]`.

### Fixed
- **`offerStreamsToCreate` puts an app's own tree under its base** (B-2026-11-20-4). When a grant names a
  `{base}-app` stream the model does not know, the granted unknown streams `{base}-…` are created under `{base}`,
  which is created first even though the requester holds nothing on it. The HDS Reader's grant now gives
  `hds-reader/` with `hds-reader-inbox`, `hds-reader-dialogue` and `hds-reader-app` under it (data-model
  `documentation/HDS-READER.md`), where it gave three root streams. A base the model knows is never used, so no
  requester can put streams under a clinical root; a grant with no `{base}-app` is unchanged. A granted unknown
  stream is named by the permission's `defaultName` when it has one. Tests `[CO02]`, `[CO03]`.

## [2.57.1] - 2026-11-20

### Fixed
- **`CMC_APP_CODES.BRIDGE_ATHENA` is `hds-bridge-athenahealth`** (was `hds-bridge-athena`), the code
  `connectorCmcAppCode('bridge-athenahealth')` gives for the catalogue id, so invites and accepts will match once
  athena becomes a CMC connector. Nothing used the old value. Test `[CCS02]` holds every bridge constant to the
  catalogue rule (B-2026-11-18-16).

## [2.57.0] - 2026-11-18

### Changed
- **`localizeText` reads a text without `en`.** Data written by another app may lack it: the data model does not
  require `en` on a `questionnaire/request-v1` title, description or label, and such a request made every reader
  throw `textItems must have an english translation`. Now a text without `en` gives its preferred-locale
  translation, else its first one in any language (`{ de: 'Hallo' }` → `Hallo`). Only a text with no translation
  at all throws, with `textItems must have at least one translation`.
- **`Questionnaire.fromRequestEvent`** fills a missing `en` the same way, on the title, the description and every
  question, sub-field and option label, so it loads such a stored request. The event content is not changed.
  Authoring (`new Questionnaire`, `addQuestion`, the setters) still requires `en`.

## [2.56.0] - 2026-11-18

### Added
- **`model.documentKinds`** (data-model 4.17.0, pack section `documentKinds`, site-agents#36 A9): the class and first
  type of a `file/xds-v1` document by kind.
  - `getAll()` returns the kinds a person or an importer picks from, deprecated ones left out.
  - `forKey(key)` returns one kind by key.
  - `forContent(content)` returns a document's kind, or `null` when its codes are in no kind. It reads the first SNOMED CT coding of `type`, and the class when the type is Record artifact.
  - `label(key)` returns the kind's label, localized.
  - New types `DocumentKindDef`, `DocumentKindCoding`. A pack without the section has no kind.

## [2.55.1] - 2026-11-17

### Fixed
- **`normalizeDocumentUniqueId` refuses a value with a U+2028 / U+2029 line separator**, as it does `\n` and `\r`.
  The `file/xds-v1` schema's value pattern (`^\S(.*\S)?$`) refuses all four, so 2.55.0 could return a value the
  schema rejects (Fable review).

## [2.55.0] - 2026-11-17

### Added
- **A document already held: `normalizeDocumentUniqueId`, `documentUniqueIdKey` and the `hdsDocumentUniqueId`
  mirror** (data-model 4.14.0, site-agents#36 A11). `normalizeDocumentUniqueId(id)` turns an XDS `uniqueId` string or
  a FHIR `masterIdentifier` into the one spelling `file/xds-v1` `uniqueId` stores. An OID or a UUID, however it is
  spelled, becomes `urn:ietf:rfc:3986` + `urn:oid:<oid>` / lower-case `urn:uuid:<uuid>`, and `use`, `type` and
  `assigner` are stripped. It returns `null` for what must not be stored: the unsettled `<root>^<extension>` form
  (or a `urn:oid:<root>` system), no system, a blank value. `withRelatedMirror` sets
  `clientData.hdsDocumentUniqueId` = `<system>|<value>` on a document and sets it to `null` on an update that drops
  the `uniqueId`. `checkRelatedMirror` reports `missing-document-key` and `stale-document-key`. New constants
  `IDENTIFIER_SYSTEM_URI`, `DOCUMENT_UNIQUE_ID_KEY`.

## [2.54.2] - 2026-11-17

### Fixed
- **`StreamsAutoCreate.ensureExistsForItems` works for an access scoped to a model stream** (B-2026-11-17-1): with no
  `knownStreamStructure`, it asked to create the item's whole stream chain from the root. An app granted only
  `body-weight` (the consent creates `body` and `body-weight`) cannot see `body`, the core answers `forbidden` there,
  not `item-already-exists`, and the call threw `Error creating streams` on every sign-in that followed the docs. When
  a stream still looks missing, it now reads `streams.get` first (the streams this access can see; a known stream's
  model parents count as existing) and creates only what is left; the streams it creates are remembered, so a second
  call makes no API call. `forbidden` on a stream that really is missing still throws. Tests `[TKSG-manage]`,
  `[TKSG-contribute]` (scoped access, nothing created) and `[TKSH]` (full access creates the tree once).

## [2.54.1] - 2026-11-16

### Fixed
- **`Questionnaire.buildAnswerEvent` keeps a question key named `__proto__`** (B-2026-11-16-21): the answers and the
  `clientData.related` mirror were built by plain assignment, which sets the prototype for `__proto__` instead of
  adding the key, so that answer was silently dropped. They are now built from `Map`s with `Object.fromEntries`.
  Tests `[QST-ANS-7]` (answers keyed `__proto__`, `constructor`, `toString`, `valueOf`, `hasOwnProperty`, also through
  JSON) and `[QST-ANS-8]` (a request with those question keys keeps them).
- Test `[GENX-M1]` no longer pins `genetics` as the only `explicitGrantOnly` root: data-model 4.12.0 marks
  `questionnaire` too.

## [2.54.0] - 2026-11-16

### Added
- **`permissionView` names a child stream "Parent › Child"** when the name comes from the stream's own `label`: a
  bare word such as « Généraux » or « Fertilité » now reads « Symptômes › Généraux », « Traitements › Fertilité » on
  consent and sharing rows (Fable's follow-up on the data-model 4.4.0 review). Root streams and names taken from an
  item label are unchanged. `dataName` takes the same behaviour as `opts.qualified` (off by default). Test `[PLBL9]`.

## [2.53.0] - 2026-11-14

### Added
- **`dataName` / `permissionView` read the stream's localised `label`** (data-model 4.4.0): a stream no single item
  speaks for (a root such as `encounter` or `symptom`, an intermediate stream, a stream with several items and none
  named as it) is named by its own `label` in the asked or preferred language, before `opts.fallback` and the English
  `name`. With an older model nothing changes. Test `[PLBL8]`.

## [2.52.0] - 2026-11-14

### Added
- **`HDSSettings.isSet(key)` and `HDSSettings.unset(key)`** (plan 121 WP 5): whether a typed setting holds a stored
  value rather than its default, and removing that value (its event deleted for good, `get()` back to the default).
  The webapp's theme uses "nothing stored" for "follow the system", which the `settings/theme` enum (`light`, `dark`)
  cannot hold. Memory-only mode marks a set value as stored too. Tests `[HDSS-X1..4]`.

## [2.51.2] - 2026-11-13

### Fixed
- **`HDSModel.load` retries a transient failure** (B-2026-11-02-25): a network error, a 5xx, or a page that is not
  JSON (a host's HTML error page: model.datasafe.dev answered one to a CI run on 2026-11-13) is retried twice, after 1 s
  and 3 s (`HDSModel.loadRetryDelaysMs`); a 4xx throws at once with the status. Before, an app that loaded the model
  during such a blip failed with `Unexpected token '<'`. Tests `[MLR1..3]`.

### Tests
- The live-demo helper `createUser` retries a dropped connection (twice, with a new username unless one was asked
  for): `"before all"` hooks failed on demo's `other side closed` and took their whole suite down.

## [2.51.1] - 2026-11-13

### Fixed
- **`cyclePhaseAt` reads every fertile window of a cycle** (B-2026-11-13-7): it took only the first, so fertile days
  written one event per day (the cyclefem import) read fertile on the first day only. Each window covers its first to
  its last day; luteal starts after the last one. Test `[CPHW]`.

## [2.51.0] - 2026-11-13

What an entry's details show beside its short text (B-2026-11-13-5).

### Added
- **`compositeParts(event)`**: a composite entry's parts, in the item's order, as `{ key, label, value }`
  (`CompositePart`): each declared field holding a value, a select as its option's label (the nearest one for a
  number between stops), a number in the preferred language's digits. Undeclared fields (an importer's ids) and empty
  ones are left out; `[]` for anything not a composite. Tests `[EVD-1..4]`.
- **`formatDuration(seconds, { locale? })`**: a duration in words in the preferred language, its two largest parts
  ("1 hour, 30 minutes", "1 heure et 1 minute"), empty for none. `durationToLabel` stays English (reminders). Tests
  `[EVD-5..6]`.

### Documentation
- **CUSTOM-FIELDS-AND-SYSTEM.md § Mode 3** (2026-11-13, B-2026-10-15-1): `existingStreamRefs[]` grant only when
  `purpose: 'app-private'` (a `read`, `withAppPrivatePermissions`); any other ref is display data the invite never
  carries. The per-stream consent prompt and the "append-permissions block" it described do not exist.

## [2.50.0] - 2026-11-13

One "can read" rule and one "from" rule for every screen (B-2026-11-12-7, plan 124 2.1).

### Added
- **`toolkit.StreamTools.permissionsRead(permissions, streamIds, streamsById)`**: whether one access's permissions
  read an event on these streams (a `read` / `contribute` / `manage` permission on `*`, a stream or a parent; no
  `none` on any of them). With `streamAndParents(streamId, streamsById)` and `READING_LEVELS`. Moved from
  hds-webapp's "Who can see", so the app and `Contact` share it. Tests `[TKPA-C]`.
- **`Contact.hasAccessId(ref)`**: whether an access id (`createdBy` / `modifiedBy`) is one of the contact's accesses
  or one they replaced. Tests `[CTAT]`.

### Changed
- **`Contact.eventIsFromContact` compares `createdBy`** (was `modifiedBy`): the creator decides, whoever edited the
  entry later (perki 2026-11-12). An entry the person corrected stays the contact's; one the contact edited stays
  hers. Tests `[CTAS]`.
- **`Contact.eventIsAccessible` no longer counts `create-only` as readable** (the platform's semantics; hds-webapp's
  "Who can see" already left it out), and reads a stream created after `initStreamCache` through its parents.
  Tests `[CTAP4]`, `[CTAP5]`.

## [2.49.0] - 2026-11-12

### Added
- **`appTemplates.ItemLabels.sliderLabels`** (B-2026-11-12-1): per-anchor overrides for a `slider` item, keyed by raw
  value as its `slider.labels`, each replacing that anchor's `label` and/or `description`. A form template carries a
  licensed scale's own anchors here (the EQ-5D-5L VAS), since data-model 3.49.1 keeps the item's anchors generic.
  `collectItemLabelsFromSections` keeps it, counts a section with only it as labelled, and tells sets apart by it.
  Tests `[ILBL-S1/S2]`. Rendered by hds-forms-js 0.30.0.

## [2.48.0] - 2026-11-12

Account preferences found where a grant put them (B-2026-11-12-3; data-model 3.50.0).

### Fixed
- **`HDSProfile.hookToConnection` moves a root `profile-preferences` under `profile`**: a grant on it made before
  data-model 3.50.0 (every practitioner invite since doctor-dashboard #43) had the core create it at the account's
  root, where `HDSProfile` (`events.get { streams: ['profile'] }`) never read it: stored preferences looked unset,
  hds-webapp wrote the time zone again each session, and Preferences saves never read back. The move keeps the
  id, so its events and the grants on it stay. Best effort, once per hook; an access that cannot see or manage the
  stream leaves it. Tests `[HDSP-S10]`.
- `ensureStream` names `profile-preferences` "Account preferences", as the data model does (was its id). `[HDSP-S11]`.

## [2.47.0] - 2026-11-11

Who asked for a questionnaire (B-2026-10-27-35; data-model 3.49.0, QUESTIONNAIRE.md § Who asked).

### Added
- **`appTemplates.Questionnaire.writeBundled(conn, request, streamIds, { requester })`** and
  **`makeRequestEvent(content, streamIds, time, { requester })`**: `requester` is the access the person just granted
  the requester (the accept result's `dataGrantAccessId`); each `questionnaire/request-v1` then carries
  `requester: { relationship: <its base id> }`. It is set after the template round-trip, so a `requester` in the
  offer's content (someone else named as the one asking) never survives; a `Questionnaire` never carries it.
- **`appTemplates.Questionnaire.requesterOf(event, relationships)`**: the relationship that asked, among the given
  access ids: the one whose access wrote the request (`createdBy`), else `content.requester.relationship`, else null.
- Types `QuestionnaireRequester`, `QuestionnaireRequestEventContent`.

## [2.46.0] - 2026-11-11

Documents sharing follow-ups (B-2026-11-02-3) and a scheme check on the hook's open URL (B-2026-11-11-4).

### Fixed
- **`cmcDocuments.parseDocumentAlerts` / `listDocumentAlerts`** return one entry per alert event, not the earliest per
  `(kind, eventId)`: sharing a document again after taking it back is a new bubble, after the "taken back" one. A
  `document-shared` is `current` while no later share or take-back of the same document follows it (one active share
  per document); a `document-sent` still counts once per document.
- **`cmcDocuments.stopSharingDocuments`** deletes the share child once the scope update is applied (best effort,
  `mergeEventsWithParent: false`, documents keep `documents`), and returns `shareStreamDeleted`. **`ensureShareStream`**
  reuses a `shared` child only while the contact is granted it (read from the live access with a personal token), so a
  later share never hands back what was shared before, and a stale relationship never ungrants another device's child.
  Apps that deleted the child themselves (hds-webapp#68) can drop that.
- **`cmcDocuments.sendDocument`**: when the document is created but its alert is not posted, it throws `HDSLibError`
  with `reason: 'alert-not-posted'` and the created `eventId`, so the app posts only the alert again
  (`postDocumentAlert`).
- **`appTemplates.executeHook`** refuses an open URL that is not `https:` (`http:` only with the new
  `HookContext.allowHttp`, for a local bridge in a development build) or not an absolute URL, with the new
  `HookOpenUrlError` (its `protocol`; the URL is never in the message, its params may carry the apiEndpoint).

### Added
- **`cmcDocuments.cleanupOrphanDocumentShares(connection)`** without a list reads the live relationships from the
  account's accesses (expired ones count as live). It needs a personal token (`reason: 'not-personal'` otherwise: an app
  token lists only the accesses it created), and reads nothing when there is no share child, so an app can run it at
  any time, e.g. once per sign-in.

## [2.45.0] - 2026-11-10

### Fixed
- **`cmcAppScope.ensureAppScope(conn, appCode, subPath)`** works on an account that has no `:_cmc:apps:<appCode>` leaf
  yet (a personal token on a fresh account; B-2026-10-26-23). The leaf is only auto-provisioned when an access with a
  matching permission is created or updated; when the sub-scope create answers `unknown-referenced-resource`, the
  helper now creates the leaf under `:_cmc:apps` and retries (an existing leaf, created concurrently, is fine).
- **Model overlays**: restating a setting's `type` / `eventType` or a datasource's `endpoint` / `queryParam` /
  `resultKey` with exactly its base value is accepted, as it already was for items and streams (B-2026-10-28-9). A
  different value is still refused.

### Changed
- **`appTemplates.offerStreamsToApiCalls`** returns pryv's `APICall<'streams.create'>[]` instead of
  `{ method: string; params: Record<string, unknown> }[]`, so `connection.api(calls)` needs no cast (B-2026-10-26-27).
- **Browser test suite** (`tests/browser-tests.js`) runs every test file but the node-only `validatorDrift`: 55 files
  instead of 26 (B-2026-10-26-26). `cmcDataExport.test.js` imports the TypeScript source like the others, and a new
  node test fails when a test file is neither listed nor excluded.

## [2.44.0] - 2026-11-08

A CMC contact is named by the requester's own name, not its username (B-2026-11-02-15; data-model 3.47.2,
APP-DESCRIPTION.md § The requester behind a relationship).

### Added
- **`appDescription.mirrorRequesterMetaOnAcceptEvent(connection, acceptEventId, requesterMeta)`**: at accept, mirrors
  the invite's `requesterMeta` onto her `consent/accept-cmc` event in one read and one write: an invite with an
  `hdsApp` (an app) gets `content.hdsApp` when the pointer is valid and never a name; one without gets
  `content.requesterName` from `requesterMeta.displayName`. Control and format characters (bidi overrides,
  zero-width) become spaces, whitespace is collapsed; empty or over 100 code points, nothing is written. Supersedes
  `mirrorAppPointerOnAcceptEvent` (kept, unchanged).
- **`appDescription.requesterNameOfAccept(content)`**: the mirrored name on an accept event, cleaned the same way, or
  null. `CmcAcceptedRelationship.requesterName` and `CmcRelationship.requesterName` (optional) carry it.

### Changed
- **`Contact.aggregateCmc`** names a contact by the `requesterName` on the most recent of its accepts carrying one
  (`acceptedAt`, so it follows a rename and does not depend on access order), else by the counterparty username as
  before (`remoteUsername` is unchanged). Relationships accepted before an app mirrors the name keep the username.

### Fixed

- **A deploy waits until the site serves it** (2026-11-08, B-2026-11-06-12): `scripts/deploy.sh` used to report success once
  the Pages branch was pushed, even when GitHub's own Pages deploy then failed and the previous build kept serving.
  It now runs `scripts/verify-pages.sh` (same helper as hds-webapp), which waits until the site's `version.json`
  names the commit just built, re-runs a failed `pages-build-deployment` run once, and fails (non-zero, with the
  run link) otherwise. `VERIFY_PAGES_TIMEOUT` (default 900 s).

## [2.43.0] - 2026-11-06

pryv 3.19.0 (pryv/lib-js#81, for DysNet): auto-login checks that the stored access covers the app's
`requestedPermissions`.

### Changed
- **`pryv`, `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.18.0 → 3.19.0** (`@pryv/cmc`
  stays 3.23.0; one `pryv` copy). With a widened scope, auto-login no longer signs the person in: the state is
  `INITIALIZED` with `reasonId: 'MISSING_PERMISSIONS'` and `missingPermissions`, and the button asks again once (a
  fingerprint guard prevents loops; a delegated access is not gated). New `pryv.Auth.missingPermissions()` /
  `authController.missingPermissions()`, reached through hds-lib's `pryv` export.

## [2.42.0] - 2026-11-06

A catalogue entry without `counterparty` no longer vouches for a CMC relationship (data-model 3.47.1,
APP-DESCRIPTION.md § The catalogue vouches): a CMC app code is the requester's own claim, so it vouched any account
that claimed it.

### Changed
- **`vouchingEntry`** (and `describeApp`, `needsManifest`): a CMC input is vouched only by an entry whose `counterparty`
  matches. A practitioner app used by many accounts is `unvouched`, named from its manifest. Plain accesses unchanged.

### Added
- **`DescribeAppInput.cmc`**: marks a CMC relationship (implied by `counterparty`). **`appIdentityOfAccess`** returns
  `cmc: true` for an access with `clientData.cmc`, so a CMC grant without a stamped counterparty is still bound by the
  rule. Tests `[APPD-R4b]`, `[APPD-R4c]`.

## [2.41.0] - 2026-11-05

Readers for the data-model 3.46.0 medication model (documentation/MEDICATION.md). The `medication-intake` stream holds
one intake (a dose: no duration) or a period of use (a duration, `null` = ongoing), and only the event's duration tells
them apart.

### Added
- **`medicationIntakeKind(event)`**: `'intake'` or `'period'`. **`isSkipped(event)`**: a dose with `status: skipped`
  (false on a period, where `status` is ignored). **`isCodedDrug(drug)`**: carries at least one code.
  `MEDICATION_INTAKE_TYPES`, `MEDICATION_PRESCRIPTION_TYPES`. A reader that counts doses must skip both periods and
  skipped doses; until now every intake event counted as one dose taken.
- **`model.vocabularies`** (pack section `vocabularies`): `label(vocabulary, value)` (localized), `forField(eventType,
  path)`, `forKey(key)`, with each value's FHIR and SNOMED CT codes. Empty on a pack before 3.46.0.
- **Short text** of medication events: a skipped dose "Ibuprofen — 400 mg, skipped (side effects)", an ended period with
  its reason "… — stopped (side effects)", a prescription "stopped (not working)" / "completed"; the regimen's times
  "08:00, 20:00" or `when` slots "before breakfast", and its course "for 7 d" / "until <date>"; a prescription's
  `posology`, and `medication/prescription-basic-v1` read like `medication/basic`. EN/FR from the vocabularies.

### Fixed
- `medication/basic` short text showed the unit with its kind ("400 mass/mg"); it now reads "400 mg", as coded intakes
  do.

### Tests
- `tests/medication.test.js` (`[MEDK]`, `[MEDS]`, `[MEDC]`, `[MEDV]`, `[MEDT]`), against the live pack; 1012 Node tests.

## [2.40.0] - 2026-11-04

### Changed
- **`pryv` 3.18.0**, with `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor` and `@pryv/socket.io` following to
  3.18.0 (lib-js release `5850f62`). **Behaviour change for consumers:** `Connection#accessInfo()` now rejects a
  refused token with a `PryvError` whose `innerObject` is the core's error (`e.innerObject.id ===
  'invalid-access-token'`), instead of resolving `{ error }` and caching it; a failure is never cached
  (pryv/lib-js#80). `Connection#username()` rejects with the same error. Code that checked `.error` on the resolved
  value must catch instead. `@pryv/monitor` `start()` now resolves once its update methods are ready (pryv/lib-js#79);
  `@pryv/socket.io` scoped subscriptions survive a reconnection, and the `Socket` update method catches up after it.
  Typings for account auto-deletion and account transfer (types only).
- **`@pryv/cmc` 3.23.0** (from 3.22.0): `listMembers` returns `member.displayName` when the core keeps it. Additive.
- `createAppStreams` (`appTemplates`) now fails with the pryv error on a refused token, instead of
  `Application requires a … "app" type of access` (the `{ error }` answer had no `type`). `MonitorScope` registers its `error` listener before `start()`, so a failing
  `Socket` opening is reported through `onError`, as before.

### Tests
- 996 Node and 560 browser tests green on the new pins.

## [2.39.0] - 2026-11-04

Enforcement of data-model 3.43.0's `explicitGrantOnly` stream marker (the `genetics` root, site-agents#37).

### Added
- **`model.streams.explicitGrantOnlyRootIds()`** (the marked roots, `['genetics']`) and
  **`model.streams.isExplicitGrantOnly(streamId)`** (a marked root or under one), beside `isContext()`. An access covers
  a marked root only when it names it: a `*` consent request is expanded into the model roots minus these, a directly
  minted `*` access carries a `level: 'none'` mask on each.
- **`geneticVariantText(content)`, `GENETIC_VARIANT_CODED`**; `eventToShortText` reads a `genetic-variant/coded-v1`
  event as "MTHFR C677T: present, heterozygous" (the result as printed when there is one).
- Tests `[GENX-M1..2]`, `[GENX-C1..3]`, `[GENX-T1]`.

### Fixed
- **`Contact.initStreamCache` / `eventIsAccessible` honour `level: 'none'`** (B-2026-11-03-9). A `none` entry was read
  as shared; it is now an exclusion mask on its own access: the stream and its children are refused by that access,
  even under `*` (the early return on `*` no longer skips the masks). Another access of the contact naming the stream
  still reads it.

### Changed
- **`cmcScope.planStopSharing`**: `*` no longer counts as sharing a marked stream, so `genetics` can be stopped on its
  own when it was named next to `*`.

## [2.38.1] - 2026-11-03

### Fixed
- **`HDSProfile.set(key, null)` deletes the field's event** (B-2026-10-28-10), as `HDSSettings.setDynamic(key, null)`
  has since 2.20.0. Only the avatar was cleared before; every other field kept an event with `content: null`, so an
  emptied field still read as stored (`isStored`). The value falls back as on a load (identity fields `null`, account
  preferences their default); clearing a field never stored is a no-op. Test `[HDSP-S8]`.
- **`initHDSModel` fails with an explicit error** when the service info has no `hds-model` asset (B-2026-10-28-19),
  instead of a `TypeError` inside `load`. Test `[IHM1]`.
- Tests: `HDSProfile.test.js` restores the preferred locales after its `fr` round-trip, so a file run after it (e.g.
  `eventToShortText`) no longer reads French labels.

## [2.38.0] - 2026-11-03

### Added
- **`appDescription`: how an HDS app names the app holding an access** (data-model 3.42.0, `APP-DESCRIPTION.md`).
  `describeApp` applies the rule, first match wins: `vouched` (a catalogue entry by `id` / `appCode`, bound to its
  `counterparty` for CMC, whatever the pointer; the manifest fills its gaps only when the pointer is the vouched
  one), `registered` (an OAuth client's registration), `unvouched` (the manifest's name and host, never its icon),
  `none`. `needsManifest` says when a fetch is needed (never for an entry with name, description and icon);
  `loadAppManifest` reads it once per session (no credentials, no referrer, no redirect, JSON, 64 KB, 5 s; never
  throws); `parseAppManifest`, `manifestPointerOf`, `vouchingEntry`, `appIdentityOfAccess`. CMC: the invite's
  `requesterMeta.hdsApp` is mirrored on the person's accept event at accept (`mirrorAppPointerOnAcceptEvent`) and
  read back through `clientData.cmc.acceptEventId` (`manifestPointerOfAccess`).

## [2.37.0] - 2026-11-02

### Added
- **`cmcScope`: a connection's updated data set, confirmed by the person** (data-model 3.41.0 / 3.41.1,
  `CUSTOM-FIELDS-AND-SYSTEM.md`, `content.hds = { formSpec, formSpecHash }` on `consent/scope-request-cmc`). The
  connection: `proposeDataSetUpdate` (default permissions = what the data set needs, refuses a narrower set
  `permissions-do-not-cover`, one request in flight at a time `previous-request-in-flight`, `expires` default 30 days
  `DATASET_REQUEST_TTL_SEC`, waits for delivery), `listScopeRequests` / `parseScopeRequests` (its requests joined with
  the person's answers on `remoteEventId`: delivery, answer, reason, asked, superseded), `acceptedDataSetHash`. The
  person: `acceptDataSetUpdate` (accepts, then replaces `hdsFormSpec` on her accept event); `listSharingNotes` request
  notes now carry `formSpec` and `superseded`. `uncoveredPermissions` (parent, `*` and higher levels cover).
  Verified on demo: the platform accepts a request with an unchanged permission set.
- `cmcFormSpec.formSpecForPerson`: a FormSpec without `openLink`.

### Fixed
- **The invite snapshot no longer carries `openLink`** (the permanent link's capability URL): `createInviteWithFormSpec`
  sends `formSpecForPerson(formSpec)`, so it no longer lands on every patient's accept event.

## [2.36.0] - 2026-11-02

### Added
- **`cmcItemReminders`: a contact reminds the person of one item** (data-model 3.40.0, `CUSTOM-FIELDS-AND-SYSTEM.md`
  kind `item-reminder`). The contact: `postItemReminder` (only an enterable item of a section of its request, else
  `HDSLibError` with `reason` `not-in-request` / `unknown-item` / `not-enterable`; fixed EN / FR / ES title and body,
  never the item's label), `lastRemindedAt` (its own copies, by item). The person: `reminderAction` (the section to
  open the form in, and its index in the sections passed: the first section listing the item whose entry stream the
  relationship's grant covers, the entry stream being the section's `context` when it is a model descendant of the
  item's stream, else the item's stream; else the reason). Either side: `listItemReminders` / `parseItemReminders`
  (every reminder, oldest first, `received` when it carries `content.from`), `buildItemReminderContent`,
  `checkItemReminder`, `entryStreamOf`, `grantCovers`, `sectionsOfItem`. No reminder state.

## [2.35.0] - 2026-11-02

### Fixed
- **The default export `HDSLib` now offers every named export.** `HDSModelPreferred`, `getPreferredInput`,
  `getPreferredDisplay`, `CERVICAL_FLUID_METHOD_KEY`, `CERVICAL_FLUID_METHOD_LEGACY_KEY`, `HDSModelAppStreams` and
  `HDSLibError` were importable by name but missing from `HDSLib.x`. A test (`[HDXD]`) now fails when a named runtime
  export is left out of the default object (B-2026-11-02-10).

### Docs
- README: an "Importer helpers" section listing `StreamsAutoCreate`, `formatEventDate`, the lab helpers, `forLoinc`,
  `checkLabResultCoded`, `withRelatedMirror` / `checkRelatedMirror` and `permissionView`, each with its data-model page
  (site-agents#36 A12).

## [2.34.0] - 2026-11-01

### Added
- **`cmcDocuments`: documents in a conversation** (data-model 3.37.0, `DOCUMENTS.md` § `document-shares`,
  `CUSTOM-FIELDS-AND-SYSTEM.md` document alert kinds). The person: `shareDocument` (share child created and granted
  `read` once, by scope update, then its id added to the document and a `document-shared` alert; only the alert when the
  contact already reads `documents` or `*`), `unshareDocument`, `stopSharingDocuments` (chat-only remainder accepted),
  `allowDocumentsFrom` (`create-only` receive child), `receiveDocument` (checks a sent `file/xds-v1` with its
  attachment, optional `maxBytes`, then sets `streamIds = ['documents']`), `cleanupDocumentShares` (full revoke: receive
  child processed first, both children deleted with `mergeEventsWithParent: false`), `cleanupOrphanDocumentShares`
  (after a restore). The contact: `sendDocument` (one multipart create on the receive child, then a `document-sent`
  alert). Either side: `listDocumentAlerts` / `parseDocumentAlerts` (one per `(kind, eventId)`, a share current until
  a later take-back), `buildDocumentAlertContent` (fixed EN / FR / ES title and body, never the document's title),
  `shareStreamsOf`, `sharesAllDocuments`, `shareStreamsIn`, `listShareStreams`, `newShareStreamId`,
  `relationshipIdOf` (the base of the counterparty access id, stored as `hdsDocumentShare.relationship`). Stream
  changes are written, re-read at once and after `streamsCheck.delayMs` (`concurrent-update`); this narrows the race,
  the platform has no conditional write. `receiveDocument` accepts only an event that sits on `received` children
  alone (of `opts.relationship` when given), so a repeated or forged `document-sent` never strips a document's shares.
  Cleanups also see trashed children, page through the receive child, and normalise relationship ids.
- **`cmcScope.planStopSharing` / `stopSharingStream`** take `{ parentIds, allowChatOnly }`: parents from the account's
  own stream tree for a stream the model does not know; with `allowChatOnly` a remainder of `hds-noop` only is
  accepted, and `hds-noop` is granted when nothing would remain. Without the options nothing changes.

### Tests
- `[CDOC1]`–`[CDOC42]`.

## [2.33.0] - 2026-10-30

### Fixed
- **`CollectorRequest.applyQuestionnaireCoverage`: the permissions it adds survive `buildPermissions()`.** They were
  added to the permission list only, which `buildPermissions()` rebuilds from the sections' item keys: a form builder
  that applied a bundled questionnaire's coverage and then saved (doctor-dashboard's save calls `buildPermissions()`)
  silently dropped them, and the saved form asked for less than its questionnaire needs. They are now also kept in
  `permissionsExtra` (once per stream), so the rebuild and the request content carry them.

### Tests
- `[APRQC-6]`; 929 Node tests green.

## [2.32.0] - 2026-10-29

### Changed
- **`pryv` 3.17.3**, with `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor` and `@pryv/socket.io` following to
  3.17.3 (lib-js release `6de3a1b`). One fix: `createEventWithFormData` and `createEventWithFileFromBuffer` now refine
  the server-time offset from the response `meta`, like `createEventWithFile`; an answer that is not a Pryv API answer
  (a proxy's JSON error) now throws instead of being returned as the body. `HDSProfile` uploads its avatar through
  `createEventWithFileFromBuffer`.
- **`@pryv/cmc` 3.22.0** (from 3.21.1). `readOffer` also returns `capabilityState` (`'open'`, `'consumed'`,
  `'invalidated'` or `null`); `acceptInvite`, `acceptMembership`, `refuseInvite` and `declineMembership` throw
  `cmc-capability-consumed` / `cmc-capability-invalidated` before writing a trigger, instead of leaving a `failed` one
  (pryv/lib-js#75); `refuseInvite` and `declineMembership` read the offer first. `listAcceptedRelationships` leaves out
  failed accept triggers, and its `limit` now caps the relationships returned rather than the events read (it may
  page through several `events.get` calls). hds-lib calls none of these directly.

### Tests
- 928 Node and 547 browser tests green on the new pins.

## [2.31.0] - 2026-10-29

### Added
- **Care encounters and providers** (site-agents#24, data-model `ENCOUNTER.md`: `encounter/visit-v1`,
  `provider/practitioner-v1`, `provider/organization-v1`), new `HDSModel/encounters.ts`:
  - `contentEventIds(event)`: the event ids an event holds in its content, as `{ field, eventId }`, for
    `file/xds-v1` `supersedes[]`, `authors[].eventId`, `encounterId`, `encounter/visit-v1` `participants[].eventId`,
    `serviceProvider.eventId` and `provider/practitioner-v1` `organizations[].eventId`. Empty for other types.
  - `withRelatedMirror(event, previousContent?)`: the `clientData` to write, with each content id as
    `related.<eventId>: true` (PROVENANCE.md, now a MUST). Given the stored content on an update, the keys of ids that
    left content are removed, and only those. On a provider, `hdsGln` / `hdsZsr` hold its GLN / ZSR identifier value
    (an existing value kept while still listed, else the first), and are removed when it has none. Pure: the event is
    not changed. **An update must pass `previousContent` and the event with its stored `clientData`**: without them a
    removed `hdsGln` / `hdsZsr` gets no `null`, and the server keeps it (`events.update` merges top-level `clientData`
    keys).
  - `checkRelatedMirror(event, targets?)`: writer warnings `missing-related`, `wrong-target-type` (given the
    referenced events by id: participants a practitioner, authors a practitioner or an organization,
    serviceProvider and organizations an organization, encounterId a visit, supersedes a document),
    `missing-provider-key` (a GLN / ZSR identifier, no key) and `stale-provider-key` (a key no identifier of its
    system holds, which would send another writer's lookup to the wrong provider).
  - `ENCOUNTER_VISIT`, `PROVIDER_PRACTITIONER`, `PROVIDER_ORGANIZATION`, `IDENTIFIER_SYSTEM_GLN`
    (`urn:oid:2.51.1.3`), `IDENTIFIER_SYSTEM_ZSR` (`urn:oid:2.16.756.5.30.1.123.100.2.1.1`).
- **`eventToShortText`** reads a visit as its kind and specialty (`Hospital stay · Cardiology`), a practitioner as
  their name and first specialty (`specialties[0]`, data-model 3.34.0), an organization as its name. Keyed on the eventType: the kind label comes from the
  `encounter-visit` item's `kind` options when the model has it, else from built-in en / fr labels.

### Tests
- `[ENC-LIB-1]` to `[ENC-LIB-4b]` (with `[ENC-LIB-3d]` for `stale-provider-key`) on a fixture model, with and
  without the items.

## [2.30.0] - 2026-10-29

### Added
- **Number items on `ratio/generic`** (site-agents#27, data-model 3.33.0: INR `body-blood-coagulation-inr`, content
  `{ value: 2.5, relativeTo: 1 }`):
  - **`labNumberOf(event)`**: the number a lab event holds (`content.value` on `lab-result/coded-v1` and on a
    `ratio/generic` object relative to 1, else a numeric content), or `null`. A `ratio/generic` over another
    denominator (a select's scale) gives `null`, so `isExactLabValue`, which reads it, stays false for scales.
  - `eventToShortText` shows the value with its comparator (`2.5`, `> 8`) instead of a bare object read.
  - `labValueToFhir` gives `valueQuantity { value, unit: 'INR', system: UCUM, code: '{INR}' }` (`1` for another
    ratio relative to 1); a `select` on `ratio/generic` (a scale) and a ratio over another denominator give `null`.

## [2.29.0] - 2026-10-29

### Added
- **`labLoincOf(event)`** (site-agents#27, data-model 3.32.0): the LOINC code of a lab event, for FHIR
  `Observation.code`. For an item event with unit options it is the code its option states
  (`variations.eventType.options[].loinc`: mass and moles of one analyte are two codes), never inherited from the
  item, so an option without a stated code gives `null`; for a one-unit item, its code when it asserts exactly one.
  For a `lab-result/coded-v1` event it is its own LOINC code. Owned-only codes (`loincMethod`) are never returned.

### Changed
- `itemsDefs.forLoinc(code)` also reads `references.loincMethod` (method-specific codes such as "… by Automated
  count", data-model 3.32.0), so `checkLabResultCoded` reports `owned-by-item` for a result coded with one.

### Tests
- `[EST27a]` C-peptide reads ng/mL with or without its unit variation (data-model 3.30.0).
- `[LABR-5c]` method codes and per-option codes, on a fixture model.

## [2.28.0] - 2026-10-28

### Added
- **Lab results** (site-agents#22 #28, data-model 3.27.0 `BLOOD-CHEMISTRY.md`), new `HDSModel/labResults.ts`:
  - `labComparatorOf(event)`: the printed limit of a numeric lab result. It reads `content.comparator` on
    `lab-result/coded-v1` and `clientData.hdsComparator` otherwise. It returns `null` when the value is exact, and
    `'unknown'` for a comparator that is not one of `<`, `<=`, `>`, `>=`.
  - `isExactLabValue(event)`, for charts and statistics.
  - `labResultCodedText(content)` and `labUnitText(content)`. The unit is `unitText` as printed, else the UCUM code
    made readable (`umol/L` → `µmol/L`, `{copies}/mL` → `copies/mL`).
  - `labValueToFhir(event)`: FHIR `Observation.value[x]`. The comparator is set only on a limit, and an unknown
    comparator gives no value. An item event reads as it displays (`number.display`: HbA1c 0.057 → 5.7 %). UCUM
    `system` / `code` are set on coded results only; `valueCodes` → `valueCodeableConcept`; a semi-quantitative
    result's `valueText` comes back as `note`.
  - `labSeriesKey(event)`: one series per item and unit (`<itemKey>|<eventType>` on an item with several units), or
    per analyte code + unit on coded results.
  - `isValidLoincCode(code)`: the mod-10 check digit.
  - `checkLabResultCoded(event)`: warnings `owned-by-item`, `no-loinc` and `invalid-loinc`.
  - `LAB_RESULT_CODED` and `LAB_COMPARATORS`.
- **`eventToShortText`** shows a limit with its comparator (`< 1.5 ng/mL`, `? 1.5 ng/mL` when the comparator is
  unknown). It shows a coded result as `HIV-1 RNA (viral load) < 20 copies/mL` / `HBsAg: negative`, keyed on the
  eventType, so the result reads the same before its item is published.
- **Imported items** (`type: imported`, data-model 3.27.0: objects written by an importer, never entered in a
  form): `HDSItemDef.isImported`.
- **`itemsDefs.forLoinc(code)`**: the active item that asserts a LOINC code in `references.loinc`.

### Changed
- **`itemsDefs.getAllActive()` is a whitelist** (`HDSItemDef.isEnterable`, `ENTERABLE_ITEM_TYPES`): only types a
  form renders are listed: `number`, `text`, `select`, `checkbox`, `date`, `picture`, `composite`,
  `datasource-search`, `convertible`, `slider`, `multi-select`. Before, it was a blacklist of `system` and
  `attachments`. Now `imported`, and any item type a later data model adds, stays out of pickers without a new
  release.

Tests `[LABR-1]`-`[LABR-6]`.

## [2.27.0] - 2026-10-28

### Added
- **`formatEventDate(event, options?)` honours partial dates** (site-agents#26, data-model
  `documentation/PARTIAL-DATES.md`): given an event instead of a timestamp, it reads `clientData.hdsTimePrecision`
  in UTC. `day` gives the date, `month` "March 1999" (localized, the month alone with `year: false`), `year` "1997",
  `approx` "about" + `hdsTimeText` ("about spring 1998", else "about" + the year), and `minute` with a known
  `hdsTimeZone` the day in that zone. With no precision, or an unknown one, an event reads as its timestamp. The
  2.20 options `{ year, weekday, locale }` are kept, and a plain timestamp gives the same output as before.
  `eventToShortText` passes the event for date and checkbox items whose time is the value, so a partial date shows
  no time of day. New exported type `EventDateSource`. Tests `[FEDP1]`-`[FEDP7]`, `[EST7D6]`, `[EST16a3]`.
- **`DimensionStop.color?: string`** (B-2026-10-28-34): the colour data-model 3.20.0 added on the mood valence stops,
  now typed.

### Fixed
- **`formatEventDate` without a date format shows the local day** (B-2026-10-28-33): the fallback was the ISO date in
  UTC while the time shown beside it is local, so an entry made shortly after local midnight read the previous day.
  It now takes the local calendar day, as it already did with a date format. Test `[FED1b]`. The `[FED]` and
  `[EST7D]` fixtures are anchored at local noon, so the suite passes in every time zone (it failed east of UTC+12).

## [2.26.0] - 2026-10-28

### Added
- **Document items** (`type: attachments`, data-model 3.25.0: files carried as Pryv attachments, metadata as content
  on `file/xds-v1`): `HDSItemDef.isAttachments`; `itemsDefs.getAllActive()` leaves them out like system items (they
  are imported, never entered field by field), while `getAll`, `forKey` and `forEvent` keep resolving them;
  `eventToShortText` reads a document as its `title`, else its first attachment's file name. Lets the data model
  publish its `document` item without the pickers and forms of already-deployed apps offering it.

## [2.25.1] - 2026-10-28

### Fixed
- **`ensureBridgeAccess(updateIfDifferent)` creates the streams an updated grant names** (B-2026-10-26-5): an
  existing access was brought to new permissions with `accesses.update`, which, unlike `accesses.create`, does not
  create a permission's stream from `defaultName`, and the server accepts a permission on a stream that does not
  exist. So an account connected to Cyclefeminin or FEMM before their grants moved to `app-cyclefeminin*` /
  `app-femm*` had its access updated to streams that did not exist, and the importer, which cannot create a root
  stream, stopped with `Stream provisioning failed … app-cyclefeminin`. With `updateIfDifferent`, every missing
  permission stream is now created first on the caller's personal connection: a data-model stream with its model
  chain, root-first, with the model's names and parents (`offerStreamsToCreate`); any other stream at root, named
  by its `defaultName`, as `accesses.create` does (none without a `defaultName`, nor `*` or store-prefixed ids).
  Existing streams are not touched and `item-already-exists` is fine. This also runs when the permissions already
  match, the state an earlier update left those accounts in. A stream that cannot be created throws an
  `HDSLibError` naming each stream and its error, before the access is updated. Tests `[BAU01]`-`[BAU08]`;
  `bridgeAccess.test.js` now also runs in the browser suite.

## [2.25.0] - 2026-10-28

### Added
- **Temperature shift and coverline** (`utils/temperatureShift.ts`, data-model 3.24.0): the basal-temperature
  coverline of each cycle and the high temperatures it counts, by the rule the method charts the temperature by.
  Chart notation only: no fertile or infertile verdict.
  - `temperatureRuleOf(methodDef)` reads the method's `temperatureRule` from the cervical-fluid converter pack
    (`null` for `'none'`, an older pack or an unknown rule id); `TEMPERATURE_RULES` holds the parameters of
    `sympto-thermal` (STM / TCOYF), `sensiplan` (also Chart Neo; its two exceptions, never combined) and `manual`
    (Justisse: no calculation), from model-cervical-fluid `references/rules/coverline-rules.json` (2026-10-28);
    `isManualTemperatureRule(rule)`.
  - `shiftOf(values, rule)` (indexes), `shiftInCycle(series, from, to, rule, { events, timeZone })` (times) and
    `coverlinesOf(series, events, rule, timeZone)`: the line, the first and confirming high temperatures and the
    counted highs; one series per device, the one with the most daily temperatures per cycle; one temperature per
    calendar day; days with a `body-temperature-basal-disturbance` event left out; cycles as in `cyclePhaseAt`.
  - Precedence of `fertility-cycles-coverline` (data-model "Coverline"): with a calculated rule a `'manual'` event
    wins over the computation and a stored `'auto'` is never shown; with the manual rule, whichever event exists.
  - Types `TemperatureRule`, `TemperatureRuleId`, `CalculatedTemperatureRule`, `ManualTemperatureRule`,
    `TemperatureShift`, `TemperaturePoint`, `TemperatureSeries`, `TemperatureShiftOptions`,
    `TemperatureShiftInCycle`, `Coverline`; `MethodDef` (now exported) gains `temperatureRule?`, `ConverterPack`
    gains `temperatureRules?` (`TemperatureRuleDef`), and `EuclidianDistanceEngine.temperatureRules` keeps the
    pack's labels and sources. Documented in `docs/utilities.md`. Tests `[TSHX]` (the 13 examples of
    coverline-rules.json, one block per rule, the pack's rules per method).

## [2.24.0] - 2026-10-28

### Fixed
- **An overload may restate an existing item's immutable fields identically** (B-2026-10-28-4): `validateOverload`
  refused any overlay that stated `type`, `streamId`, `eventType`, `options` (or another immutable field) of an
  existing item, even with the canonical value, so an app overlay item that became canonical (Cycle Intelligence's
  `fertility-monitor-lh-marquette`) made the model load throw. An identical restatement is now accepted, with the
  rule streams have used for `role` / `clientData` since 2.21.0: equal JSON serializations, key order included. A
  divergent value still throws `cannot override immutable field "<field>"`. Documented in `docs/hds-model.md`
  (new "Overload" section). Tests `[OVAJ]`, `[OVAK]`, `[OVBL]`-`[OVBO]`, `[OVDE]`.

## [2.23.0] - 2026-10-28

### Added
- **`eventToShortText` shows a medication regimen** (data-model 3.23.0, site-agents#31): on `medication/basic` and
  `medication/coded-v1`, `intake.frequency` reads "3×/d" or "1×/48 h", `intake.asNeeded` reads "as needed"
  (localized), and the printed `intake.note` is shown only when there is no structured frequency. An incomplete
  frequency is not shown. Tests `[EST29a-e]`.

## [2.22.0] - 2026-10-28

### Added
- **Pre-CMC chat, read-only** (`appTemplates/legacyChat.ts`, B-2026-10-27-30 follow-up): chat written before the
  June 2026 CMC switch is `message/hds-chat-v1` in `chat-<remoteUsername>` (the person's) and
  `chat-<remoteUsername>-in` (the contact's), which `chatEventInfos` does not recognise. `appTemplates.legacyChatStreams(username)`,
  `legacyChatSource(event, username)` (`'me' | 'contact' | 'unknown'`), `legacyChatMessages(username, events)`
  (`{ id, text, time, fromContact }`, oldest first, trashed / empty / non-text left out) and `LEGACY_CHAT_TYPE`;
  the same on `Contact` as `legacyChatStreams`, `legacyChatSource(event)`, `legacyChatMessages(events)`. Purely
  additive: `chatEventInfos` is unchanged, nothing is written. Types `LegacyChatSource`, `LegacyChatEventLike`,
  `LegacyChatMessage`. Documented in `docs/app-templates.md`. Tests `[LGC1-B]`.
- **`cyclePhaseAt`: period end from bleeding, `predictedBy`** (for the webapp's cycle card):
  - when a cycle has no `fertility-cycles-period-end`, its period ends on the last of the consecutive days with
    period-level `body-vulva-bleeding` (Very light or more; spotting does not count, as for `fertility-cycles-start`;
    a value between the Spotting and Very light anchors reads as the nearer one) beginning on the start day or the
    day after; those days are
    `menstrual`, and `follicular` follows until the first fertile day. Pass the bleeding events with the boundary
    events. A recorded period end always wins; without bleeding on the start day or the next, nothing changes.
    Bleeding observations do not enter `basis`;
  - `predictedBy: string[]` on the result: when `basis` is `'predicted'`, the `createdBy` access ids of the
    predicted boundaries the phase rests on, so an app can label "predicted by {app}" (else "recorded"); `[]`
    otherwise. `CycleEventLike` gains optional `content` and `createdBy`;
  - documented: a day's phase follows from the boundaries whether or not anything was logged that day; still no
    projected ovulation. `cyclePhaseAt` and `cycleDayAt` are now documented in `docs/utilities.md`.
  Backward compatible: without bleeding events the phases, `basis` and the other fields are unchanged; the result
  gains one field. Tests `[CPHP0-11]`, `[CPHQ1-4]`, `[CPHR]`; `[CPH7]` expects the new field.

### Fixed
- **`eventToShortText` shows a variation's option label as the unit** (B-2026-10-27-4): an item with
  `variations.eventType` reads in the unit its option names for the event's type, as hds-forms-js shows it beside
  the field. AMH, progesterone, vitamin D 25-OH and folate on `concentration/ug-l` read `ng/mL` (was `µg/L`),
  prolactin on `concentration/uiu-ml` `mIU/L` (was `μIU/mL`). Scoped to `concentration/*` options: `body-height` /
  `body-weight` labels are form words (`Feet`, `Lbs`), so those keep the eventType symbol and the unit-system
  conversion. Precedence: `number.display.suffix`, then the option label (unscaled values only), then the eventType
  symbol. Also in `eventToShortTextWithOrigin`. Documented in `docs/toolkit.md`. Tests `[EST28a-h]` against the
  published 3.22.0 pack.

## [2.21.0] - 2026-10-28

### Fixed
- **Overload streams keep `role` and `clientData`** (site-agents#34, B-2026-10-27-23): a new stream node declared in
  an `HDSModelOverload` was built from `id`, `name`, `parentId` only, so an app's own context leaf (`role: context`)
  reported `isContext() === false`. Both fields are now carried onto new nodes; on an existing stream they are
  immutable (restating the base value is allowed, changing or adding one is refused). Tests `[OVAH]`, `[OVAI]`,
  `[OVBJ]`, `[OVBK]`, `[OVCL]`, `[OVDD]`.
- **`unitConversions` is an immutable item field** (B-2026-10-27-8): an overlay touching it on an existing item was
  already refused, but as an "unknown overlay field"; it is now reported as an immutable field, as the data-model
  3.21.0 changelog states. Test `[OVBI]`.

### Tests
- `[EST27a]`, `[EST27d]` read the `number.display` suffix from ferritin and C-peptide: AMH and vitamin D dropped
  theirs in data-model 3.21.0 (unit variations), which left both tests red against the published pack.

## [2.20.0] - 2026-10-27

### Added
- **`eventToShortTextWithOrigin(event)` → `{ text, origin }`** (B-2026-10-26-17): the same text as
  `eventToShortText`, plus, for a convertible item, `origin: { sourceKey, sourceName, sourceLabel, targetKey,
  targetName, match }` (the method the value was recorded in, the method it is shown in, the conversion match 0-100;
  target and match null when shown as recorded). Consumers no longer parse `(X <- Y n%)` out of the text.
  `eventToShortText` is unchanged (it returns `.text`). Types `ShortTextOrigin`, `ShortTextResult`. Tests
  `[EST26a-f]`. Event formatters documented in `docs/toolkit.md`.
- **`CERVICAL_FLUID_METHOD_KEY`** (`preferred-input-body-vulva-mucus-inspect`) and
  **`CERVICAL_FLUID_METHOD_LEGACY_KEY`** (`preferred-input-cervical-fluid`) (B-2026-10-26-16): hds-lib read the
  person's charting method under the item key, hds-forms-js `Convertible` under the converter-model key, so a method
  was honoured in one place and not the other. The item-key form is canonical (it is the documented
  `preferred-input-{itemKey}` shape, the settings event's `content.itemKey`, and the display twin apps already write);
  `getPreferredInput` now falls back to the converter-model key (`preferred-input-<converter-engine.models>`, any
  convertible item) when the item key is not set. Display (`preferred-display-*`) has no fallback. Tests `[PREF-K1-5]`.
- **`saveLanguage(locale, { connection? })`** (accountPreferences): writes the account-level `preferredLocales`
  (`HDSProfile`, `[locale]`) and, best effort, the core `account.language` (platform mail), the dual write the account
  app's Preferences page does, so any app with a language switch keeps both in step. Resolves `{ profileSaved: true,
  coreLanguageSaved, coreError? }`; a refused or failed core update never fails the save. Type `SaveLanguageResult`.
  Documented in `docs/settings.md`. Tests `[ACCL1-5]`, `[ACCLL1]` (dev API).
- **`cmcScope`**: sharing one type of data at a time with a connection, over `consent/scope-update-cmc` on the
  relationship's collectors stream. `stopSharingStream(conn, rel, streamId, { message })` and
  `shareStreamsAgain(conn, rel, streamIds, { message, level })` write the new permission set with the extra fields
  in the HDS sub-envelope `content.hds = { removed | added, message }` (never as top-level fields, no new event type)
  and resolve once the platform applied the change (`peerNotified` false when the connection was not told yet; a
  change not applied throws). `planStopSharing` refuses a stream shared through a parent or `*` and the last shared
  stream (revoke instead); `scopeDiff` compares a request with the current grant; `listSharingNotes` /
  `parseSharingNotes` read stops, re-shares and the connection's requests with their answer. Answers to a request
  stay on `cmc.acceptScopeUpdate` / `refuseScopeUpdate`. Tests `[CSCP1-22]`; verified end to end on demo (grant
  changed, `content.hds` delivered to the connection).
- **`appTemplates.dataName` / `appTemplates.permissionView`** (`appTemplates/permissionLabels.ts`): the data-model
  name of a shared stream, and a permission read for a person (`kind`, `name`, `label` with "and everything under it"
  for a parent stream, `level`, `beyondRead`, `inModel`, `hasChildren`, `requesterLabel`), so invitation and sharing
  screens across apps show the same names and warnings. Types `PermissionView`, `PermissionLabelOptions`. Tests
  `[PLBL1-7]`.
- **`formatEventDate(timeSec, { year?, weekday?, locale? })`**: `year: false` leaves the year out (`15.01.`,
  `15/01`, `01/15`, `01-15`; ISO fallback `01-15`), `weekday: true` puts the short weekday name first in the first
  preferred locale (`Mon 15.01.2024`, `lun. 15.01.`). Without options the output is unchanged; the format is still
  resolved through `resolveAccountPreference('dateFormat')`. Type `FormatEventDateOptions`. Tests `[FEDO1-4]`.

### Fixed
- **`eventToShortText` honours an item's `number.display`** (B-2026-10-26-22), as hds-forms-js `NumberInput` shows
  it on entry: the raw value times `multiplier`, `precision` decimals when set (float noise stripped otherwise), and
  `suffix` in place of the eventType symbol. AMH / vitamin D read `2.1 ng/mL` (was `µg/L`), sperm concentration
  `15 10⁶/mL` (was `G/L` since data-model 3.20.0), HbA1c `5.7 %`. A display item is not converted to another unit
  system; items without `number.display` are unchanged. Only `slider.display` was honoured before. Tests
  `[EST27a-g]` against the published 3.20.0 pack.
- **`HDSSettings.setDynamic(key, null)` deletes the setting for good** (B-2026-10-26-7): it called `events.delete`
  once, which only trashes a live event, then expected `eventDeletion` and threw "eventDeletion missing" with the
  setting left in place. It now trashes then deletes (one call when the event was already trashed meanwhile); a
  failing delete throws and keeps the setting. Clearing a preference (e.g. "I don't chart") no longer needs a sentinel
  value such as `_raw`. Tests `[HDSD8]`, `[HDSD8b-d]`, `[HDSDL1]` (dev API).
- **`eventToShortText` shows a `date/iso-8601` value as the stored date** (B-2026-10-26-6): a date item whose
  content is a `YYYY-MM-DD` string (the date of birth) rendered the event's entry time. The stored day is now read as
  written (no time-zone shift) and formatted with the resolved date format; with no stored date, or an unparseable
  one, the event time is used as before. Also applies without an itemDef (eventType `date/iso-8601`). Tests
  `[EST7D1-5]`.
- **`eventToShortText`: a `ratio/proportion` select value between hooks reads as the nearest hook's label**
  (bleeding `0.5` → "Moderate", it read `0.5`), as composite fields already did. Scoped to `ratio/proportion`
  (a 0-1 scale whose options are hooks); `ratio/generic` category selects and `test-result/scale` are unchanged.
  Test `[EST25a-b]`.
- **`eventToShortText`: a `ratio/proportion` number reads as a percentage** (HbA1c `0.057` → "5.7 %", it read
  `0.057`), with or without an itemDef. Test `[EST25c-d]`.

### Changed
- **`localizeText` takes a `Localizable`** (new exported type, with `localizableText`): `localizableText` or any
  per-locale map (`Record<string, string | undefined>`), so data-model texts, CMC titles and app dictionaries need no
  cast. Overloaded: a non-null input returns `string`, `null`/`undefined` returns `null`. `en` is still required at
  run time. Types only, no behaviour change. Test `[LOLZ]`.

## [2.19.0] - 2026-10-26

### Changed
- **`@pryv/cmc` 3.21.1** (from 3.20.0; its peer `pryv ^3.3.0` is unchanged, so `pryv` and the other `@pryv/*`
  packages stay at 3.17.2). Adds group membership (`requestMembership`, `acceptMembership`, `listMembers`,
  `revokeMembership`, `requestMemberAccess`, `listSweeps`, `getSweepStatus`, ...) and its `errorIds`. Changes to
  existing calls: `createInvite` now sends `allowUserChoice` when given (it was typed but dropped), `readOffer` also
  returns `allowUserChoice`, `accessType` and `membership`, `acceptInvite` takes `grantedPermissions`, and
  `revocationMatches` returns false for a revocation the server marked `superseded`. hds-lib uses none of these.

### Added
- **Type re-exports `MemberRecord` and `SweepRecord`** from `@pryv/cmc`, so consumers type group membership screens
  through hds-lib (`import type { MemberRecord, SweepRecord } from 'hds-lib'`).

## [2.18.0] - 2026-10-15

### Added
- **`cyclePhaseAt(time, events, timeZone?)`**: the menstrual-cycle phase on the calendar day of `time`, derived from
  the `fertility-cycles-*` boundary items (data-model 3.18.1, `documentation/MENSTRUAL-CYCLE.md`). Returns
  `{ phase: 'menstrual' | 'follicular' | 'fertile' | 'luteal' | null, basis: 'confirmed' | 'predicted' | 'unknown',
  cycleDay, cycleStart, cycleEnd }`. A cycle runs from a start day to the day before the next start (its `duration`
  never bounds a phase; an open cycle stops after 90 days); a day the recorded boundaries do not decide (no period end,
  no ovulation) has `phase: null`, never a guess. `basis` reads `clientData.hdsBasis` on the boundaries used: any
  predicted → `predicted`, all confirmed → `confirmed`, else `unknown`. Types `CyclePhase`, `CycleBasis`,
  `CyclePhaseResult`, `CycleEventLike`. Tests `[CPH1-9]`, `[CPHA-B]`. Fable-reviewed.

## [2.17.0] - 2026-10-15

### Added
- **`cycleDayAt(time, cycleStart, timeZone?)`**: the cycle day of `time` in calendar days of `timeZone` (IANA name,
  default the runtime's): 1 on the calendar day of the cycle start, 2 on the next one. For any view that shows a cycle
  day, so it counts as reminders do.

### Fixed
- **`computeReminders` counts `relativeDays` in calendar days, not 24-hour steps** (B-2026-10-15-3). The cycle day was
  `floor((now - start) / 86400) + 1`, so a cycle start logged at 21:00 left the next morning on day 1 all cycle long,
  and a DST change shifted it again. It now uses the calendar days of an optional new 5th argument `timeZone` (default
  the runtime's, which is the patient's browser in the webapp). "Already entered today" means the same calendar day
  (it was "less than 24 h ago"), and `dueDate` is the start of the due calendar day. Tests `[CDA1-6]`.

## [2.16.2] - 2026-10-14

### Fixed
- **`Contact.aggregateCmc` matches each data grant to its own accept event** (B-2026-10-14-1). It matched on
  `(counterparty, appCode)` only, so two data sets from the same doctor both took the first accept's `hdsFormSpec`,
  `acceptedAt` and `acceptEventId`. It now matches on the grant's `clientData.cmc.acceptEventId` (stamped by the core),
  then on the accept's `dataGrantAccessId` (base-id equality), and falls back to `(counterparty, appCode)` only for an
  accept that names no grant (older events), so it never borrows another data set's accept. Tests `[CTM6b-d]`.
- **`Application` stream creation guard was dead**: an `app` token with `manage` on `baseStreamId` but no master
  permission was treated as master, so the "Create them upfront" error could never fire. Only a master token now
  counts.

## [2.16.1] - 2026-10-14

### Changed
- **pryv 3.17.2** (and `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.17.2; `@pryv/cmc`
  unchanged at 3.20.0). `Connection.getEventsStreamed` now waits for an async `forEachEvent` callback (e.g.
  `EventsCipher.wrapForEachEvent`) and rejects if one rejects; it used to resolve with decryptions still pending. Types:
  `StreamedEventsResult.eventDeletionsCount` (was misspelt; runtime key unchanged), `Permission.feature` gains
  `selfRevoke` / `secretSharing` / `webhooks` and `setting: 'allowed'`. No HDS code uses the renamed field, and every
  `getEventsStreamed` caller in the workspace passes a synchronous callback. 707 tests pass unchanged.

## [2.16.0] - 2026-10-12

### Added
- **Data-set templates: `dataModel.version`.** A template can record the data-model version it was written against
  (`pack.json` carries `version` since data-model 3.18.0), next to `dataModel.publicationDate`. Semver `x.y.z`,
  validated by the schema; still informational (item keys are resolved against the live model). Until now the schema
  (`additionalProperties: false`) refused it. Test in `[DSTL6]`; `docs/dataset-templates.md` updated.

## [2.15.2] - 2026-10-09

### Changed
- **pryv 3.17.1** (and `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.17.1) and
  **`@pryv/cmc` 3.20.0**. pryv: `Connection.api()` no longer posts a trailing empty batch when the call count is a
  multiple of `chunkSize` (or zero; `api([])` now resolves `[]` without a request), and a `chunkSize` that is not a
  positive integer is refused instead of looping (no HDS code sets one). cmc: `errorIds` mirror every reason the
  server's cmc plugin emits (16 added, e.g. `PROTECTED_EVENT_WRITE` from open-pryv.io rc.43+), additive. 707 tests pass
  unchanged.

## [2.15.1] - 2026-10-08

### Fixed
- **`CollectorRequest` `title`, `consent` and `description` getters are typed `localizableText` again.** Since 2.14.0
  their setters also accept a string, and without an explicit return type the declaration files widened the getters
  to `localizableText | string`, so a consumer assigning them to a `localizableText` stopped compiling (TS2322). The
  values were always `localizableText` at runtime; types only, no behaviour change.

## [2.15.0] - 2026-10-07

### Changed
- **`pryv`, `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.16.0 → 3.17.0** (exact pins;
  `@pryv/cmc` stays 3.19.0). 707 tests pass unchanged; lint clean. Minor rather than patch: browser sign-in cookie
  behaviour changes for every consumer.

### What 3.17.0 brings (lib-js, pryv/lib-js#74)
- Sign-in cookies (`pryv-libjs-<appId>`, `-profiles`) are written with `path=/`, host-only (no `Domain`),
  `SameSite=Strict` and `Secure` on https. A page opened on a deep route no longer adds a second, path-scoped copy
  that read as signed out on the next load; log out from a deep route removes every copy. Copies left by older
  versions are cleaned the first time each route loads. New `authSettings.cookiePath` (default `'/'`).
- `CookieUtils.get()` returns `undefined` instead of throwing on an unreadable value; `set()` / `del()` take
  `{ path, secure, sameSite, domain }`. Existing `CookieUtils.del(key)` calls keep working unchanged.

## [2.14.1] - 2026-10-07

### Fixed
- **`Application`'s `mustBeMaster` setting now works** (B-2026-10-07-6). `init()` read `appSettings.mustBemaster`, so
  the "requires a `*` / manage access" check never ran for any subclass. The key is now `mustBeMaster`, as documented.
- **`AppManagingAccount` and `AppClientAccount` no longer declare `mustBeMaster: true`.** The check never ran, so they
  have always accepted an `app` access with `manage` on their base stream, and that is how doctor-dashboard and
  bridge-redcap log in. Correcting the key alone would have made both throw at login, so the declaration goes:
  behaviour for every consumer is unchanged. Test [APIM]; [APAE] now exercises the real key.

## [2.14.0] - 2026-10-07

Fixes from B-2026-10-05-11 (plan 108 analysis). Minor rather than patch: two dead `CollectorRequest` methods are
removed and the template schema is stricter on `repeatable`.

### Fixed
- **A plain-string `localizableText` no longer turns into character indexes.** The AppTemplate schema accepts a
  string for any localizable text, but `CollectorRequest` section names went through `Object.entries`, storing
  `{ 0: 'S', 1: 'e', … }` as language codes, and a string title, description or consent threw. A string is now
  the English text (`{ en: … }`) everywhere in `CollectorRequest`. Test [AREH].
- **`features.chat` accepts the FormSpec / AppTemplate boolean.** `CollectorRequest` expects `{ type }`; `true`
  threw "Invalid chat type" and `false` threw "Found unkown features" when the FormSpec adapter was skipped.
  `true` is now `{ type: 'user' }` and `false` means no chat, in `setContent` and `addChatFeature`. Test [AREG].
- **`model.authorizations.forItemKeys` no longer mutates the caller's `preRequest`** (it completed `defaultName`
  and `level` in place, so `CollectorRequest.buildPermissions` rewrote `permissionsExtra`), and stops scanning a
  stream's parents once one overrides it (`break`, was `continue`). Output unchanged. Test [AREI].

### Changed
- **AppTemplate schema: `customFieldDef.repeatable` follows the data-model grammar** (`once | any | unlimited |`
  ISO-8601 duration), the same rule the loader already applied to `itemCustomizations[*].repeatable`. A template
  with any other string is now rejected at load. Test [CFLD-AJV-7].

### Removed
- `CollectorRequest.loadFromInviteEvent` and `loadFromStatusEvent`: leftovers of the `Collector` / `CollectorClient`
  flow removed in 1.0.0, with no caller in the workspace. Use `new CollectorRequest(content)` or `setContent`.

### Docs
- `AppTemplates.md` and `docs/app-templates.md` rewritten for the current API: they still described
  `createCollector`, `publish()` and `CollectorInvite.getSharingData()`, all removed in 1.0.0.

## [2.13.3] - 2026-10-06

### Changed
- **`@pryv/cmc` 3.18.0 → 3.19.0** (exact pin). The only change is a new error id, `errorIds.SELF_ACCEPT_FORBIDDEN`
  (`cmc-self-accept-forbidden`): open-pryv.io 2.0.0-rc.38+ refuses an approval from the account that made the offer.
  The account app v0.16.0+ reads it. 702 tests pass unchanged; typecheck and lint clean.

## [2.13.2] - 2026-10-06

### Fixed
- **`eventToShortText` no longer invents mood dimensions** (B-2026-10-06-2). A convertible event whose vector
  lacks some of the engine's dimensions (e.g. a mood with only `valence`, as CycleIntelligence writes it) went
  through the `_raw` conversion, which filled in the missing ones and printed a `NaN%` confidence: "Unpleasant,
  Very calm, Powerless, Self-focused, Past-dwelling NaN%". Conversion (raw and `preferred-display-*`) now runs
  only on a complete vector. A partial vector, or any vector while the engine is not loaded, is labelled from the
  item's own composite options, dimensions present only: "Valence: Unpleasant" (was "valence:0.3" without an
  engine). Tests [EST20f], [EST20g].

## [2.13.1] - 2026-10-06

### Fixed
- `CollectorRequest.addExistingStreamRef` kept `streamId`, `permissions` and `purpose` but dropped `label`, so a data
  set built through a `CollectorRequest` (doctor-dashboard's FormBuilder) lost the app-private stream's name, and
  `withAppPrivatePermissions` then named the read grant by its stream id: patients saw `cycle-example-notes` instead of
  "Daily notes (Cycle Example)" on the invite and consent screens (B-2026-10-05-15). `label` is not part of the template
  scope, so no scope hash changes. Data sets saved before this release keep the id until they are re-imported.

## [2.13.0] - 2026-10-06

### Changed
- **`pryv`, `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.15.0 → 3.16.0, `@pryv/cmc`
  3.17.1 → 3.18.0** (exact pins). 699 tests pass unchanged; typecheck and lint clean.
- **Behaviour (through `@pryv/cmc` 3.18.0):** `cmc.listAcceptedRelationships` no longer lists ended relationships
  (accept events with `content.withdrawal`, stamped by open-pryv.io rc.36+ on every teardown); pass
  `includeWithdrawn: true` to list them. The patient app calls it and hands the result to `Contact.aggregateCmc`
  (hds-lib does not call it itself; corrected 2026-10-07), so a patient app on this version stops showing a
  practitioner whose relationship was revoked, deleted or detached.

### What 3.16.0 brings (lib-js)
- `authRequest.actAsManagedOnly`, `cmcInvites[].accessName` (types), `RelationshipWithdrawal` typing (core rc.36+).
- A refused sign-in emits `REFUSED` (with `reasonId`, `message`) before `INITIALIZED`; the popup `ACCEPTED` state keeps
  `cmcInvites` and `delegation`; sign-in button and poll failures end in `ERROR` instead of unhandled rejections;
  declaration files compile without `skipLibCheck`.

## [2.12.0] - 2026-10-06

### Changed
- Data-set templates: switching `chat` on or off is now part of the scope. `diffTemplateScope` reports it in
  `featuresChanged` and classes it as breaking (major): it opens or closes a messaging channel patients consented to.
  2.11.0 ignored it, so a chat change produced an empty diff and, without a version bump, no change at all.
- `templateScopeHash` now includes `chat` and returns `sha256v2:<hex>`.

### Added
- `appTemplates.scopeHashMatches(tpl, storedHash)`: compares a stored scope hash with a template, accepting both the
  current format and the 2.11.0 one (`sha256:`), so data sets imported with 2.11.0 are not reported as changed after
  the upgrade. `diffFormSpecWithTemplate` uses it for `underBumped`. Compare hashes with it, not with `===`.

## [2.11.0] - 2026-10-05

### Added
- **Data-set templates** (plan 108): an app publishes the scope of the data it collects as `hds-dataset.json`, an
  AppTemplate with publication fields (`format: "hds-dataset-template"`, `formatVersion`, semver `version`,
  `publishedAt`, `app`, `consent`, `requiredBridges`, `dataModel`, `existingStreamRefs[].label`). All additive: every
  existing AppTemplate still validates. Guide: `docs/dataset-templates.md`.
- `appTemplates.templateScopeHash`, `templateScope`, `diffTemplateScope`, `diffFormSpecWithTemplate`, `semverBump`:
  detect a scope change (even without a version bump) and the semver bump it requires.
- `appTemplates.templateToFormSpec(tpl, { model, source })`: the FormSpec a data set starts from, permissions derived
  from the data-model (`read`) plus `read` on `app-private` refs, every ref capped at `read`, unresolved item keys
  reported. `appTemplates.templateSource` builds the provenance.
- `cmcFormSpec.formSpecFingerprint(formSpec)`, and `FormSpecOpenLink.specHash`: tell when a data set changed after its
  permanent link was minted (the offer carries a frozen snapshot).
- `FormSpec.source` (template URL, version, scope hash, fetch time) and `FormSpec.openLink` (the data set's permanent
  invite). Types `FormSpecSource`, `FormSpecOpenLink`, `DatasetTemplate`, `DatasetTemplateApp`.
- `createInviteWithFormSpec` accepts `expiresAt: null` with `mode: 'open-link'` (a link without expiry, core
  rc.21+); `null` with single-use throws before anything is written.

- `appTemplates.withAppPrivatePermissions(permissions, refs)`: re-add the `read` grant on `app-private` refs wherever
  permissions are rebuilt from item keys (an editor's `buildPermissions` drops it otherwise).
- The JSON Schema is published with the gh-pages deploy: <https://healthdatasafe.github.io/hds-lib-js/schemas/appTemplate.json> (and `/v<version>/schemas/`).

### Changed
- `app-private` existing-stream refs may start with the template id (an app's own streams); a stream declared both as
  a custom field and as a ref is still refused.
- `loadTemplateFromUrl(url, { timeoutMs, maxBytes, fetch })`: https only, no credentials, no cache, 8 s timeout,
  256 KB cap enforced while streaming the body, redirects ending on http refused; errors carry `innerObject.reason` (`url` | `network` | `timeout` | `http` | `too-large` | `json`).
- Loader cross-field rules: once `format` is set, `formatVersion` + `version` + `app` are required; `app.url` must be
  https; `purpose: "app-private"` refs must be `["read"]`; `itemCustomizations[*].repeatable` must follow the
  data-model grammar and `.required` must be boolean.

## [2.10.0] - 2026-10-05

### Changed
- **`pryv`, `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.14.2 → 3.15.0, `@pryv/cmc`
  3.17.0 → 3.17.1** (exact pins). 660 tests pass unchanged.

### Added
- `pryv.AuthRequestCmcInvite`, `pryv.AuthCmcInvite`, `pryv.AuthCmcInviteOutcome` in the `pryv` type namespace: the
  typings for consent invites answered inside the authorisation request (`authRequest.cmcInvites`, core rc.32+).
  `AuthSettings.authRequest.cmcInvites` and the `NEED_SIGNIN` / `ACCEPTED` state payloads carry them too.
- Through `delegation`: `detachDelegate(username, { keepAccessIds })`, so an account owner keeps the consent grants
  a delegate gave (core rc.31+); an older core ignores the list.

### What 3.15.0 changes at runtime (lib-js)
- `PryvError.innerObject` / `.response` and `MfaRequiredError.mfaToken` are no longer **enumerable**: still readable
  by name, but `console.log(err)`, `JSON.stringify(err)`, `{...err}` and `Object.keys(err)` no longer include them.
  Read them by name (as `pryvErrorCode` does).
- `Service` passes `cmcInvites` through from the access-request answer when the core echoes it.

## [2.9.1] - 2026-10-05

### Fixed
- `findConnectorAccesses` also matches a **`shared`** access named exactly after the catalogue id. Bridge accesses
  are created by `getOrCreateBridgeAccess` / `ensureBridgeAccess` without a type, so the core makes them `shared`;
  matching only `app` made every plain-access connection (bridge-tempdrop) and every pre-CMC bridge access invisible,
  so the account app's `/connect` showed a connected user the Connect card and answered a disconnect
  `result=disconnected` without revoking anything.

## [2.9.0] - 2026-10-03

### Added
- **`appTemplates` catalogue connectors** (`connectors.ts`), shared by the HDS webapp and the account app's
  `/connect` so both apply one rule:
  - `connectorCmcAppCode` / `connectorIdFromCmcAppCode` (`bridge-<x>` ↔ `hds-bridge-<x>`) and
    `findConnectorAccesses(accesses, id)`: the user's connection to a connector = its accepted CMC relationships
    (counterparty accesses stamped with the bridge's app code) plus legacy `app` accesses named after it, newest
    first, deleted and expired ones skipped.
  - `getOrCreateConnectorAccess` (+ `connectorAccessRefusal`, `connectorAccessName`, `syncStatusLeafFor`): the
    connector's minimal access (`<id>-connect`, exactly `read` on its `sync-status` leaf) handed to a first connect
    instead of the personal token.
  - `disconnectedStatusContent` / `markConnectorDisconnected`: set the connector's `sync-status/connector-v1` to
    `disconnected` as the user (updated in place, schema fields carried), after its grant is revoked.
- **`appTemplates` hook executor** (`expand`, `executeHook`, `executeDisconnect`, hook types) and **offer streams**
  (`offerStreamsToCreate`, `offerStreamsToApiCalls`), moved from the webapp, unchanged in behaviour.

### Fixed
- `Contact.aggregateCmc`: a stale comment said `clientData.cmc.appCode` is always null on counterparty accesses
  (cores stamp it since 2026-07).

## [2.8.0] - 2026-10-02

### Changed
- **`pryv`, `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`, `@pryv/socket.io` 3.13.0 → 3.14.2**
  (exact pins; `@pryv/cmc` stays 3.17.0). No API change in hds-lib; 646 tests pass unchanged.

### What 3.14.x brings (lib-js changelog)
- **Security: API errors no longer carry the call's params.** `Connection.apiOne()` errors used to embed the
  params as JSON in their message (a password to `auth.login` or a managed-account creation, a token), which
  apps log or show. The message now names the method and the server's error id and message; the full error
  stays on `innerObject`. Code that parsed the old message text must read `innerObject` (none in HDS, checked).
  Malformed answers of `Service.login`, `mfaVerify`, `startAccessRequest` and the batch protocol are no longer
  printed in errors either.
- **Security: the sign-in button finishes a sign-in by redirection only for the auth request it started.**
- **Fixed: sign-in by redirection redeems the credential hand-off** (HDS `B-2026-09-29-1`), and
  **`returnURL: 'auto#'` redirects on phones and tablets** (`B-2026-09-29-3`).
- **Fixed: `connectFromKey` / `pollAccessRequest` by key reach the core holding the request** on a multi-core
  platform.
- **Typings: `authRequest.authUrl` and `authRequest.returnURL` are declared; `authRequest.returnUrl` and the
  top-level `AuthSettings.returnURL` are removed** (they were never read; `B-2026-09-29-2`). A TypeScript
  consumer that set `returnUrl` now gets a compile error for a setting that never took effect.

## [2.7.0] - 2026-10-02

### Added
- **System items** (data-model 3.13.0, `type: system`): `HDSItemDef.isSystem` is true for items that carry
  state written by software rather than data a user enters (first one: `sync-status`, a connector's status,
  one event per connector leaf `sync-status-<connector>`). They stay resolvable through `forKey` / `forEvent`
  and requestable through `authorizations.forItemKeys`, and `eventTemplate({ context })` places them on a leaf.

### Changed
- **`itemsDefs.getAllActive()` now also excludes system items**, so pickers and form builders that rely on it
  never offer them. Code that iterates `getAll()` to render or pick items should skip `isSystem`.
- **`validateFormSpecItemKeys` reports a system item as `reason: 'system'`** (new
  `FormSpecItemKeyIssueReason` value; `describeItemKeyIssue` prints "system item — not a form field"):
  a form spec must not list one as a field.

## [2.6.5] - 2026-09-29

### Changed
- **`@pryv/cmc` 3.16.1 → 3.17.0** (exact pin). No other dependency moved; peer `pryv ^3.3.0`
  is met by the 3.13.0 we ship.

### What 3.17.0 brings
- **Popup-mode `requestAccept` / `requestScopeUpdate` now ignore messages that do not come
  from their own popup** (`ev.source` check), so another window can no longer answer for it.
  A new optional `expectedOrigin` also pins the sender's origin; a malformed value throws
  `cmc-invalid-expected-origin`. Nothing in this library calls either function, and the
  `/cmc-accept` page posts through `window.opener`, so the source check passes as before.
- **Types only:** `dataGrantApiEndpoint` is removed from `CmcRequestAcceptResult` and from
  the full `acceptInvite` result; it was always `undefined` at runtime. `acceptInvite` with
  `waitForCompletion: false` now declares `counterparty` and `features` (and `status: string`).
  The legacy `dataGrantApiEndpoint` field on *event content* is unaffected.

## [2.6.4] - 2026-09-28

### Fixed
- **Removing the avatar now persists.** `HDSProfile.set('avatar', null)` updated the avatar event's
  content to `null` and kept its attachment, and `getAvatarUrl()` resolves from the attachment, so the
  photo came back on the next load. Clearing the avatar now trashes its event, like replacing it
  already did. Seen in app-web-user-account's "Remove photo" (`_plans/BUGS.md` B-2026-09-25-3).

### Added
- `HDSProfile.removeAvatar()`: the explicit form of `set('avatar', null)`; a no-op without an avatar.
  Tests `[HDSP-A7]` to `[HDSP-A9]`; `[HDSP-X2]` now creates its own avatar instead of relying on test order.

## [2.6.3] - 2026-09-25

### Fixed
- **A `select` whose stored value matches no option no longer loses the eventType's meaning.**
  `formatSelect` stringified any unmatched value, so `eventToShortText` rendered a bare `0.56`
  where it had rendered `Positive 56%`. An unmatched numeric value now goes through
  `formatNumber`, which is where eventType-specific formatting (including the `test-result/scale`
  Positive/Negative/Indeterminate treatment and unit symbols) lives.

  Nothing in this library changed to cause it: **data-model 3.12.0** made `fertility-test-opk`
  and `fertility-test-pregnancy` `type: select` with Negative / Indeterminate / Positive at
  -1 / 0 / 1. That is right for data entry, but the scale is continuous and stored events carry
  partial values, which matched no option. Because consumers read the *published* pack, this
  degraded live text in every consumer the moment the pack was published (2026-09-23) — and it
  turned this repo's CI red with no commit on either side. Exact option values (`0` →
  "Indeterminate") always matched and were unaffected, which is what made it easy to miss.

  Scoped to the no-prefix case, so the `ratio/generic` object branch — which has already put the
  raw numbers into its prefix — does not render them twice. Tests `[EST17d]`/`[EST17e]`.

### Changed
- **`[MOLL]` no longer pins editorial prose.** It asserted the exact string
  `'Measured body weight'`; data-model 3.11.0's coherence pass reworded it to `'Your measured
  body weight.'` and CI went red, which by the red badge blocks all 13 consumers. Labels are
  still asserted exactly — they are short, stable names and pinning them is the point — but the
  description is now checked behaviourally: present, and different across locales. A localization
  test should fail when localization breaks, not when someone improves a sentence.

## [2.6.2] - 2026-09-24

### Fixed
- **`hds-lib` no longer requires `'unsafe-eval'` in a Content-Security-Policy.** The AppTemplate
  loader built its JSON-schema validator by calling `ajv.compile()` at module top level, and Ajv 8
  compiles schemas by handing generated source to the `Function` constructor — which
  `script-src 'self'` refuses. Because the compile ran during module-graph initialisation, the
  throw was not survivable: the consuming application rendered a **blank page** rather than
  degrading to "validation skipped", giving the integrator a dead app and no obvious cause.

  The schema is fixed at build time, which is exactly the precondition Ajv's standalone mode needs,
  so the compile moved to the build. `scripts/build-validators.mjs` generates
  `ts/appTemplates/schemas/appTemplate.validator.js` (committed, because `prepare` on a git install
  runs only `tsc` and never this script) and the loader just calls it.

  Reported from an international paediatric patient registry that had shipped `'unsafe-eval'`
  because the alternative was not shipping — while handling identifiable health data about
  children. Affected **2.2.0 through 2.6.1**, not one old release.
  (`B-2026-09-23-1`, [site-agents#18](https://github.com/healthdatasafe/site-agents/issues/18).)

  Tests `[VDR1]`-`[VDR7]`. `[VDR7]` is the one that matters: it imports the loader in a Node
  process started with `--disallow-code-generation-from-strings`, which refuses the same
  constructs a CSP without `'unsafe-eval'` does, so the property is verified rather than asserted.
  `[VDR2]` regenerates from the schema and compares, so editing the schema without running
  `npm run build:validators` fails CI instead of silently shipping a stale validator.

### Changed
- **`ajv` moved from `dependencies` to `devDependencies`.** Nothing in `ts/` imports it any more,
  including type-only imports — those would land in the emitted `.d.ts` and force every consumer
  type-checking against `hds-lib` to install a package the runtime never calls. The two Ajv types
  the loader used are now declared locally in `ts/appTemplates/schemas/validatorTypes.ts`.
  Browser consumers stop bundling a schema compiler they never invoke. Guarded by `[VDR5]`/`[VDR6]`.

  **Potentially breaking** for anyone who relied on `hds-lib` to pull `ajv` in transitively; declare
  it yourself if so.

### Added
- **CSP documentation** ([`docs/csp.md`](https://healthdatasafe.github.io/hds-lib-js/csp), linked
  from the README) — the exact origins an HDS browser app contacts and a ready-to-paste policy for
  the production and demo platforms. Only the service-info URL is hardcoded; everything else is
  discovered from that document's `assets` map, which is why the list is per-platform. It also
  names two origins that do *not* belong in a browser CSP: `pryv.github.io` (a Pryv fallback that
  never fires when `service/info` supplies `assets.definitions`, as every HDS platform does) and
  the event-types dictionary (fetched by the core, server-side). Second ask in site-agents#18.

## [2.6.1] - 2026-09-22

### Fixed
- **Bridge accesses now build the data model's stream hierarchy before the access is minted.**
  Pryv's `accesses.create` auto-creates any stream named by a permission's `defaultName`, but
  **flat, at root**. So on an account without the tree already, a bridge permission on
  `body-temperature-basal` produced a ROOT-level stream instead of
  `body > body-temperature > body-temperature-basal`. The bridge could not repair it afterwards:
  its scoped access is `forbidden` from creating the model parents.

  `getOrCreateBridgeAccess` and `ensureBridgeAccess` now create the model-defined parent chain
  (root-first, idempotent, best-effort) on the user's own connection before `accesses.create`.
  A comment in bridge-tempdrop already asserted "the webapp provisions [the parents] when it mints
  the access" — nothing did; this is the code that makes it true, and it fixes **every** bridge.

  Found on 2026-09-22 during plan 98's first production Tempdrop connect. It was invisible on
  established accounts, which already have a `body-temperature` tree from other sources, and hit
  only **new** users — so a connect that looked clean on the tester's own account would have
  mis-parented the stream for every fresh one.

  Streams the model does not know (a bridge's own home stream such as `bridge-tempdrop`) are
  untouched and keep the existing root-level behaviour, which is correct for them.

  Tests `[BAH01]`-`[BAH03]`. `[BAH02]` pins the ordering: `streams.create` calls in one batch do
  not see each other, so a child emitted before its parent fails `unknown-referenced-resource` —
  the first cut of this fix walked the chain backwards and did exactly that.

## [2.6.0] - 2026-09-18

> Released once open-pryv.io **2.0.0-rc.23** was deployed to all three cores (demo, ch1, us1)
> on 2026-09-18, so the credential hand-off path this enables is exercisable against our cores.

### Changed
- **Pryv client libraries to 3.13.0** — the feature release, not a patch. All five monorepo
  packages together: `pryv`, `@pryv/delegation`, `@pryv/encryption`, `@pryv/monitor`,
  `@pryv/socket.io` 3.12.1 → **3.13.0**. `@pryv/cmc` unchanged at 3.16.1 (test changes only).

### What 3.13.0 brings
- **Credential hand-off by one-time shared secret, ON by default.** The token is delivered
  through a one-time secret on the user's core instead of being returned in the ACCEPTED poll.
  `connectFromKey` redeems it transparently, caching by poll key so it is safe to call more than
  once. A retrieve that finds the secret already consumed throws `PryvError`
  `credential-handoff-failed` and the auth request must be restarted. Opt out with
  `authRequest.credentialHandoff: 'inline'`.
- **The sign-in button remembers several accounts** and opens an **account menu** on click
  instead of a logout confirmation. `SIGNOUT` is now emitted when "Log out" is *chosen*, no
  longer on the click itself. A second cookie `pryv-libjs-<appId>-profiles` holds the remembered
  accounts; the usual cookie now holds only the active one. `authSettings.menu: false` restores
  the previous flow.
- New `SWITCHING` state, `AuthController.switchTo()`, `addAccount()`, `profiles()`,
  `currentProfile()`, `signOut({ all })`, `authSettings.authRequest.actAs`,
  `authSettings.maxProfiles`.
- `@pryv/delegation`: `errorIds.GRANT_REQUIRES_OWNER`. `pryv` typings: `AccessInfo.delegation`,
  `ServiceInfo.account`, `ServiceInfo.features.delegation`.

### Impact on hds-lib itself: none
`ts/patchedPryv.ts` re-exports the `pryv` runtime object wholesale and merges the type namespace
by reference, so 3.13.0's new members (`switchTo`, `profiles`, `ServiceInfo.account`,
`features.delegation`) reach consumers with no wrapper and no change here. The new `SWITCHING`
state does **not** break the exported type surface.

Verified on the bump: `tsc` clean, **627 tests passing**, `eslint` clean, webpack bundle built.

### ⚠️ Consumer work this release requires — `doctor-dashboard`
`app/dr-lib.ts` implements plan 78 §D.2 against the *old* lib-js contract, and 3.13.0 invalidates
three of its premises. This must be resolved before any consumer is re-pinned on 2.6.0:

1. **Duplicate menus.** `HDSAccountLoginButton.onClick()` deliberately does not call
   `super.onClick()` while authorized, so no SIGNOUT is raised, and dispatches its own
   `ACCOUNT_MENU_EVENT`. lib-js 3.13.0 now has a built-in account menu doing the same job
   (Manage my account / Log out).
2. **Logout would break.** The `onStateChange` SIGNOUT interception is documented as "defence in
   depth" against a click-raised SIGNOUT. In 3.13.0 SIGNOUT means *the user chose Log out*, so
   that interception would swallow a real logout and re-open the HDS menu instead.
3. **Stale second cookie.** `signout()` clears `pryv-libjs-<appId>`; 3.13.0 adds
   `pryv-libjs-<appId>-profiles`, which would be left behind.

The likely resolution is to adopt lib-js's built-in menu and retire the plan 78 §D.2 workaround
it supersedes, or set `authSettings.menu: false` to keep the old contract. That is a decision,
not a mechanical fix.

## [2.5.1] - 2026-09-18

### Changed
- **Pryv client libraries to 3.12.1**, the patch that followed the 2026-09-17 wave. All five
  monorepo packages were republished together on 2026-09-18, so they move together here as well.

  | package | from | to |
  |---|---|---|
  | `pryv` | 3.12.0 | **3.12.1** |
  | `@pryv/delegation` | 3.12.0 | **3.12.1** |
  | `@pryv/encryption` | 3.12.0 | **3.12.1** |
  | `@pryv/monitor` | 3.12.0 | **3.12.1** |
  | `@pryv/socket.io` | 3.12.0 | **3.12.1** |
  | `@pryv/cmc` | 3.16.1 | unchanged |

  `@pryv/monitor` and `@pryv/socket.io` are declared `^3.10.0`, so the caret alone left them
  lockfile-pinned at 3.12.0 while the exact-pinned packages moved. They were updated explicitly:
  the monorepo releases in lockstep and a split across it is not worth carrying.

- **No API change.** 3.12.1 is three fixes upstream, none of which alters a signature: `just build`
  on a clean `dist/` no longer races the ES5 build that emits `dist/pryv.js`; `LoginButton` now
  waits for the controller to re-initialise before a confirmed sign-out returns its state handler
  (the re-init used to resume in the background and could consume whatever poll URL the page showed
  by then, racing a sign-in in progress); and `just test --grep` passes its parameters to mocha
  verbatim instead of letting the shell split them.

  The `LoginButton` fix matters to `doctor-dashboard` for the same reason 3.12.0's
  `AuthController` fixes did: `HDSAccountLoginButton` calls `auth.init()` after logout, which is
  exactly the re-initialisation being made to complete before the handler returns.

- Verified on the bump: `tsc` clean, **627 tests passing**, `eslint` clean, webpack bundle built.

## [2.5.0] - 2026-09-17

### Changed
- **Pryv client libraries moved to the 2026-09-17 lib-js release wave**, the client half of
  open-pryv.io `2.0.0-rc.21` (deployed to all three HDS cores the same day). Six packages were
  published within 95 seconds of each other, so this is one lockstep monorepo release rather than
  six independent decisions.

  | package | from | to | what actually changed |
  |---|---|---|---|
  | `@pryv/cmc` | 3.13.0 | **3.16.1** | `listInviteAccepters` added (3.16.0); 3.16.1 is types-only |
  | `pryv` | 3.11.0 | **3.12.0** | two real `AuthController` fixes + an additive `consent` sidecar |
  | `@pryv/delegation` | 3.11.0 | **3.12.0** | **no `src` change** — version bump only |
  | `@pryv/monitor` | 3.10.0 | **3.12.0** | **no `src` change** — version bump only |
  | `@pryv/socket.io` | 3.10.0 | **3.12.0** | version bump only |
  | `@pryv/encryption` | 3.10.0 | **3.12.0** | JSDoc + a TS 5.7 `BufferSource` cast; no behaviour change |

  Export surfaces were diffed from the published tarballs, not inferred from the version numbers:
  across `@pryv/cmc` 3.13.0 → 3.16.1 exactly **one export was added and none removed**, and no
  signature changed. hds-lib re-exports `@pryv/cmc` wholesale through `ts/patchedPryv.ts`, so
  `cmc.listInviteAccepters` is available to consumers with no wrapper.

- **`pryv` 3.12.0 fixes two `AuthController` bugs that affect `doctor-dashboard` specifically.** A
  duplicate state listener was registered on every `init()` re-run, so the listener list compounded
  on each logout → re-login cycle; and the dispatch loop read the live `this.state` getter instead
  of the state just set, so a listener that synchronously changed state mid-dispatch caused later
  listeners to receive the wrong state (a logout delivering `INITIALIZED` instead of `SIGNOUT`).
  `doctor-dashboard`'s `HDSAccountLoginButton` subclasses `pryv.Browser.LoginButton` and its
  `resetLoginButton` calls `auth.init()` after logout, which is exactly that re-init.

- **Behavioural note for CMC scope updates.** `acceptScopeUpdate` / `refuseScopeUpdate` now wait for
  the outcome and **throw when nothing was applied**, and `proposeScopeUpdate` returns
  `remoteScopeRequestEventId`. Against a core older than rc.21 they report
  `cmc-scope-update-not-applied` instead of a silent false success. All HDS cores run rc.21 as of
  2026-09-17, so this is the correct behaviour everywhere we deploy.

- **`ts/cmc/appScope.ts` is still required.** rc.21 auto-provisions the `:_cmc:apps:<appCode>` leaf,
  but only for **personal** tokens; sub-scopes (`…:<subPath>`) are still created here.

## [2.4.1] - 2026-09-16

### Changed
- **`@pryv/cmc` 3.11.0 → 3.13.0.** Strictly additive upstream release (127 insertions, 0 deletions):
  it adds the revocation-arrival helpers `revocationFromEvent()` and `revocationMatches()`, the
  `CmcRevocationRecord` type, and a `side` field on the record. No renames and no signature changes
  to any existing export, so this is a drop-in bump for every consumer, unlike the 3.9.0 release
  that renamed `requestScopeUpdate` to `proposeScopeUpdate`.

  The new helpers let a consumer resolve a `consent/revoke-cmc` arrival back to the local
  relationship it tears down, matching on the most specific identifier the two sides share
  (`accessId`, then `acceptEventId`, `offerEventId`, `inviteEventId`, `scopeStreamId`). Nothing in
  HDS uses them yet; they are re-exported through `cmc` and available when a consumer needs them.

## [2.4.0] - 2026-09-15

### Added
- **`delegation` — the `@pryv/delegation` client, re-exported through hds-lib** (pinned 3.11.0).
  Account delegation lets one account be controlled by others (a parent managing a child's account,
  a trusted adult managing a dependent's), and ships in open-pryv.io 2.0.0-rc.18.

  **Why it goes through hds-lib rather than being a consumer dependency:** the delegation client's
  `openControlled()` builds a `pryv.Connection` from whatever `pryv` it is handed. A consumer that
  added `@pryv/delegation` and `pryv` as its own dependencies would hand it a **second, unpatched**
  pryv instance, with neither `@pryv/monitor` nor `@pryv/socket.io` applied, and silently lose
  socket support on every controlled connection. Re-exporting here keeps one patched instance, the
  same reason `cmc` and `encryption` live here. Callers pass it explicitly:
  `delegation.Delegation.fromConnection(conn, { pryv })`, with `pryv` imported from `hds-lib`.

  Types re-exported too (`Delegation`, `DelegateRecord`, `ControlledRecord`, `DelegationRecord`,
  `DelegationError`, `RelationshipStatus`, …), so consumers need no direct dependency at all.

  Tests `[DLG1]`–`[DLG4]` pin the seam, including that the re-exported `pryv` is the patched one.

## [2.3.0] - 2026-09-15

### Added
- **`HDSItemDef.satisfyingEventTypes` / `satisfiedByEvent()`, and `itemsDefs.forStreamId()`** — twin-aware
  "was this concept recorded?" matching.

  A concept can be recorded at two fidelities on one stream: a presence marker
  (`symptom-pain-headache`, `activity/plain`) for a source that only knows an occurrence, and a
  graded twin (`symptom-pain-headache-severity`, `ratio/proportion`). data-model 3.2.0 published
  that contract **in prose only** — the items describe the pairing in their `description` and
  nothing links a pair in machine-readable form — so the shared `streamId` is all a consumer has to
  go on. `forStreamId` exposes it; `satisfyingEventTypes` is the union across the pair.

  **Why it was needed:** a form spec migrated to the graded items while the bridge feeding it writes
  presence flags, so completion reported every one of them missing and the subject was asked to
  re-enter what the bridge had already sent (`B-2026-09-15-5`). On the live account: 0 graded
  events, 17 presence events.

  **`matchesEvent` is deliberately unchanged.** It answers "is this event *this* item", which
  `forEvent`-based resolution depends on; widening it would make resolution return the wrong
  itemDef. `satisfiedByEvent` answers the different question, "was the concept recorded".

  **These types are not interchangeable as data.** `body-urine-hormones-lh` (IU/L) and
  `fertility-hormone-lh` (mg/L) share a stream, and reading one as the other would be wrong by a
  factor that looks plausible. Use this for completion, reminders and prompts; resolve through
  `forEvent` before interpreting a value.

### Changed
- **`computeReminders` uses the twin-aware types**, so a reminder no longer fires for something a
  bridge already reported at lower fidelity. `satisfyingEventTypes` is optional on the itemDef-like
  input, so hand-built items keep the previous strict behaviour.

- **`npm run deploy` now publishes an immutable `/v<version>/` copy of the browser bundle** next to
  the rolling root one, and `version.json` (both copies) gained a `version` field.

  The gh-pages bundle had gone 4.5 months without a deploy, so the public URL still served a build
  from 2026-04-28 linking `pryv` 3.0.1 while `main` was on 3.11.0 (`healthdatasafe/hds-lib-js#14`).
  Redeploying fixes the staleness but not its cause: the docs point browser users at
  `node_modules/hds-lib/dist/hds-lib.js`, so anyone loading the hosted URL found it themselves and
  has no way to pin, and the library changes under them on every release. Between those two
  versions `pryv` 3.10 narrowed the `AUTHORIZED` `onStateChange` payload, which breaks callers
  reading `apiEndpoint` from it — and only on a fresh authorization, since the cookie-autologin
  path still carries the wider shape.

### Documentation
- `getting-started.md` documents the hosted bundle for the first time (pinned and rolling URLs),
  with the `setupAuth` payload change and the `pryv.connectFromKey(key, serviceInfoUrl)` replacement.

## [2.2.0] - 2026-09-14

### Added
- **`cmcFormSpec.validateFormSpecItemKeys(formSpec, model?)`** — checks every
  `sections[].itemKeys` entry of a FormSpec against the published data-model and returns a
  `FormSpecItemKeyIssue[]` (`sectionKey`, `itemKey`, `reason: 'unknown' | 'deprecated'`, and for
  deprecated keys a `replacement` when the model determines one unambiguously). Empty array for a
  clean spec.

  **Why it was missing, and what it catches.** A FormSpec names item keys *directly*, while events
  resolve through `forEvent(streamId + eventType)`. So an item rename that keeps streamId and
  eventType orphans no stored event and reads as safe, while silently stranding every spec that
  named the old key. That is how data-model 2.3.0 withdrew the
  `fertility-hormone-{fsh,hcg,pdg,e3g}` rename aliases. Since consumers now skip unresolvable keys
  instead of throwing, the result is invisible: the item never appears in the form and the subject
  cannot enter it (`B-2026-09-03-4`).

  The `deprecated` arm matters at least as much as the `unknown` one, because a deprecated key
  still resolves and so passes any existence check. Run against a real production spec, the
  validator returned 4 `unknown` keys and **27** `deprecated` ones, the latter sitting on
  `activity/plain` where the active items are `ratio/proportion` — a form collecting "had a
  headache" where the model offers "headache, with severity".

  A replacement is offered only when exactly one active item shares the deprecated item's
  `streamId`. Several active items can share one (they differ by eventType), and choosing among
  them would be a guess that changes the unit the data is recorded in.

### Changed
- **`saveFormSpec` now validates item keys and logs what it finds**, rather than accepting any
  spec whose `version` is 1. The check is **advisory**: it warns and proceeds, and is skipped
  entirely when no model has been initialised. Throwing would lock a collector out of re-saving a
  data set that went stale underneath them, which punishes the wrong party; the authoring UI is
  where `validateFormSpecItemKeys` should be acted on.

## [2.1.0] - 2026-09-11

### Added
- **`cmcDataExport`** — data-export requests over the CMC system channel (GDPR / HIPAA
  portability): `requestDataExport(conn, { collectorStreamId, dueAt?, note?, locale? })` on the
  patient side, `fulfillDataExportRequest(conn, { collectorStreamId, alertEventId, ackId })` on the
  doctor side, `listDataExportRequests(conn, collectorStreamId)` on either side (alerts joined with
  their acks into `pending` / `fulfilled` records with direction and peer). No new event type: the
  request is a `notification/alert-cmc` with `ackRequired` and a typed `content.hds` block
  (`kind: data-export-request`, `requestedAt`, `dueAt?`, `note?`), the fulfilment the matching
  `notification/ack-cmc`; the plugin validates the envelope and forwards the extra keys verbatim.
- **`CmcRelationship.localCollectorStreamId`** — the patient's own system-channel stream for a
  relationship (`<scope>:collectors:<peerSlug>`), derived like `localChatStreamId` from the grant's
  permissions (or the remote collectors stream's scope); null when no collectors anchor exists.

## [2.0.0] - 2026-09-11

### BREAKING
- **`HDSItemDef.eventTemplate()` now refuses to guess which variation you meant.** For an itemDef
  declaring `variations.eventType` the option **is** the stored value's meaning: `mass/kg` vs
  `mass/lb` is the difference between 75 kg and 75 lb. It previously returned `eventTypes[0]`
  whatever the caller intended, so a weight entered in pounds was stored as kilograms with nothing
  failing anywhere, and a consumer deriving BMI later read a number wrong by a factor that looks
  plausible enough to go unnoticed. Fixes
  [#13](https://github.com/healthdatasafe/hds-lib-js/issues/13), the long-standing
  `// TODO handle variations`.

  ```js
  itemDef.eventTemplate()                          // throws, naming the options
  itemDef.eventTemplate({ eventType: 'mass/lb' })  // explicit, validated
  ```

  **Who is affected:** only callers that template one of the four items declaring variations
  (`body-weight`, `body-height`, `body-blood-serum-glucose-fasting`, `profile-avatar`). Plain items
  are unchanged and still work with a bare call. A mismatched `eventType` on a plain item, and an
  `eventType` outside the declared options on a variation item, are both rejected rather than
  ignored.

  **Deliberately not resolved from `unitSystem` here.** That would couple this primitive to ambient
  settings state and return a different unit for the same itemDef depending on whether an app had
  hooked its settings, which is a quieter version of the same bug. Callers wanting the user's
  preference resolve it themselves (`HDSModelPreferred` already does exactly that on the read path)
  and pass the result in.

  Gate: `tsc` clean, `eslint` clean, **600 tests passing** (595 before, one rewritten to the new contract, six added).

## [1.6.0] - 2026-09-02

### Changed
- **`pryv` 3.10.0 → 3.11.0 and `@pryv/cmc` 3.10.0 → 3.11.0.** Surfaces the new
  **`MfaRequiredError.method`** field to consumers through the re-exported `pryv`: when the platform
  signals MFA at login it now also reports which factor to prompt for — `'totp'` (an
  authenticator-app code) or `'sms'`. Apps can branch on `err.method` to render the right prompt
  instead of assuming SMS.

  **Back-compatible.** The field is `undefined` against a core that does not send `mfaMethod`, so
  existing `MfaRequiredError` handling is unaffected and no consumer is required to change. Verified
  both ways through the `hds-lib` re-export (`.method === 'totp'` when sent, `undefined` when
  omitted).

  Needed by the account app's TOTP enrolment + method-aware challenge work, since open-pryv.io
  `2.0.0-rc.14` ships server-side TOTP enabled by default. Minor rather than patch because it adds
  a capability to the consumer-facing surface. Plan 95 §C.

  Gate: `tsc` clean, `eslint` clean, **595 tests passing**, webpack bundle compiled.

### Fixed
- **Cleared all 15 npm advisories in the build/test chain (10 of them high) — now 0.** These were
  pre-existing and unrelated to the pryv bump (main's lockfile at pryv 3.10.0 reported the identical
  set; neither `pryv` nor `@pryv/cmc` appeared in the audit). Dev-only, so nothing shipped to
  consumers' runtime was ever affected — but this library is consumed by 14 repos, so a clean audit
  keeps their CI honest.

  Two passes of `npm audit fix` took 15 → 4 (lockfile-only: `brace-expansion`, `flatted`,
  `js-yaml`, `minimatch`, `picomatch`, `fast-uri`, `browserslist`, `socket.io-parser`, `ws`,
  `engine.io-client`, `terser-webpack-plugin`). The remaining 4 required majors:
  **`mocha` ^11.5.0 → ^12.0.0** (`diff`, `serialize-javascript`) and
  **`copy-webpack-plugin` ^13.0.0 → ^14.0.0** (`serialize-javascript`).

  Verified across the major bumps: `tsc` clean, `eslint` clean, webpack compiled, and **595 tests
  still passing — the same count as before**, so the mocha upgrade did not silently drop any.

## [1.5.0] - 2026-08-25

### Added
- **`onPreferredLocalesChange(listener)` — subscribe to preferred-locale changes**, returning an
  unsubscribe function. Also re-exported from `settings`.

  `localizeText()` reads module-level locale state at call time, so a consumer that had already
  rendered a string had no way to learn the locale changed underneath it — the strings only refreshed
  on a full page reload. That was the library half of `BUGS.md` **B-2026-07-10-1** (hds-webapp's live
  language switch left data-model / method-spec strings in the old language until reload).

  Listeners fire **only when the effective locale order actually changes**, so a redundant
  `setPreferredLocales` with the same result does not churn consumers; the new order is committed
  before listeners run, so `localizeText()` already agrees with the snapshot they receive; and a
  listener that throws is isolated so it cannot break the locale change for anyone else.

  Purely additive — `setPreferredLocales`' existing prepend-and-dedupe semantics are unchanged, so the
  plan-78 L1 precedence behaviour (an unstored profile must not clobber a legacy per-app locale) is
  untouched and still covered by `[HDSPL1]`–`[HDSPL3]`.

## [1.4.0] - 2026-08-07

### Added
- **`eventToShortText` renders `multi-select` content.** data-model 3.0.0 introduces array-valued items
  (`profile-ethnicity`, `fertility-tracking-method`). Their content is now rendered as the joined
  localized option labels ("White, Hispanic or Latino") instead of falling through to a generic
  formatter. Tolerates a scalar as well, so an event written before the item became multi-valued still
  renders its label rather than raw content.

## [1.3.6] - 2026-07-30

### Added
- **Re-export `@pryv/encryption` from hds-lib** as `encryption`
  ([hds-lib-js#12](https://github.com/healthdatasafe/hds-lib-js/issues/12)). Consumers reach the
  official client-side encryption add-on (`EventsCipher` + `Keyring`, WebCrypto, zero runtime deps)
  through hds-lib — `import { encryption } from 'hds-lib'` → `encryption.EventsCipher` /
  `encryption.Keyring` — keeping version alignment with the embedded pryv ecosystem hds-lib's
  responsibility, so downstream apps need no direct `@pryv/encryption` dependency. Added
  `@pryv/encryption` 3.10.0 as a dependency. Lint + 585 tests + tsc build green.

## [1.3.5] - 2026-07-25

### Changed
- deps: pryv ecosystem 3.8.1/3.9.1 → **3.10.0** (`pryv`, `@pryv/cmc`, `@pryv/monitor`,
  `@pryv/socket.io`). The 3.10.0 release is purely additive (new `@pryv/encryption` client-side
  encryption, `pryv.SharedSecrets`, DPoP / RFC 9449 support, and an optional `accessType` on
  `@pryv/cmc` `createInvite`) — no breaking changes. Lint + 585 tests + webpack build green.

## [1.3.4] - 2026-07-20

### Added
- **`createInviteWithFormSpec` forwards `accessType` to the CMC request**
  ([hds-lib-js#11](https://github.com/healthdatasafe/hds-lib-js/issues/11)). The FormSpec invite
  path hand-builds the `request` object (bypassing `cmc.createInvite`) and dropped the opt-in
  `accessType: 'shared' | 'app'` param added in `@pryv/cmc` 3.9.1 — so callers could not request a
  delegable app-type data-grant (named, scope-minimised sub-accesses via `accesses.create`;
  see [open-pryv.io#107](https://github.com/pryv/open-pryv.io/issues/107)). `params.accessType` is
  now passed through; omitted → the plugin's `shared` default, unchanged. Tests `[CFS60]`/`[CFS61]`.

### Changed
- deps: `pryv` 3.8.0 → 3.8.1.

## [1.3.3] - 2026-07-16

### Fixed
- **`HDSProfile` no longer silently flips a legacy user's language to English (L1, plan 78).** The profile
  applied its `preferredLocales` to the localizer on *every* load, even when nothing was stored — and since
  `setPreferredLocales` prepends and consumers hook `HDSProfile` *after* `HDSSettings`, that default landed
  last and won. A user who had picked Français in the old per-app selector (stored in `HDSSettings`; profile
  empty) rendered English on next load. The side effect is now gated on `isStored('preferredLocales')`,
  mirroring `resolveAccountPreference`: the profile asserts a locale only when the user explicitly stored an
  account-level one; otherwise the per-app / browser value stands. Regression tests in
  `tests/HDSProfileLocale.test.js` (`[HDSPL1]`/`[HDSPL3]` fail without the fix).
- **A failed `HDSProfile.reload()` no longer un-stores account values (P1, plan 78).** `load()` reset
  `_values`/`_cache` to defaults *before* the fetch, so a transient network error dropped displayName and
  preferences to defaults (and `isStored` → false). It now builds into locals and swaps them in only after a
  successful fetch; a failed reload keeps the last good values. Test `[HDSPP1]`.

## [1.3.2] - 2026-07-16

### Changed
- **`loadModelDataByStreamIdEventTypes` now validates an item's eventType shape**, matching
  `data-model`'s own loader (`src/items.js`). An item carries EITHER a single `eventType` OR a
  `variations.eventType` set, never both. The index checked `eventType` first, which **silently ignored
  `variations`** when both were present and threw a bare `TypeError` when an item had neither. It now checks
  `variations` first, **throws a clear error on the mixed shape** (`… mixes eventType and variations.eventType`)
  and on the empty shape (`… has neither eventType nor variations.eventType`).
  - **No effect on a valid published pack** — every item already has exactly one shape (schema-enforced), so
    this only hardens against malformed or `HDSModel-Overload`-injected items. Surfaced by the 2026-07-16
    review of the 1.3.1 fix. Consumers need not redeploy for this; they pick it up on their next natural bump.
  - Adds `[ALIC]`/`[ALID]` test coverage, including the real `fertility-hormone-lh` differing-eventType
    deprecation case that previously had only indirect (live-pack) coverage.

## [1.3.1] - 2026-07-15

### Fixed
- **`model.itemsDefs` no longer throws on a model that renames an item key**
  ([site-agents#3](https://github.com/healthdatasafe/site-agents/issues/3)). The
  `streamId:eventType` index rejected *any* duplicate pair, including a **deprecated
  rename-alias** and its active replacement — which is exactly the shape `data-model`
  publishes to keep a key rename non-breaking. When `data-model` 2.0.0 shipped four such
  aliases, `initHDSModel()` still resolved but the *first* access to `itemsDefs` threw
  `Duplicate streamId + eventType "…"`, taking `forKey()` and
  `streams.getNecessaryListForItems()` with it. Affected 1.2.8 and 1.3.0, node and browser.
  - **Now:** the **active** item owns the pair regardless of load order; the deprecated
    alias stays resolvable via `forKey()` and hidden from `getAllActive()`, and `forEvent()`
    always returns the active item. This matches the loader in `data-model` (`src/items.js`).
  - **Still an error**, because both are genuinely ambiguous: two *active* items on one
    pair, and two *deprecated* items on one pair with no active owner.
  - **No consumer change needed** — upgrading is enough. Apps pinning the old key
    (`forKey('fertility-hormone-fsh')`) keep working; that is what the alias is for.
- **`[MODSB]`** asserted a hardcoded `demo-datasets.datasafe.dev` endpoint while the default
  registry moved to production in 1.2.4, so it resolved `datasets.datasafe.dev` and failed.
  It now asserts the resolution *rule* against service-info `assets.datasets`, so it no
  longer breaks when deployment config moves. Test-only.

## [1.3.0] - 2026-07-15

### Added
- **`HDSProfile` now carries account-level preferences** — `preferredLocales`, `timezone`,
  `dateFormat`, `unitSystem` (plan 78 §C 7.1b). They live on the account's own
  `profile-preferences` stream and reuse the existing `settings/*` event types, so **no
  data-model change or redeploy is required**.
  - **Why:** `HDSSettings` binds to an app's `baseStream`, so every app gets a private copy
    (hds-webapp → `applications/app-client-dr-form`, doctor-dashboard → `applications/app-dr-hds`)
    and the values never interoperated. Preferences the whole ecosystem should agree on now live
    at account level, where the account app can own them.
  - `theme` deliberately **stays** on `HDSSettings` — it is legitimately per-app.
  - These 4 fields default to a usable value (`['en']`, `Europe/Zurich`, `DD.MM.YYYY`, `metric`)
    rather than `null`, with the same browser inference as `HDSSettings` (`navigator.language`,
    `Intl` timezone), so callers never null-guard formatting. `HDSProfile.set('preferredLocales', …)`
    applies the `setPreferredLocales` localizer side effect, as `HDSSettings` does.
  - `readFromConnection` deliberately applies **no** browser inference — it reads someone else's
    profile, where inferring locale/timezone from the local browser would be wrong.

### Fixed
- `readFromConnection` used a `value === null` test to decide "field not yet seen", which silently
  skipped any field with a non-null default. Now tracked with an explicit `Set`.

### Note for consumers
- `HDSSettings` still exposes these 4 keys; nothing is removed yet. Migrating hds-webapp and
  doctor-dashboard to read them from `HDSProfile` — and deciding the fate of values already written
  to the per-app streams — is tracked in plan 78 §C 7.1b.

## [1.2.8] - 2026-07-11

### Changed
- Bump `@pryv/cmc` `1.1.1 → 3.9.0` (aligns with the version the live account app already
  runs; `cmc` is re-exported unchanged from `patchedPryv`). 3.9.0 renamed the collector-side
  `requestScopeUpdate(conn, …)` to `proposeScopeUpdate` and reused the old name for a browser
  hand-off helper; hds-lib itself calls neither. `accept/refuseScopeUpdate` and
  `accept/refuseInvite` signatures are unchanged. `tsc` + full test suite (558) + webpack all green.

## [1.2.7] - 2026-07-06

### Changed
- Bump `pryv`, `@pryv/monitor`, `@pryv/socket.io` to `^3.8.0` (auth-completion now accepts
  the lowercase `pryvKey`/`pryvPoll` params alongside the legacy form; `@pryv/socket.io` +
  `utils` TypeScript declaration fixes). `@pryv/cmc` unchanged (`1.1.1`, separate track).

## [1.2.6] - 2026-07-06

### Fixed
- `eventToShortText`: blood-pressure events (`blood-pressure/mmhg-bpm`) now render as
  `120/80` (or `120/80 ♥72` when a pulse is present) instead of a single bare number.
  The composite's fields are numeric, so the generic composite/object formatters had
  reduced the reading to its first value. Formatting is eventType-driven, so it works
  with or without the `body-blood-pressure` itemDef loaded (data-model#19 §4 / Plan 77).
  Tests: `[EST23]`, `[EST23b]`.

### Fixed
- `appTemplates.Contact.initStreamCache` now marks granted permission roots as
  accessible even when the stream does not exist yet on the account. Item
  streams are auto-created on first entry — after the cache is built — so
  first-ever entries were invisible in consumer apps (webapp chat/diary flow)
  until the next contact rebuild.

## [1.2.4] - 2026-07-02

### Changed
- Default `serviceInfoUrl` now points at **production** (`https://reg.api.datasafe.dev/service/info`);
  it was the demo platform, left over from pre-production (`// todo change when in production`).
  All shipped apps set the URL explicitly, so this only affects consumers relying on the
  default (e.g. CLI tooling). Target demo/local explicitly via `settings.setServiceInfoURL()`
  or `new HDSService(url)`.

## [1.2.3] - 2026-06-22

### Fixed — medication/basic nested intake (B-2026-06-12-1)
- `eventToShortText`: the `medication/basic` formatter now reads dose fields
  from a nested `intake` sub-object (`{ name, intake: { doseValue, doseUnit, route } }`),
  matching the corrected data-model shape, while still falling back to the
  legacy flat layout (`{ name, doseValue, doseUnit, route }`) so previously
  stored events keep rendering. Test EST18b added.

### Documentation
- `AGENTS.md`: lead with the itemDef-first **provision → write → read** consumer
  rule. Derive streams from the model — `toolkit.StreamsAutoCreate.ensureExistsForItems`
  (provision), `itemsDefs.forKey(key).eventTemplate()` (write), `getNecessaryListForItems`
  for the read filter — never hand-maintain a stream tree. Documents the
  `initHDSModel({ overload })` custom-itemDef path. Docs only; no API change (2026-06-19).

## [1.2.2] - 2026-06-21

### Fixed — CMC chat addressing (B-2026-06-18-3)

- `Contact.aggregateCmc` now derives each relationship's `localChatStreamId`
  from the server-granted `:chats:` `contribute` permission (falling back to the
  remote chat stream's scope), instead of assuming a generic
  `:_cmc:apps:hds-patient` scope that the CMC plugin never provisions. Patient
  chat sends previously failed with `unknown-referenced-resource` because the
  target stream didn't exist.
- `Contact.chatEventInfos` now classifies a chat event by its plugin-stamped
  `content.from` (delivered/incoming) vs. its absence (own outgoing), since each
  relationship keeps a single conversation stream holding both directions.

## [1.2.1] - 2026-06-19

### Changed — pryv ecosystem bumped to 3.7.1

`pryv` `^3.6.0 → ^3.7.1`, and `@pryv/monitor` + `@pryv/socket.io` `^3.5.0 → ^3.7.1`
(latest published). Aligns hds-lib with the open-pryv.io 2.0.0-rc.4 prod cores
(Plan 78 — USA/AWS region core) and the bridge repos, which already track
pryv 3.7.1. No source changes; dependency bump only.

## [1.2.0] - 2026-06-16

> **Plan 71 (questionnaire request/answer event pair) — Questionnaire appTemplate + CollectorRequest.questionnaires packing + write helpers + coverage check.** Released alongside data-model v1.10.0 (eventType pair) and hds-forms-js v0.11.0 (renderer + builder + helpers).

### Added (Plan 71 C1 — Questionnaire appTemplate)
- New `Questionnaire` class in `ts/appTemplates/Questionnaire.ts` — sibling to `CollectorRequest`, reusable across requests. API: `addQuestion(key, def)` with Pryv path-grammar enforcement on keys + scope/subField/answer-entry validation; `toRequestEventContent()`; `static fromRequestEvent(event)`; `static buildAnswerEvent(requestEventId, answers, knownKeys?)` composes `content` + `clientData.related.<eventId>: true` mirror per Pryv §7.
- Interfaces: `QuestionScope`, `QuestionSubField`, `QuestionDef`, `AnswerStatus`, `AnswerEntry`, `QuestionnaireRequestContent`, `QuestionnaireAnswerContent` exported from `appTemplates`.
- `pryv` dep bumped `^3.5.0 → ^3.6.0` (npm 2026-06-11). Required by `prefillQuestionnaire`'s `Connection#getLatestByContent` use in hds-forms-js.

### Added (Plan 71 C6a — CollectorRequest packs Questionnaires, Option B)
- `CollectorRequest` gains `addQuestionnaire(q | content)`, `get questionnaires`, `getQuestionnaire(i)`, `removeQuestionnaire(i)`. `setContent` reads optional `content.questionnaires` (rejects non-array); the content getter emits the field only when non-empty. Full roundtrip through serialization. Coexists with sections + customFields + permissions + existingStreamRefs.

### Added (Plan 71 C6b + E1 — questionnaire write helpers)
- `Questionnaire.makeRequestEvent(content, streamIds, time?)` materializes a bundled questionnaire content into a ready-to-write `questionnaire/request-v1` event payload. Re-validates content via the canonical Questionnaire roundtrip.
- `Questionnaire.writeBundled(connection, request, streamIds, opts?)` batches one `events.create` per bundled questionnaire via `connection.api()`. Returns the Pryv batch result. 0-questionnaire case skips the API call.

### Added (Plan 71 Phase G — Questionnaire coverage check)
- `appTemplates.checkQuestionnaireCoverage(q, request) → QuestionnaireCoverageReport` — verifies that a CollectorRequest's permissions cover every stream referenced by a Questionnaire's items. Reports per-question coverage (covered / missing / unknown-item), aggregates `unknownItems`, and computes the minimal `proposedPermissions` to add (via the same `authorizations.forItemKeys` path that `CollectorRequest.buildPermissions` uses). Accepts either `Questionnaire` instances or raw content for both sides.
- `CollectorRequest#checkQuestionnaireCoverage(q)` — convenience wrapper around the standalone helper, read-only.
- `CollectorRequest#applyQuestionnaireCoverage(q)` — mutator that adds the missing permissions to the request in place and returns the same report. Useful when building an embedded questionnaire in a UI: "Add 3 missing permissions to your request?" → click → done.
- New types exported from `appTemplates`: `QuestionCoverage`, `QuestionnaireCoverageReport`, `RequestCoverageLike`.

### Tests
- 539 → 552 passing total (+32 questionnaire cases across `[QST-CTOR]`, `[QST-VAL]`, `[QST-SER]`, `[QST-ANS]`, `[QST-WRB]`, `[APRQS]`, `[APRQC]`, `[CMQT]`).

## [1.1.2] - 2026-06-10

### Fixed — ajv "unknown format" console noise on import

`ts/appTemplates/loader.ts` compiled `appTemplate.schema.json` with an ajv
instance that never registered the `uri` format used by `license.url`, so
every import of `hds-lib` printed `unknown format "uri" ignored in schema
at path "#/properties/url"` to the console. The format is now registered
with a scheme-prefixed-URI regex. Side effect: `license.url` values are now
actually validated (previously the format was silently ignored).

## [1.1.1] - 2026-06-02

### Fixed — `pryv.connectFromKey` type declaration

`pryv@3.5.0` ships `connectFromKey` at runtime (`src/index.js` + `Service.js`) but the corresponding declaration is missing from `pryv/src/index.d.ts`. Without a fix, every consumer using `import { pryv } from 'hds-lib'` and calling the documented `pryv.connectFromKey(state.key, serviceInfoUrl)` migration helper fails to typecheck. Added a local augmentation in `ts/patchedPryv.ts` that extends the re-exported `pryv` type with `connectFromKey`. Upstream tracking pending — will remove once `pryv@3.5.x` lands the type.

## [1.1.0] - 2026-06-02

### Changed — pryv ecosystem bumped to 3.5.0

- `pryv`, `@pryv/monitor`, `@pryv/socket.io` all moved `3.4.1` → `^3.5.0` in lockstep.
- `@pryv/cmc` unchanged at `1.1.1` (independent track).
- Consumer-visible behavior change inherited from `pryv@3.5.0`: `onStateChange(AUTHORIZED)` no longer carries `state.apiEndpoint` / `state.username` / `state.token` on the **fresh** auth-flow path (cookie-autologin AUTHORIZED is unchanged). Callers must use the new `pryv.connectFromKey(state.key, serviceInfoUrl)` helper. See macroPryv plan 83 + `_macro/_plans/69-auth-flow-key-migration-and-success-screen-atwork/` for the full migration recipe.
- hds-lib's own source has no references to `state.apiEndpoint`/`state.username`/`state.token` (audited). The library re-exports `pryv` as-is, so the narrowed surface flows through to consumers via `import { pryv } from 'hds-lib'`.

## [1.0.2] - 2026-06-01

### Changed — `cmcAppScope.ensureAppScope` no-subPath path is now a no-op

The CMC plugin's `cmcAccessProvisionAppScopeHook` (deployed open-pryv.io demo + prod 2026-05-26, plan-61) auto-provisions `:_cmc:apps:<appCode>` on `accesses.create` / `accesses.update` whenever the access references a matching permission. So `ensureAppScope(conn, appCode)` (no `subPath`) no longer needs to call `streams.create` — it returns the leaf id directly. The sub-scope path (`ensureAppScope(conn, appCode, subPath)`) is unchanged. Public API is unchanged. Verification trace: `_plans/_TEMP/_done/cmc-per-app-lazy-provision-2026-06-01.md`.

### Added (plan 53 phase A — `HDSModelStreams.isContext()` helper)
- `HDSModelStreams#isContext(streamId): boolean` — returns `true` iff the stream's data-model definition carries `role: 'context'` (the D3 descendant-streamId marker flag introduced in `@hds/data-model` Plan 53 Phase A). Unknown streamIds return `false` (no throw).
- Use this to elide / mute / re-render context streams as metadata in settings trees, form-section renderers, and dashboards rather than as data-bearing buckets. Runtime resolution (`itemsDefs.forEvent` walk-up) is unaffected.
- Tests: `[CTXR-P/Q/R/S]` in `tests/contextResolution.test.js`. Validates against the locally-built `data-model/dist/pack.json` so the flag is sourced from real YAML.

## [1.0.0] - 2026-05-27

### Plan 61 Phase C — legacy collector code deleted

API surface frozen: no more `Collector` / `CollectorClient` / `CollectorInvite` classes, no `AppManagingAccount.createCollector` / `getCollectors` / `getCollectorById`, no `AppClientAccount.handleIncomingRequest` / `getCollectorClients` / `getContacts`, and `Contact` is CMC-only. The CMC path (`@pryv/cmc` + the `cmc*` helpers in this lib — `cmcFormSpec`, `cmcAppScope`, `cmcConstants`) is the only supported flow for doctor-side forms and patient-side relationships.

`CollectorRequest` survives as a pure editor-state class consumed by `hds-forms-js`'s FormBuilder UI (locked via plan 61 Path B).

### BREAKING

- **Deleted classes:** `Collector`, `CollectorClient`, `CollectorInvite`.
- **Deleted from `Contact`:** `sources`, `collectorClients`, `invites` fields + their `addSource`/`addCollectorClient`/`addInvite` methods. Deleted getters: `primaryCollectorClient`, `incomingCollectorClients`, `isPending`, `hasPendingUpdate`, `pendingUpdateClients`, `pendingCollectorClient`, `acceptPendingInvite`, `refusePendingInvite`, `formSections`, `chatStreams`, `chatPost`, `collectorSources`, `bridgeSources`. Deleted static methods: `Contact.groupByContact`, `Contact.sourceFromAccess`. The `accessObjects` field is kept (used by `initStreamCache` + `eventIsAccessible` + `eventIsFromContact`, populated by `Contact.aggregateCmc`).
- **Rewritten `Contact` getters (CMC-only):** `status` (derived from `cmcRelationships[].acceptedAt`), `hasChat` (from `cmcRelationships[].features.chat`), `appStreamIds` (distinct `appCode` set), `allPermissions` (alias for `cmcAllPermissions`), `isActive`, `accessIds`.
- **Deleted from `AppManagingAccount`:** `createCollector`, `createCollectorUnitialized`, `getCollectors`, `getCollectorById`, `getContacts`. Class is now a thin `Application` subclass.
- **Deleted from `AppClientAccount`:** `handleIncomingRequest`, `getCollectorClientByKey`, `getCollectorClients`, `getContacts`. Class is now a thin `Application` subclass.
- **Deleted from `interfaces.ts`:** `ContactSource`, `ContactSourceType`, `ChatStreams`, `AccessUpdateAction`, `AccessUpdateRequestContent`, `AccessUpdateRequest`. `Permission`, `RequestSectionType`, `CollectorSectionInterface` are kept.
- **Deleted from `appTemplates` re-exports:** `Collector`, `CollectorClient`, `CollectorInvite`, `ContactInvite`, `AccessUpdateRequest*`.
- **`collectItemLabels(itemKey, contacts)`** now walks `contact.cmcRelationships[].hdsFormSpec.sections` instead of legacy `CollectorClient.getSections()`.

### Migration

Callers can pin to `github:healthdatasafe/hds-lib-js#0fedc1d` (the last pre-1.0 commit) until ported to the CMC API. `bridge-redcap` is frozen on this pin pending its own port — see [`_macro/bridge-redcap/CLAUDE.md`](../../bridge-redcap/CLAUDE.md) for the port checklist.

For the doctor-side form-storage migration, see `doctor-dashboard/app/formSpecAdapter.ts` (CollectorRequest ↔ FormSpec translators) and `doctor-dashboard/app/cmcDoctor.ts` (`saveFormSpec` / `listInviteRecordsFor` / etc.) for the reference port.

### Removed

- **Plan-45 system-feature types + resolver (dormant).** Deleted `ts/appTemplates/systemFeatureTypes.ts` along with `HDSSystemAlertDef`, `HDSSystemAckDef`, `HDSSystemFeature`, `SystemMessageType`, `SystemFeatureResolution` and the `resolveStreamSystemFeature` / `resolveStreamSystemFeatureDetailed` helpers. The account-level `app-system-out` / `app-system-in` stream pair was superseded by the **CMC per-collector channel** (`:_cmc:apps:<app-code>:[<path>:]collectors:<counterparty-slug>`) carrying `notification/alert-cmc`, `notification/ack-cmc`, `consent/scope-request-cmc`, `consent/scope-update-cmc`. The mode-3 `existingStreamRefs[]` mechanism on `CollectorRequest` stays — generic, can reference any pre-existing stream. Data-model layer (`message/system-alert` + `message/system-ack` eventType registrations) left intact so legacy data stays valid. See `_macro/_plans/64-on-the-go-app-testing-atwork/PLAN.md` Phase A.

## [0.11.0] - 2026-05-14

### Plan 58 — `pryv@3.1.0` + `accesses.update` rollout

Bumps `pryv` 3.0.4 → 3.1.0 (matching `@pryv/monitor` and `@pryv/socket.io`). Collapses the Plan 27 "delete-then-create" access-update workaround into a single in-place `accesses.update` call. **Hard-requires a pryv core supporting `accesses.update`** (Plan 66 — deployed to `demo.datasafe.dev` 2026-05-13 and `api.datasafe.dev` 2026-05-14). External self-hosted Pryv.io cores on older versions will receive raw `410` on update calls — caller's responsibility.

### Wire-format change (composite access ids)

After Plan 66, once an access has been updated, its `id` serialises as composite `<base>:<serial>` (`abc:1`, `abc:2`, …). Never-updated accesses still serialise as bare cuids — backward-compatible read path. Equality comparisons against `access.id` must canonicalise via base extraction; see `Contact.eventIsFromContact` for the in-lib example.

### Changed

- **`bridgeAccess.getOrCreateAccess` (Phase 4b)** — `updateIfDifferent && !permissionsMatch` now calls `connection.updateAccess(existing.id, …)` instead of recreating the access. Preserves `apiEndpoint` + `token`. `BridgeAccessResult` exposes `updated: boolean` in place of `recreated`. On `StaleAccessIdError`, refetches and retries once before propagating.
- **`CollectorClient.acceptUpdate` (Phase 4c)** — replaces the delete+create branch with a single `accesses.update`. The `response/collector-v1` `update-accept` event written to the doctor's inbox no longer carries `apiEndpoint`. Same one-retry-budget on `StaleAccessIdError`.
- **`Collector.checkInbox` (Phase 4d)** — `update-accept` events are now read as ack-only. Opportunistically migrates legacy events carrying `apiEndpoint` via `events.update` (drops the field). Idempotent; non-fatal on write failure.
- **`Contact.eventIsFromContact` (Phase 4f)** — base-aware equality via `parseAccessRef(x).base`. An event with bare `modifiedBy: "abc"` now matches an access with composite `id: "abc:3"` (and vice versa). Legacy `previousAccessIds` chain check is also base-aware.
- **`CollectorInvite.checkAndGetAccessInfo` (Phase 4a)** — drops the manual `#accessInfo` short-circuit and the `forceRefresh` parameter. Delegates to pryv@3.1.0's `Connection.accessInfo()` cache. The `invalid-access-token` → `revokeInvite` side-effect is preserved.
- **Defensive: strip non-canonical permission fields before `accesses.update`** — Plan 66's server schema is strict on update (rejects `defaultName` / `name` extras present in `accesses.checkApp` responses). `bridgeAccess.ts` strips these before sending.

### Preserved (historical-data read compatibility)

- **`previousAccessIds` chain** — new code never writes `clientData.hdsCollectorClient.previousAccessIds` / `clientData.previousAccessIds`. Existing chains stay intact so `Contact.eventIsFromContact` continues to attribute events authored by ancestor (pre-recreate) accesses.
- **Legacy `response/collector-v1` events** carrying `apiEndpoint` (Plan 27-era) are read as ack-only + opportunistically rewritten — see Phase 4d.

### Notes for consumers

- `Connection.accessInfo()` cache is **per-`Connection` instance**, not per-apiEndpoint. Server-side handlers that build a fresh `Connection` per request gain nothing.
- `Connection.updateAccess(id, changes)` translates server-side `409 stale-resource` into a typed `StaleAccessIdError` (exported on the top-level pryv namespace). No auto-retry — callers refetch + reapply.

## [0.10.1] - 2026-05-01

### Fixed
- **`eventToShortText` / `formatDatasource`** — generalized so newly added datasource-search items (`treatment/coded-v1` with `regimen`, `procedure/coded-v1` with `procedure`) produce a clean human label instead of a raw JSON dump. The function now resolves the coded value across known shapes (`drug` / `regimen` / `procedure`) and falls back to the first object property carrying a `label`. Appends `×count` when count > 1, the first 1–2 `findings[].label` entries (procedure), and a truncated `notes` string. Existing medication intake (`doseValue` + `doseUnit` + `route`) handling preserved; all 50 existing tests still pass.

## [0.10.0] - 2026-04-30

### Added (plan 46 — context-via-substream resolution + new public API)
- **`HDSModelItemsDefs.forEvent()`** — when no direct `(streamId, eventType)` match is found across `event.streamIds`, falls back to walking parents from `event.streamIds[0]` looking for a registered itemDef with the matching eventType. Closest ancestor wins. Lets a single itemDef registered at e.g. `treatment` resolve events placed at `treatment-fertility`, `treatment-oncology`, … without per-domain item definitions. Reuses the existing `streams.getParentsIds` chain helper consumed by `HDSModelAuthorizations`.
- **`HDSItemDef.eventTemplate({ context })`** — optional `context` streamId per Plan 46 §2.1 (D3). Validates context is `itemDef.streamId` or a descendant; emits length-1 `streamIds: [context ?? streamId]`. Throws on context outside the itemDef's subtree.
- **`HDSItemDef` constructor takes optional `model: HDSModel`** — used by `eventTemplate` to validate descendant streamIds via `model.streams.getParentsIds`. Backward-compatible: callers that build `HDSItemDef` directly without the model still work; they just can't use the `context` option.
- **`HDSModel.loadFromObject(data, overload?)`** — loads model from an in-memory object, skipping `fetch`. Useful for tests, embedded apps, or environments where `fetch` can't reach the model URL (e.g. Node's `fetch` does not yet implement `file://`). `load()` is reimplemented in terms of `loadFromObject`.

### Notes
- D3's walk-up is the third application of the same closest-ancestor algorithm in this lib: Plan 45's `resolveStream.ts` (account-level `clientData` lookup) and `HDSModelAuthorizations` (parent-covers-child de-dup) are the existing precedents. D3 applies the algorithm at the data-model itemDef layer.
- 11 new `[CTXR]` tests in `tests/contextResolution.test.js` exercising the resolution + creation paths plus the legacy multi-streamId case.

## [0.9.1] - 2026-04-28

### Fixed — `CollectorRequestSection` round-trip for `customFieldKeys[]`

`CollectorRequestSection` lacked a `customFieldKeys` field, so the section's reference into `request.customFields[]` was lost on serialize/deserialize. Added private `#customFieldKeys` plus public `customFieldKeys` getter, `setCustomFieldKeys(keys)` and `addCustomFieldKey(key)` setters, parsing in `setContent()` and serialization in `getData()`. Discovered during Phase 6 mcp-chrome smoke test — a template uploaded via `loadTemplate()` had its custom fields surfaced on the request but the per-section pointers dropped.

## [0.9.0] - 2026-04-28

### Added — custom fields & template loader (45-custom-fields-appTemplates Phase 3 + 3.5)

#### Type definitions
- `ts/appTemplates/customFieldTypes.ts` — `HDSCustomField`, `HDSCustomFieldDef`,
  `CustomFieldEventType` (`note/txt | note/html | count/generic | date/iso-8601 | activity/plain`),
  `EmptyDef`, `isEmptyDef()` predicate.
- `ts/appTemplates/systemFeatureTypes.ts` — `HDSSystemFeature`, `HDSSystemAlertDef`,
  `HDSSystemAckDef`, `SystemMessageType`.
- `ts/appTemplates/templateTypes.ts` — `AppTemplate`, `AppTemplateSection`,
  `CustomFieldDeclaration`, `ExistingStreamRef` (canonical home), `StreamPermission`.

#### Resolver helpers (`ts/appTemplates/resolveStream.ts`)
- `resolveStreamCustomField(streamTreeOrMap, streamId, eventType): HDSCustomFieldDef | null`
- `resolveStreamCustomFieldDetailed(...): { kind: 'def' | 'optOut' | 'none', def? }`
- `resolveStreamSystemFeature(...) / resolveStreamSystemFeatureDetailed(...)` — same for `hdsSystemFeature[messageType]`.
- `streamCustomFieldToVirtualItem(...) → VirtualItemDef | null` — convenience for the form engine.
- `customFieldDeclarationToVirtualItem(decl) → VirtualItemDef` — compose-time conversion (no streamTree).
- `buildStreamMap(streamTree)` — pre-built id→stream map for repeated lookups.
- `VirtualItemDef.eventTemplate()` returns `{ streamIds, type }` so the result slots into
  hds-forms-js's `formDataToActions` / `prefillFromEvents` pipeline directly.

Inheritance: parent-chain walk, empty `{}` def = explicit opt-out, missing = keep walking,
root reached = `none` (per design spec §2.4).

#### Template loader (`ts/appTemplates/loader.ts`)
- `loadTemplate(json) → AppTemplate` — Ajv schema validation + cross-field rules
  (sandbox prefix, def self-identification, key/streamId suffix consistency,
  section refs, mode-2/mode-3 collision).
- `loadTemplateFromUrl(url)` — fetch + load.
- Type guards: `isCustomFieldDeclaration`, `isExistingStreamRef`.
- `ts/appTemplates/schemas/appTemplate.schema.json` — JSON-Schema draft-07 covering
  the full template shape.

#### `CollectorRequest` (`ts/appTemplates/CollectorRequest.ts`)
- New top-level field `customFields: CustomFieldDeclaration[]` (Plan 45 §2.9 mode-2).
- `addCustomField(cf)` validates eventType, def.version, sandbox prefix
  (`streamId.startsWith(def.templateId + '-')`).
- `content` getter serializes `customFields[]` when non-empty.
- `setContent` parses `customFields[]` from incoming content.

#### `CollectorClient.accept()`
- New Mode-2 provisioning block: for each `customFields[i]`, creates the
  `${templateId}-custom` parent (idempotent on `item-already-exists`) plus the
  per-field child stream carrying `clientData.hdsCustomField[<eventType>] = def`.
  Appends `contribute` permission to the granted access. Sandbox prefix
  re-checked (defence in depth).

#### Documentation (Phase 3.5)
- `ts/appTemplates/CUSTOM-FIELDS-AND-SYSTEM.md` — canonical developer/agent
  reference covering both halves end-to-end (12 sections: conceptual overview,
  `clientData.hdsCustomField` schema with worked example, `clientData.hdsSystemFeature`
  schema, parent-chain inheritance, validator behaviour, naming convention is
  soft, helper API, three stream-reference modes, bridge/export discoverability,
  no-promotion principle, failure modes, cross-references).
- `AGENTS.md` — cross-link to the new doc.

#### Tests
- `tests/resolveStream.test.js` — 17 tests (parent-chain walk, opt-out semantics,
  StreamMap optimization, system-feature resolution, virtual-item conversion).
- `tests/loader.test.js` — 18 tests (Ajv shape validation, all six cross-field rules,
  type guards).
- `tests/apptemplatesRequest.test.js` — +8 customFields tests (parse, serialize,
  sandbox enforcement, eventType validation, round-trip).

**Net: 43 new tests, all passing. 1 pre-existing failure unchanged.**

#### Form-engine alignment
- `VirtualItemDef.data.type` uses form-engine type names (`'text' | 'select' | 'number' | 'date'`)
  so the result is directly consumable by `<HDSFormField>`.
- `data.options` reshaped to `Array<{ value, label: { en } }>` matching `<Select>`.

#### Public surface (`ts/appTemplates/appTemplates.ts`)
Added barrel exports: `isEmptyDef`, `loadTemplate`, `loadTemplateFromUrl`,
`isCustomFieldDeclaration`, `isExistingStreamRef`, `buildStreamMap`,
`resolveStreamCustomField{Detailed}`, `resolveStreamSystemFeature{Detailed}`,
`streamCustomFieldToVirtualItem`, `customFieldDeclarationToVirtualItem`,
plus all new types.

### Dependencies
- Added `ajv ^8.20.0` for template JSON validation.

### Build
- `tsconfig.json` — `resolveJsonModule: true` for the schema import.

## [0.8.0] - 2026-04-28

### Added — Plan 45 Phase 3a (system stream MVP slice)

#### `CollectorRequest` (`ts/appTemplates/CollectorRequest.ts`)
- New top-level field `existingStreamRefs[]` (Plan 45 §2.9 mode-3): request access on pre-existing streams without provisioning. Each ref carries `{ streamId, permissions: ('read'|'manage'|'contribute')[], purpose? }`.
- New methods: `addExistingStreamRef(ref)` with input validation (rejects non-string streamId, empty permissions, unknown permission levels) and `existingStreamRefs` getter.
- `content` getter now serializes `existingStreamRefs[]` when non-empty (omitted otherwise — backwards-compatible).
- New exported type: `ExistingStreamRef`.

#### `CollectorClient` (`ts/appTemplates/CollectorClient.ts`)
- `accept()` now processes `requestData.existingStreamRefs[]` after the existing chat-stream block:
  1. **Bootstrap-provision** `app-system` / `app-system-out` / `app-system-in` streams if a ref points at the system pair and the streams don't exist yet. The new streams carry `clientData.hdsSystemFeature` declaring `message/system-alert` (on `out`) and `message/system-ack` (on `in`). Idempotent — `item-already-exists` errors from `streams.create` are tolerated.
  2. Append the requested permissions to the access being granted.
  3. Surface system-stream wiring on `responseContent.system = { streamOut?, streamIn? }` when `app-system-*` refs are present.

#### `CollectorInvite` (`ts/appTemplates/CollectorInvite.ts`)
- New properties: `hasSystem`, `systemSettings` (returns `{ streamOut?, streamIn? }`).
- New methods (mirroring `chatPost` / `chatEventInfos`):
  - `systemPostAlert({ level, title, body, ackRequired?, ackId? })` — posts a `message/system-alert` to `streamOut`. Auto-generates a UUID `ackId` when `ackRequired: true` and none supplied.
  - `systemPollAcks({ ackId?, limit? })` — fetches `message/system-ack` events from `streamIn`, optionally filtered by `ackId`. Returns events sorted ascending by creation time.
  - `systemEventInfos(event)` — identifies the source of a system event (`'me'`/`'user'`/`'unknown'`).

### Changed — `package.json.exports.import` → TS source (Plan 49)
- `exports[.].import` switched from `./js/index.js` (compiled JS) to `./ts/index.ts` (TS source). Added wildcard `./js/*` subpath export. `default` still points at compiled JS for non-Vite/CJS consumers.
- This brings hds-lib in line with `_claude-memory/conventions.md § Package exports: TS source for bundlers` and is the prerequisite for live cross-repo dev (the previous `js/index.js` import path created duplicate-singleton bugs when downstream libs like hds-forms-js re-imported `hds-lib` via `require()`). See `_plans/49-local-dev-dependency-graph-done/PLAN.md` for the full rationale.

### Notes
- The Plan-45 Phase 3a additions are the **MVP slice** of system-stream support. Full Phase 3 work (custom-fields helpers `resolveStreamCustomField` + `streamCustomFieldToVirtualItem`, the appTemplates loader with Ajv schema, sandbox-prefix enforcement) lands in a follow-up commit.
- Designed to be consumed by:
  - **`doctor-dashboard`** Phase 6a — operator UI calling `invite.systemPostAlert(...)` and `invite.systemPollAcks(...)`.
  - **`hds-webapp`** Phase 7a — patient-side inbox provisioning the `app-system/*` streams at boot (or relying on `CollectorClient`'s bootstrap fallback) and rendering alerts with an Acknowledge button that posts `message/system-ack`.
- Requires `data-model` ≥ 1.4.0 (the new `message/system-alert` + `message/system-ack` event types).
- See `_plans/45-custom-fields-appTemplates-paused/spec.md` for the locked design.

## [0.7.2] - 2026-04-28

### Added — runtime support for `deprecated: true` itemDefs (Plan 50)
- `HDSItemDef.isDeprecated` getter — `true` when the underlying itemDef has `deprecated: true` in pack.json (set in `data-model` ≥ 1.5.0).
- `HDSModel.itemsDefs.getAllActive()` — returns every itemDef except deprecated ones. Use this for any UI that lets a user create new data points (form builder item browsers, item picker sheets, the data-model browser default listing).
- `getAll()`, `forKey()`, `forEvent()` are unchanged: they still return deprecated items so existing events remain readable / renderable.

Tests: `[MDPX]` block in `tests/hdsModel.test.js` — covers the getter on the three currently-flagged items (`body-vulva-mucus-stretch`, `body-vulva-wetness-feeling`, `fertility-cycles-charted-count`), the contrast with non-deprecated items, and the `getAllActive` vs `getAll` invariant.

Contract documented in `data-model/AGENTS.md § "deprecated: true on items"`.

## [0.7.1] - 2026-04-28

### Changed — `package.json.exports.import` now points at TS source (Plan 49)
- `exports[.].import` switched from `./js/index.js` (compiled JS) to `./ts/index.ts` (TS source).
- Added wildcard subpath export `./js/*` (was already `./ts/*`) for completeness.
- `default` export still points at `./js/index.js` for non-Vite/CJS consumers.

**Why.** Vite resolves the `import` condition in dev mode. With `import` pointing at compiled JS, live edits to `ts/*.ts` weren't reflected in npm-linked consumers without rebuilding hds-lib-js. Pointing `import` at TS source enables true live cross-repo development. This also avoids the duplicate-singleton bug surfaced by Plan 45 (a downstream lib's pre-built bundle inlining a second copy of `hds-lib`'s `HDSModel`). Production builds and CJS consumers are unaffected (still hit `default`).

Brings `hds-lib` in line with `_claude-memory/conventions.md § Package exports: TS source for bundlers`. See `_plans/49-local-dev-dependency-graph-done/PLAN.md` for the full rationale.

## [0.7.0] - 2026-04-27

### Added — itemLabels (per-form label overrides) module
- `appTemplates.collectItemLabels(itemKey, contacts)` — gathers label overrides for an item across every active CollectorClient, attributing each entry to its source contact + form. Pure data layer; usable by any patient/diary surface, not just the form renderer.
- `appTemplates.collectItemLabelsFromSections(itemKey, sources, opts?)` — lower-level helper for callers that already have section objects.
- `appTemplates.getSectionItemLabels(section, itemKey)` — read labels for one item out of one section.
- New types: `ItemLabels`, `ItemCustomization`, `ItemLabelSource`, `ItemLabelsWithSource`, `CollectItemLabelsOptions` (mirror the `section.itemCustomizations[itemKey].labels` shape; previously duplicated as inline interfaces in hds-forms-js).
- Tests: `tests/itemLabels.test.js` (deduplication, requireLabels gating, options-map preservation, source attribution).

### Changed — eventToShortText handles slider items
- `eventToShortText` now formats `type: 'slider'` events using the item def's `slider.display` block (`multiplier`, `precision`, `suffix`). EQ VAS storing `0.73` now renders as `"73 /100"` everywhere events are summarised (diary card, timeline tooltips, etc.). Previously fell through to the generic number path and read `"0.73"`.

### Added
- `HDSModelOverload` — apps can extend the shared HDS data-model at init time with their own itemDefs, streams, eventTypes, settings, datasources, or appStreams, plus refine translations and default `repeatable` values.
  - `HDSModel.load(url, overload?)` — merges the overload (after policy validation) before freezing.
  - `initHDSModel({ overload })` — same hook on the singleton init.
  - `extractOverloadAsDefinitions(overload)` — converts an overload back into a `{ filepath: content }` map matching the layout under `data-model/data-model/definitions/`, so apps can dump their overload to disk and open a PR upstream. Browser-safe (no `fs`).
  - Forbidden mutations (changing `parentId` of an existing stream, `type`/schema of an existing eventType, `type`/`streamId`/`eventType` of an existing item, etc.) throw `HDSLibError` listing every violation.

## [0.5.0] - 2026-04-02

### Added
- `Contact.incomingCollectorClients` getter — filter CollectorClients by Incoming status
- `Contact.displayStatus` mapping: Deactivated → Revoked, Incoming → Pending
- `Collector.requestAccessUpdate()` — doctor-side method to request permission changes from patient
- `CollectorClient.checkForUpdateRequests()` — patient-side discovery of pending update requests
- `CollectorClient.acceptUpdate()` / `refuseUpdate()` — patient-side accept/refuse with access recreate
- `AppClientAccount.getContacts()` scans active CCs for update requests in parallel
- Bridge access helpers: `getOrCreateBridgeAccess()`, `recreateBridgeAccess()`, `ensureBridgeAccess()`

### Fixed
- `CollectorClient.revoke()` handles missing accessData gracefully (skips access deletion)
- `AppManagingAccount.getContacts(true)` calls `checkInbox()` on each collector to detect patient revoke/refuse responses
- `requestAccessUpdate` target key uses doctor's sharing access ID (not patient-side access info)

## [0.3.0] - 2026-03-23

### Added
- Unified preferred representation API (`HDSModel-Preferred.ts`)
  - `getPreferredInput(itemKey)` / `getPreferredDisplay(itemKey)` — works for both variation and converter items
  - Standalone functions exported from lib
- Dynamic settings with prefix pattern: `preferred-display-{itemKey}`, `preferred-input-{itemKey}`
  - Stored as individual Pryv events (`settings/preferred-display`, `settings/preferred-input`)
  - `HDSSettings.setDynamic()` / `getDynamic()` API
- `_raw` virtual method auto-generated from dimension stops at converter engine load
- `resolveObservationLabel()` — localized labels from method definitions for converter results
- `HDSSettings._testInject()` / `_testClear()` for test-only settings injection
- `formatEventDateTime()` — date+time for checkbox events (skips time if midnight)
- test-result/scale formatting: Positive/Negative/Indeterminate + percentage (localizable)
- 12 preferred API tests, 15 convertible shortText tests

### Changed
- Convertible event content: `data` → `vectors` for clarity (Plan 22)
- eventToShortText convertible display: `sourceData (Method Name)` format
- autoConvert display: `result (target <- source %)` with confidence percentage
- `HDSSettings.get()` now checks dynamic settings first
- Renamed settings prefixes: `converter-auto-` → `preferred-display-`, `converter-default-` → `preferred-input-`

## [0.2.0] - 2026-03-19

### Added
- Euclidian-distance converter engine (`EuclidianDistanceEngine`) for cross-method vector conversion
- `HDSModelConverters` on HDSModel with async lazy-load from `{modelBaseUrl}/converters/{itemKey}/pack-latest.json`
- `convertMethodToEvent()`, `convertEventToMethod()`, `convertMethodToMethod()`
- Converter-aware shortText formatting with `autoConvert-{itemKey}` setting support
- `modelUrl` getter on HDSModel
- 32 converter engine tests

## [0.1.15] - 2026-03-13

### Fixed
- Pryv CJS interop: declaration merging for type+value exports

### Changed
- HDSProfile: graceful fallback when connection lacks profile access
- Added `getAttachmentUrl` toolkit utility, fixed avatar URL in HDSProfile

## [0.1.14] - 2026-03-12

### Changed
- Converted library from CJS to ESM output (`"type": "module"`)
- TS-first: import `.ts` directly, tests run from source (Node 24)
- Updated CI matrix to test Node 22.x + 24.x
- Bumped Node engine to `>=24`

### Added
- HDSSettings singleton for managing user settings as individual Pryv events
- Unit-aware formatting with settings integration
- `formatEventDate` helper with HDSSettings `dateFormat` hook
- `eventToShortText` shared event formatter replacing duplicated formatters across apps
- Reminder system: `computeReminders`, duration utilities, `lastEventContent`
- `MonitorScope`: progressive paged event loading with Monitor integration
- `datasets://` protocol resolution for datasource endpoints
- HDSModelDatasources support

### Fixed
- Renamed setting event types to kebab-case for Pryv API compatibility
- Fixed datasets URL to `demo-datasets.datasafe.dev`
- Fixed lint errors and `formatEventDate` test bug

## [0.1.13] - 2026-01-28

### Added
- Chat feature support: `hasChatFeature`, chat logic components
- Stream tools: `getChildrenStreamIds`, `streamTools`
- Custom setting unit support

### Changed
- Updated Pryv dependencies

## [0.1.12] - 2026-01-23

### Added
- Event type definitions to model

## [0.1.11] - 2025-12-03

### Changed
- Migrated source to TypeScript
- Reorganized source file structure
- Removed trailing `.js` in imports/require
- Set proper types in `package.json`

### Fixed
- Various type fixes and null handling for `clientData`

## [0.1.10] - 2025-10-13

### Changed
- Handling of new variations model
- Added `getAll` for itemDefs

### Fixed
- Avoided infinite loops and error handling on reset

## [0.1.9] - 2025-09-18

### Added
- `CollectorRequest` class with sections, fencing, and permission building
- Collector ordering API, `itemCustomizations`, and repeatable getter

### Fixed
- Corrected linting issues
- Fixed two test failures

## [0.1.8] - 2025-08-27

### Added
- `getHDSModel()` singleton accessor
- Lazily loaded type definitions
- Type declaration files

### Changed
- Updated Pryv library
- Improved type exports

## [0.1.7] - 2025-08-01

### Fixed
- Fixed `itemDefs.eventTemplate` handling
- Fixed `getCustomSettings` and cache validity

### Added
- `setCustomSettings` support
- `items.eventTemplate` accessor

## [0.1.6] - 2025-07-24

### Changed
- Refactored model singleton logic

## [0.1.5] - 2025-07-23

### Added
- Comprehensive documentation (README)

## [0.1.4] - 2025-07-17

### Added
- Localized labels and descriptions for items
- Browser test suite
- Self-revoke capability for invites
- Revoke and refuse actions for invites

### Changed
- New model singleton pattern
- Refactored test suite for better coverage

## [0.1.3] - 2025-07-08

### Added
- Pryv bundled into HDSLib
- Localization and title for requests
- `getInviteByKey` and `getCollectorById` accessors

### Fixed
- Active state of `CollectorClient`

## [0.1.2] - 2025-06-27

### Added
- Application Client Account support
- Sharing capabilities
- Manager account creation
- Collectors and App Templates implementation

### Changed
- Factorized apps module
- Implemented `apiOne()` where possible
- Consolidated Collector into a single file
- Refactored model streams into separate files

## [0.1.1] - 2025-06-18

### Added
- `authorizationForItemKeys` method
- Authorization building methods
- Basic stream manipulations
- `HDSItemDef` class with maps

### Changed
- Renamed `.types` to `.eventTypes`

## [0.1.0] - 2025-06-06

### Added
- Initial release
- HDS data model loading and parsing
- Item definitions with keys
- Web-packed browser library
- Source maps for debugging
