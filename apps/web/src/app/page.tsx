import { Door } from "@/site/Door";
import { Faq } from "@/site/Faq";
import { SiteFooter } from "@/site/Footer";
import { SiteHeader } from "@/site/Header";
import { Hero } from "@/site/Hero";
import { HomeProvider } from "@/site/HomeProvider";
import { HowItWorks } from "@/site/HowItWorks";
import { Markets } from "@/site/Markets";
import { Pool } from "@/site/Pool";
import { Prices } from "@/site/Prices";
import { Vault } from "@/site/Vault";
import { homeSnapshot } from "@/site/data";
import { feeText } from "@/site/stats";

/** Home: rendered with an indexer snapshot every 30 s; live data takes over on the client (§3.2). */
export const revalidate = 30;

export default async function Home() {
  const snap = await homeSnapshot();
  return (
    <HomeProvider initial={snap.markets} at={snap.updatedAt * 1000}>
      <SiteHeader home />
      <main>
        <Hero fee={feeText(snap.params)} />
        <Markets sparks={snap.sparks} />
        <HowItWorks details={snap.details} params={snap.params} />
        <Prices sparks={snap.sparks} params={snap.params} />
        <Vault />
        <Pool initial={snap.pool} />
        <Faq params={snap.params} />
        <Door />
      </main>
      <SiteFooter />
    </HomeProvider>
  );
}
