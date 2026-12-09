# Passage Explorer

A desktop-first HTML document workspace for exploring semantic similarity. GitHub Pages can serve the project directly from its root.

## Run locally

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. Import one or more HTML, PDF, Markdown, or plain-text documents, run the vectorizer, then select text in the viewer and right-click **Pin selected text**. Results show up to five passages from the pinned file and five from the rest of the workspace. Use **See More** within either section to reveal the next five results. Passages listed in the pane are highlighted blue when their document is open. Click to jump or right-click to open a separate app tab. Remove a file with its trash icon to delete its document and indexed passages from this workspace. The pinned selection is excluded from the results.

Documents and the completed embedding index live in IndexedDB for the current browser and origin. A successful reindex replaces the previous snapshot. Imported HTML is rendered as a restricted subset of HTML in a script-disabled iframe with a restrictive content policy. Bring self-contained, text-oriented documents.

Choose an embedder and an indexing granularity in **Settings**, then rerun the vectorizer. Sentence mode ranks individual sentences and highlights only their text, including across inline formatting. Searches keep using the embedder that produced the last completed index.

- **MiniLM** and **BGE Small** are semantic models. The worker downloads Transformers.js and model weights when needed. Both use passage text, its heading, and excerpts from adjacent passages.
- **Word frequency** compares normalized word counts. **Character trigrams** compare normalized counts of overlapping three-character sequences within words. Both compare the passage text itself and require no model download. Similarity percentages express cosine similarity. Browser storage, available memory, and inference speed determine practical workspace size.

## PDF, Markdown, and plain-text imports

Use **Import files** or drag and drop a mix of supported formats. Markdown, plain text, and PDFs are converted in your browser and stored as HTML under the original basename. Markdown preserves headings, lists, code blocks, and tables. Plain text keeps line breaks and uses blank lines to separate paragraphs. PDF import extracts selectable text into page sections. It does not perform OCR, preserve exact layout, or import images. The converters load when first needed.

## Search with typed text

Type any text into the search bar and press Enter. The text becomes the active pin and searches the last completed index across all files. Matching passages or sentences can be opened and highlighted just like results from a document selection.

## Example workspace

Click **Load Examples** for three short, original readings inspired by [NASA Glenn's *What Is Microgravity?*](https://www.nasa.gov/centers-and-facilities/glenn/what-is-microgravity/), [OpenStax's *Satellite Orbits and Energy*](https://openstax.org/books/university-physics-volume-1/pages/13-4-satellite-orbits-and-energy), and [Einstein Online's *The Elevator, the Rocket, and Gravity*](https://www.einstein-online.info/en/spotlight/equivalence_principle/).

Pin the opening paragraph under **Why the crew floats**. Compare how Word frequency and MiniLM rank the falling-lift explanation under **A thought experiment**. Use the same selection and indexing granularity, and rerun the vectorizer after switching embedders.

## GitHub Pages

Set the repository's Pages source to **Deploy from a branch** and select **main / (root)**.
