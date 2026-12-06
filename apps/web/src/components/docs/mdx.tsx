import type { MDXComponents } from "mdx/types";
import Link from "next/link";

/** Typography for Docs MDX. Formulas render in mono blocks, no math library needed. */
export const docsComponents: MDXComponents = {
  h1: (p) => <h1 className="text-[clamp(2rem,4vw,2.9rem)] font-light leading-[1.08] tracking-[-0.02em] text-text" {...p} />,
  h2: (p) => <h2 className="mt-14 scroll-mt-24 text-[22px] font-normal tracking-[-0.01em] text-text" {...p} />,
  h3: (p) => <h3 className="mt-9 scroll-mt-24 text-[17px] font-medium text-text" {...p} />,
  p: (p) => <p className="mt-4 text-[16px] leading-[1.65] text-text-2" {...p} />,
  ul: (p) => <ul className="mt-4 list-disc space-y-2 pl-5 text-[16px] leading-[1.6] text-text-2 marker:text-text-3" {...p} />,
  ol: (p) => <ol className="mt-4 list-decimal space-y-2 pl-5 text-[16px] leading-[1.6] text-text-2 marker:text-text-3" {...p} />,
  li: (p) => <li className="pl-1" {...p} />,
  strong: (p) => <strong className="font-medium text-text" {...p} />,
  a: ({ href = "", ...p }) =>
    href.startsWith("/") || href.startsWith("#") ? (
      <Link href={href} className="text-ice underline decoration-line-strong underline-offset-4 hover:decoration-ice" {...p} />
    ) : (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-ice underline decoration-line-strong underline-offset-4 hover:decoration-ice" {...p} />
    ),
  code: (p) => <code className="num rounded-[3px] bg-panel-2 px-1.5 py-0.5 font-mono text-[0.86em] text-text" {...p} />,
  pre: (p) => (
    <pre
      className="num mt-5 overflow-x-auto rounded-[6px] border border-line bg-panel px-5 py-4 font-mono text-[13.5px] leading-[1.7] text-text [&>code]:bg-transparent [&>code]:p-0"
      {...p}
    />
  ),
  table: (p) => (
    <div className="mt-6 overflow-x-auto">
      <table className="num w-full border-collapse text-left text-[14.5px]" {...p} />
    </div>
  ),
  th: (p) => <th className="border-b border-line-strong px-3 py-2 font-normal text-text-3 first:pl-0" {...p} />,
  td: (p) => <td className="border-b border-line px-3 py-2.5 align-top text-text-2 first:pl-0" {...p} />,
  blockquote: (p) => <blockquote className="mt-6 border-l border-line-strong pl-4 text-text-3 [&>p]:text-text-3" {...p} />,
  hr: () => <hr className="my-12 border-line" />,
};
