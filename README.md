# LexiLearn AI

> **Local-First, Privacy-Focused English Vocabulary Learning Platform with Tactile Neumorphism (Soft UI) and Local AI Mentoring**

[![Version](https://img.shields.io/badge/version-0.4.2-blue.svg)](package.json)
[![Next.js](https://img.shields.io/badge/Next.js-16%20(Turbopack)-black.svg)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-v4-38bdf8.svg)](https://tailwindcss.com/)
[![SQLite](https://img.shields.io/badge/SQLite-Drizzle%20ORM-003B57.svg)](https://orm.drizzle.team/)
[![License](https://img.shields.io/badge/license-Private-lightgrey.svg)](package.json)

---

## Overview

**LexiLearn AI** is a modern, distraction-free vocabulary acquisition platform engineered with a tactile **Neumorphic (Soft UI)** design system, Anki-compatible **SuperMemo SM-2** spaced repetition, and an optional **AI Mentor**.

All user data, learning progress and word definitions live **on your local machine** inside an embedded SQLite database. There are zero telemetry calls, no third-party trackers, and no network dependency for core learning and review workflows.

AI is local by default (**Ollama**). You may *opt in* to OpenRouter or Google Gemini in Settings; doing so sends the prompts you submit to that provider. Nothing is sent anywhere until you configure a cloud key.

---

## Key Highlights

### 1. Tactile Neumorphic (Soft UI) Design System
* **Dual-Lighting Shadow Engine**: Modeled on a physical 135° top-left illumination angle with paired highlight and shadow coordinates (`.surface`, `.surface-inset`, `.input-neu`).
* **Convex vs. Concave Mechanics**: Clickable elements and cards rise out of the background as extruded tactile pills (`shadow-neu-sm`, `shadow-neu-md`), while inputs, sliders, and progress wells deboss inwards (`shadow-neu-inset-sm`, `shadow-neu-inset-md`).
* **Spring Physical Feedback**: Buttons feature realistic spring-loaded depression (`active:shadow-neu-pressed`, `active:translate-y-px`) on interaction.
* **Hydration & Dark Reader Hardened**: Immune to SSR hydration mismatches from browser extension attribute injections (`data-darkreader-lock`, `suppressHydrationWarning`, synchronized sound stores).

### 2. Spaced Repetition (SuperMemo SM-2)
* Anki-compatible mathematical scheduling based on user recall ratings (`Again [0]`, `Hard [3]`, `Good [4]`, `Easy [5]`).
* Dynamic Ease Factor (EF) adjustments starting at 2.5 with a 1.3 floor.
* Honest scheduling intervals (1d → 6d → EF × interval) with card mastery graduation (≥ 5 repetitions and interval ≥ 21 days).

### 3. Curated CEFR English Vocabulary
* 3,000 seed headwords across **CEFR A1, A2, B1, and B2** levels.
* Contextual definitions, parts of speech, and real-world example sentences.
* Single-word **Dictation Drills** with audio playback and 3-rung session ladders.

### 4. AI Mentor & Coach Lab (local-first, cloud opt-in)
* **Local by default**: Uses local Ollama models (`qwen3:8b` for structured conversation and `nomic-embed-text-v2-moe` for vector knowledge retrieval).
* **Optional cloud providers**: OpenRouter and Google Gemini can be enabled in Settings. Keys are stored only in your local SQLite database; prompts are sent off-device only when you choose a cloud provider.
* **Agentic Practice Loops**: Generates focus-locked practice branches (questions, real-world scenarios, challenges, and error recovery).
* **Adaptive Error Handling**: Structured 4-level hint ladders without leaking answers, automatic self-correction, root-cause diagnosis, and error-card scheduling.
* **Coach Lab**: Skill mastery visualization, weekly coach summaries, speech practice, and conversational naturalness scoring.

### 5. Multi-Sensory "Feel" Engine
* Synthesized mechanical typing sounds on text inputs (pitch-randomized, debounced).
* Web Audio session feedback (correct, wrong, level-up celebration sounds).
* Service worker caching providing complete offline usability for the entire app shell and spaced repetition reviews.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Framework** | [Next.js 16](https://nextjs.org/) (App Router, Turbopack, Standalone Output) |
| **UI Library** | [React 19](https://react.dev/), [Tailwind CSS v4](https://tailwindcss.com/) (OKLCH color space) |
| **Components & Primitives** | [Radix UI](https://www.radix-ui.com/), [Lucide React](https://lucide.dev/), [shadcn/ui](https://ui.shadcn.com/) |
| **Animations** | [Framer Motion](https://www.framer.com/motion/) (with `prefers-reduced-motion` compliance) |
| **Database & ORM** | [better-sqlite3](https://github.com/WiseLibs/better-sqlite3), [Drizzle ORM](https://orm.drizzle.team/) (WAL mode) |
| **Client State** | [Zustand](https://github.com/pmndrs/zustand) (synced to URL hash router) |
| **AI** | [Ollama](https://ollama.ai/) by default (`qwen3:8b`, `nomic-embed-text-v2-moe`); optional OpenRouter / Google Gemini |
| **Testing** | [Vitest](https://vitest.dev/), Python Playwright / E2E test suites |

---

## Getting Started

### Prerequisites
* **Node.js**: `22.x` or higher (CI runs 22)
* **pnpm**: `10.x` or higher
* **Ollama** *(Optional, for AI Mentor features)*: [Install Ollama](https://ollama.ai/) and run `ollama pull qwen3:8b`.

### 1. Installation
Clone the repository and install dependencies:
```bash
git clone <repository-url>
cd lexilearn-ai
pnpm install
```

### 2. Environment Configuration
Copy the template environment variables:
```bash
cp .env.example .env
```
Default `.env` configuration:
```ini
DATABASE_URL="file:./db/custom.db"
OLLAMA_BASE_URL="http://127.0.0.1:11434"
OLLAMA_MODEL="qwen3:8b"
OLLAMA_EMBED_MODEL="nomic-embed-text-v2-moe"

# Optional cloud providers (leave unset for fully local use)
# AI_PROVIDER=auto
# OPENROUTER_API_KEY=
# OPENROUTER_MODEL=google/gemini-2.5-flash
# GEMINI_API_KEY=
# GEMINI_MODEL=gemini-2.5-flash
```

The dev server listens on `127.0.0.1:8000`. Set `LEXILEARN_HOST=0.0.0.0` for
the production server to expose it on a LAN, and list the hostnames you will use
in `LEXILEARN_ALLOWED_HOSTS` (comma-separated) so the CSRF/host guard keeps
accepting them.

### 3. Database Initialization & Seeding
Initialize the SQLite schema:
```bash
# Push schema to SQLite
pnpm db:push

# Seed the 3,000 CEFR A1–B2 words (first run only)
pnpm db:seed

# Verify database integrity (exits non-zero on failure)
pnpm db:verify

# One-off: add category links to a database seeded before v0.4.2
pnpm db:categories
```

`db:seed` refuses to run when decks already exist, because seeding replaces the
vocabulary deck and resets learning progress. Pass `--force`
(`pnpm db:seed -- --force`) only when you intend to wipe review history. Stored
settings and AI provider keys are preserved.

### 4. Running the Development Server
```bash
pnpm dev
```
Open [http://localhost:8000](http://localhost:8000) in your browser.

---

## Production Build

To build the optimized Next.js standalone server:
```bash
# Build standalone bundle
pnpm build

# Start production server (binds 127.0.0.1 by default)
pnpm start
```

`pnpm start` binds to loopback so the unauthenticated local API is not reachable
from other devices. To serve a LAN, run `LEXILEARN_HOST=0.0.0.0 pnpm start` and
add the hostnames you use to `LEXILEARN_ALLOWED_HOSTS`.

---

## Keyboard Shortcuts

| Shortcut | Context | Action |
|---|---|---|
| `⌘K` / `Ctrl+K` | Anywhere | Open quick search & command palette |
| `?` | Anywhere | Show the in-app shortcut guide |
| `[` | Anywhere | Toggle the navigation sidebar |
| `M` | Anywhere | Toggle sound mute |
| `G` then `T` / `R` / `L` / `D` / `V` / `B` / `P` / `C` | Anywhere | Go to Today / Review / Learn / Dictation / Study deck / Library / Progress / AI Coach |
| `F` | Learn / Review / Progress | Toggle focus mode |
| `Space` | Learn / Review | Flip card or reveal the answer |
| `1` / `2` / `3` / `4` | Review (answer revealed) | Rate: Again / Hard / Good / Easy |
| `R` / `S` | Review | Replay audio (normal / slow) |
| `B` | Review | Star / unstar the current word |
| `⌘Z` / `Ctrl+Z` | Review | Undo the last review |
| `H` | AI Mentor (not typing) | Request the next hint |
| `Alt+H` | AI Mentor | Request a hint while the answer box has focus |
| `R` / `Alt+R` | AI Mentor | Next challenge after an answer |
| `Space` / `Enter` | Dictation | Replay audio / advance |
| `/` | Library → Dictionary | Focus the search input |
| `Esc` | Dialogs / Modals | Close modal, dismiss palette, or exit focus mode |

The same list is always available inside the app with `?` (it is the source of truth).

---

## Testing & Quality Assurance

Run the comprehensive unit test suite:
```bash
# Run unit tests with Vitest
pnpm test

# Run tests in watch mode
pnpm test:watch

# Run with a coverage report
pnpm test:coverage

# Run linter
pnpm lint
```

For browser integration and end-to-end tests:
```bash
# Run phased E2E tests
pnpm e2e

# Run UI/UX interaction verification
pnpm e2e:interactions
```

---

## Documentation

For in-depth technical specifications and architectural details:
* [**DESIGN.md**](DESIGN.md) — Visual tokens, dual-lighting physics, Neumorphic surface specs, hydration guards, and accessibility guidelines.
* [**ARCHITECTURE.md**](ARCHITECTURE.md) — System topology, Drizzle database schema (24 tables), API contracts, CSRF protections, and rate limiting.
* [**PRD.md**](PRD.md) — Functional specifications, SM-2 formula, CEFR seeds, and release changelog.

---

## License

Private repository. All rights reserved.
