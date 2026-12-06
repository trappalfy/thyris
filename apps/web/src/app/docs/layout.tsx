import { DocsShell } from "@/components/docs/DocsShell";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";

export const metadata = { title: { default: "Docs", template: "%s · Thyris Docs" } };

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <DocsShell>{children}</DocsShell>
      </main>
      <SiteFooter />
    </>
  );
}
