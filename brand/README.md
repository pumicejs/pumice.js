# Pumice brand kit

Pumice is volcanic foam that set into stone: solid, full of holes, and light enough to float. That is the framework too. You write a folder of route files and get a validated, typed HTTP API, without ceremony.

## Logo

- **The bubble.** The bite in the p and the dot on the i are the same circle. The bubble leaves the stone and lands on the i. Never resize one without the other.
- **The wordmark** always reads `pumice`, lowercase. Use the drawn files; never set the name in a typeface as a stand-in.
- **The mark** is the p on its own. From 32px up, use the full mark with its three pores. Below 32px, use the small mark, which keeps only the counter and the bite.
- **Ink.** On light grounds: Basalt with a Sea dot. On dark grounds: Stone with a Sulphur dot. On Sulphur: all Basalt. One-color print: black or white.
- **Clear space** is one dot on every side. The wordmark is never narrower than 72px.
- **Don't** outline it, rotate it, add a shadow or gradient, recolor single letters other than the dot, or put it on a photo.

## The waterline

The brand's one graphic device. Split the picture into two flat fields. The word sits on the line; only the leg of the p goes under, in the color of the sky.

- `pumice.js` is Sulphur over Sea. `@pumicejs/client` is Stone over Sea. `@pumicejs/docs` is Sea over Basalt.
- The line is always horizontal, straight and full width. No waves, no foam, no gradient.
- Text goes below the line, to the right of the leg.
- Use it for banners, social cards, icons and title slides. Inside the product, don't.

## Color

- **Sulphur** `pumice-sulphur` is the loud one. Give it a whole field or one small thing, such as a primary button. Never use it as text on a light ground.
- **Sea** `pumice-sea` is the deep field, and the link color on light pages.
- **Basalt** `pumice-basalt` is the ink.
- **Stone** `pumice-stone` is the quiet field, and the ink on dark.
- Product screens are built from the theme tokens (`pumice-bg`, `pumice-text`, `pumice-link` and so on), which are mostly neutral. Text on `pumice-accent` is always `pumice-on-accent`.
- HTTP methods have their own colors, `pumice-method-get` to `pumice-method-head`. The word is always there too, so color is never the only signal.
- Every text color reaches 4.5:1 on the grounds its note names, in light and dark.
- Focus is a solid 2px `pumice-focus` ring with a 2px offset.

## Type

- **Gabarito** for `display`, `title` and `heading`. It shares the wordmark's round bowls and straight stems.
- **Geist** for `body`, `label` and `small`.
- **Geist Mono** for `code`: routes, commands and package names.
- All three are free on Google Fonts. Sentence case everywhere. No all-caps labels.

## Voice

Plain, exact and short. Say what it does, then show the code.

- Yes: "Write a folder of route files, get a validated, typed, introspectable HTTP API without ceremony."
- Yes: "Responses are not validated at runtime." State limits as plainly as features.
- No: "Blazing-fast, next-generation API framework." Don't claim speed or size without a published measurement.
- The line under the logo is "Typed APIs from a folder of files". No exclamation marks, no emoji.

## Name

- In a sentence it is `pumice.js`, lowercase, even at the start.
- Packages are `pumice.js`, `@pumicejs/client` and `@pumicejs/docs`. The handle is `pumicejs`.
- Don't write "PumiceJS" or "Pumice.JS".
- The package is `pumice.js`. Never write `npm install pumice`: that is a different name on npm, and not ours.

## Shape and icons

- Flat color and hairline borders (`pumice-border`). No shadows on brand pieces, no gradients.
- Corners: `pumice-radius-sm` for tags, `pumice-radius-md` for controls, `pumice-radius-lg` for cards. Brand fields are square.
- Interface icons are line icons with a 1.75 stroke on a 24px grid and round caps, like the ones in the docs viewer.

## Files

| Need | File |
| --- | --- |
| Logo on a light page | `logo/pumice-wordmark-on-light.svg` |
| Logo on a dark page | `logo/pumice-wordmark-on-dark.svg` |
| Logo on Sulphur | `logo/pumice-wordmark-on-sulphur.svg` |
| One-color logo | `logo/pumice-wordmark-black.svg`, `-white.svg` |
| The p, 32px and up | `logo/pumice-mark-{basalt,stone,black,white}.svg` |
| The p, below 32px | `logo/pumice-mark-small-{basalt,stone,black,white}.svg` |
| Logo as PNG | `logo/png/` |
| Browser tab | `icon/favicon.svg`, `favicon.ico`, `favicon-{16,32,48}.png` |
| GitHub and npm avatar | `icon/app-icon-1024.png` |
| App and touch icons | `icon/app-icon-{192,512}.png`, `icon/apple-touch-icon.png` |
| Banner | `banner/pumice-banner-{sulphur,stone,sea}.svg` |
| Top of the three READMEs | `.github/banner.svg`, `banner-client.svg`, `banner-docs.svg`: the same banners at the paths the READMEs link to |
| GitHub social preview | `social/{pumice-js,client,docs}.png` |
| Colors, fonts, spacing for CSS | `tokens/pumice.css` (dark theme on `html.dark` or `data-theme="dark"`) |
| The same as data | `tokens/tokens.json` |

## Rebuild

All of it is generated from `source/geometry.mjs` (the drawing) and `source/palette.mjs`
(colors, type, spacing). Change those, then run:

```sh
node brand/source/build.mjs
```

It needs Node, a local Chrome for the PNGs, and a connection for the fonts on the social cards.
