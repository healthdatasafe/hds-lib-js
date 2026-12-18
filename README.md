# HDS JAVASCRIPT LIBRARY

[![CI](https://github.com/healthdatasafe/hds-lib-js/actions/workflows/ci.yml/badge.svg)](https://github.com/healthdatasafe/hds-lib-js/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/healthdatasafe/hds-lib-js/graph/badge.svg)](https://codecov.io/gh/healthdatasafe/hds-lib-js)

Generic toolkit for server and web applications — [Health Data Safe](https://github.com/healthdatasafe).

**Full documentation: [healthdatasafe.github.io/hds-lib-js](https://healthdatasafe.github.io/hds-lib-js/)**

## Features

1. **HDS Data Model** — Load and query the [HDS data model](https://github.com/healthdatasafe/data-model): items, streams, authorizations, event types, datasources
2. **App Templates** — Consent-based data collection and sharing (Manager, Collector, Invite, Client flows). Includes the **AppTemplate JSON loader** and **custom-field declarations** (template-private streams via `clientData.hdsCustomField`). See [`ts/appTemplates/CUSTOM-FIELDS-AND-SYSTEM.md`](./ts/appTemplates/CUSTOM-FIELDS-AND-SYSTEM.md) for the design reference. (System messaging now flows through the CMC per-collector channel — see `open-pryv.io/components/cmc/IMPLEMENTERS-GUIDE.md`.) **`cmcDataExport`** rides that channel for GDPR / HIPAA data-export requests: `requestDataExport` (patient), `fulfillDataExportRequest` (doctor), `listDataExportRequests` (either side); the convention is documented in data-model `documentation/CUSTOM-FIELDS-AND-SYSTEM.md`. **`cmcDocuments`** shares one document with one contact in a conversation, takes it back, and lets a contact send documents (data-model `document-shares`); it refuses to share a document another contact can still change (`open-document`), states the size limit of one document (`MAX_DOCUMENT_BYTES`, 50 MB), says at consent what a documents grant leaves out (`documentsGrantNote`), and picks the relationship documents go through (`documentsRelationshipOf`). **`cmcItemReminders`** lets a contact remind the person to fill in one item of its request (data-model `item-reminder`). **`cmcConversation`** is the standard conversation of a relationship (data-model 4.22.0 `documentation/CONVERSATION.md`): the person's app keeps the `conversation-items` children, reads the contact's questions and proposed values, answers them and writes the values she confirmed; a contact (lib-bridge-js wraps it for bridges) writes its questions and proposed values through its grant and reads her answers. **`appDescription`** names the app holding an access by one rule (catalogue, OAuth registration, the app's own `hds-app-manifest`; data-model `documentation/APP-DESCRIPTION.md`).
3. **HDSSettings** — **Per-app** settings, stored on the app's own `baseStream`: `theme`, `displayName`, and the dynamic `preferred-display-*` / `preferred-input-*` keys. Each app gets its own private copy — these do **not** interoperate between apps, by design.
4. **HDSProfile** — **Account-level**, shared across every app and connection: identity (display name, avatar, name, date of birth, sex, country) **and account preferences** (`preferredLocales`, `timezone`, `dateFormat`, `unitSystem`). Preferences the whole ecosystem should agree on belong here, not in HDSSettings. (`theme` is the deliberate exception — it stays per-app.)
5. **Pryv extensions** — Extends [Pryv JS lib](https://github.com/pryv/lib-js) with Socket.io and Monitor support
6. **Toolkit** — Stream auto-creation, reminders, duration parsing, event formatting (`eventToShortText` handles `{drug}` / `{regimen}` / `{procedure}` payload shapes uniformly, with optional `×count`, procedure findings, and truncated notes)

## Quick start

```javascript
import HDSLib from 'hds-lib';

HDSLib.settings.setServiceInfoURL('https://demo.datasafe.dev/reg/service/info');
await HDSLib.initHDSModel();

const model = HDSLib.getHDSModel();
const weight = model.itemsDefs.forKey('body-weight');

// Resolve the itemDef for an event — walks parent streams for context-via-substream cases
// (e.g. event on `treatment-fertility` resolves to `treatment-coded` registered at `treatment`).
const itemDef = model.itemsDefs.forEvent(event);
```

## Importer helpers

Helpers for code that writes or checks imported records (lab reports, documents, encounters). Each implements a
convention specified in the [data model documentation](https://github.com/healthdatasafe/data-model/tree/main/documentation);
the right column names the page. All need the model loaded (`initHDSModel()`) except where noted.

| Helper | What it does | Import | Convention |
|---|---|---|---|
| `toolkit.StreamsAutoCreate` | `attachToConnection(connection)`, then `ensureExistsForItems(['body-weight', …])` creates the model streams the items need before the first write | `import { toolkit } from 'hds-lib'` | [`toolkit.md`](https://healthdatasafe.github.io/hds-lib-js/toolkit) |
| `formatEventDate(eventOrTimeSec, opts?)` | Displays an event's date, honouring a partial date (`clientData.hdsTimePrecision`: `day`, `month`, `year`, `approx`) (no model needed) | `import { formatEventDate } from 'hds-lib'` | [PARTIAL-DATES.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/PARTIAL-DATES.md) |
| `model.itemsDefs.forLoinc(code)` | The item that owns a LOINC code, or null: a result with that code goes on the item, not on `lab-result/coded-v1` | `getHDSModel().itemsDefs` | [BLOOD-CHEMISTRY.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/BLOOD-CHEMISTRY.md) |
| `checkLabResultCoded(event)` | Write-time warnings on a `lab-result/coded-v1` event: `owned-by-item`, `no-loinc`, `invalid-loinc`; with `pack.labResultThemes` (data-model 4.91.0) `wrong-theme-stream`, `owned-on-theme-stream`, `themes-conflict`, `closed-theme-unlisted` | `import { checkLabResultCoded } from 'hds-lib'` | BLOOD-CHEMISTRY.md § Which coded stream |
| `codedStreamFor(residualStream, loinc, { classTheme }?)`, `codedStreamForTheme(residualStream, theme)`, `labResultThemeOf(loinc)`, `labResultThemesOf()` | Which coded stream a result with no item goes to: the theme stream the table gives a listed code (infection, immunity, drugs) beside the specimen's residual stream; an owned code stays residual; an unlisted code takes the writer's class-rule theme, never the closed `immunity` | `import { codedStreamFor } from 'hds-lib'` | BLOOD-CHEMISTRY.md § Which coded stream |
| `checkNutritionRegimen(event)`, `nutritionRegimenState(event, at?, timeZone?)`, `nutritionRegimenText(content)` | Prescribed nutrition lines (`nutrition/regimen-v1`, data-model 4.92.0): the rules the schema cannot hold, the line's state from its span (`in-force`, `ended`, `end-unknown`, `planned`), its short text (also in `eventToShortText`) | `import { checkNutritionRegimen } from 'hds-lib'` | [NUTRITION.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/NUTRITION.md) |
| `isValidLoincCode(code)` | LOINC check digit (no model needed) | `import { isValidLoincCode } from 'hds-lib'` | BLOOD-CHEMISTRY.md |
| `labLoincOf(event)`, `labNumberOf(event)`, `labComparatorOf(event)`, `isExactLabValue(event)`, `labUnitText(content)`, `labSeriesKey(event)`, `labValueToFhir(event)` | Read a lab event: its LOINC code, its number (INR `ratio/generic` included), a printed limit (`< 1.5`), the unit as printed, its chart series, its FHIR `Observation.value[x]` (only `labLoincOf`, `labSeriesKey`, `labValueToFhir` need the model) | `import { labLoincOf, … } from 'hds-lib'` | BLOOD-CHEMISTRY.md, [FHIR-MAPPING.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/FHIR-MAPPING.md) |
| `withRelatedMirror(event, previousContent?)` | Returns the `clientData` to write: every event id held in content (`supersedes`, `authors[].eventId`, `encounterId`, `participants[].eventId`, …) mirrored as `related.<eventId>: true`, a provider's `hdsGln` / `hdsZsr` and a document's `hdsDocumentUniqueId` set (no model needed) | `import { withRelatedMirror } from 'hds-lib'` | [PROVENANCE.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/PROVENANCE.md), [ENCOUNTER.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/ENCOUNTER.md), [DOCUMENTS.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/DOCUMENTS.md) |
| `checkRelatedMirror(event, targets?)`, `contentEventIds(event)` | Warnings for a missing or wrong mirror; the event ids an event holds in content (no model needed) | `import { checkRelatedMirror } from 'hds-lib'` | PROVENANCE.md, ENCOUNTER.md |
| `normalizeDocumentUniqueId(id)`, `documentUniqueIdKey(uniqueId)` | A document identifier (an XDS `uniqueId` string or a FHIR `masterIdentifier`) in the one spelling `file/xds-v1` `uniqueId` stores, or `null` when it must not be stored; the `clientData.hdsDocumentUniqueId` value to look a document up by before creating it (no model needed) | `import { normalizeDocumentUniqueId } from 'hds-lib'` | DOCUMENTS.md |
| `model.documentKinds.getAll()`, `.forKey(key)`, `.forContent(content)`, `.label(key)`, `.streamFor(key)` | The document kinds (data-model 4.17.0): the `class` and first `type` Codings a document of each kind writes, when to pick it, and which printed date is its event time (`timeBasis`); a stored document's kind from its codes | `getHDSModel().documentKinds` | DOCUMENTS.md |
| `appTemplates.permissionView(perm)`, `appTemplates.dataName(streamId)` | Names a requested permission from the model (with "and everything under it" for a parent stream), to show what an importer's access covers (without the model: `inModel: false`) | `import { appTemplates } from 'hds-lib'` | BLOOD-CHEMISTRY.md, [`app-templates.md`](https://healthdatasafe.github.io/hds-lib-js/app-templates) |

Constants beside them: `LAB_RESULT_CODED`, `LAB_COMPARATORS`, `ENCOUNTER_VISIT`, `PROVIDER_PRACTITIONER`,
`PROVIDER_ORGANIZATION`, `IDENTIFIER_SYSTEM_GLN`, `IDENTIFIER_SYSTEM_ZSR`, `IDENTIFIER_SYSTEM_URI`,
`DOCUMENT_UNIQUE_ID_KEY`. `clientData.sourceKey` and
`clientData.hdsInstrument` (PROVENANCE.md) and medication coding ([MEDICATION.md](https://github.com/healthdatasafe/data-model/blob/main/documentation/MEDICATION.md))
are conventions with no helper: the importer writes them itself.

## Content-Security-Policy

`hds-lib` requires **no `'unsafe-eval'`**. Up to 2.6.1 it did — the AppTemplate loader compiled its
JSON schema with Ajv at import time, and because that ran at module top level the CSP refusal threw
during module-graph initialisation, so the consuming app rendered a **blank page** rather than
degrading. From 2.6.2 the validator is precompiled at build time and `ajv` is a devDependency, so
nothing generates code from strings at runtime.

Only one origin is hardcoded (the service-info URL you configure); the rest are discovered from that
document's `assets` map. **[Full list of origins and a ready-to-paste policy →](https://healthdatasafe.github.io/hds-lib-js/csp)**

## Dev

Requires **Node.js >= 24**. Source code is TypeScript in `./ts/` — tests run directly from source (Node 24 type stripping).

```bash
npm test               # Run tests (from ts/ source, no build needed)
npm run build          # Webpack bundle (dist/)
npm run lint           # ESLint
npm run test:coverage  # Coverage report
```

`tsc` is only used by the `prepare` script for npm/git-dep consumers.

Many tests create throwaway accounts on `demo.datasafe.dev`, the Health Data Safe test platform. They run only with an
opt-in: `HDS_TEST_DEMO=1 npm test`, or an empty `.hds-test-demo` file at the repo root (`scripts/setup.sh` creates it).
Without it those tests fail with a message saying so; please do not point them at demo from automated pipelines.

Browser test suite: build then run `npx backloop.dev ./dist` and open `https://l.backloop.dev:4443/tests.html`

## License

[BSD-3-Clause](LICENSE)
