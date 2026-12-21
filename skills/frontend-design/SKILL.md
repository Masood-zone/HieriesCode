---
name: frontend-design
description: Use when building, restyling or reviewing any web page, landing page, dashboard or UI component (HTML/CSS, React, Vue, Tailwind). Decide first, build with the project's own pieces, then look at the render and fix what you see.
---

# Frontend design

## 1. Decide before you code
- Who is it for, and what is the ONE action it should lead to? Put that action where the eye lands first.
- Direction in one sentence ("calm, editorial, lots of white space" / "dense, technical, dark"). Every later choice follows it.
- **Use what the project already has first:** its components, tokens/theme, icon set, spacing and type scale. Only invent a new component or colour when nothing fits, and then define it the same way the project defines its others.
- New project or no system yet: a type pair (display + readable body; the system stack is fine), a palette as CSS variables (1 brand, 1 accent, 5-7 neutrals; see `palettes.md` here when the user gave no colours), and a spacing scale (4, 8, 12, 16, 24, 32, 48, 64 px).

## 2. Layout
- Mobile first: design at 375px, then `min-width: 768px` and `1024px`. Grid/flexbox, no fixed heights on text containers.
- Content max 1100-1280px; body text 60-75 characters per line, 16-18px, line-height 1.5-1.7; one H1; headings on a ratio.
- Spacing only from the scale; related things closer together than unrelated things.

## 3. States most people forget
Build and check each that applies: **loading** (skeleton or spinner, no layout jump), **empty** (say what to do next), **error** (in words, next to the cause, with a way out), **long text** (wrapping, truncation with a title), **1 item vs 100 items**, **disabled**, **hover / focus-visible / active**, **reduced motion** (`prefers-reduced-motion`), **dark mode** if the project has it.

## 4. Components and accessibility (must pass)
- Buttons: primary vs secondary obvious, ≥ 44×44px touch target, real `<button>` for actions and `<a>` for navigation.
- Every input has a `<label>`; errors in text next to the field, not colour alone.
- Images: `alt`, `width`/`height`, `loading="lazy"` below the fold.
- Contrast ≥ 4.5:1 (≥ 3:1 for large text), including placeholder and disabled text you expect people to read.
- Keyboard: everything reachable in a sensible order; focus is always visible.

## 5. Look at it (the loop)
If the `render_page` tool is available, use it; this is how you see what the user will see.
1. Render: `render_page` with the HTML file or the dev server URL, widths 375, 768, 1280.
2. Write down concrete defects from the screenshots and findings: misalignment, overflow or sideways scroll, cramped or uneven spacing, orphaned words in headings, low contrast, things wrapping badly, console errors, failed requests.
3. Fix them (smallest change each), then render again.
4. Stop after 3 rounds, or when the list is empty. Say what you checked.
No `render_page` (Playwright missing)? Reason through the CSS at each width and say in your summary that you couldn't look at it.

## Finishing checklist
- [ ] Matches the project's existing components and tokens before inventing new ones.
- [ ] Every referenced file (CSS, JS, images, fonts) exists; no console errors.
- [ ] Looks right at 375, 768 and 1280px; no horizontal scroll on mobile.
- [ ] The states above that apply are handled.
- [ ] Contrast, labels, alt text and focus states done.
- [ ] Colours, spacing and fonts come from variables/tokens, not one-off values.
