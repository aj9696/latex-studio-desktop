import { parseAst, type Plugin } from "vite-plus";

// Keep the translation compiler’s source keys intact. Change only literal text in
// the shipped JS, before Vite hashes it. No DOM mutation or user data processing.
function brand(text: string): string {
  return text
    .replaceAll("T3 Code", "LaTeX Studio")
    .replaceAll("T3 Connect", "Remote access")
    .replaceAll("T3 Chat", "Chat account")
    .replaceAll("T3 Tools", "Studio")
    .replace(/(?<![\w./-])T3(?![\w./-])/g, "Studio");
}

function renderCopy(code: string) {
  if (!/T3(?:\s|[\x22\x27\x60])/.test(code)) return;
  const edits: { start: number; end: number; value: string }[] = [];
  const pending: unknown[] = [parseAst(code)];
  while (pending.length > 0) {
    const entry = pending.pop();
    if (!entry || typeof entry !== "object") continue;
    const node = entry as { type?: string; value?: unknown; start: number; end: number };
    if (
      (node.type === "Literal" && typeof node.value === "string") ||
      node.type === "TemplateElement"
    ) {
      const original = code.slice(node.start, node.end);
      if (!original.includes("T3") || original.includes("T3CODE_")) continue;
      const value = brand(original.replace(" See https://t3.codes for details.", ""));
      if (value !== original) edits.push({ start: node.start, end: node.end, value });
    } else if (Array.isArray(entry)) pending.push(...entry);
    else if (node.type) pending.push(...Object.values(entry));
  }
  if (!edits.length) return;
  let cursor = 0;
  const chunks: string[] = [];
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    chunks.push(code.slice(cursor, edit.start), edit.value);
    cursor = edit.end;
  }
  return { code: chunks.join("") + code.slice(cursor), map: null };
}

export function studioBranding(): Plugin {
  return {
    name: "studio:client-copy",
    apply: "build",
    renderChunk: renderCopy,
    transformIndexHtml(html) {
      // The desktop packager supplies both files at the root of its local client.
      // Scope them here so other deployments never request Studio-only assets.
      const identity = `<style>
        @font-face {
          font-family: StudioPlex;
          src: url("/studio-plex.woff2") format("woff2");
          font-display: swap;
          font-weight: 600;
        }
        html[data-studio] .studio-book {
          mask: url("/studio-book.svg") center / contain no-repeat;
        }
        html[data-studio] .studio-wordmark {
          font-family: StudioPlex, "IBM Plex Sans", sans-serif;
          font-weight: 600;
          letter-spacing: -.055em;
          color: #063d3d;
        }
        html[data-studio].dark .studio-wordmark,
        html[data-studio] .studio-wordmark[data-on-backdrop] { color: #f2f6f3; }
        html[data-studio].dark #boot-shell-logo { filter: brightness(0) invert(.96); }
        html[data-studio]:not(.dark):not([data-theme-selected="true"]) #boot-shell {
          background: #f2f6f3;
        }
      </style>`;
      return brand(html)
        .replace(/<html\b/, "<html data-studio")
        .replace(/(id="boot-shell-logo"[^>]*src=")[^"]+"/, '$1/studio-book.svg"')
        .replace("</head>", identity + "</head>")
        .replace(/<title>[^<]*<\/title>/, "<title>LaTeX Studio</title>");
    },
  };
}
