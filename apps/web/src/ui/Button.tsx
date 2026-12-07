import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

/**
 * The approved buttons (THYRIS-REDO §2), straight from styles/buttons.css. No other button styles.
 * light: primary, one per screen · dark: secondary · ring: Connect wallet · bezel: the ticket's main action
 * quiet: third actions · long / short: market rows and the ticket.
 */
export type ButtonVariant = "light" | "dark" | "ring" | "bezel" | "quiet" | "long" | "short";
export type ButtonSize = "sm" | "md" | "lg";

const cls = (variant: ButtonVariant, size: ButtonSize, extra?: string) =>
  ["tb", `tb-${variant}`, size === "md" ? "" : size, extra ?? ""].filter(Boolean).join(" ");

type Common = { variant: ButtonVariant; size?: ButtonSize; className?: string; children: ReactNode };

export function Button({ variant, size = "md", className, children, ...rest }: Common & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className={cls(variant, size, className)}>
      {children}
    </button>
  );
}

/** Same look as a link. Internal hrefs go through next/link. */
export function ButtonLink({
  variant,
  size = "md",
  className,
  children,
  href,
  disabled,
  ...rest
}: Common & { href: string; disabled?: boolean } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const c = cls(variant, size, className);
  if (disabled)
    return (
      <a aria-disabled="true" className={c} {...rest}>
        {children}
      </a>
    );
  if (href.startsWith("/") && !href.startsWith("//"))
    return (
      <Link href={href} className={c} {...rest}>
        {children}
      </Link>
    );
  return (
    <a href={href} className={c} {...rest}>
      {children}
    </a>
  );
}
