import { Faq } from "@/components/site/Faq";
import { Hero } from "@/components/site/Hero";
import { LiveMarkets } from "@/components/site/LiveMarkets";
import { PoolSection } from "@/components/site/PoolSection";
import { HowItWorks, ThinMarkets, VaultSection } from "@/components/site/Sections";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteHeader } from "@/components/site/SiteHeader";
import { env } from "@/lib/env";

export default function Home() {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-ice focus:px-3 focus:py-2 focus:text-on-ice">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main">
        <Hero />
        <LiveMarkets />
        <HowItWorks />
        <VaultSection />
        <ThinMarkets />
        {env.lpOpen && <PoolSection />}
        <Faq />
      </main>
      <SiteFooter />
    </>
  );
}
