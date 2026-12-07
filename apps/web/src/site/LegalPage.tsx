import Link from "next/link";
import { SiteFooter } from "./Footer";
import { SiteHeader } from "./Header";

/** Legal pages stay short placeholders until the owner provides the text [OWNER]. */
export function LegalPage({ title }: { title: string }) {
  return (
    <>
      <SiteHeader />
      <main id="main" className="page-main page-narrow">
        <h1 className="display page-h1">{title}</h1>
        <p className="page-lede">
          This page is being prepared. Until it is published, the risk statement at the bottom of every page applies, and the{" "}
          <Link href="/docs/risks" className="ul">
            risks page
          </Link>{" "}
          explains what can go wrong.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
