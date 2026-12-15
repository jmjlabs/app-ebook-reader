import {
  buildSampleSystemsEpub,
  parseEpubArchive,
  searchBookChapters,
} from "./epub-parser";
import type {
  FontFamilyChoice,
  ParsedEpubBook,
  ReaderAnnotation,
  ReaderBookmark,
  ReaderTheme,
} from "./types";

const BOOKMARKS_KEY = "jmjlabs.app-ebook-reader.bookmarks.v1";
const ANNOTATIONS_KEY = "jmjlabs.app-ebook-reader.annotations.v1";

function loadJsonList<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}

function saveJsonList<T>(key: string, items: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
}

async function bootstrap(): Promise<void> {
  const shell = document.getElementById("reader-shell");
  const fileInput = document.getElementById("epub-file-input") as HTMLInputElement | null;
  const dlSampleBtn = document.getElementById("download-sample-btn");
  const themeSelect = document.getElementById("theme-select") as HTMLSelectElement | null;
  const fontSelect = document.getElementById("font-select") as HTMLSelectElement | null;
  const fontDecBtn = document.getElementById("font-dec-btn");
  const fontIncBtn = document.getElementById("font-inc-btn");
  const bookmarkBtn = document.getElementById("bookmark-btn");

  const bookTitleEl = document.getElementById("book-title");
  const bookAuthorEl = document.getElementById("book-author");
  const searchInput = document.getElementById("book-search") as HTMLInputElement | null;
  const searchHitsEl = document.getElementById("search-hits");
  const tocListEl = document.getElementById("toc-list");
  const bookmarksListEl = document.getElementById("bookmarks-list");

  const viewport = document.getElementById("chapter-viewport");
  const prevChBtn = document.getElementById("prev-ch-btn") as HTMLButtonElement | null;
  const nextChBtn = document.getElementById("next-ch-btn") as HTMLButtonElement | null;
  const chapterIndicator = document.getElementById("chapter-indicator");
  const highlightSelBtn = document.getElementById("highlight-sel-btn");

  if (!viewport) throw new Error("Missing #chapter-viewport");

  const sampleBytes = buildSampleSystemsEpub();
  let currentBook: ParsedEpubBook = await parseEpubArchive(sampleBytes);
  let chapterIdx = 0;
  let fontSizePx = 18;

  let bookmarks = loadJsonList<ReaderBookmark>(BOOKMARKS_KEY);
  let annotations = loadJsonList<ReaderAnnotation>(ANNOTATIONS_KEY);

  const renderBook = (): void => {
    const ch = currentBook.chapters[chapterIdx];
    if (!ch) return;

    if (bookTitleEl) bookTitleEl.textContent = currentBook.metadata.title;
    if (bookAuthorEl) {
      bookAuthorEl.textContent = `${currentBook.metadata.creator} · ${currentBook.totalWords} words`;
    }

    viewport.style.fontSize = `${fontSizePx}px`;
    viewport.innerHTML = ch.sanitizedHtml;

    if (chapterIndicator) {
      chapterIndicator.textContent = `Chapter ${chapterIdx + 1} / ${currentBook.chapters.length}`;
    }
    if (prevChBtn) prevChBtn.disabled = chapterIdx <= 0;
    if (nextChBtn) nextChBtn.disabled = chapterIdx >= currentBook.chapters.length - 1;

    if (tocListEl) {
      tocListEl.innerHTML = currentBook.toc
        .map(
          (item) =>
            `<button type="button" class="side-item ${item.chapterIndex === chapterIdx ? "active" : ""}" data-ch="${item.chapterIndex}">${item.label.replace(/</g, "&lt;")}</button>`
        )
        .join("");
    }

    if (bookmarksListEl) {
      const bookId = currentBook.metadata.identifier;
      const myMarks = bookmarks.filter((b) => b.bookId === bookId);
      const myNotes = annotations.filter((a) => a.bookId === bookId);

      const markHtml = myMarks.map(
        (m) =>
          `<div class="side-item" data-ch="${m.chapterIndex}">🔖 ${m.label.replace(/</g, "&lt;")}</div>`
      );
      const noteHtml = myNotes.map(
        (n) =>
          `<div class="side-item" data-ch="${n.chapterIndex}">“${n.quote.slice(0, 55).replace(/</g, "&lt;")}…”</div>`
      );

      bookmarksListEl.innerHTML =
        markHtml.length + noteHtml.length === 0
          ? `<span style="font-family:var(--mono);font-size:0.72rem;color:var(--muted)">No bookmarks or highlights saved yet.</span>`
          : [...markHtml, ...noteHtml].join("");
    }
  };

  fileInput?.addEventListener("change", async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      currentBook = await parseEpubArchive(bytes);
      chapterIdx = 0;
      renderBook();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to parse EPUB archive");
    }
    fileInput.value = "";
  });

  dlSampleBtn?.addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([new Uint8Array(sampleBytes)], { type: "application/epub+zip" })
    );
    a.download = "jmjlabs-systems-architecture.epub";
    a.click();
  });

  themeSelect?.addEventListener("change", () => {
    const theme = themeSelect.value as ReaderTheme;
    if (shell) shell.className = `reader-shell theme-${theme}`;
  });

  fontSelect?.addEventListener("change", () => {
    const font = fontSelect.value as FontFamilyChoice;
    viewport.className = `chapter-viewport font-${font}`;
  });

  fontDecBtn?.addEventListener("click", () => {
    fontSizePx = Math.max(13, fontSizePx - 2);
    viewport.style.fontSize = `${fontSizePx}px`;
  });

  fontIncBtn?.addEventListener("click", () => {
    fontSizePx = Math.min(28, fontSizePx + 2);
    viewport.style.fontSize = `${fontSizePx}px`;
  });

  bookmarkBtn?.addEventListener("click", () => {
    const ch = currentBook.chapters[chapterIdx];
    if (!ch) return;
    bookmarks.unshift({
      id: `bm_${Date.now()}`,
      bookId: currentBook.metadata.identifier,
      chapterIndex: chapterIdx,
      scrollRatio: 0,
      label: ch.title,
      createdAt: Date.now(),
    });
    saveJsonList(BOOKMARKS_KEY, bookmarks);
    renderBook();
  });

  highlightSelBtn?.addEventListener("click", () => {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (!sel) return;
    annotations.unshift({
      id: `hl_${Date.now()}`,
      bookId: currentBook.metadata.identifier,
      chapterIndex: chapterIdx,
      quote: sel.slice(0, 240),
      note: "",
      createdAt: Date.now(),
    });
    saveJsonList(ANNOTATIONS_KEY, annotations);
    renderBook();
  });

  const handleJumpClick = (e: Event): void => {
    const item = (e.target as HTMLElement).closest<HTMLElement>("[data-ch]");
    if (!item || item.dataset.ch === undefined) return;
    chapterIdx = Number(item.dataset.ch);
    renderBook();
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  tocListEl?.addEventListener("click", handleJumpClick);
  bookmarksListEl?.addEventListener("click", handleJumpClick);
  searchHitsEl?.addEventListener("click", handleJumpClick);

  prevChBtn?.addEventListener("click", () => {
    if (chapterIdx > 0) {
      chapterIdx -= 1;
      renderBook();
    }
  });

  nextChBtn?.addEventListener("click", () => {
    if (chapterIdx < currentBook.chapters.length - 1) {
      chapterIdx += 1;
      renderBook();
    }
  });

  searchInput?.addEventListener("input", () => {
    if (!searchHitsEl) return;
    const q = searchInput.value.trim();
    if (q.length < 2) {
      searchHitsEl.style.display = "none";
      return;
    }
    const hits = searchBookChapters(currentBook, q);
    searchHitsEl.style.display = "flex";
    searchHitsEl.innerHTML =
      hits.length === 0
        ? `<div class="side-item" style="color:var(--muted)">No matches found</div>`
        : hits
            .map(
              (h) =>
                `<div class="side-item" data-ch="${h.chapterIndex}">
                  <strong>${h.chapterTitle.replace(/</g, "&lt;")}</strong>
                  <div style="color:var(--muted);font-size:0.72rem">…${h.excerpt.replace(/</g, "&lt;")}…</div>
                </div>`
            )
            .join("");
  });

  window.addEventListener("keydown", (e) => {
    if (document.activeElement === searchInput) return;
    if (e.key === "ArrowRight") {
      if (chapterIdx < currentBook.chapters.length - 1) {
        chapterIdx += 1;
        renderBook();
      }
    } else if (e.key === "ArrowLeft") {
      if (chapterIdx > 0) {
        chapterIdx -= 1;
        renderBook();
      }
    }
  });

  renderBook();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  void bootstrap();
}
