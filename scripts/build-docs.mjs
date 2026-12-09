import { readFileSync, writeFileSync } from "node:fs";
import { marked } from "marked"; // devDependency
// usage: node scripts/build-docs.mjs docs/api-reference.html

const md = readFileSync(new URL("../docs/API_REFERENCE.md", import.meta.url), "utf8")
  .replace(/^# .*\n+Version.*\n+/, "")       // title/version go in the header
  .replace(/^Built on[^\n]*\n+/m, "")
  .replace(/## Contents[\s\S]*?---\n/, "");    // sidebar replaces the TOC

const slug = (t) => t.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z#0-9]+;/g, "").replace(/[`'"]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const toc = [];
const renderer = new marked.Renderer();
renderer.heading = function ({ tokens, depth }) {
  const text = this.parser.parseInline(tokens);
  const id = slug(text);
  if (depth === 2) toc.push({ id, text: text.replace(/^\d+\.\s*/, "") });
  return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${text}</h${depth}>\n`;
};
renderer.table = function (token) {
  const html = marked.Renderer.prototype.table.call(this, token);
  return `<div class="tbl">${html}</div>`;
};
let body = marked.parse(md, { renderer, gfm: true });
body = body.replace(/<hr>/g, "");
// colour decision words in code
body = body.replace(/&quot;(allow|warn|block)&quot;/g, '<span class="d d-$1">&quot;$1&quot;</span>');

const nav = toc.map((t) => `<a href="#${t.id}">${t.text}</a>`).join("\n");
const tpl = readFileSync(new URL("./docs-template.html", import.meta.url), "utf8");
writeFileSync(process.argv[2], tpl.replace("{{NAV}}", nav).replace("{{BODY}}", body));
console.log("ok", toc.length, "sections");
