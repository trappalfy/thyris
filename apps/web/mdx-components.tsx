import type { MDXComponents } from "mdx/types";

/** Docs typography lives in the docs shell styles; MDX elements pass through unchanged. */
export function useMDXComponents(components: MDXComponents): MDXComponents {
  return components;
}
