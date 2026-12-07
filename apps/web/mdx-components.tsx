import type { MDXComponents } from "mdx/types";
import Link from "next/link";
import { Children, isValidElement, type ReactNode } from "react";

/** Plain text of a heading, for its anchor id. */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((c) => (typeof c === "string" || typeof c === "number" ? String(c) : isValidElement<{ children?: ReactNode }>(c) ? textOf(c.props.children) : ""))
    .join("");
}

const slug = (node: ReactNode) =>
  textOf(node)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");

/**
 * Docs MDX: typography comes from styles/pages.css (.docs-body). Here only what needs code: anchor ids on
 * h2/h3 for the contents list, and internal links through next/link.
 */
export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    h2: ({ children, ...p }) => (
      <h2 id={slug(children)} {...p}>
        {children}
      </h2>
    ),
    h3: ({ children, ...p }) => (
      <h3 id={slug(children)} {...p}>
        {children}
      </h3>
    ),
    a: ({ href = "", children, ...p }) =>
      href.startsWith("/") || href.startsWith("#") ? (
        <Link href={href} {...p}>
          {children}
        </Link>
      ) : (
        <a href={href} target="_blank" rel="noopener noreferrer" {...p}>
          {children}
        </a>
      ),
    table: (p) => (
      <div className="docs-table">
        <table {...p} />
      </div>
    ),
    ...components,
  };
}
