# Novi Corpus mockup: design tokens

Extracted from `mockup/mock.css` and `mockup/home.css`. These are the only values Cursor needs; do not invent new ones.

## Type

- Family: **Archivo** (self-hosted, `mockup/assets/archivo-400.ttf`, `-500.ttf`, `-600.ttf`).
- Weights in use: 400 body, 500 headings and buttons, 600 emphasis.
- Base: 16px, line-height 1.55, `-webkit-font-smoothing: antialiased`.
- h1: `clamp(52px, 7.2vw, 96px)`, line-height .96, letter-spacing -.045em.
- h1 (secondary blocks): `clamp(42px, 4.6vw, 66px)`, line-height 1.02.
- h2: 40px, line-height 1.12, letter-spacing -.025em.
- h3: 22px, line-height 1.3, letter-spacing -.01em.
- `.lead` 20px / 1.55 muted. `.small` 15px / 1.6 muted.
- `.eyebrow` 12px, letter-spacing .2em, uppercase, colour `--dim`.
- Numeric data uses `font-variant-numeric: tabular-nums` (`.mono`).

## Colour: dark (default, `:root`)

| token | value | use |
|---|---|---|
| `--bg` | `#090909` | page |
| `--panel` | `#0e1012` | cards |
| `--panel-2` | `#131619` | nested surfaces |
| `--panel-3` | `#171b1f` | inputs, chips |
| `--ink` | `#F2F0EA` | text |
| `--muted` | `rgba(242,240,234,.62)` | secondary text |
| `--dim` | `rgba(242,240,234,.38)` | labels, captions |
| `--line` | `rgba(242,240,234,.10)` | hairlines |
| `--line-2` | `rgba(242,240,234,.18)` | stronger rules |
| `--blue` | `#7FB0F5` | primary accent |
| `--blue-hi` | `#9CC0F6` | hover |
| `--mint` | `#6FD6B0` | positive |
| `--gold` | `#E8C77A` | records / warnings |
| `--red` | `#FF8A84` | destructive |
| `--grad` | `linear-gradient(95deg,#DCE9FB 0%,#9CC0F6 45%,#5E9BEF 100%)` | headline gradient |
| `--glass` | `rgba(255,255,255,.028)` | glass panels |
| `--shadow` | `0 30px 80px rgba(0,0,0,.45)` | elevated cards |
| `--radius` | `18px` | default radius |

## Colour: light (`:root[data-theme="light"]`)

| token | value |
|---|---|
| `--bg` | `#F4F1E9` |
| `--panel` | `#FFFFFF` |
| `--panel-2` | `#FAF8F3` |
| `--panel-3` | `#F1EDE4` |
| `--ink` | `#0B0B0C` |
| `--muted` | `rgba(11,11,12,.66)` |
| `--dim` | `rgba(11,11,12,.42)` |
| `--line` | `rgba(11,11,12,.10)` |
| `--line-2` | `rgba(11,11,12,.18)` |
| `--blue` | `#2F6BD8` |
| `--blue-hi` | `#3E7BE8` |
| `--mint` | `#1E9C72` |
| `--gold` | `#A97B22` |
| `--red` | `#C2453D` |
| `--grad` | `linear-gradient(95deg,#2F6BD8 0%,#3E7BE8 50%,#6D9CF0 100%)` |
| `--glass` | `rgba(255,255,255,.7)` |
| `--shadow` | `0 24px 60px rgba(20,20,20,.08)` |

## Layout

- Container: `max-width:1240px`, `padding:0 32px`.
- Top bar: sticky, height 74px (76px on home), `backdrop-filter: blur(14px)`, background `color-mix(in srgb, var(--bg) 82%, transparent)`, bottom hairline `--line`.
- Breakpoints: 1080px, 900px, 760px, 720px.
- Theme switch: two buttons writing `data-theme` on `<html>`, persisted in localStorage, no flash on load.

## Motion

- Reveal on scroll: `IntersectionObserver`, `rootMargin:0px 0px -8% 0px`, `threshold:.12`, class `.in` added once.
- `?static` in the query string disables reveals (used for screenshots).
- Everything respects `prefers-reduced-motion: reduce`.
