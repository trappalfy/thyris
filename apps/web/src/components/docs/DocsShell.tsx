"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { DOCS } from "./nav";

interface Heading {
  id: string;
  text: string;
  level: number;
}

/** Docs layout: page list, the article, an on-page table of contents and an in-page search (§7.4). */
export function DocsShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const article = useRef<HTMLElement>(null);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState<string>("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<number | null>(null);

  useEffect(() => {
    const el = article.current;
    if (!el) return;
    const hs = [...el.querySelectorAll<HTMLHeadingElement>("h2[id], h3[id]")].map((h) => ({
      id: h.id,
      text: h.textContent ?? "",
      level: h.tagName === "H2" ? 2 : 3,
    }));
    setHeadings(hs);
    setQuery("");
    setHits(null);
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    el.querySelectorAll("h2[id], h3[id]").forEach((h) => io.observe(h));
    return () => io.disconnect();
  }, [path]);

  // in-page search: highlight matches with <mark>, jump to the first one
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
        m.className = "rounded-[2px] bg-ice/25 text-text";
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

  const current = path.replace(/^\/docs\/?/, "");
  return (
    <div className="mx-auto grid max-w-[1320px] grid-cols-[minmax(0,1fr)] gap-10 px-5 pb-24 pt-28 sm:px-8 lg:grid-cols-[200px_minmax(0,1fr)_220px] lg:gap-14">
      <nav aria-label="Docs" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
        <ul className="flex gap-x-5 gap-y-2 overflow-x-auto pb-2 text-[14px] lg:block lg:space-y-2.5 lg:pb-0">
          {DOCS.map((d) => {
            const on = d.slug === current;
            return (
              <li key={d.slug} className="shrink-0">
                <Link
                  href={d.slug ? `/docs/${d.slug}` : "/docs"}
                  aria-current={on ? "page" : undefined}
                  className={on ? "text-text" : "text-text-3 hover:text-text-2"}
                >
                  {d.title}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <article ref={article} className="min-w-0 max-w-[720px]">
        {children}
        <PrevNext current={current} />
      </article>
      <aside className="hidden lg:sticky lg:top-24 lg:block lg:self-start">
        <label className="block">
          <span className="sr-only">Search this page</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search this page"
            className="h-9 w-full rounded-[4px] border border-line bg-panel px-3 text-[13.5px] text-text placeholder:text-text-3 focus:border-line-strong focus:outline-none"
          />
        </label>
        <p className="num mt-2 h-4 font-mono text-[11.5px] text-text-3" aria-live="polite">
          {hits === null ? "" : hits === 0 ? "No matches" : `${hits} ${hits === 1 ? "match" : "matches"}`}
        </p>
        {headings.length > 0 && (
          <>
            <p className="mt-6 text-[12px] text-text-3">On this page</p>
            <ul className="mt-3 space-y-2 border-l border-line text-[13.5px]">
              {headings.map((h) => (
                <li key={h.id} className={h.level === 3 ? "pl-6" : "pl-3"}>
                  <a href={`#${h.id}`} className={`-ml-px block border-l pl-0 ${active === h.id ? "border-ice text-text" : "border-transparent text-text-3 hover:text-text-2"}`}>
                    <span className="pl-3">{h.text}</span>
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

function PrevNext({ current }: { current: string }) {
  const i = DOCS.findIndex((d) => d.slug === current);
  const prev = i > 0 ? DOCS[i - 1] : undefined;
  const next = i >= 0 && i < DOCS.length - 1 ? DOCS[i + 1] : undefined;
  return (
    <div className="mt-16 grid grid-cols-2 gap-4 border-t border-line pt-6 text-[14px]">
      <div>
        {prev && (
          <Link href={prev.slug ? `/docs/${prev.slug}` : "/docs"} className="text-text-3 hover:text-text">
            <span className="block text-[12px]">Previous</span>
            <span className="text-text-2">{prev.title}</span>
          </Link>
        )}
      </div>
      <div className="text-right">
        {next && (
          <Link href={`/docs/${next.slug}`} className="text-text-3 hover:text-text">
            <span className="block text-[12px]">Next</span>
            <span className="text-text-2">{next.title}</span>
          </Link>
        )}
      </div>
    </div>
  );
}
