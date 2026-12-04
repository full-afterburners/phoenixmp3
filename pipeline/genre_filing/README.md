# genre_filing

Gives every song one broad genre from the genre list (`genres.txt`, or your own `my-genres.txt`), and
keeps the tags it chose from so genres can be filed again with new settings without asking anyone.

## How a genre is chosen

```
song (MusicBrainz ids) ──► tags
        kept Last.fm tags (lastfm_*, only ever added with your own Last.fm Pro key) first,
        else open tags (genresources.py, kept on the song as open_tags):
            MusicBrainz tags (recording, release group, artist)
            ──► Discogs genres/styles (via the release group's Discogs link)
            ──► Wikidata genres (P136)
        ──► beets' lastgenre: built-in spelling aliases, then up the genre tree
            (libs/beetsplug/lastgenre/genres-tree.yaml) to the nearest listed genre
        ──► config.yaml's lastgenre.fallbacks regexes, only for tags the tree doesn't know
        ──► genre (+ genre_filed = what this step chose)
```

`lastgenre.source` (Determine genre from: album / artist) picks which tag list wins;
`lastgenre.family: sound` and `lastgenre.moves` regroup the tree (`regrouped_chains()`, `use_chains()`).

Songs left alone: a genre already on the list, a genre in `phx_locked` (set by hand or kept from an
imported file). `--refile` re-picks from kept tags (offline) but skips genres that differ from
`genre_filed` (set elsewhere).

## Files

| File | What it does |
|---|---|
| `fillgenres.py` | The Genres step (`python -m genre_filing.fillgenres <run-config> [--pretend] [--refile] [--since <time>] [--ids <file>] [--preview] [--rules <dir>]`), plus the tree helpers the window uses (`allowed`, `list_file`, `tree_parents`, `sound_parents`, `ancestors`) |
| `genresources.py` | `OpenTags`: MusicBrainz / Discogs (`DISCOGS_GAP`) / Wikidata tags; `Refused` (401/403/410: said once, source skipped for the run) vs `Down` (try again next run) |
| `genrerules.py` | Genre settings from the window: `current_rules`, `preview` (two `fillgenres --preview` runs at once: saved vs new), `save` (validated, `RulesError`, written atomically to `my-genres.txt` / `my-genres.yaml`), `songs_preview`, and `Refile` (`--refile` as a polled background job) |

## Who uses it

| Who | Uses |
|---|---|
| `downloadrun.py` | runs `python -m genre_filing.fillgenres` after every download, and with `--ids` for Re-file Genre |
| `app.pyw` | `genrerules`: the genre settings, counting, saving, re-filing |
| `appdata.py` | `fillgenres` tree helpers and `genrerules.current_rules` for the genre chart |
| `opendata.py` | `genresources`' `_get_json`, `Refused`, `Down` for artist pages; `fillgenres.ancestors` |

## Files it reads and writes

`genres.txt` (shipped list), `my-genres.txt` / `my-genres.yaml` (your settings, gitignored, preferred
when present), `config.yaml`'s `lastgenre` section. All live in `pipeline/`, one folder up.

## Tests

No unit tests yet. The Re-file Genre path runs in `dev/tag-editor/edit_test.py` (sandbox); the
window's genre chart in `pipeline/ui/tests/desktop_test.mjs`.
