# Frontend Design References — Index

All bundled design references live flat in this directory (`references/design/`). See the sibling `README.md` for the Brief → Build → Subtract → Verify workflow and `../visual-qa.md` for visual verification.

**Inventory:** 7 reference files in `references/design/` (excluding this index).

| File | Purpose | Load when |
|---|---|---|
| `README.md` | Entry router and workflow: Brief → Design System Check → Primitive Showcase Gate → Subtract → React Dev Tooling Gate → Visual QA. | Any UI implementation, styling, redesign, or visual decision. |
| `design-system-architecture.md` | Defines the 7-section `DESIGN.md` structure (atmosphere, color tokens, typography scale, spacing system, components, motion, depth), creation workflow, and validation rules. | Phase 0 fires and no `DESIGN.md` exists in a greenfield project, or when extracting a design system from existing code. |
| `dribbble.md` | Optional real-world visual direction and craft research workflow: search by category + mood, visually inspect rendered shots (never judge from titles alone), extract concrete principles into `DESIGN.md`, and filter out non-functional eye-candy. | Greenfield UI, visual polish, redesigns, editorial/infographic layouts, or mood calibration when visual inspection is available. |
| `interaction-skill.md` | Composable interaction mechanics: state matrices, hover/focus layout stability, spatial continuity, input-responsive motion, WCAG 2.2 checks, reduced-motion parity, and real-browser interaction QA. | The work includes meaningful hover/focus/press/open-close/loading/success/error behavior or motion mechanics. |
| `clone-from-url.md` | Runtime design-system extraction from a live URL via real browser `getComputedStyle` sweeps, state/motion capture, and `DESIGN.md` synthesis. | The user gives a live URL to extract tokens from or rebuild. |
| `react-dev-tooling-skill.md` | Dev-only wiring and check patterns for `react-grab`, `react-scan`, and `react-doctor` in React projects. | Inspecting or configuring React dev tooling. |
| `aside.md` | Bundled brand `DESIGN.md` reference example (bright product-app marketing, custom display type, soft squircle controls, browser-product framing). | The user asks for an Aside-style product-app aesthetic or wants a concrete worked `DESIGN.md` example. |
