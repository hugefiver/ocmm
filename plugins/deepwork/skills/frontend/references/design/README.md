
# Frontend Design Router

This directory (`references/design/`) holds the design workflow, `DESIGN.md` contract architecture, optional Dribbble visual-craft research (`dribbble.md`), interaction mechanics, runtime URL extraction, React dev-tooling check, and a bundled brand reference example (`aside.md`). Read `_INDEX.md` to see the exact local files, load only the files that cover the current task, then execute under their guidance.

## Phase 0 — Design System Gate & Workflow (Brief → Build → Subtract → Verify)

Before touching UI code, ground the task in the core four-stage workflow:

### 1. BRIEF — Define Intent & Scope Upfront
- **Clarify intent**: user goal, primary action (if any), information hierarchy, and required content (inputs, fields, table columns, essential copy).
- **Internal tools, dashboards, reports, and charts**: default to restrained, clear, content-first typography, structured alignment, and dense data layouts. Expressive branding, lavish atmosphere, and elaborate motion are strictly opt-in for landing pages, marketing surfaces, and branded consumer experiences.
- **Small adjustments**: for localized changes to existing UI, inspect touched tokens or adjacent styled components directly. Do not force creating a full `DESIGN.md`, research logs, or a whole-page redesign for localized changes.

### 2. DESIGN SYSTEM CHECK
#### Does the project have a `DESIGN.md`?
**Search for it:** Look at project root, then `docs/`, then `src/`. Any file named `DESIGN.md`, `design-system.md`, or `design-tokens.md`.

#### If YES design system exists → READ IT, FOLLOW IT
1. Read the `DESIGN.md` tokens into context.
2. Every color, font size, spacing value, and component pattern you produce MUST reference tokens from this file.
3. If you need a token that doesn't exist, **add it to `DESIGN.md` first**, then use it.
4. Never introduce raw hex codes, arbitrary px values, or ad-hoc component patterns that bypass the system.

#### If NO design system exists
- **For localized edits / existing codebases**: extract implicit tokens (colors, fonts, spacing already in use) or adhere to adjacent styled components.
- **For greenfield product UI**:
  1. Read `design-system-architecture.md` — it defines the exact structure.
  2. Explore the project: product domain, user persona, intended atmosphere.
  3. Start `DESIGN.md` with `## 0. Research Log`: record the target domain, aesthetic rationale, and any relevant local or optional visual reference (`aside.md`, `dribbble.md` inspected shots, existing project surfaces, user-provided mockups, or runtime extraction from `clone-from-url.md`). If a source/tool is unavailable or irrelevant, record why; do not force network research.
  4. Write `DESIGN.md` at project root following the structure from the reference before implementing product screens.

### Primitive Showcase Gate (for greenfield product UI)
Before building a product screen, add the intended primitives and states to `DESIGN.md` Section 5 under `Planned Showcase Primitives`. This is a pre-implementation verification checklist, not reusable component documentation. Verify each relevant primitive in a component showcase or equivalent state page: default, hover, focus, disabled, loading, empty, and error. Keep component documentation only for implemented reusable patterns used 2+ times. For runnable UI, retain real-browser validation at 375 / 768 / 1280px; when a runnable surface is unavailable, state exactly which states and breakpoints were not verified rather than claiming the gate passed.

### 3. SUBTRACT — Prune Decorative Noise
- Prune superfluous borders, redundant nested containers, decorative gradients, visual noise, and pointless animations that do not aid hierarchy or state transitions.
- **Hard invariant**: NEVER delete, omit, or merge required content (user inputs, forms, data columns, essential copy, actions) to fit a visual layout or buy performance points. Subtraction applies strictly to decorative excess, not content.


## Phase 0.5 — React Dev Tooling Gate (for React projects)

If the project ships React (`react` in `package.json`), verify already-installed dev tooling. Do NOT run unauthorized package installation or shell install commands autonomously.

### Check: are react-grab, react-scan, or react-doctor already wired?
Grep the entry file (`app/layout.tsx`, `pages/_document.tsx`, `src/main.tsx`, `src/index.tsx`, `app/root.tsx`) for `react-grab` and `react-scan`. Check `package.json` and the skills directory for `react-doctor` traces.

- **If already present**: Confirm dev gating (`NODE_ENV === 'development'` or `import.meta.env.DEV`). Ensure dev tools never leak into production builds.
- **If NOT present**: Do NOT autonomously run `npx` or install packages without explicit user authorization. You may note them as recommendations if requested, and proceed with standard React development.

