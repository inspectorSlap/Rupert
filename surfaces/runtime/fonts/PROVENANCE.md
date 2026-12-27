# Bundled fonts

All three families are SIL Open Font License 1.1. Each folder holds the family's `OFL.txt`.
The font files are byte-identical to upstream; only the file names were shortened, because
brackets and commas in the upstream names break Qt resource lists. Nothing was subset,
instanced or renamed inside the font, so the Reserved Font Name on Josefin Slab is respected.

Source: `github.com/google/fonts` at commit `4662aa00aa3cbe69de11428b65ead922c2ab9683`,
fetched 2026-12-06.

| File here | Upstream path | SHA-256 |
|---|---|---|
| `dm-sans/DMSans-Variable.ttf` | `ofl/dmsans/DMSans[opsz,wght].ttf` | `8cd08d97e89c24d0aa92edd2f0f4c8ee6195eee9b7c9f154865a58b02f0c1c0d` |
| `josefin-slab/JosefinSlab-Variable.ttf` | `ofl/josefinslab/JosefinSlab[wght].ttf` | `52f8addf239848d129cfde96c3290b78e271ad657ef5645068d4f08046c2d1b8` |
| `space-mono/SpaceMono-Regular.ttf` | `ofl/spacemono/SpaceMono-Regular.ttf` | `95837e182baeeada83368f7748db28357f0a1b75c6b84ff7065b5edf933c8e18` |

DM Sans and Josefin Slab are variable fonts. Packs select weight and optical size with
`font.variableAxes`, which needs Qt 6.7 or later. The tablet runs 6.12.0. Whether FreeType on
the tablet honours the axes has not been checked on the device.
