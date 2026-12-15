import type {
  BookSearchHit,
  EpubChapter,
  EpubMetadata,
  ParsedEpubBook,
  TocItem,
} from "./types";
import { createStoreZipArchive, unpackZipArchive } from "./zip-archive";

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, " ")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function resolveRelativePath(baseFile: string, relHref: string): string {
  const cleanHref = (relHref.split("#")[0] ?? "").trim();
  if (!cleanHref) return baseFile;
  const lastSlash = baseFile.lastIndexOf("/");
  const baseDir = lastSlash === -1 ? "" : baseFile.slice(0, lastSlash);
  const parts = (baseDir ? `${baseDir}/${cleanHref}` : cleanHref).split("/");
  const stack: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

function extractXmlTagText(xml: string, localName: string): string {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`,
    "i"
  );
  const m = regex.exec(xml);
  return m ? decodeEntities(m[1]!.replace(/<[^>]+>/g, "").trim()) : "";
}

function parseAttributes(tagOpen: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(tagOpen)) !== null) {
    attrs[m[1]!.toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

/**
 * Sanitizes untrusted EPUB XHTML chapter markup:
 * - Extracts `<body>` inner content
 * - Strips `<script>`, `<style>`, `<iframe>`, `<object>`, and `<form>` blocks completely
 * - Removes inline `on*` event attributes and `javascript:` URIs
 * - Rewrites embedded archive `<img>` blobs to inline `data:` URIs when present in ZIP
 */
export function sanitizeChapterXhtml(
  rawXhtml: string,
  chapterPath: string,
  archiveFiles: Map<string, Uint8Array>
): { sanitizedHtml: string; plainText: string; inferredTitle: string } {
  const titleInHead = extractXmlTagText(rawXhtml, "title");
  const bodyMatch = /<body(?:\s[^>]*)?>([\s\S]*?)<\/body>/i.exec(rawXhtml);
  let html = bodyMatch ? bodyMatch[1]! : rawXhtml;

  // Strip active / dangerous blocks
  html = html
    .replace(/<(script|style|iframe|object|embed|form|link|meta)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|style|iframe|object|embed|link|meta)\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/href\s*=\s*(?:"javascript:[^"]*"|'javascript:[^']*')/gi, 'href="#"');

  // Inline archive images into data: URIs so offline EPUB figures render cleanly
  html = html.replace(/<img\b([^>]*)>/gi, (_full, attrPart: string) => {
    const attrs = parseAttributes(attrPart);
    const src = attrs.src;
    if (!src || src.startsWith("data:") || src.startsWith("http")) {
      return `<img alt="${attrs.alt ?? ""}" />`;
    }
    const resolved = resolveRelativePath(chapterPath, src);
    const imgBytes = archiveFiles.get(resolved);
    if (!imgBytes) return `<img alt="${attrs.alt ?? ""}" />`;

    const mime = resolved.endsWith(".svg")
      ? "image/svg+xml"
      : resolved.endsWith(".png")
        ? "image/png"
        : "image/jpeg";
    let bin = "";
    for (let i = 0; i < imgBytes.byteLength; i++) bin += String.fromCharCode(imgBytes[i]!);
    return `<img src="data:${mime};base64,${btoa(bin)}" alt="${attrs.alt ?? ""}" />`;
  });

  const h1Text = extractXmlTagText(html, "h1") || extractXmlTagText(html, "h2");
  const plainText = decodeEntities(
    html
      .replace(/<\/(p|div|h[1-6]|li|blockquote|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ 	]+/g, " ")
      .replace(/\n{2,}/g, "\n")
      .trim()
  );

  return {
    sanitizedHtml: html.trim(),
    plainText,
    inferredTitle: h1Text || titleInHead,
  };
}

/**
 * Unpacks and parses an OCF EPUB 2 / EPUB 3 binary archive from `Uint8Array`.
 */
export async function parseEpubArchive(epubBytes: Uint8Array): Promise<ParsedEpubBook> {
  const files = await unpackZipArchive(epubBytes);

  const containerBytes = files.get("META-INF/container.xml");
  if (!containerBytes) {
    throw new Error("Invalid EPUB: missing META-INF/container.xml");
  }
  const containerXml = decodeUtf8(containerBytes);
  const rootfileMatch = /<rootfile\b([^>]+)>/i.exec(containerXml);
  if (!rootfileMatch) {
    throw new Error("Invalid EPUB: container.xml missing <rootfile> element");
  }
  const opfPath = parseAttributes(rootfileMatch[1]!)["full-path"];
  if (!opfPath || !files.has(opfPath)) {
    throw new Error(`Invalid EPUB: OPF package '${String(opfPath)}' not found in archive`);
  }

  const opfXml = decodeUtf8(files.get(opfPath)!);

  const metadata: EpubMetadata = {
    title: extractXmlTagText(opfXml, "title") || "Untitled Book",
    creator: extractXmlTagText(opfXml, "creator") || "Unknown Author",
    language: extractXmlTagText(opfXml, "language") || "en",
    identifier: extractXmlTagText(opfXml, "identifier") || `epub-${epubBytes.byteLength}`,
    description: extractXmlTagText(opfXml, "description") || "",
  };

  // Parse OPF <manifest>
  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  const itemRegex = /<item\b([^>]+)\/?>/gi;
  let im: RegExpExecArray | null;
  while ((im = itemRegex.exec(opfXml)) !== null) {
    const a = parseAttributes(im[1]!);
    if (a.id && a.href) {
      manifest.set(a.id, {
        href: resolveRelativePath(opfPath, a.href),
        mediaType: a["media-type"] ?? "",
        properties: a.properties ?? "",
      });
    }
  }

  // Parse OPF <spine> reading order
  const spineIds: string[] = [];
  const itemrefRegex = /<itemref\b([^>]+)\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = itemrefRegex.exec(opfXml)) !== null) {
    const a = parseAttributes(sm[1]!);
    if (a.idref && a.linear !== "no") {
      spineIds.push(a.idref);
    }
  }

  const chapters: EpubChapter[] = [];
  const hrefToChapterIdx = new Map<string, number>();

  for (const idref of spineIds) {
    const mItem = manifest.get(idref);
    if (!mItem) continue;
    const rawBytes = files.get(mItem.href);
    if (!rawBytes) continue;

    const rawXhtml = decodeUtf8(rawBytes);
    const { sanitizedHtml, plainText, inferredTitle } = sanitizeChapterXhtml(
      rawXhtml,
      mItem.href,
      files
    );

    const idx = chapters.length;
    const words = plainText ? plainText.split(/\s+/).filter((w) => w.length > 0).length : 0;
    hrefToChapterIdx.set(mItem.href, idx);

    chapters.push({
      index: idx,
      id: idref,
      href: mItem.href,
      title: inferredTitle || `Chapter ${idx + 1}`,
      sanitizedHtml,
      plainText,
      wordCount: words,
    });
  }

  // Parse Table of Contents from EPUB 3 Nav XHTML or EPUB 2 NCX (or synthesize from chapters)
  const toc: TocItem[] = [];
  const navEntry = Array.from(manifest.values()).find((v) => v.properties.includes("nav"));
  const ncxEntry = Array.from(manifest.values()).find((v) =>
    v.mediaType.includes("dtbncx+xml")
  );

  if (navEntry && files.has(navEntry.href)) {
    const navHtml = decodeUtf8(files.get(navEntry.href)!);
    const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let lm: RegExpExecArray | null;
    while ((lm = linkRe.exec(navHtml)) !== null) {
      const a = parseAttributes(lm[1]!);
      const label = decodeEntities(lm[2]!.replace(/<[^>]+>/g, "").trim());
      if (a.href && label) {
        const targetHref = resolveRelativePath(navEntry.href, a.href);
        const chIdx = hrefToChapterIdx.get(targetHref) ?? 0;
        toc.push({ id: `toc_${toc.length}`, label, href: targetHref, chapterIndex: chIdx });
      }
    }
  } else if (ncxEntry && files.has(ncxEntry.href)) {
    const ncxXml = decodeUtf8(files.get(ncxEntry.href)!);
    const navPointRe = /<navPoint\b[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content\b([^>]+)\/>/gi;
    let nm: RegExpExecArray | null;
    while ((nm = navPointRe.exec(ncxXml)) !== null) {
      const label = decodeEntities(nm[1]!.trim());
      const src = parseAttributes(nm[2]!).src ?? "";
      if (label && src) {
        const targetHref = resolveRelativePath(ncxEntry.href, src);
        const chIdx = hrefToChapterIdx.get(targetHref) ?? 0;
        toc.push({ id: `toc_${toc.length}`, label, href: targetHref, chapterIndex: chIdx });
      }
    }
  }

  if (toc.length === 0) {
    for (const ch of chapters) {
      toc.push({
        id: `toc_${ch.index}`,
        label: ch.title,
        href: ch.href,
        chapterIndex: ch.index,
      });
    }
  }

  const totalWords = chapters.reduce((acc, c) => acc + c.wordCount, 0);
  return { metadata, toc, chapters, totalWords };
}

export function searchBookChapters(book: ParsedEpubBook, rawQuery: string): BookSearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (q.length < 2) return [];

  const hits: BookSearchHit[] = [];
  for (const ch of book.chapters) {
    const lower = ch.plainText.toLowerCase();
    let pos = 0;
    while ((pos = lower.indexOf(q, pos)) !== -1) {
      const start = Math.max(0, pos - 42);
      const end = Math.min(ch.plainText.length, pos + q.length + 58);
      hits.push({
        chapterIndex: ch.index,
        chapterTitle: ch.title,
        matchOffset: pos,
        excerpt: ch.plainText.slice(start, end).replace(/\n/g, " "),
      });
      pos += q.length;
      if (hits.length >= 60) return hits;
    }
  }
  return hits;
}

/**
 * Synthesizes a valid binary OCF EPUB 3 `.epub` archive in memory so tests and
 * GitHub Pages visitors can unpack and read a genuine multi-chapter EPUB out-of-the-box.
 */
export function buildSampleSystemsEpub(): Uint8Array {
  return createStoreZipArchive([
    { path: "mimetype", data: "application/epub+zip" },
    {
      path: "META-INF/container.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    },
    {
      path: "OEBPS/content.opf",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:jmjlabs-systems-monograph-2026</dc:identifier>
    <dc:title>Principles of Low-Verbosity Systems Architecture</dc:title>
    <dc:creator>Jinto Josan</dc:creator>
    <dc:language>en</dc:language>
    <dc:description>Field monograph on storage engines, parsers, and deterministic network protocols.</dc:description>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="chapters/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapters/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="chapters/ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
  </spine>
</package>`,
    },
    {
      path: "OEBPS/nav.xhtml",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="chapters/ch1.xhtml">1. Mechanical Sympathy &amp; Data Layout</a></li>
      <li><a href="chapters/ch2.xhtml">2. Append-Only Logs &amp; Crash Recovery</a></li>
      <li><a href="chapters/ch3.xhtml">3. Backpressure in Protocol Pipelines</a></li>
    </ol>
  </nav>
</body>
</html>`,
    },
    {
      path: "OEBPS/chapters/ch1.xhtml",
      data: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 1</title></head><body>
<h1>1. Mechanical Sympathy &amp; Data Layout</h1>
<p>Modern CPUs execute hundreds of arithmetic operations in the time required to service a single L3 cache miss. Designing compact, contiguous data structures—such as flat typed arrays, piece tables, and bitmasks—keeps hot working sets resident in cache lines.</p>
<blockquote>Premature abstraction hides memory topology; explicit data layouts make performance predictable.</blockquote>
<p>When building standalone parsers or storage indices, start by defining the on-disk and in-memory byte representation before writing control-flow abstractions.</p>
</body></html>`,
    },
    {
      path: "OEBPS/chapters/ch2.xhtml",
      data: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 2</title></head><body>
<h1>2. Append-Only Logs &amp; Crash Recovery</h1>
<p>Mutating B-tree pages directly in place risks torn writes during sudden power loss. Write-Ahead Logging (WAL) and Bitcask-style append-only data files convert random mutations into sequential appends guarded by CRC32 frame checksums.</p>
<p>Upon restart, recovery reduces to a single linear scan that truncates any incomplete trailing record and rebuilds the in-memory key directory deterministically.</p>
</body></html>`,
    },
    {
      path: "OEBPS/chapters/ch3.xhtml",
      data: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter 3</title></head><body>
<h1>3. Backpressure in Protocol Pipelines</h1>
<p>Unbounded in-memory queues turn transient downstream slowdowns into catastrophic Out-Of-Memory crashes. Bounded ring buffers and explicit token-bucket rate limiters propagate backpressure cleanly to ingress sockets.</p>
<p>Every network proxy, message broker, and load balancer must define explicit queue capacity ceilings and deterministic shedding policies.</p>
</body></html>`,
    },
  ]);
}
