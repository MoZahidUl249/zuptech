import { CartProvider } from "@/lib/cart";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { MobileTabBar } from "@/components/mobile-tab-bar";
import { ContactButton } from "@/components/contact-button";
import { Gtm } from "@/components/gtm";
import { Suspense } from "react";
import { AnalyticsRouteTracker } from "@/components/analytics-route-tracker";
import { SiteDataSeed } from "@/components/site-data-seed";
import { getProductsByIds, getSiteConfig } from "@/lib/api";

export default async function SiteLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Fetched here so the HTML carries the admin's contact details, copy and
  // featured products (see lib/admin-bridge.ts). Both calls degrade to null /
  // empty when the backend is unreachable, so this never blocks a page.
  const config = await getSiteConfig();
  const featured = config?.featuredIds.length ? await getProductsByIds(config.featuredIds) : null;

  return (
    <CartProvider>
      <SiteDataSeed config={config} featured={featured} />
      <SiteHeader />
      <div className="flex-1">{children}</div>
      <SiteFooter />
      <ContactButton />
      <MobileTabBar />
      <Gtm />
      {/*
        Client-side navigations are invisible to GTM without this.

        Wrapped in Suspense because it reads useSearchParams: without a
        boundary that opts the whole route out of prerendering, and /checkout
        failed to build outright. The fallback is null — this component renders
        nothing, so there is nothing to fall back to.
      */}
      <Suspense fallback={null}>
        <AnalyticsRouteTracker />
      </Suspense>
    </CartProvider>
  );
}
