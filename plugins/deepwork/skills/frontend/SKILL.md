---
name: frontend
description: "MUST USE for ANY frontend, web UI, UX, or visual work — building, styling, or redesigning pages/components, React project setup, performance audits, design QA. Routes two rulesets plus Visual QA: design (DESIGN.md architecture, Brief -> Build -> Subtract -> Verify workflow, composable interaction mechanics, runtime URL extraction, React dev tooling checks, and bundled brand reference example), perfection (Lighthouse 100 in every category via real Playwright Chromium audits, NEVER the lighthouse CLI, never by weakening UX, plus state-and-flow verification), and visual-qa. Triggers: frontend, UI, UX, design, redesign, styling, layout, animation, motion, interaction, interaction mechanics, state, reduced-motion, taste, minimal, anti-slop, polish, DESIGN.md, react setup, react-scan, react-doctor, lighthouse, performance, Core Web Vitals, LCP, CLS, INP, SEO, accessibility, a11y, WCAG, audit my site, make this faster, clone site, clone from url."
---

# Frontend

This file is a router, not a rulebook. The rules live under `references/` across two rulesets (`design` and `perfection`) plus `visual-qa.md`; your first job is to load the smallest set of files that covers the request, state which you loaded in one sentence, then execute under their guidance. Loading nothing and freestyling produces generic AI-slop output; loading everything wastes context.

## Phase 0 — Route (before any UI work)

| Request involves… | Read |
|---|---|
| ANY UI implementation, styling, redesign, or visual decision | `references/design/README.md` FIRST. Governs the Brief → Build → Subtract → Verify workflow: restrained defaults for internal tools/dashboards/reports/charts; small adjustments inspect touched tokens/components without forcing `DESIGN.md`; subtracts decorative clutter while strictly preserving required content; checks already-available React dev tooling without unauthorized installs; routes to local design references. |
| Writing or modifying frontend code, OR auditing performance / SEO / accessibility / quality | ALSO `references/perfection/README.md`. Lighthouse 100 in every category, measured on real Playwright Chromium (never the `lighthouse` CLI), achieved through architecture — never by dropping animations or hiding/deleting required content. |
| Any state or flow change: loading, saving, requests, preconditions, saved/restored state, or a multi-step flow | ALSO `references/perfection/state-and-flow.md`. Write the state table before code; bind responses to their request and target, and define re-entry plus keep/clear behavior. |
| Visual QA, before/after verification, screenshot audits, UI defect triage, or checking responsive breakpoints | `references/visual-qa.md`. Enforces fixed-state before/after comparison, defect vs. taste distinction, bounded progress, and distinguishing harness failures from product defects. |

**For implementation work, design + perfection load together.** A page that hits Lighthouse 100 but looks like AI slop has failed; a page that looks beautiful but ships a 2 MB bundle has failed. Both win or neither does.

## Brief — decide what the screen is for

Before building or changing a screen, record the brief in `DESIGN.md` beside the screen or, when the project has none, in the change description:

- **Goal and primary action**: what the user needs to accomplish and the single main action.
- **Information priorities**: the first three things the screen must communicate, in reading order.
- **Required content**: every required input, datum, label, action, and piece of copy. Subtraction must preserve all of it.
- **State table** for any state or flow change: use `references/perfection/state-and-flow.md` to record every reachable state, what decides it, what the user sees, the next action, requests that run, and what must not show. Include request-target binding, re-entry, and keep/clear behavior where applicable.

For a familiar interaction, you can reference a specific screen or flow in a released product, such as filtering the issue list on GitHub. Name the product and screen, identify the behavior worth carrying over, and adapt it to your own interface. Don't copy the reference product's logos, branded illustrations, or other brand assets.

When showing your own product in a landing page or other promotional graphic, use a screenshot of the actual running product in the state you're describing. You can crop or frame it without changing what it shows. Don't use generated or redrawn UI as a product screenshot.

## Ruleset 1 — design (`references/design/`)

The bundled design reference library under `references/design/` contains seven reference files cataloged in `_INDEX.md`:

| File | Read when |
|---|---|
| `README.md` | Entry workflow: Brief → Design System Check → Primitive Showcase Gate → Subtract → React Dev Tooling Gate → Visual QA. |
| `design-system-architecture.md` | The project has no `DESIGN.md` (defines the 7-section structure to create first for greenfield UI), or you are extracting a design system from existing UI code. |
| `dribbble.md` | Optional visual direction and craft research (search by product category + mood, visually inspect 3–5 shots, extract concrete hierarchy/whitespace/color/elevation principles into `DESIGN.md` while filtering out non-functional eye-candy). |
| `interaction-skill.md` | The work includes meaningful hover/focus/press states, open/close transitions, spatial continuity, loading/success/error transitions, keyboard focus behavior, or reduced-motion behavior. |
| `clone-from-url.md` | The user gives a live URL to extract runtime design tokens, states, and motion from a real browser. |
| `react-dev-tooling-skill.md` | A React project uses or asks about `react-grab` / `react-scan` / `react-doctor`, or you need the dev-only gating pattern (`NODE_ENV === 'development'`). |
| `aside.md` | Concrete bundled brand `DESIGN.md` reference example (bright product-app marketing, custom display type, soft squircle controls). For other aesthetics or brands, define project tokens directly in `DESIGN.md` per `design-system-architecture.md` or extract runtime tokens via `clone-from-url.md`. |

