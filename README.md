# HSK Flashcards

**👉 Ouvrir l'app : [yohannreynaud.github.io/Flash-cards](https://yohannreynaud.github.io/Flash-cards/)**

An offline flashcard PWA for learning HSK 3.0 Chinese vocabulary (French meanings), built for iPhone.

> J'ai créé cette app parce que j'en avais marre des applications freemium qui tentent de nous faire payer pour la moindre option. Maintenant j'ai ma propre appli, et je suis ravi si d'autres veulent l'utiliser aussi. Elle est gratuite, sans compte, sans publicité, et fonctionne entièrement hors ligne.

- Plain HTML/CSS/JS, no build step. GitHub Pages serves the repo root.
- On first launch, the built-in decks are imported into IndexedDB: `data/hsk1.csv` (HSK 1, Chinese) and `data/english-c1.csv` (300 C1-C2 English words with French meanings, IPA pronunciation and an example sentence with its French translation). Other decks can be imported from the Decks page (see [Importing a deck](#importing-a-deck)). Swiping the back of a card up opens a sheet with its example, then for Chinese cards a **Même écriture, autres tons** list (shown before the elements, each word with its pinyin and meaning) of the deck's words with the same pinyin but for the tones (e.g. 买 mǎi / 卖 mài; Japanese cards are left out), its elements, and the other cards of the deck sharing one of its Chinese characters, grouped by character, and last **Mêmes clés**: the deck's words with a character sharing a key (Kangxi radical) with one of the card's characters, grouped by key with its French name (e.g. 辶 marche for 这: 还, 边, 知道…; words sharing only the same character are left to the list above). The keys of about 10,000 characters and kanji come from `radicals.js`, generated from [Make Me a Hanzi](https://github.com/skishore/makemeahanzi) and KANJIDIC2 (© EDRDG, CC BY-SA 4.0). Tapping a word opens it in the sheet, with a way back. One deck is practised at a time, each with its own progress. The Search page finds a card of the current deck by its characters, its pinyin (tones typed with marks, digits, wrong ones or none), its rōmaji or its French meaning, ignoring case and accents; tapping a result opens the card in the same sheet.
- Learning follows the Leitner system: unlimited boxes (shown numbered from 0; the code and the saved progress number them from 1), answered by swiping once the card is flipped (right: "Je savais" moves it up one box; left: "À revoir" sends it back to box 1; down: it stays in its box). A mistaken answer can be undone until the next card is flipped, by swiping that next card the opposite way (left after "Je savais", right after "À revoir", up after "Garder"): the previous card comes back on its back with its earlier box and failure streak, to be answered again. Each card is drawn at random, a card in box n+1 being half as likely as one in box n, so on average box n+1 is reviewed once every 2 reviews of box n. Never-seen cards are added to box 1 at random while it holds fewer than 10 cards. Progress is stored in IndexedDB.
- Two buttons next to the deck name set how to review. **Boîtes** opens a card that can't be flipped, a 5×3 grid with a checkable button per box (boxes 0 to 11, all checked by default), with **Tout désélectionner**, **Valider** and **Tout sélectionner** in the last row: only the cards of the checked boxes come up, whatever the mode, and the other boxes are greyed out in the chart (the choice is remembered per deck; when no card is left in them, every box is used again). The **mode** menu picks **Normal** (the Leitner review above), **Entraînement** or **Évaluation complète**. **Entraînement** puts the cards of the chosen boxes in virtual boxes of their own: they all start in virtual box 0, "Je savais" moves a card up one virtual box (so it comes up half as often), "À revoir" sends it back to 0; the real boxes, the score and failure streaks are untouched. Leaving the mode, or changing the boxes or the deck, wipes the virtual boxes. **Évaluation complète** shows every studied card of the chosen boxes once and only once, in random order (the button counts them), answered as in Normal mode, so boxes and score change; never-seen cards are left out. When all are done, a popup says so and a new pass starts; leaving the mode (through the menu) ends the pass. **Phrases** (Chinese decks with example sentences only) shows, on the card, the example sentence of the card Normal mode would draw (weighted by box, in the chosen boxes), so the words of the lower boxes still come up most. Each of its words found in the deck (longest match first, the drawn word always kept whole) is a mini-card: a tap turns it over (pinyin, meaning, box), then a swipe answers it as in Normal mode (right: up one box, left: back to box 0, down: stays; up: its comprehension aids). A word never seen before comes in through box 0. Characters missing from the deck (没 alone, 北京…) get a dashed mini-card that turns over but isn't answered: its pinyin is read from the example's pinyin, split syllable by syllable, with the shortest deck word holding it as a hint (cf. 没有). Swiping an answered word again replaces its answer. **Traduction** shows the sentence's pinyin and translation, **Phrase suivante** draws the next one; a long sentence is shrunk to fit. Picking a mode in the menu shows a short message explaining it (Normal, Entraînement, Évaluation complète or Phrases).
- When a card isn't known, the lightbulb **Indice** button under the word on the front shows the card's example sentence in place of the button, without its translation or pronunciation. Every card of the built-in decks has an example sentence. Using a hint doesn't change how the card is answered or scored. The button is hidden on cards of imported decks that have no example.
- A service worker (`sw.js`) caches every file, so the app works in airplane mode.

## Adding cards by hand

On the **Decks** page, each deck has three buttons under its name:

- **+ Ajouter une carte** opens a form with the import's columns. Only **Recto** and **Verso** are required; the example, its pronunciation, its translation and the elements are behind **Plus de champs**. Labels and examples follow the deck's language: pinyin for Chinese, kana and rōmaji for Japanese, IPA for English (no example pronunciation). After **Ajouter**, the form stays open for the next card. A new card goes straight into Boîte 0.
- **Cartes** lists the deck's cards with a filter (same matching as the search). Tapping a card opens it in the form to edit or delete it.
- **Exporter** saves the deck as a CSV the import reads back (all 7 columns, with a header): through the share sheet on a phone, as a download elsewhere. The data only lives on the phone, so this is also the way to back up a deck.

**Nouveau deck**, next to **Import Deck**, asks for a name and a language (Chinese, Japanese, English or other), then opens the same form; the deck is created with its first card. A deck with no card can't be selected.

Cards added by hand are stored with `custom: true` and ids like `hsk1-perso-<timestamp>`. Built-in decks accept them too: `importBuiltinDeck` keeps them when the deck's CSV version changes, they show a **perso** tag in the card list, and only they can be edited there (the built-in cards come from the CSV). Decks store their `language` (`zh`, `ja`, `en`, `other`); decks imported before this was added get it guessed from their cards (`guessLanguage` in `db.js`).

## Importing a deck

On the **Decks** page, **Import Deck** reads a CSV file (UTF-8, `,` or `;` separator) with one card per row. The same instructions are shown under the button. **Copier les instructions pour une IA** copies a self-contained French prompt (`AI_DECK_PROMPT` in `app.js`) to paste into an AI assistant so it writes a deck in this format; keep it in line with `cardsFromCsv` in `db.js`.

### Columns

| # | Header name (any of) | Content | Required |
|---|---|---|---|
| 1 | `Recto`, `Front` | The word, as asked on the front | yes |
| 2 | `Verso`, `Back` | Its meaning | yes |
| 3 | `Prononciation`, `Pronunciation` | Shown in colour on the back (pinyin, kana and rōmaji, IPA…) | no |
| 4 | `Exemple`, `Example` | The word in context; also the **Indice** hint on the front | no |
| 5 | `Traduction`, `Translation`, `Traduction de l'exemple` | The example's translation | no |
| 6 | `Éléments`, `Elements`, `Éléments remarquables` | Notable elements, one per line as `element : explanation` | no |
| 7 | `Pinyin de l'exemple`, `Prononciation de l'exemple`, `Example pronunciation`, `Example pinyin` | The example's pronunciation, shown under it once tapped | no |

- Without a header row, columns are read in the order above.
- A header row is detected only when its first two cells are `Recto,Verso` (or `Front,Back`, any case). The other columns are then matched by name, in any order, and any of them can be left out. A header that doesn't start that way (for example `Chinois_Pinyin,Francais`) is imported as a card.
- A cell may span several lines when quoted (needed for `Éléments`). Rows missing a front or a back are skipped.
- Imported decks get ids of their own, so re-importing a file creates a new deck with fresh progress.

### Chinese decks vs other languages

The parser is the same for every language; the differences are in what goes in each column and in what the app does with it.

| | Chinese (`data/hsk1.csv`) | Japanese (`decks/Japonais_N5.csv`) | English (`data/english-c1.csv`) |
|---|---|---|---|
| Columns used | all 7 | all 7 (`Éléments` on most cards) | 5: no `Éléments`, no example pronunciation |
| Front | characters only, e.g. `我们` | kanji or kana, e.g. `私` | word with grammar notes, e.g. `to undermine sth/sb` |
| `Prononciation` | tone-marked pinyin, `wǒmen` | kana then rōmaji in brackets, `わたし (watashi)` | IPA, `/ˌʌndəˈmaɪn/` |
| Example pronunciation | `Pinyin de l'exemple` | `Prononciation de l'exemple` (kana) | — |
| `Éléments` | the characters' components (radical, phonetic part) | the kanji's meanings and readings | — |
| Related words in the sheet | other cards sharing a character | other cards sharing a kanji | none |
| Search by pronunciation | pinyin, with marks, digits, wrong tones or none | rōmaji | no (IPA is ignored) |
| Grey notes on the front | — | — | `a`/`an`/`the`, `sth`, `sb`, `+ adj`, `(…)` |

What this means when preparing a file:

- **Chinese**: keep the pinyin out of the front. The older `HSK_3.0_Niveau_1_300_mots.csv` format (`我 wǒ,"je, moi"` with a `Chinois_Pinyin,Francais` header) still imports, but the pinyin then shows on the front, can't be searched as pinyin, and the header becomes a card. Use `Recto,Verso,Prononciation,…` instead.
- **Japanese**: put rōmaji in brackets after the kana in `Prononciation`, since search builds its key from the Latin letters only.
- Search by pronunciation and related words only kick in when the front contains Chinese characters or kana, whatever the deck's name.
- Only the two built-in decks use the stacked card layout (meaning under the word, **Exemple**/**Example** and **Traduction** buttons). Imported decks, Chinese or not, use the classic layout: lightbulb **Indice** button on the front, and the example and its translation in the sheet opened by swiping the back up.

## Use it on iPhone

1. Open [yohannreynaud.github.io/Flash-cards](https://yohannreynaud.github.io/Flash-cards/) in Safari.
2. Share → **Add to Home Screen**.
3. Launch it once while online. After that it works offline.

## Updating the app

When you change any file, bump `CACHE_VERSION` in `sw.js` so the phone downloads the new version.

The app checks for a new `sw.js` each time it comes back to the foreground (and every hour while open). The new version installs in the background, then a banner "Une nouvelle version est disponible" appears; tapping **Mettre à jour** activates it and reloads the page. After the reload, a second banner offers **Voir les nouveautés**, a link to the latest commit on `main` on GitHub (shown once). No manual hard reset needed.

## Run locally

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000.
