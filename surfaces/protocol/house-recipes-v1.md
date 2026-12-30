# house-recipes-v1: the Pi's recipes, told to RupertHome

The recipe service ([`../recipes/README.md`](../recipes/README.md)) keeps the household's recipes and is the only place they change.
With a credential from the household's own RupertHome it sends him a copy, so Rupert can answer from them. The Pi dials out; nothing dials in.

## `POST /recipes`

On RupertHome's house endpoint, with `Authorization: Bearer` and a credential of its own, `recipes`. It can send recipes and
read nothing. At most 1,000,000 bytes:

```json
{"version": 1,
 "kept": [{"id": "r0123456789abcdef", "rev": 3}],
 "recipes": [{"id": "r0123456789abcdef", "rev": 3, "name": "Pancakes", "serves": "Serves 4", "time": "20 min", "ingredients": ["2 eggs"],
              "steps": ["Mix.", "Fry."], "url": "", "added": "2026-12-22T18:00:00Z"}]}
```

- **`kept`** is every recipe the house has now, up to 2000. One that isn't in it was removed: RupertHome marks his copy and stops
  answering from it. Put back, it counts again.
- **`recipes`** are whole, only those the last answer asked for, up to 50.

The answer is `{"version": 1, "want": ["r0123456789abcdef"]}`: the recipes RupertHome lacks or has in another revision, up to 50. The Pi sends
those in the next letter, until the answer is empty. A lost letter costs nothing, because each one says everything that is kept.

The Pi sends when the service starts and when a recipe is added, changed, removed or put back. Showing one on the tablet sends nothing. A letter
that fails is tried again after a minute, then after twice as long each time, up to an hour.
