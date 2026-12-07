import { SiteFooter } from "@/site/Footer";
import { SiteHeader } from "@/site/Header";
import { StatusBoard } from "@/site/StatusBoard";

export const metadata = { title: "Status", description: "Live health of the Thyris price feed, test funds engine, keeper and data services." };

export default function StatusPage() {
  return (
    <>
      <SiteHeader current="status" />
      <main id="main" className="page-main page-narrow">
        <p className="label">Status</p>
        <h1 className="display page-h1">
          What is running, <em>right now.</em>
        </h1>
        <p className="page-lede">Live checks of the price feed, the Solana connection, the test funds engine and the data services. Refreshed every 15 seconds.</p>
        <StatusBoard />
      </main>
      <SiteFooter />
    </>
  );
}
