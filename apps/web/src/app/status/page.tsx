import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";
import { StatusBoard } from "@/components/site/StatusBoard";

export const metadata = { title: "Status" };

export default function StatusPage() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto min-h-[70svh] max-w-[860px] px-5 pb-24 pt-32 sm:px-8">
        <h1 className="text-[clamp(2rem,4vw,3rem)] font-light tracking-[-0.02em]">Status</h1>
        <p className="mt-4 text-[15px] text-text-2">Live health of the price feed, keepers and markets.</p>
        <StatusBoard />
      </main>
      <SiteFooter />
    </>
  );
}
