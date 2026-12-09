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

Click **Load Examples** to open the complete reference text of [*The Nuttall Encyclopædia*](https://www.gutenberg.org/ebooks/12342) and [*Webster’s Revised Unabridged Dictionary*, A–Z](https://www.gutenberg.org/ebooks/673). The reader divides the text into pages and preserves each source’s historical terminology. The dictionary uses Project Gutenberg’s eleven readable sections (660–670).

**Sentences** is the default indexing granularity. Each book has a prebuilt sentence index for **MiniLM** and **BGE Small**. Search after loading the books, or change the embedder in Settings to compare the same query. The browser downloads and caches the selected model’s vectors as needed. Word frequency and character trigrams remain available for uploaded files. To include uploaded documents in the same ranked results, run the vectorizer with the same model and sentence granularity.

Run a typed search for *instrument for measuring air pressure* to find related reference text.

## GitHub Pages

Set the repository’s Pages source to **GitHub Actions**. The Pages workflow downloads the source texts and computes the sentence indexes in parallel. It caches completed indexes and verifies the size of both model files for every source part before publishing. The reader downloads book text one page at a time. The indexes store each normalized embedding as signed 8-bit components and renormalize for cosine similarity during search.