## Ruleset 2 — perfection (`references/perfection/`)

| File | Read when |
|---|---|
| `README.md` | Any frontend code is written or audited. Carries the seven tenets: real-browser audits only, 100-in-every-category floor, fix-at-the-architecture, never weaken UX for points, design-system compliance checks, and the response format for audit reports. |
| `react-perf-tooling.md` | Before ANY React audit. The Playwright + `playwright-lighthouse` + `react-scan/lite` injection recipe, per-route render budgets, and the React-specific root-cause checklist. Lighthouse 100 with 30+ unnecessary renders is NOT done. |
| `state-and-flow.md` | Any loading, saving, request lifecycle, precondition, saved/restored state, or multi-step flow change. |

The retained `scripts/perfection/lighthouse-audit.py` is a legacy helper and **must not be used as a browser verification entry point**: it does not satisfy the run-owned endpoint contract and may install missing dependencies. Use the canonical TypeScript example in `references/perfection/README.md`; if its existing dependencies are unavailable, report the browser-verification limitation without installing anything. Run mobile AND desktop presets, 3–5 runs, take the median, and diagnose from the JSON report.

## Quick routes — most common requests

| Request | Load |
|---|---|
| "Build a greenfield UI or landing page" | `design/README.md` + `design/design-system-architecture.md` + `perfection/README.md` |
| "Aside-style product-app landing" | `design/README.md` + `design/aside.md` + `perfection/README.md` |
| "Clone this site" / "rebuild `<url>`" | `design/README.md` + `design/clone-from-url.md` + `perfection/README.md` |
| "Improve this existing UI / internal tool / dashboard / report layout" | `design/README.md` (brief + restrained default) + `references/visual-qa.md` + `perfection/README.md` |
| "Visual QA this page" / "check before and after" | `references/visual-qa.md` |
| "Polish these interactions" / "add motion and states" | `design/README.md` + `design/interaction-skill.md` + `references/visual-qa.md` + `perfection/README.md` |
| "Add or fix loading, saving, or restored state" / "build a multi-step flow" | `design/README.md` + `perfection/state-and-flow.md` + `references/visual-qa.md` + `perfection/README.md` |
| "Audit my site" / "make this page faster" | `perfection/README.md` (+ `perfection/react-perf-tooling.md` if React) |
| "Set up this React project" | `design/README.md` + `design/react-dev-tooling-skill.md` |

## Shared axioms (all rulesets agree — apply always)

- **Brief → Build → Subtract → Verify workflow**:
  - Clarify user goal, primary action, information hierarchy, and required content upfront.
  - Internal tools, dashboards, reports, and charts default to restrained, clear, content-first layouts; expressive atmosphere is opt-in.
  - For small adjustments, inspect touched tokens or adjacent styled components directly without forcing `DESIGN.md` or full-page redesigns.
  - Subtraction removes decorative excess; NEVER delete, omit, or merge required content (fields, inputs, columns, copy) to fit a layout or buy points.
- **Visual QA uses fixed-state before/after**:
  - Lock route, view state, viewport (375 / 768 / 1280px, plus wide desktop 1920 / 2560px where layout can stretch), theme, test data, and scroll position before editing.
  - Treat a single viewport capture as one sample of the underlying rules: inspect declarative CSS rules, test varying heights, content lengths, and input states, and exercise real `wheel`, pointer, and keyboard interactions.
  - Never fake or back-date a baseline if pre-change capture was missed; disclose baseline absence honestly.
  - Distinguish objective defects from subjective taste; prioritize defect resolution over aesthetic churning.
  - Distinguish test harness failures from product defects; disclose limitations honestly.
- **Browser isolation & security boundaries**:
  - Use a run-owned temporary empty browser profile or isolated context only.
  - Strictly NO login or account use (including disposable or test accounts).
  - NEVER copy, import, or reuse user browser profiles, cookies, extensions, or storage.
  - NEVER install browser binaries or software packages autonomously.
  - If a surface is authentication-gated, report authentication as a verification limitation rather than attempting to bypass or authenticate.
- **Never weaken UX to buy points.** No dropping animations, hiding content, or simplifying interactions for a score or a deadline.
- **No emojis as icons.** SVG icon sets only (Lucide, Heroicons, Radix, Phosphor).
- **GPU-composited animation only** — `transform`, `opacity`, `filter`; never animate layout properties.
- **Hover/focus layout stability** — Never change `padding`, `margin`, `border-width`, `font-weight`, `font-size`, or `letter-spacing` on hover or focus; reserve resting border width with `border-color: transparent` and vary only color, shadow, outline, or composited `transform`/`opacity`.

