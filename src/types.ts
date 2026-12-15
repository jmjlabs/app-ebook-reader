export type ReaderTheme = "paper" | "sepia" | "charcoal";
export type FontFamilyChoice = "serif" | "sans" | "mono";

export interface EpubMetadata {
  title: string;
  creator: string;
  language: string;
  identifier: string;
  description: string;
}

export interface TocItem {
  id: string;
  label: string;
  href: string;
  chapterIndex: number;
}

export interface EpubChapter {
  index: number;
  id: string;
  href: string;
  title: string;
  sanitizedHtml: string;
  plainText: string;
  wordCount: number;
}

export interface ParsedEpubBook {
  metadata: EpubMetadata;
  toc: TocItem[];
  chapters: EpubChapter[];
  totalWords: number;
}

export interface ReaderBookmark {
  id: string;
  bookId: string;
  chapterIndex: number;
  scrollRatio: number;
  label: string;
  createdAt: number;
}

export interface ReaderAnnotation {
  id: string;
  bookId: string;
  chapterIndex: number;
  quote: string;
  note: string;
  createdAt: number;
}

export interface BookSearchHit {
  chapterIndex: number;
  chapterTitle: string;
  matchOffset: number;
  excerpt: string;
}
