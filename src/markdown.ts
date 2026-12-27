import { isMyGo, runtime } from "mygo-runtime";
import { escapeHtml } from "./utils";

/** Maps portable fbimg:// URLs and safe http(s)/data:image URLs to WebView-loadable image src. */
export function resolveImageSrc(rawSrc: string): string | null {
  const src = rawSrc.trim();
  if (!src) return null;
  if (src.startsWith("fbimg://")) {
    const file = src.slice("fbimg://".length).replace(/^\/+/, "");
    if (!file || file.includes("/") || file.includes("\\") || file.includes("..")) {
      return null;
    }
    const isWin = isMyGo() && runtime().platform === "win32";
    return isWin ? `http://fbimg.localhost/${encodeURIComponent(file)}` : `fbimg://localhost/${encodeURIComponent(file)}`;
  }
  if (/^https?:\/\//i.test(src) || /^data:image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml);base64,/i.test(src)) {
    return src;
  }
  return null;
}

/** Renders safe inline Markdown (images, links, bold, italic, strike, inline code). */
export function renderInlineMarkdown(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  // Preserve inline code spans first so markers inside backticks aren't parsed.
  let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_, code: string) =>
    stash(`<code class="md-inline-code">${code}</code>`),
  );

  // Images ![alt](url) — parse BEFORE links so ![...] isn't eaten by [...]
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (full, alt: string, rawUrl: string) => {
    const unescapedUrl = rawUrl.replaceAll("&amp;", "&");
    const resolved = resolveImageSrc(unescapedUrl);
    if (!resolved) return full;
    const safeSrc = escapeHtml(resolved);
    return stash(
      `<img class="md-img md-img-inline" src="${safeSrc}" alt="${alt}" loading="lazy" data-action="preview-image" data-src="${safeSrc}" title="点击查看大图" />`,
    );
  });

  // Links [label](https://...)
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label: string, url: string) =>
      stash(`<a class="md-link" href="${url}" data-external-url="${url}">${label}</a>`),
  );

  // Highlight ==text==
  text = text.replace(/==([^=\n]+)==/g, '<mark class="md-mark">$1</mark>');
  // Bold **text**
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Strikethrough ~~text~~
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // Italic *text*
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  // Restore stashed HTML tokens
  text = text.replace(/\u0000TOK(\d+)\u0000/g, (_, i: string) => tokens[Number(i)] ?? "");
  return text;
}

/**
 * Renders a Markdown block into clean HTML.
 * Supports headings (#/##/###), images (![alt](url)), checklists (- [ ] / - [x]),
 * nested bullet/ordered lists, blockquotes (>), horizontal rules (---),
 * fenced code blocks (```), and inline formatting.
 */
export function renderMarkdownBlock(raw: string, blockId: string): string {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.trim()) {
    return `<div class="md-empty">空区块，点击输入 Markdown…</div>`;
  }

  const lines = normalized.split("\n");
  const out: string[] = [];
  let inCode = false;
  let codeLang = "";
  let codeBuf: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    const fenceMatch = line.match(/^```(.*)$/);
    if (fenceMatch) {
      if (!inCode) {
        inCode = true;
        codeLang = (fenceMatch[1] ?? "").trim();
        codeBuf = [];
      } else {
        const langAttr = codeLang ? `<span class="md-code-lang">${escapeHtml(codeLang)}</span>` : "";
        out.push(`<pre class="md-code-block">${langAttr}<code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
        inCode = false;
        codeLang = "";
        codeBuf = [];
      }
      continue;
    }

    if (inCode) {
      codeBuf.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) {
      out.push(`<div class="md-spacer"></div>`);
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(`<hr class="md-hr" />`);
      continue;
    }

    // Standalone image line ![alt](url)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    if (imgMatch) {
      const alt = imgMatch[1] ?? "";
      const resolved = resolveImageSrc(imgMatch[2] ?? "");
      if (resolved) {
        const safeSrc = escapeHtml(resolved);
        const caption = alt && alt !== "image" ? `<figcaption class="md-figcaption">${escapeHtml(alt)}</figcaption>` : "";
        out.push(
          `<figure class="md-figure"><img class="md-img" src="${safeSrc}" alt="${escapeHtml(alt)}" loading="lazy" data-action="preview-image" data-src="${safeSrc}" title="点击查看大图" />${caption}</figure>`,
        );
        continue;
      }
    }

    const hMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      const level = (hMatch[1] ?? "#").length;
      out.push(`<div class="md-h${level}">${renderInlineMarkdown(hMatch[2] ?? "")}</div>`);
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      out.push(`<blockquote class="md-quote">${renderInlineMarkdown(quoteMatch[1] ?? "")}</blockquote>`);
      continue;
    }

    const checkMatch = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (checkMatch) {
      const indent = (checkMatch[1] ?? "").replace(/\t/g, "  ").length;
      const level = Math.min(6, Math.floor(indent / 2));
      const checked = (checkMatch[2] ?? "").toLowerCase() === "x";
      const pad = level > 0 ? ` style="padding-left:${level * 20}px"` : "";
      out.push(
        `<div class="md-check-row ${checked ? "checked" : ""}"${pad}>` +
          `<button type="button" class="md-checkbox ${checked ? "checked" : ""}" data-action="toggle-md-check" data-block-id="${escapeHtml(blockId)}" data-line="${i}">${checked ? "✓" : ""}</button>` +
          `<span class="md-check-text">${renderInlineMarkdown(checkMatch[3] ?? "")}</span>` +
          `</div>`,
      );
      continue;
    }

    const ulMatch = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (ulMatch) {
      const indent = (ulMatch[1] ?? "").replace(/\t/g, "  ").length;
      const level = Math.min(6, Math.floor(indent / 2));
      const pad = level > 0 ? ` style="padding-left:${level * 20}px"` : "";
      out.push(`<div class="md-li"${pad}><span class="md-bullet">•</span><span>${renderInlineMarkdown(ulMatch[2] ?? "")}</span></div>`);
      continue;
    }

    const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (olMatch) {
      const indent = (olMatch[1] ?? "").replace(/\t/g, "  ").length;
      const level = Math.min(6, Math.floor(indent / 2));
      const pad = level > 0 ? ` style="padding-left:${level * 20}px"` : "";
      out.push(`<div class="md-li"${pad}><span class="md-num">${escapeHtml(olMatch[2] ?? "")}.</span><span>${renderInlineMarkdown(olMatch[3] ?? "")}</span></div>`);
      continue;
    }

    out.push(`<p class="md-p">${renderInlineMarkdown(line)}</p>`);
  }

  if (inCode) {
    out.push(`<pre class="md-code-block"><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`);
  }

  return out.join("");
}

/** Toggles a Markdown checklist line (- [ ] <-> - [x]) at lineIndex (including indented lines). */
export function toggleChecklistLine(raw: string, lineIndex: number): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const target = lines[lineIndex];
  if (target === undefined) return raw;
  if (/^\s*[-*]\s+\[ \]\s+/.test(target)) {
    lines[lineIndex] = target.replace(/^(\s*[-*]\s+)\[ \]/, "$1[x]");
  } else if (/^\s*[-*]\s+\[[xX]\]\s+/.test(target)) {
    lines[lineIndex] = target.replace(/^(\s*[-*]\s+)\[[xX]\]/, "$1[ ]");
  }
  return lines.join("\n");
}
