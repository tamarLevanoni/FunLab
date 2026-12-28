# FunLab data decisions

## Activity records and guidance files

The catalog stores each game's audience in `recommendedAge`. For a grade in a source or chat message, Pre-K means ages 4–5, K means 5–6, and grade 1 means 6–7. Add one year for each grade up to grade 12 (17–18). Use the youngest age of the first grade and the oldest age of the last grade. A `null` bound leaves that end open. An entirely `null` range means the source gives neither age nor grade. Converted grade ranges and stated ages use the same fit checks.

The *Play It Fair!* import reviewed 81 activities and added 55 playable games. Eleven activities matched existing gameplay, including *The Human Knot* (*All Tangled Up*) and *Human Telephone* (*Telephone*). Fifteen cards stayed outside the catalog because they call for reflection, art projects, facilitated simulations, or a separate lesson. The chain-tag rules in *Octopus (Chain Tag)* warrant a separate record from the existing seaweed version. Ages, group sizes, venues, and durations follow the activity cards. Seven short games use the source’s time index for their duration.

The guidance manifest records each guide’s ID, title, relative path, media type, and Markdown SHA-256 checksum. Paths are relative to `data/knowledge/`.

The Markdown guides transcribe their source text. In the CDC booklet, the age checklists, tips, and tracker labels retain their original wording. The Wisconsin 4-H tables keep each characteristic and its programming guidance on the same row. The original Playworks guide is stored under `data/catalog/sources/`. Its full facilitation chapter on PDF pages 8–10 appears in the guidance Markdown. Its individual game cards supply catalog records.

The Equitas *Play It Fair!* guide includes reference sheets 6, 8–10, and 13–17, including 17-A through 17-C, and the example about responding to a problem in the group. Equitas permits reproduction for human rights education with acknowledgment of the source.

Verification used local files. The catalog import preserved all 139 prior game records and reconciled 167 additions and 48 duplicates against the three activity sources. The knowledge cleanup removed the legacy extracts and raw files. The checks verified each guide's encoding, checksum, and headings.
