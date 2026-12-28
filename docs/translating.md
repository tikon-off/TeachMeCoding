# UI text and languages

The UI ships in English (`en`) only. All UI text still lives in i18next catalogs rather than in components, so error codes map to text in one place and a community language can be added later by contributing one directory of catalogs. English is the canonical source and the runtime fallback. Resources ship with the application build; there is no online translation service, and dictionaries are never written back at runtime.

## What counts as UI text

Page actions, navigation, statuses, empty states, accessible names, first-party domain errors, and date and number formatting. Asynchronous failures, host receipts after a reload, automatic approval warnings, and execution summaries are also UI text.

These are content, not UI text, and are never rewritten: user input and names, Agent-generated content, third-party Provider/MCP/Skill information, program stdout/stderr, and the original feedback and evidence in courses and learning records. Questions and answers in the requirements form are editable learning content. Host-generated default conversation titles are stored only as empty values and derived at display time from the scope and whether this is the first conversation in that scope; any nonempty title is displayed as stored. Quotes keep the semantic kind of their caption and the original name; the UI only supplies host labels such as “Lesson”, “Exercise”, “Selected code”, and “Terminal output”. Receipts are linked only through `receiptId`, never by matching message text.

## Where text lives

Resources are in `apps/web/src/i18n/locales/<locale>/<namespace>.json`:

- `common`: shared actions, document metadata, common controls, and current client notices.
- `home`, `settings`, `learning`, `workbench`, `assessment`, `library`: feature pages.
- `errors`: display text for first-party domain error codes, not arbitrary upstream errors.

Use a semantic key, not an English sentence, and do not merge keys from different contexts because they happen to share wording. When removing text, remove the keys that are no longer used. Keep interpolation names such as `{{title}}`; do not assemble sentences from fragments, and never put credentials, stacks, or upstream responses into interpolations. For quantities use i18next's `count` with plural forms (`fileCount_one` / `fileCount_other`), and use the existing `Intl` formatters for numbers, dates, and relative times.

Use `useTranslation` in React components and the initialized i18n instance in pure presentation functions. Keep current error and success notices as `notice(namespace, key, values)` or the original `ApiError`, and call `formatNotice` only when rendering; do not store translated strings in state inside asynchronous callbacks.

HTTP errors return only the status code, a stable domain `code`, and scalar `params` that are safe to disclose, never display text. A new domain error declares a code and adds its text to `errors.json`. Unknown codes, errors without metadata, and native network exceptions show the generic failure notice; arbitrary `Error.message` values are never UI text. Explicit third-party diagnostics and program output remain raw data. Do not put language keys in the database, Agent tool inputs, or persisted SSE events.

## Language selection

`apps/web/src/i18n/locale.ts` lists the supported languages and resolves the active one: the first language in the browser's list that matches a supported language, otherwise English. A value saved under `rmhtc-language` that names an unsupported language is ignored, so a browser that once stored `zh-CN` falls back to English.

## Adding a language

1. Copy every namespace file from `locales/en` into `locales/<tag>` and translate it. Do not publish untranslated English copies as a supported language.
2. Register the resources in `resources.ts` and add the tag to `supportedLanguages` in `locale.ts`, handling script and regional differences explicitly.
3. Add a language chooser to Settings. The UI has none while only one language exists.
4. Plural forms follow the language's CLDR categories; `check:i18n` verifies them.
5. The layout is left-to-right. A right-to-left language needs separate layout work and browser acceptance testing, not only a dictionary.

## PR checks

```sh
pnpm check:i18n
pnpm check
pnpm --filter @remind-me-how-to-code/web test
pnpm build
```

`check:i18n` checks that every namespace and key matches English, strings are nonempty, interpolations are consistent, and plural categories fit the language. It also uses the TypeScript AST to flag direct UI text outside the catalogs and reintroduced text generators, duplicate fields, or error constructors. Brands, key names, encodings, and other technical names are exempt; command argument examples use HTML's `translate="no"`. It does not judge wording or scan Agent or course content. Types for keys are inferred from the English resources.

Browser regression tests run in `en-US` against disposable data and real PTYs, and model scenarios use a deterministic Provider, so they never touch a personal learning directory.
