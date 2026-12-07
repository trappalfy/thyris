"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { DOCS } from "@/lib/docsNav";

interface Heading {
  id: string;
  text: string;
  level: number;
}

const href = (slug: string) => (slug ? `/docs/${slug}` : "/docs");

/** Docs: the page list, the article, an on-page contents list with a search over this page. */
export function DocsShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const article = useRef<HTMLElement>(null);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<number | null>(null);
  const current = path.replace(/^\/docs\/?/, "");

  useEffect(() => {
    const el = article.current;
    if (!el) return;
    const hs = [...el.querySelectorAll<HTMLHeadingElement>("h2[id], h3[id]")].map((h) => ({
      id: h.id,
      text: h.textContent ?? "",
      level: h.tagName === "H2" ? 2 : 3,
    }));
    setHeadings(hs);
    setActive(hs[0]?.id ?? "");
    setQuery("");
    setHits(null);
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-90px 0px -65% 0px" },
    );
    el.querySelectorAll("h2[id], h3[id]").forEach((h) => io.observe(h));
    return () => io.disconnect();
  }, [path]);

  // search this page: mark the matches, jump to the first
  useEffect(() => {
    const el = article.current;
    if (!el) return;
    el.querySelectorAll("mark[data-hit]").forEach((m) => m.replaceWith(document.createTextNode(m.textContent ?? "")));
    el.normalize();
    const q = query.trim().toLowerCase();
    if (q.length < 2) return setHits(null);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    let count = 0;
    let first: HTMLElement | null = null;
    for (const node of nodes) {
      const text = node.data;
      const lower = text.toLowerCase();
      let idx = lower.indexOf(q);
      if (idx < 0) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      while (idx >= 0) {
        frag.append(text.slice(last, idx));
        const m = document.createElement("mark");
        m.dataset.hit = "1";
        m.textContent = text.slice(idx, idx + q.length);
        frag.append(m);
        first ??= m;
        count++;
        last = idx + q.length;
        idx = lower.indexOf(q, last);
      }
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
    setHits(count);
    first?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [query]);

  const i = DOCS.findIndex((d) => d.slug === current);
  const prev = i > 0 ? DOCS[i - 1] : undefined;
  const next = i >= 0 && i < DOCS.length - 1 ? DOCS[i + 1] : undefined;

  return (
    <div className="docs">
      <nav aria-label="Docs" className="docs-nav">
        <p className="label">Docs</p>
        <ul>
          {DOCS.map((d) => (
            <li key={d.slug}>
              <Link href={href(d.slug)} aria-current={d.slug === current ? "page" : undefined}>
                {d.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <article ref={article} className="docs-body">
        {children}
        <div className="docs-pn">
          <div>
            {prev && (
              <Link href={href(prev.slug)}>
                <span className="label">Previous</span>
                <span>{prev.title}</span>
              </Link>
            )}
          </div>
          <div>
            {next && (
              <Link href={href(next.slug)}>
                <span className="label">Next</span>
                <span>{next.title}</span>
              </Link>
            )}
          </div>
        </div>
      </article>
      <aside className="docs-aside">
        <label className="docs-find">
          <span className="sr-only">Search this page</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search this page" />
        </label>
        <p className="docs-hits num" aria-live="polite">
          {hits === null ? "" : hits === 0 ? "No matches" : `${hits} ${hits === 1 ? "match" : "matches"}`}
        </p>
        {headings.length > 0 && (
          <>
            <p className="label">On this page</p>
            <ul className="docs-toc">
              {headings.map((h) => (
                <li key={h.id} data-level={h.level}>
                  <a href={`#${h.id}`} aria-current={active === h.id ? "location" : undefined}>
                    {h.text}
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
    </div>
  );
}