## When to load something else instead

| Situation | Approach |
|---|---|
| Driving a browser for Visual QA or runtime token extraction | Use pre-installed Playwright CLI or existing project Playwright scripts in a run-owned isolated temporary browser context (never install browser binaries autonomously). |
| Pure TypeScript/backend/CLI logic with zero visual surface | Use the standard engineering workflow directly — this skill adds nothing there. |

## Activation

Use for any frontend, web UI, UX, visual, design, styling, layout, animation, performance, accessibility, or SEO work — building, redesigning, auditing, or generating mockups. Not for backend, CLI, or pure-logic tasks with no visual surface.

## Codex Compatibility

- When this skill mentions TodoWrite, use Codex `update_plan`.
- When this skill mentions OpenCode `task(...)`, preserve its task contract and use the current callable Codex dispatch route.
- When this skill mentions OpenCode-specific tool names, choose the nearest callable Codex tool with the same intent and preserve the workflow contract.

### Callable Dispatch Contract

The current callable dispatch-tool schema is the only authority. Examples are not feature proof; omit hidden fields.

Compatibility routing never relaxes role delegation permission, target allowlists, or workflow ownership. For generic dispatch without a role prompt, include the child reporting defaults in the assignment. Only call `create_goal` when a user, system, or developer instruction explicitly requests runtime goal creation. Ordinary workflow, planning, delegation, or a `GOAL:` line does not qualify.

Use the first permitted route in this order:

1. **Exact profile** — use `agent_type`, `agent_path`, or `agent_nickname` only when the current callable schema explicitly guarantees it selects a generated `dw-*` profile.
2. **Direct composition** — use only when the current callable schema exposes every model field required by the role, the schema-exact `reasoning` or `reasoning_effort` field when the role requires reasoning, the role's full system/developer instructions, and all required skills. Report this route as composition, not exact-profile selection.
3. **V1/V2 generic or flat dispatch** — state the permitted role, bounded goal, and material constraints clearly; the brief prompts below are optional guidance. The child keeps its default or inherited runtime model unless the callable schema exposes and receives a valid explicit override.
4. **Local execution** — resolvable non-product routine work may run directly without entering dispatch routing. Otherwise use this fallback when no callable native dispatch tool is available. When delegation is not permitted, preserve the role contract and its workflow owner rather than routing around that restriction.

For generic or flat dispatch, clear prose is sufficient. These labels are illustrative, not required protocol fields or report sections:

`GOAL:` Describe the permitted role, bounded outcome, and material scope/ownership constraints.
`STOP WHEN:` Describe the observable completion condition and relevant non-goals.
`EVIDENCE:` Describe useful completion evidence; the worker may find corresponding resources within scope.

Workers may discover relevant resources within the communicated scope; do not require exhaustive file lists, per-item revision/hash/receipt locks, or fixed report fields. Discovery does not expand permissions or bypass material ownership, irreversible-operation, or protocol/integrity identity boundaries. Workers run lightweight local checks for substantive changes and return outcomes, changes, local evidence/results, and material risks or unverified coverage in conversation, not workspace reports. The orchestrator owns integration and consolidated global/heavy verification, not full suites per small task; required safety, release, pre-commit, and user checks remain binding. A generic brief does not load a profile, select a model, attach a skill, or enable a missing feature.

When the planning logical-tier selector chooses the unsuffixed normal profile and the callable schema proves exact-profile selection is available, the V1 example is `multi_agent_v1.spawn_agent(agent_type="dw-plan-critic", message="Read <plan path>. Review it against <relevant user decisions and constraints>. Return blockers with supporting evidence.")`. V1 may send `model` only when the current callable schema exposes `model`. V1 may send exactly the schema-named `reasoning` or `reasoning_effort` field only when that exact field is exposed. If either field is hidden, omit it; never send both reasoning spellings. V1 may add `fork_context` only when the callable V1 schema exposes it and an explicit inheritance decision requires it.

V2-style flat dispatch uses `spawn_agent` to create, `wait_agent` to await, `followup_task` to continue, and `interrupt_agent` to stop. Use each flat tool only when it is present in the current callable schema and pass only parameters exposed by that tool's schema. No stable `multi_agent_v2` namespace is guaranteed. V2-style flat tools never receive `fork_context`. Never synthesize a namespace, copy parameters between tools, or add hidden parameters.

Only when the callable schema exposes `fork_turns` may the agent use `fork_turns: none` to request no context. If `fork_turns` is hidden, omit it. Other `fork_turns` values are only for explicit branch exploration.

`task_name` is an identity, not a profile selector. Do not pass `dw-*.toml` as a prompt, item, or skill attachment: generated TOML files are installation artifacts, not runtime skills.
