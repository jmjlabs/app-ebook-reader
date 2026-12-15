# app-ebook-reader

Zero-dependency EPUB 2/3 binary archive parser and reflowable digital book reader built in strict TypeScript and Bun, featuring a native PKZIP Central Directory binary unpacker (`STORE` + `DecompressionStream("deflate-raw")`), OCF `container.xml` / OPF / Nav / NCX resolution, untrusted XHTML sanitization, inline `data:` image hydration, bookmarks, quote highlights, and cross-chapter full-text search.

Live Demo: `https://jmjlabs.github.io/app-ebook-reader/`

---

## System Intention & Functional Specification

The engineering goal of `app-ebook-reader` is to unpack, sanitize, and render binary `.epub` e-book packages completely client-side in pure TypeScript without `JSZip`, `epub.js`, or server uploads:

1. **Zero-Dependency PKZIP Binary Unpacker (`src/zip-archive.ts`):** Scans backwards for the 22-byte End of Central Directory (`0x06054b50`) record, traverses Central Directory (`0x02014b50`) and Local File (`0x04034b50`) headers, and extracts both uncompressed (`Method 0`) and DEFLATE-compressed (`Method 8` via W3C `DecompressionStream("deflate-raw")`) archive entries.
2. **OCF Container, OPF Manifest/Spine & Dual EPUB 2/3 TOC Resolution:** Resolves `META-INF/container.xml` $	o$ `.opf` package metadata (`dc:title`, `dc:creator`, `dc:language`, `dc:identifier`), orders linear reading chapters via `<spine>`, and parses Table of Contents trees from either EPUB 3 `properties="nav"` XHTML or legacy EPUB 2 `.ncx` `<navPoint>` maps.
3. **Untrusted XHTML Security Sanitizer & Asset Hydrator:** Strips `<script>`, `<iframe>`, `<object>`, `<style>`, inline `on*` event attributes, and `javascript:` links from third-party EPUB chapters while resolving relative archive image paths (`../images/fig1.png`) into inline `data:` URIs.
4. **Reflowable Reading Workbench & Typography Controls:** Provides Paper (`#FAF9F6`), Warm Sepia, and Night Charcoal (`#111312`) themes, Serif/Sans/Monospace typefaces, adjustable font sizing, persistent `localStorage` chapter bookmarks, text-selection quote highlights, and instant full-book search across all spine chapters.
5. **In-Memory OCF Sample `.epub` Synthesizer:** Generates a real, standards-valid multi-chapter binary `.epub` archive on boot so visitors on GitHub Pages can read, search, or download a working `.epub` file immediately before opening their own local books.

---

## Architecture & Data Flow

```text
+-------------------------------------------------------------------------+
|        Local .epub File (ArrayBuffer) OR Built-In Sample .epub          |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
|               1. PKZIP Binary Unpacker (src/zip-archive.ts)             |
|  - Reverse EOCD scan (0x06054b50) -> Central Directory traversal        |
|  - Method 0 (STORE) slice + Method 8 (DEFLATE) DecompressionStream      |
+------------------------------------+------------------------------------+
                                     | Map<path, Uint8Array>
                                     v
+-------------------------------------------------------------------------+
|               2. OCF & OPF Package Parser (src/epub-parser.ts)          |
|  - META-INF/container.xml -> OPF Dublin Core Metadata + Manifest        |
|  - Spine reading order + EPUB 3 Nav / EPUB 2 NCX Table of Contents      |
|  - XHTML XSS Sanitizer + relative ZIP image -> data: URI inliner        |
+-------------------+---------------------------------+-------------------+
                    |                                 |
                    v                                 v
     +------------------------------+   +------------------------------+
     | 3a. Reflowable Reader UI     |   | 3b. Cross-Chapter Search &   |
     | - Paper / Sepia / Charcoal   |   |     Bookmark / Quote Vault   |
     +------------------------------+   +------------------------------+
```

---

## Module Responsibilities

