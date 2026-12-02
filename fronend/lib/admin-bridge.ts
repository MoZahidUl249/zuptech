"use client";

import { useSyncExternalStore } from "react";
import { GTM_ID_RE, type HeroPage, type HeroSlide, type SiteContact, type SiteCopy } from "@/lib/admin";
import type { Product } from "@/lib/products";
import { getProductsByIds, getSiteConfig, type PaymentOption, type SiteConfig } from "@/lib/api";
import { site } from "@/lib/site";
import { DEFAULTS_BY_PAGE, resolveSlides } from "@/lib/hero-slides";
import { DEFAULT_COPY, resolveCopy } from "@/lib/site-copy";

/*
 * Read-only bridge from the backend's public site config to the storefront.
 *
 * The server render is SEEDED with the real config (see seedSiteData and
 * <SiteDataSeed> in app/(site)/layout.tsx), so the HTML already carries the
 * admin's phone, address, copy and featured products. It used to render the
 * static defaults and swap after hydration — so every page's HTML, which is
 * what search engines index and what a slow phone shows first, carried the
 * placeholder "+880 17 0000 0000", "House 00, Road 00" and invented seed
 * products. The browser still refreshes from the API, and on window focus.
 * The static defaults remain only for when the backend can't be reached.
 */

let config: SiteConfig | null = null;
let featured: Product[] | null = null;
let started = false;
let fetching = false;

const listeners = new Set<() => void>();

/**
 * Hand the store the config the server already fetched, before anything that
 * reads it renders. On the server it always takes the seed (this module is
 * shared across requests, and the seed is the current request's — the config
 * is public and the same for everyone). In the browser it only fills an empty
 * store, so it never overwrites something fresher from a client refresh.
 */
export function seedSiteData(seed: { config: SiteConfig | null; featured: Product[] | null }) {
  const onServer = typeof window === "undefined";
  if (seed.config && (onServer || !config)) config = seed.config;
  if (seed.featured && (onServer || !featured)) featured = seed.featured;
}

/*
 * Two requests, in order — the config names the featured ids, then those ids
 * are fetched directly.
 *
 * This used to fetch the config and the whole catalog in parallel and pick the
 * featured rows out of it in the browser. That was one wasteful request while
 * `GET /api/products` still answered with everything; once the route was paged
 * it became `ceil(total / 200)` parallel requests — 23 at 4,500 products —
 * fired by every browser that opened the home page, to render six cards. It
 * was also, almost certainly, most of the 429s in the load test.
 *
 * Sequential costs one extra round trip and is still the right trade: the ids
 * are not knowable until the config lands, and two small requests beat
 * twenty-four large ones.
 */
async function load() {
  if (fetching) return;
  fetching = true;
  try {
    const nextConfig = await getSiteConfig();
    if (nextConfig) config = nextConfig;
    featured = config ? await getProductsByIds(config.featuredIds) : null;
    listeners.forEach((l) => l());
  } finally {
    fetching = false;
  }
}

function refresh() {
  void load();
}

function subscribe(callback: () => void) {
  listeners.add(callback);
  if (!started && typeof window !== "undefined") {
    started = true;
    window.addEventListener("focus", refresh);
    void load();
  }
  return () => {
    listeners.delete(callback);
  };
}

/* ===== Featured products ===== */

let featuredCache: Product[] | null = null;
let featuredCacheKey = "";

/** Stable empty list — useSyncExternalStore compares snapshots by identity. */
const NO_PRODUCTS: Product[] = [];

/*
 * Never the bundled seed products. They are invented (names and prices), and
 * this used to fall back to them before the config loaded and whenever no
 * featured product resolved — so the live home page HTML listed "1000VA IPS +
 * Battery Combo ৳42,500". Nothing to show is an empty row, which the section
 * hides.
 */
function getFeaturedSnapshot(): Product[] {
  if (!config || !featured) return NO_PRODUCTS;
  const key = config.featuredIds.join(",") + "|" + featured.length;
  if (featuredCache && featuredCacheKey === key) return featuredCache;
  featuredCacheKey = key;
  // Ordered by featuredIds, not by whatever order the API returned — the admin
  // controls the sequence the cards appear in.
  featuredCache = config.featuredIds
    .map((id) => featured!.find((p) => p.id === id))
    .filter((p): p is Product => Boolean(p));
  return featuredCache;
}

export function useFeaturedProducts(): Product[] {
  return useSyncExternalStore(subscribe, getFeaturedSnapshot, getFeaturedSnapshot);
}

/* ===== Hero slides ===== */

/**
 * The client half of the hero.
 *
 * First paint comes from the SERVER now — each page resolves its own slides
 * from the site config it already fetches and passes them to HeroBanner as a
 * prop. This store exists for the refresh-on-focus path: a banner changed in
 * another tab appears without a reload. Resolution itself lives in
 * lib/hero-slides.ts so both halves reach the same answer.
 */

/** One cache per page, so each page's snapshot keeps a stable identity. */
const slidesCache = new Map<HeroPage, { key: string; slides: HeroSlide[] }>();

