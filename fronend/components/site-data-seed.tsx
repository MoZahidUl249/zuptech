"use client";

import { seedSiteData } from "@/lib/admin-bridge";
import type { SiteConfig } from "@/lib/api";
import type { Product } from "@/lib/products";

/**
 * Puts the server-fetched site config into the client store so the header,
 * footer, contact button and featured row render the admin's real values in
 * the HTML itself, not placeholders swapped in after hydration.
 *
 * Seeds during render, not in an effect: it must run before its siblings read
 * the store, on the server and again in the browser before hydration, so both
 * produce the same markup. Renders nothing. Keep it FIRST in the layout.
 */
export function SiteDataSeed({
  config,
  featured,
}: {
  config: SiteConfig | null;
  featured: Product[] | null;
}) {
  seedSiteData({ config, featured });
  return null;
}