### Skip when
- The project is not React (Solid / Svelte / Vue / Qwik / vanilla).
- The user said "no extra dev dependencies".
- The project is a React library (no entry file to inject into). Static scan via react-doctor still applies if already installed.


## Routing decision flow

Run through this in order and stop at the first match. Do not skip — earlier rules dominate later ones.

### Step 1 — Did the user provide a live URL to extract or clone?

**Action:** Load `clone-from-url.md` + `design-system-architecture.md`. Extract runtime computed styles, interaction states, and motion from the running browser into `DESIGN.md`, then implement reusable token-driven primitives.

### Step 2 — Does the user want the bundled `aside.md` reference aesthetic?

**Action:** Load `aside.md` as a concrete token/component reference and adapt its tokens to the project's own content — never copy logos or trademarked imagery.

### Step 3 — Greenfield UI or redesign without a project `DESIGN.md`?

**Action:** Load `design-system-architecture.md` to establish `DESIGN.md` (for greenfield UI) or extract the project's implicit tokens (for localized edits on an existing codebase). Optionally load `dribbble.md` when visual craft calibration is helpful and isolated visual inspection is available. Default internal tools, dashboards, reports, and charts to restrained, clear, content-first layouts.

### Step 4 — Does the task involve meaningful interaction states or motion?

**Action:** Stack `interaction-skill.md` alongside the project's `DESIGN.md` and `../visual-qa.md`.

### Step 5 — React dev-tooling check

**Action:** Load `react-dev-tooling-skill.md` when inspecting or configuring dev-only `react-grab`, `react-scan`, or `react-doctor` hooks in a React project.

## Anti-patterns — do not do these

- **Don't load nothing and just freestyle.** That produces the exact "generic AI SaaS slop" — purple-blue gradient backgrounds, rounded-2xl-on-everything, three feature cards in a grid, generic Inter font, lorem ipsum. The skills exist precisely to prevent this.
- **Don't load every reference "to be safe".** Pick only the files that cover the current task.
- **Don't copy another brand's trademarks or assets verbatim.** Extract tokens and layout grammar and apply them to the project's own content.
- **Don't shift layout on hover or focus.** Never mutate `padding`, `margin`, `border-width`, `font-weight`, `font-size`, or `letter-spacing` on `:hover` or `:focus`.
- **Don't judge visual references from titles or tags alone.** Open and visually inspect rendered shots before borrowing hierarchy, spacing, or color principles.
- **Don't suppress style differences with `as any` or `@ts-ignore` to make a borrowed component work.** That is type-safety slop. Adapt the component cleanly.

## Execution checklist after routing

Once references are loaded, before writing any UI code:

1. **`DESIGN.md` was read** (or created) in Phase 0. If you skipped it, stop and go back now.
2. **Verify dependencies.** Read `package.json`. Do not assume `framer-motion`, `gsap`, `lucide-react`, `tailwindcss` (and which version!) are installed. If missing, output the install command first.
3. **Tailwind version lock.** Tailwind v4 uses `@tailwindcss/postcss` or the Vite plugin, NOT `tailwindcss` in `postcss.config.js`. v3 uses different config syntax. Pick based on what's in `package.json`.
4. **No emojis in code, markup, alt text, or visible UI.** Replace with proper icons (Radix, Phosphor, Lucide) or clean SVG. Emojis are slop signal.
5. **Viewport stability.** Use `min-h-[100dvh]`, never `h-screen`, for full-height heroes — `h-screen` causes catastrophic jumps on iOS Safari.
6. **Server vs client components (Next.js).** If motion/state/portals are involved, isolate as a `'use client'` leaf component. Don't bleed `'use client'` to the page level.
7. **Match the project's existing patterns FIRST.** If the codebase already uses CSS Modules, don't introduce Tailwind. If it uses styled-components, don't introduce CSS-in-JS variants. The references guide *style*, not *infrastructure*.
8. **All tokens trace back to `DESIGN.md`.** No orphan hex codes, no magic px values. If you need a new token, update `DESIGN.md` first.
9. **Implemented reusable patterns used 2+ times get documented back into `DESIGN.md` Section 5.**
10. **Greenfield product screens passed the Primitive Showcase Gate.** Complete the Section 5 `Planned Showcase Primitives` pre-implementation verification checklist for default, hover, focus, disabled, loading, empty, and error states before composing them into a product screen; the checklist is not reusable component documentation.
11. **Hover/focus layout stability.** Reserve resting border width with `border-color: transparent` when borders highlight on hover/focus; vary only color, shadow, outline, or composited `transform`/`opacity` — never `padding`, `margin`, `border-width`, `font-weight`, `font-size`, or `letter-spacing`.