| Module | Path | Responsibility |
| :--- | :--- | :--- |
| **Types & Contracts** | `src/types.ts` | `EpubMetadata`, `TocItem`, `EpubChapter`, `ParsedEpubBook`, `ReaderBookmark`, and `BookSearchHit`. |
| **PKZIP Unpacker & Builder** | `src/zip-archive.ts` | Binary `DataView` Central Directory reader, `deflate-raw` stream decompressor, CRC32 calculator, and OCF `STORE` archive builder. |
| **EPUB 2/3 Parser** | `src/epub-parser.ts` | `container.xml` / `.opf` / `.ncx` / `nav.xhtml` parser, relative POSIX path resolver, XHTML XSS sanitizer, full-book searcher, and sample `.epub` builder. |
| **Reader UI** | `src/main.ts`, `public/*` | Two-pane TOC/Search + Reading viewport, theme/font controls, quote highlighter, and local `.epub` loader. |

---

## Design Decisions & Trade-offs

1. **Central Directory Parsing vs. Sequential Local-Header Streaming**
   - *Decision:* Locate the ZIP End of Central Directory (EOCD) footer first and index entries from the Central Directory rather than scanning sequentially from byte `0`.
   - *Trade-off:* Real-world EPUB encoders frequently set bit 3 (Data Descriptor flag), leaving `compressedSize = 0` inside Local File Headers while recording the authoritative byte lengths exclusively in the Central Directory; reading from EOCD handles streaming-created EPUBs reliably.
2. **Native W3C `DecompressionStream("deflate-raw")` vs. Third-Party `pako` / `JSZip`**
   - *Decision:* Decompress Method-8 ZIP entries using the built-in browser/Bun `DecompressionStream("deflate-raw")` API.
   - *Trade-off:* Eliminates ~95 KB of external decompression JavaScript while delegating zlib inflate loops to native C++/Rust runtime code.

---

## Time & Space Complexity

| Operation | Time Complexity | Space Complexity | Notes |
| :--- | :---: | :---: | :--- |
| EOCD & Central Dir Index | $O(E + C_{\max})$ | $O(E)$ | $E =$ ZIP entry count, $C_{\max} \le 65{,}557$ byte comment window. |
| Archive Inflate & Unpack | $O(B_{	ext{uncompressed}})$ | $O(B_{	ext{uncompressed}})$ | Linear in total uncompressed EPUB payload bytes. |
| Full-Book Chapter Search | $O(\sum L_i)$ | $O(H)$ | Linear substring scan across chapter plaintexts; caps at $H = 60$ hits. |

---

## Edge Cases Handled

- **Malicious Embedded JavaScript in Third-Party EPUBs:** Because EPUB chapters are full XHTML documents, untrusted `.epub` files can embed `<script>` tags or `onload`/`onclick` handlers; `sanitizeChapterXhtml` strips executable elements and attributes prior to DOM injection.
- **Relative `../` Asset & TOC Paths Inside Nested `OEBPS/Text/` Folders:** `resolveRelativePath` normalizes parent-directory `..` segments relative to the OPF or XHTML directory so images and TOC links resolve accurately regardless of publisher folder layout.
- **Non-Linear Auxiliary Spine Items (`linear="no"`):** Cover wrappers or footnote popups marked `linear="no"` in `<spine>` are skipped from primary sequential chapter navigation.

---

## Usage & Verification Commands

```bash
# Install dependencies
bun install

# Typecheck & lint strict TypeScript
make lint

# Run PKZIPSTORE/DEFLATE, EPUB 3 OPF/TOC, and XSS sanitization tests
make test

# Build production static bundle into ./dist
make build

# Preview e-book reader locally
make serve
```

---

## Key Engineering Learnings

- **ZIP Uses Raw Deflate (`deflate-raw`), Not Zlib-Wrapped Deflate (`deflate`):** PKZIP Method 8 omits the 2-byte zlib header and 4-byte Adler32 trailer (storing its own CRC32 in the ZIP header instead); passing `"deflate-raw"` to `CompressionStream` / `DecompressionStream` is essential for binary compatibility.
- **Data-URI Hydration Avoids Service-Worker Virtual Filesystems:** Rewriting internal EPUB `<img>` `src` attributes into base64 `data:` URIs during chapter sanitization allows static single-page readers to render offline book illustrations cleanly without intercepting `fetch` in a Service Worker.

---

## License

MIT License © 2026 Jinto Josan / jmjlabs
