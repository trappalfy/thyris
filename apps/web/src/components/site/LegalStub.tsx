import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";

/** [OWNER] Legal pages are placeholders until the owner provides the text. */
export function LegalStub({ title }: { title: string }) {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto min-h-[70svh] max-w-[760px] px-5 pb-24 pt-36 sm:px-8">
        <h1 className="text-[clamp(2rem,4vw,3rem)] font-light tracking-[-0.02em]">{title}</h1>
        <p className="mt-6 text-[16px] leading-[1.6] text-text-2">
          This page is being prepared. Until it is published, the risk statement at the bottom of every page applies.
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