## Quick lookup table — most common requests

| User asks for... | Load these |
|---|---|
| "Build a greenfield product UI or landing page" | `design-system-architecture.md` (+ optional `dribbble.md` for visual direction) |
| "Aside-style product-app landing" | `aside.md` |
| "Clone / extract tokens from `<url>`" | `clone-from-url.md` + `design-system-architecture.md` |
| "Polish these interactions" / "add motion and states" | `interaction-skill.md` + `../visual-qa.md` |
| "Improve this existing dashboard / internal tool" | `../visual-qa.md` (+ existing project `DESIGN.md` or implicit tokens) |
| "Check or wire React dev tooling" | `react-dev-tooling-skill.md` |

## Phase Final — Design QA & Visual QA (MANDATORY, runs after implementation)

After implementation is complete, **before declaring the task done**, run visual quality assurance following the detailed protocol in **`../visual-qa.md`**.

### Core Visual QA Protocol

Code that "looks correct" in an editor is not verified. Colors render differently, spacing collapses, fonts fail to load, responsive breakpoints break, states are missing. Verify on the rendered surface.

1. **Fixed-State Baseline**:
   - For modifications to existing UI, capture a real baseline BEFORE making code edits. Lock route, view state, viewports (375 / 768 / 1280px, plus wide desktop 1920 / 2560px where applicable), theme (light/dark), test data, and scroll position.
   - Treat a single viewport capture as one sample of the underlying rules: inspect declarative CSS rules, check varying heights/content/input states, and exercise real `wheel`, pointer, and keyboard interactions.
   - Post-change screenshots MUST be captured with identical parameters.
   - **No fake baselines**: If baseline was not captured prior to code edits, do not fabricate one or disguise post-change captures as baselines; disclose baseline absence honestly and verify the post-change state on its own merits.

2. **Defect vs. Taste**:
   - Prioritize objective defects (layout breaks, clipped text, alignment bugs, contrast/a11y violations, broken interactions, missing required content) over subjective taste (minor radius/shade nuance).
   - Do not churn on subjective aesthetic preferences. Localize fixes to affected components.

3. **Distinguish Harness Failures from Product Defects**:
   - Check test harness conditions (CDP timeout, missing browser binary, auth walls, render timeouts) before attributing failures to product code. Harness failures do not prove product failure or success.

4. **Browser Isolation & Safety Boundaries**:
   - Use a **run-owned temporary empty browser profile or isolated empty context** for every verification run.
   - **Strictly NO login**: Do not sign in to any browser, vendor, site, or account, including disposable or test accounts.
   - **NO user state reuse**: Do not import, copy, reuse, or sync user browser settings, extensions, cookies, authentication, or storage state.
   - If a page is authentication-gated, **report authentication as a verification limitation** rather than attempting to bypass or authenticate.
   - **NO autonomous software installs**: Never install browser software, binaries, or npm packages autonomously.

5. **Bounded Progress**:
   - Only re-verify when there is concrete progress (new defect identified, defect fixed, or new diagnostic evidence).
   - If repeated attempts produce the same symptom without new diagnostic insight, stop and disclose the blocker.
   - Avoid fixed review count quotas, dual-oracle rituals, or synthetic status ledgers.

### Visual QA Report Format

After passing QA, provide a concise summary:
- Surfaces and breakpoints tested (375 / 768 / 1280px)
- Baseline status (captured before edit / unavailable)
- States verified (hover, focus, disabled, loading, error, empty)
- Design system compliance: all tokens traced back to `DESIGN.md` or existing token scales
- Objective defects found and fixed during QA
- Unverified boundaries or harness limitations disclosed honestly


## Final notes

- The reference files are *long* and detailed (200–500 lines each). Loading two or three is fine; loading ten is wasteful and contradictory.
- After loading references, **state which files you loaded and why** in one short sentence so the user can sanity-check your routing.
- If the user pushes back on a routing decision ("no, I wanted minimal not soft"), **switch references**, don't argue.
- If unclear after reading the request twice, **ask one focused question** before loading anything: "Are you going for [X] or [Y]?" — better than wasting context on the wrong reference.
