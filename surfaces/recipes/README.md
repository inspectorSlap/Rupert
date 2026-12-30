# recipes: what the family cooks from

One service on the Pi (`rupert-recipes`). A person sends a recipe from a computer or phone; it is kept here for good and shown on
the kitchen tablet, so a recipe outlives the website it came from, and it can be edited.

    a browser --HTTP, port 9459, home network--> rupert-recipes --Unix socket--> the kitchen's gateway --TLS, recipes-v1--> the tablet

| File | What it is |
|---|---|
| `extract.py` | a page's schema.org `Recipe`, or text with its headings, to plain bounded text |
| `fetch.py` | a pasted link's page: only http(s) pages on the internet, never an address in the house |
| `store.py` | one JSON file for each recipe in `/var/lib/rupert-recipes`; the 20 versions before; removed ones |
| `service.py`, `page.html` | the page, and the gateways' socket |
| `home.py` | tells your own Rupert Home agent what is kept, if you connect one |
| `pi/` | the unit, its directory and its installer (`tools/ops/refresh-pi-recipes.sh`) |

- **Three ways in.** The bookmark button takes the recipe out of the page that is open, so a site that refuses the Pi, or wants a
  sign-in, works too. A pasted link (with a title beside it, as a phone shares it) is fetched by the Pi. Pasted text needs its
  Ingredients and Directions headings; without them the page asks which part is which.
- **Kept.** Nothing is ever deleted: Remove moves a recipe aside and Put back returns it; each change keeps the version before. A
  recipe a person has edited is not overwritten when its page is sent again. "Download a copy of all of them" is one JSON file.
  The versions before and the removed ones are only on the Pi's card until a backup is made: `pi/bootstrap/backup.py` takes it along.
- **Who may use it.** Anyone on the home network, as with the tablets. Another web page may not: a change needs the key that the page and its
  button carry, and the Pi answers only to its own names. Nothing is published. Two things leave: the fetch of a pasted
  link and, only with a credential from your own [Rupert Home](../protocol/house-recipes-v1.md), a copy of the recipes to it.
- **The log** has kinds and counts, never a name or a word of a recipe.

Tests: `cd recipes && python3 -m unittest`.
