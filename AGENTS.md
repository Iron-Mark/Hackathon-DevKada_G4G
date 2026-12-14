# AGENTS.md

## Scope

Kudlit — Flutter app for Baybayin scanning (YOLO/TFLite), translation (Gemma),
and lessons. On `main` (synced with `origin/main`).
Full coding standard, architecture, and commit rules: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). `CLAUDE.md` is a compatibility pointer only.

## Environment / Stack

- Flutter app pinned to Flutter `3.41.9` in CI (`.github/workflows/{lint,deploy-pages}.yml`, `build.sh`), Dart SDK `^3.11.5` (`pubspec.yaml`), package manager: pub (`pubspec.lock`).
- Riverpod 3 (`riverpod_annotation` codegen), go_router, fpdart, freezed,
  supabase_flutter, flutter_gemma, ultralytics_yolo, flutter_dotenv.
- Supabase backend lives in `supabase/` (config.toml, functions, migrations),
  including `supabase/functions/gemini-proxy/` (JWT-authenticated, 10 req/60s
  rate limit, optional server-side PanDev text/JSON fallback skipping `inlineData`
  image payloads).

## Key commands

| Task | Command |
|------|---------|
| Install deps | `flutter pub get` |
| Dev (primary target) | `flutter run -d chrome` |
| Lint (must pass pre-commit) | `flutter analyze` |
| Tests | `flutter test` |
| Format | `dart format lib/ test/` |
| Codegen (riverpod/freezed) | `dart run build_runner build --delete-conflicting-outputs` |
| Build | `flutter build web` / `flutter build apk --release` |
| Scan layout proof | `pwsh -NoProfile -ExecutionPolicy Bypass -File scripts/scan-layout-overlap-pass.ps1` |

## Secrets / env

- Copy `.env.example` → `.env` (gitignored). Keys by name: `SUPABASE_URL`,
  `SUPABASE_ANON_KEY`, `HUGGINGFACE_TOKEN`. Loaded via `flutter_dotenv` in
  `lib/main.dart` and `lib/core/config/supabase_config.dart`.
- `GEMINI_API_KEY` (and optional `PANDEV_API_KEY` / `PANDEV_API_BASE`) are
  deliberately NOT client `.env` keys — they live only as Supabase Edge Function
  secrets for `supabase/functions/gemini-proxy/`.
- Caution: pubspec bundles `.env` as a Flutter asset — it ships inside builds.
  Never put server-only keys in it; the cloud Gemma path keeps `GEMINI_API_KEY`
  server-side (`lib/features/translator/data/datasources/cloud_gemma_datasource.dart`).

## Project layout

```
lib/
├── app/        # KudlitApp, go_router setup, constants
├── core/       # auth, config, design_system, error, usecases, utils
└── features/   # admin, auth, home, learning, scanner, translator
```

Feature structure: `domain/` (pure Dart) → `data/` → `presentation/` (widgets + providers).

## Gotchas

- `.g.dart` files are build_runner-generated; regenerate, never hand-edit.
- Domain `@immutable` comes from `package:meta/meta.dart`, never
  `flutter/foundation.dart` — domain layer has zero Flutter deps.
- Domain returns `Either<Failure, T>` (fpdart); presentation maps `Left` to messages.
- Scanner model path resolves dynamically via
  `lib/features/scanner/presentation/providers/yolo_model_selection_provider.dart`;
  web uses `kIsWeb` guards, capture-based TFLite detection, and fallback UI.

## Skills (load before working in these domains)

- `.agents/skills/flutter-frontend/SKILL.md` — widget patterns, design system
- `.agents/skills/supabase/SKILL.md` — Supabase integration patterns
- `.agents/skills/supabase-postgres-best-practices/SKILL.md` — schema/query optimisation
- `.agents/skills/ui-ux-promax/SKILL.md` — UI/UX design pass

## Current status

- v1.0.0 Android APK published on GitHub Releases (`ACSADians/kudlit-app`).
- PR #48 (`1c6ecdb`, 2026-12-07) added `gemini-proxy` text-only PanDev fallback
  and pinned Flutter `3.41.9` in CI (`flutter analyze` + `199/199` Flutter tests
  + `8/8` Node fallback tests verified).
- Repo rule: conventional-commit prefixes; verify `flutter analyze` and `flutter test` before pushing.

Last verified: 2026-12-07.
