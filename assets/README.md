# The identity of Primrow

These files are the source of the logo, the colours and the fonts. Change them here first.

| File | Use |
| --- | --- |
| `icon.svg` | The icon of a browser tab, of the demo and of the READMEs |
| `logo.svg` | The icon with the name, for a light ground |
| `icon-1200.png` | The icon with sharp corners, for Shopify and Product Hunt |
| `share.html` | The source of the pictures that a shared link of the demo or of the home page shows |
| `fonts/` | The two fonts and their licence |

## Colours

| Colour | Value | Job |
| --- | --- | --- |
| Plum | `#3b1836` | The main colour: the ground of the icon, the name and the buttons |
| Primrose | `#f6e58b` | Marks what the merchant put first. Always use it with plum. |
| Mauve | `#c9a9c6` | Takes the place of plum on a dark ground |

## Fonts

Use Funnel Display with the weight 700 for the name and the headings. Use Funnel Sans for all other text.

Both fonts have the [SIL Open Font License](fonts/OFL.txt). Keep that file with the fonts when you copy them.

The portal does not use these fonts, because it keeps the style of the Shopify admin.

## After a change

1. Run `node scripts/pictures.ts`. It makes `icon-1200.png` and the pictures for shared links of the demo and of the home page again.
2. Copy `icon.svg`, `logo.svg` and `fonts/` to `docs/`, and `icon.svg` and `fonts/` to `site/`. Each of these folders is a full website, so it needs its own copies. A test compares them.
