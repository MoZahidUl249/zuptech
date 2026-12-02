import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Check } from "lucide-react";
import { getProductBySlug, getProductsByIds } from "@/lib/api";
import { isUnavailable, productSection, type Product } from "@/lib/products";
import { formatBDT, site , jsonLd } from "@/lib/site";
import { ProductActions } from "@/components/product-actions";
import { TrackViewItem } from "@/components/track-view-item";
import { ProductCard, ProductImagePlaceholder } from "@/components/product-card";
import { ProductVideo } from "@/components/product-video";
import { ProductPhotoZoom } from "@/components/product-photo-zoom";
import { parseProductVideo } from "@/lib/video";
import { cloudinaryWidth } from "@/lib/images";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return {};
  return {
    title: `${product.name} — Price in Bangladesh`,
    description: `${product.description} Price: ${formatBDT(product.price)}. Order online with bKash, Nagad or Cash on Delivery.`,
    alternates: { canonical: `/products/${product.slug}` },
    openGraph: {
      title: `${product.name} | ZUP TECH`,
      description: product.description,
      url: `${site.url}/products/${product.slug}`,
      type: "website",
    },
  };
}

export default async function ProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) notFound();

  /*
   * Recommended products: exactly what the admin picked for this product, in
   * their order. Nothing is derived.
   *
   * This replaced a category → featured → catalogue fallback chain. That chain
   * guaranteed a full row on every page, but "four products from the same
   * category" is not a recommendation, and the catalogue tier in particular
   * amounted to four arbitrary products. Curation means an uncurated product
   * shows no row at all, which is the deliberate trade — an empty row is honest
   * where a filled one was not.
   *
   * `getProductsByIds` is one request and drops ids that no longer resolve, so
   * a product deleted after being recommended costs one card rather than a hole
   * or a crash. It also preserves nothing about order, so the ids are re-sorted
   * back into the admin's sequence below.
   */
  const recommendedIds = product.recommendedIds ?? [];
  const resolved = recommendedIds.length > 0 ? await getProductsByIds(recommendedIds) : [];
  const related = recommendedIds
    .map((id) => resolved.find((p) => p.id === id))
    .filter((p): p is Product => Boolean(p) && p!.id !== product.id);
  /*
   * Unbuyable, not merely empty — and asked of `isUnavailable` rather than
   * spelled out here, because ProductActions must reach the same verdict.
   *
   * It didn't: this page honoured the pin in the status line while the buttons
   * beneath it read `inStock` alone, so a product reading "Sold out" still had
   * a working Buy Now. The rule now lives in lib/products.
   */
  const pinnedUnavailable = product.stockTag === "Sold out";
  const outOfStock = isUnavailable(product);
  // salePrice is server-computed (PublicProductDto); never derived here.
  const onSale = product.salePrice !== undefined && product.salePrice < product.price;
  const video = parseProductVideo(product.video);

  const productJsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: product.description,
    sku: product.id,
    // The product's real category from the admin. This used to be a
    // hardcoded two-way guess — anything not in a sector named exactly "Home"
    // was "Industrial power equipment", so every product in a sector with
    // any other name (e.g. "eleactrical") was mislabelled to search engines.
    category: product.category ?? productSection(product) ?? undefined,
    // No `brand`: it said "ZUP TECH" for every product, and the catalogue is
    // Schneider, Growatt, Deye… — the seller, not the brand. The seller is
    // stated correctly under `offers.seller`. Add a brand only from a real
    // per-product field.
    // No aggregateRating. It claimed `reviewCount: product.sold` — units sold
    // presented to Google as customer reviews, which the site doesn't collect.
    // Google treats invented review markup as a policy violation (rich-result
    // removal or a manual action). Add it back only from real reviews.
    offers: {
      "@type": "Offer",
      url: `${site.url}/products/${product.slug}`,
      priceCurrency: "BDT",
      price: product.salePrice ?? product.price,
      availability: outOfStock
        ? "https://schema.org/OutOfStock"
        : "https://schema.org/InStock",
      itemCondition: "https://schema.org/NewCondition",
      seller: { "@id": `${site.url}/#organization` },
      // Quantity tiers, so the promotions are machine-readable too. Computed
      // from the product's own percentages the same way the server does
      // (floor), which is safe here because it's metadata, not a rendered
      // price — the cart still reprices through /api/pricing/quote.
      ...(product.quantityOffers?.length
        ? {
            priceSpecification: [...product.quantityOffers]
              .sort((a, b) => a.minQty - b.minQty)
              .map((tier) => ({
                "@type": "UnitPriceSpecification",
                priceCurrency: "BDT",
                price: Math.max(0, product.price - tier.amount),
                eligibleQuantity: {
                  "@type": "QuantitativeValue",
                  minValue: tier.minQty,
                  unitCode: "C62", // UN/CEFACT code for "one" (a countable item)
                },
              })),
          }
        : {}),
    },
    // Makes the promo eligible for video rich results. Only the fields Google
    // requires are emitted, and only for YouTube — an uploaded file has no
    // thumbnail to point at, and a VideoObject without one is rejected.
    ...(video?.kind === "youtube"
      ? {
          video: {
            "@type": "VideoObject",
            name: `${product.name} — product video`,
            description: product.description,
            thumbnailUrl: video.thumbnailUrl,
            embedUrl: video.embedUrl,
          },
        }
      : {}),
  };

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: site.url },
      { "@type": "ListItem", position: 2, name: "Products", item: `${site.url}/products` },
      {
        "@type": "ListItem",
        position: 3,
        name: product.name,
        item: `${site.url}/products/${product.slug}`,
      },
    ],
  };

  return (
    <main className="mx-auto max-w-[1120px] px-5 pt-5">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(productJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd(breadcrumbJsonLd) }}
      />

      {/* Reports that this product was actually viewed — a client island, so
          the page itself stays server-rendered. */}
      <TrackViewItem
        id={product.id}
        name={product.name}
        price={product.salePrice ?? product.price}
      />

      <nav aria-label="Breadcrumb" className="mb-1.5">
        <Link
          href="/products"
          className="px-1 py-1.5 text-sm font-semibold text-zup-blue transition-colors hover:text-zup-blue-dark"
        >
          ← Products
        </Link>
      </nav>

      {product.video && (
        <div className="mb-7">
          <ProductVideo url={product.video} />
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-7 md:grid-cols-2 md:gap-9">
        <div>
          {product.photos?.[0] ? (
            // Backend-hosted product photos (admin uploads) — arbitrary
            // origins, so next/image optimization doesn't apply.
            <ProductPhotoZoom
              src={product.photos[0]}
              alt={`${product.name} — main photo`}
              className="w-full rounded-[2px] border border-zup-body/6 [aspect-ratio:1]"
            />
          ) : (
            <ProductImagePlaceholder
              label={`${product.imgHint} — main`}
              className="rounded-[2px] border border-zup-body/6 [aspect-ratio:1]"
            />
          )}
          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            {product.photos && product.photos.length > 1 ? (
              // Gallery isn't capped to 3 — show every photo after the cover.
              product.photos.slice(1).map((url, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={url}
                  /* Half-width thumbnails under the main photo — nowhere near
                     the 1600px the stored URL asks for. */
                  src={cloudinaryWidth(url, 400)}
                  alt={`${product.name} — photo ${i + 2}`}
                  loading="lazy"
                  decoding="async"
                  className="w-full rounded-[2px] border border-zup-body/6 object-cover [aspect-ratio:1]"
                />
              ))
            ) : (
              <>
                <ProductImagePlaceholder
                  label={`${product.imgHint} — detail`}
                  className="rounded-[2px] border border-zup-body/6 [aspect-ratio:1]"
                />
                <ProductImagePlaceholder
                  label="in-situ install photo"
                  className="rounded-[2px] border border-zup-body/6 [aspect-ratio:1]"
                />
              </>
            )}
          </div>
        </div>

        {/*
         * Source order here IS the mobile order: name, buttons, specs. Burying
         * "Buy Now" under a dozen feature lines meant a scroll to reach the
         * only action on the page.
         *
         * Desktop is the one that reorders, via `md:order-*`, back to
         * specs-then-buttons — both are on screen together there anyway. It is
         * this way round on purpose: `order` moves things visually but not for
         * a keyboard or a screen reader, which follow source order. Putting the
         * divergence on desktop keeps the phone — the layout this was asked
         * for, and where the two are far apart on screen — honest.
         *
         * `order-*` rather than a second copy of the markup: duplicating it
         * would render ProductActions twice, and it holds quantity state.
         */}
        <div className="flex flex-col gap-4">
          <div className="md:order-1">
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-zup-soft">
              {product.category ?? product.cat}
            </span>
            <h1 className="mb-2 mt-1.5 text-[clamp(24px,3.4vw,32px)] font-bold leading-tight tracking-[-0.02em]">
              {product.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-2xl font-extrabold tracking-[-0.02em]">
                {formatBDT(product.salePrice ?? product.price)}
              </span>
              {onSale ? (
                <>
                  <span className="text-base text-zup-soft line-through">
                    {formatBDT(product.price)}
                  </span>
                  <span className="rounded-full bg-zup-orange px-2.5 py-1 text-[11px] font-bold text-white">
                    Save {formatBDT(product.price - (product.salePrice ?? product.price))}
                  </span>
                </>
              ) : null}
              <span className="text-[13px] text-zup-soft">
                ★ {product.rating} · {product.sold} sold
              </span>
            </div>
            <p
              className={
                outOfStock
                  ? "mt-2 text-[13.5px] font-bold text-zup-red"
                  : "mt-2 text-[13.5px] font-semibold text-zup-green-dark"
              }
            >
              {pinnedUnavailable
                ? "Sold out"
                : outOfStock
                ? "Out of stock — call us for availability"
                : typeof product.available === "number"
                  ? `In stock · ${product.available} available`
                  : "In stock"}
            </p>
            {/* A percentage of the price, which is how it is stored — no taka
                figure is derived here. The server holds the percent and this
                prints it; nothing multiplies it out, which is the whole reason
                a percentage is safe in this field (see schema.prisma). */}
            {product.minDepositPct > 0 && (
              <p className="mt-3 inline-flex items-center gap-2 rounded-xl bg-zup-blue/6 px-3.5 py-2.5 text-[13.5px] font-semibold text-zup-blue">
                <span
                  className="flex h-4.5 w-4.5 flex-none items-center justify-center rounded-full bg-zup-blue text-[10px] font-bold text-white"
                  aria-hidden
                >
                  %
                </span>
                Minimum down payment for this product {product.minDepositPct}%.
              </p>
            )}
          </div>

          <div className="md:order-3">
            <ProductActions product={product} />
          </div>

          <ul className="flex flex-col gap-[9px] md:order-2">
            {product.specs.map((spec) => (
              <li
                key={spec}
                className="flex items-start gap-2.5 text-[14.5px] leading-normal text-zup-mid"
              >
                <span className="mt-0.5 flex h-[18px] w-[18px] flex-none items-center justify-center rounded-full bg-zup-blue/8 text-zup-blue">
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
                </span>
                <span>{spec}</span>
              </li>
            ))}
          </ul>
        </div>

        {/*
         * The description, now a disclosure and now its own grid child.
         *
         * It used to sit inside the photo column, which on a phone put a wall
         * of copy between the gallery and the name — the two things a visitor
         * is actually looking for. As a third child it falls after the buy
         * column on mobile and back under the photos on desktop (grid flow
         * puts it in column 1, row 2), which is where it already was.
         *
         * Native <details>, not React state: this page is a server component,
         * and making it a client one for a show/hide would ship the whole page
         * to the browser for a toggle that HTML already does — and does before
         * hydration. It is collapsed at every size; the copy is long enough
         * that the desktop layout reads better for it too.
         */}
        <details className="group border border-zup-body/6 bg-white px-5.5 py-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 [&::-webkit-details-marker]:hidden">
            <h2 className="text-[15px] font-bold tracking-[-0.01em]">
              Product description
            </h2>
            <span className="flex-none text-[13px] font-semibold text-zup-blue">
              <span className="group-open:hidden">More</span>
              <span className="hidden group-open:inline">Less</span>
            </span>
          </summary>
          <p className="mt-3 text-sm leading-relaxed text-zup-gray">
            {product.description}
          </p>
        </details>
      </div>

      {related.length > 0 && (
        <section className="pt-18" aria-labelledby="related-heading">
          <h2 id="related-heading" className="mb-4.5 text-[22px] font-bold tracking-[-0.02em]">
            Recommended products
          </h2>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] sm:gap-3">
            {related.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}
      {/* Clears the fixed buy bar on mobile — this page shows that instead of
          the tab bar, so it is the only thing to clear. Its own height plus the
          safe-area inset it already carries, and a little air. Desktop has no
          fixed bar at all and just needs footer separation. */}
      <div className="h-[calc(76px+env(safe-area-inset-bottom))] md:h-20" />
    </main>
  );
}
