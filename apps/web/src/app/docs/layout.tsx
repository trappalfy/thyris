import { DocsShell } from "@/site/DocsShell";
import { SiteFooter } from "@/site/Footer";
import { SiteHeader } from "@/site/Header";

export const metadata = { title: { default: "Docs", template: "%s · Thyris Docs" } };

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SiteHeader current="docs" />
      <main id="main" className="page-main">
        <DocsShell>{children}</DocsShell>
      </main>
      <SiteFooter />
    </>
  );
}
