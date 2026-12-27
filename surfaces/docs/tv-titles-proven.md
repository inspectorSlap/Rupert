# What the TV title forms did

`gateway/tv-titles/launch-table.json` holds the ways the helper app on a TV may open a title. Each was tried on a TV with a person watching, the app
closed or stopped first, one attempt at a time. This page is what they saw, the record each row of the table names.

**2024 Samsung TV** (Tizen, DU7200 line)

| Row | Date | What happened |
|---|---|---|
| `prime` | 10 December 2026 | Prime Video opened at the series |
| `youtube` | 10 December 2026 | The video played |
| `hulu` | 10 December 2026 | The profile picker, then the series |
| `hbo` | 10 December 2026 | The profile picker, then the show, at the episode last watched |
| `hbo-video` | 12 December 2026 | HBO Max came to the front in 12 seconds, at the title |
| `netflix` | 10 December 2026 | The film played, with no question first |
| `plex` | 10 December 2026 | A film in Plex's own catalogue played |
| `disney` | 10 December 2026 | Asked to sign in again, then went on to the film |
| `plex-library` | 10 December 2026 | A film on a library server opened |

**2022 Samsung TV** (Tizen 6.5, S95B line), 12 December 2026: every row opened its title but `hbo`, which wasn't tried there.

## What went wrong on the way

- An id the app doesn't have, a sample from another country, left the TV needing a power restart. So did a guessed form for Netflix. That's why the table
  holds only forms that worked, and why an id must match its row's pattern.
- After both, the TV's own interface still answered "on". Only a person can say that the TV works.
- A bare id only opens HBO Max. It needs the `type` as well.

A TV of another year is another family in the table. Nothing proven on one is switched on for another without its own attended test:
[gateway/tv-titles/README.md](../gateway/tv-titles/README.md), "Adding or changing a row".
