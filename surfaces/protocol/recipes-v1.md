# recipes-v1: the recipes the family sent to the kitchen

Status: 2026-12-22. A recipe viewer on a tablet that is sent its recipes; it does not search for them. Schema: [`schemas/recipes-v1.json`](schemas/recipes-v1.json). The recipes live in the Pi's recipe service
([`../recipes/README.md`](../recipes/README.md)); a gateway passes them on and keeps nothing.

- **Negotiation:** `recipes-v1` in the tablet's `actions`, after `scene-save-v1`, with room-lights-v1. Every gateway takes the
  word; one started without `--recipes` never answers it, and the tablet then shows no way to recipes.
- **`recipes`** (gateway to tablet): after the capabilities and whenever anything changes. `recipes`, up to 200, the last shown
  first: `{"id", "rev", "name", "serves", "time", "ingredients", "steps", "shown"}`, the two last but one as counts. `sent`, when
  something was ever sent and is still there: `{"id", "n", "ago"}`; `n` goes up by one each time a person sends or shows a
  recipe, `ago` is in seconds. A tablet that sees a new `n` opens that recipe; the same `n` again (a dropped link) does nothing.
- **`recipe_get`** `{"id"}`, answered by **`recipe`** (the whole one: up to 100 ingredients of 240 and 80 steps of 1200 characters,
  counted as UTF-16) or **`recipe_none`** `{"id"}` (removed, or the service is away).
- **`recipe_remove`** `{"id"}`: the next `recipes` is the answer. It can be put back on the recipes page.

Everything is plain printable text: no markup, link or picture reaches a tablet. The gateway checks each frame against the schema
before it is sent and drops one that does not fit, because a tablet ends its session on a frame outside the contract and a recipe
must never cost the kitchen its lights. The tablet keeps the last recipes it opened in memory, so one stays readable with the link down.

On the Pi: `--recipes /run/rupert-recipes/recipes.sock`, or `"recipes": {}` in a room file.