function getSlidesSnapshot(page: HeroPage): HeroSlide[] {
  const resolved = resolveSlides(config?.slides, page);
  // Reference stability: useSyncExternalStore re-renders on identity change,
  // and resolveSlides builds a new array each call.
  const key = JSON.stringify(resolved);
  const hit = slidesCache.get(page);
  if (hit && hit.key === key) return hit.slides;
  slidesCache.set(page, { key, slides: resolved });
  return resolved;
}

/** The hero slides for one page, kept current after the initial server render. */
export function useHeroSlides(page: HeroPage = "home"): HeroSlide[] {
  return useSyncExternalStore(
    subscribe,
    () => getSlidesSnapshot(page),
    () => DEFAULTS_BY_PAGE[page],
  );
}

/* ===== Payment methods (checkout options) ===== */

export type { PaymentOption };

/*
 * What checkout shows before GET /api/site-config resolves.
 *
 * Only what is actually accepted: this list used to name bKash and Nagad,
 * which are seeded disabled for launch, so a customer on a slow connection
 * could pick a method the server would refuse — a 400 at the last step of a
 * purchase, blamed on the shop. Keep this in step with whatever is enabled;
 * it is a fallback, not a menu.
 */
export const DEFAULT_PAY_OPTIONS: PaymentOption[] = [
  { label: "Cash on Delivery", sub: "Pay when your order arrives" },
];

function getPaySnapshot(): PaymentOption[] {
  const options = config?.paymentOptions;
  return options && options.length > 0 ? options : DEFAULT_PAY_OPTIONS;
}

export function usePaymentOptions(): PaymentOption[] {
  return useSyncExternalStore(subscribe, getPaySnapshot, getPaySnapshot);
}

/* ===== Delivery districts (from admin shipping charges) ===== */

/** All 64 districts of Bangladesh — mirrors backend/src/lib/rules.ts
 *  DISTRICTS, used only as the pre-fetch/offline fallback. */
/* ===== Contact info ===== */

/**
 * When the backend can't be reached: nothing. These used to be placeholders
 * ("+880 17 0000 0000", "House 00, Road 00") — a fake number on a real shop.
 * Every consumer hides a row whose value is blank.
 */
export const DEFAULT_CONTACT: SiteContact = {
  phone: "",
  phoneDisplay: "",
  hotline: "",
  email: "",
  whatsapp: "",
  street: "",
  city: "",
  postalCode: "",
  hours: "",
  officeName: site.name,
  warehouseName: "",
  warehouseAddress: "",
  hoursWeekday: "",
  hoursWeekend: "",
  hoursEmergency: "",
  facebookUrl: "",
  youtubeUrl: "",
  linkedinUrl: "",
};

/** A config from an older backend may lack newer keys; fill them blank. */
let contactCache: { from: SiteContact; merged: SiteContact } | null = null;

function getContactSnapshot(): SiteContact {
  const c = config?.contact;
  if (!c) return DEFAULT_CONTACT;
  if (contactCache?.from === c) return contactCache.merged;
  contactCache = { from: c, merged: { ...DEFAULT_CONTACT, ...c } };
  return contactCache.merged;
}

export function useSiteContact(): SiteContact {
  return useSyncExternalStore(subscribe, getContactSnapshot, getContactSnapshot);
}

export function waLink(whatsappDigits: string): string {
  return `https://wa.me/${whatsappDigits.replace(/\D/g, "")}`;
}

/* ===== Site copy (admin-editable headings and paragraphs) ===== */

export { DEFAULT_COPY, resolveCopy };

// Memoized on a serialized key: useSyncExternalStore re-renders forever if
// getSnapshot returns a fresh object each call (same reason getSlidesSnapshot
// caches above).
let copyCache: SiteCopy | null = null;
let copyCacheKey = "";

function getCopySnapshot(): SiteCopy {
  const copy = config?.copy;
  if (!copy) return DEFAULT_COPY;
  const key = JSON.stringify(copy);
  if (copyCache && copyCacheKey === key) return copyCache;
  copyCacheKey = key;
  copyCache = resolveCopy(copy);
  return copyCache;
}

/** For client components. Server components should call getSiteConfig()
 *  directly and pass the result through resolveCopy() — that keeps the copy in
 *  the SSR HTML, so it's SEO-visible with no post-hydration swap. */
export function useSiteCopy(): SiteCopy {
  return useSyncExternalStore(subscribe, getCopySnapshot, getCopySnapshot);
}

/* ===== Google Tag Manager ===== */

function getGtmSnapshot(): string | null {
  const gtm = config?.gtm;
  const raw = typeof gtm === "string" ? gtm : (gtm?.id ?? null);
  if (!raw) return null;
  const id = raw.trim().toUpperCase();
  return GTM_ID_RE.test(id) ? id : null;
}

/** The active GTM container id, or null when disabled/unset/invalid. */
export function useGtmId(): string | null {
  return useSyncExternalStore(subscribe, getGtmSnapshot, () => null);
}
