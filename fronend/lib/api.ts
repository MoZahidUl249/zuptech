import type { ProductSort } from "@/lib/product-sort";
import {
  products as seedCatalog,
  productSection,
  productTags,
  type Product,
} from "@/lib/products";
import type { HeroSlide, SiteContact, SiteCopy } from "@/lib/admin";
import { api, failureStatus, type EdenFailure } from "@/lib/eden";
import { ApiRequestError, logApiFailure } from "@/lib/api-error";

/*
 * Central client for the ZUP TECH backend (contract: openapi.json /
 * http://localhost:3001/openapi). In the browser we call relative /api paths,
 * which next.config.ts proxies to the backend so the better-auth session
 * cookie stays first-party. On the server (pages, metadata, sitemap) we call
 * the backend directly via BACKEND_URL.
 *
 * No money is ever computed here or anywhere client-side — see cal-bk.md.
 */

/** Thrown on a non-2xx response; carries the HTTP status and, for Better Auth
 *  errors, its stable `code` (e.g. "INVALID_EMAIL_OR_PASSWORD") so callers can
 *  branch without string-matching the message. Also carries the method, path
 *  and the server's validation detail — see lib/api-error.ts. */

/**
 * What to show when the backend can't be reached.
 *
 * In development: the bundled seed catalog, so the storefront can be worked on
 * without a backend. In production: nothing. The seed holds invented products
 * with invented prices ("1000VA IPS + Battery Combo ৳42,500"), and serving it
 * on a backend hiccup put fake products in front of real customers — who
 * could add them to a cart. An empty shelf during an outage is the honest
 * failure; a page that can't render without the backend errors instead.
 */
const fallbackCatalog = process.env.NODE_ENV === "production" ? [] : seedCatalog;

export class ApiError extends ApiRequestError {
  constructor(init: { status: number; method: string; path: string; body: unknown }) {
    super(init);
    this.name = "ApiError";
  }
}

/**
 * Turns an Eden `{data, error}` result back into the throw-on-failure contract
 * every caller in this file (and the components above it) already expects.
 * Eden gives us the typed request and response; this keeps the error handling
 * unchanged so nothing downstream had to be rewritten.
 */
async function unwrap<T>(
  call: Promise<{ data: T | null; error: EdenFailure | null }>,
  what: string,
): Promise<T> {
  const { data, error } = await call;
  if (error) {
    const [method = "GET", ...rest] = what.split(" ");
    const failure = new ApiError({
      status: failureStatus(error),
      method,
      path: rest.join(" "),
      body: error.value,
    });
    logApiFailure(failure);
    throw failure;
  }
  return data as T;
}

/* ===== Catalog ===== */

/**
 * Live catalog from the backend. Falls back to the bundled seed catalog if
 * the backend is unreachable, so the site still renders (display only —
 * every charged amount is always computed server-side at quote/order time).
 */
export interface ProductQuery {
  /** Category name, as it appears on the product. */
  category?: string;
  /** Section name (the tier above category). */
  section?: string;
  /** Free-text match on the product name, applied server-side. */
  q?: string;
  /** Specific product ids, comma-separated. Sizes its own page server-side. */
  ids?: string;
  limit?: number;
  offset?: number;
  /** Server-side order, applied before paging. See lib/product-sort.ts. */
  sort?: ProductSort;
}

/** A page of products plus how many matched in total, for paging controls. */
export interface ProductPage {
  products: Product[];
  total: number;
}

/**
 * One page of the catalog, newest first.
 *
 * Paged because the shop outgrew a single response: rendering the whole
 * catalog server-side cost 1.4 MB of HTML per request and made /products the
 * throughput ceiling for the entire site. `total` comes back in the
 * `x-total-count` header so the response body stays a plain array.
 */
export async function getProductPage(query: ProductQuery = {}): Promise<ProductPage> {
  try {
    const { data, error, response } = await api.api.products.get({ query });
    if (error) throw error;
    const products = (data ?? []) as Product[];
    const header = response?.headers?.get("x-total-count");
    return { products, total: header ? Number(header) : products.length };
  } catch (err) {
    console.error("[api] products unavailable, using fallback catalog:", err);
    // Honour the sector/category filter even offline, so a chip still filters.
    const products = fallbackCatalog.filter(
      (p) =>
        (!query.section || productSection(p) === query.section) &&
        (!query.category || productTags(p).includes(query.category)),
    );
    return { products, total: products.length };
  }
}

/** One category in the storefront filter, with its visible-product count. */
export interface StoreCategory {
  id: string;
  name: string;
  /** Sanitized SVG markup ("" = none) — see CategoryIcon in products-browser. */
  svgLogo: string;
  count: number;
}

/** One sector ("Industrial", "Home", …) and the categories under it. */
export interface StoreSection {
  id: string;
  name: string;
  categories: StoreCategory[];
}

/**
 * The full sector → category tree for the shop's filters (GET /api/sections).
 *
 * The filter list must come from here, not from the products on screen: the
 * shop shows one page (48) at a time, so building the list from the page hid
 * every category whose products were on a later page. `q` scopes the counts
 * to a search so they agree with the grid.
 */
export async function getSections(q?: string): Promise<StoreSection[]> {
  try {
    const { data, error } = await api.api.sections.get({ query: q ? { q } : {} });
    if (error) throw error;
    return (data ?? []) as StoreSection[];
  } catch (err) {
    console.error("[api] sections unavailable, deriving from fallback catalog:", err);
    const tree = new Map<string, Map<string, number>>();
    for (const p of fallbackCatalog) {
      const section = productSection(p);
      if (!section) continue;
      const cats = tree.get(section) ?? new Map<string, number>();
      for (const t of productTags(p)) cats.set(t, (cats.get(t) ?? 0) + 1);
      tree.set(section, cats);
    }
    return [...tree].map(([name, cats]) => ({
      id: name,
      name,
      categories: [...cats]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([c, count]) => ({ id: c, name: c, svgLogo: "", count })),
    }));
  }
}

/** Largest page the API will serve — `limit` is capped there by the DTO. */
const MAX_PAGE = 200;

/**
 * Exactly these products, in one request.
 *
 * For a caller holding ids and nothing else — the homepage's featured row is
 * the one that matters. It used to reach these by downloading the catalog and
 * filtering, which after paging meant 23 parallel requests per visit.
 *
 * Returns whatever exists: an id that no longer resolves (unpublished, deleted)
 * is silently absent rather than an error, because a stale featured id should
 * cost one missing card, not the whole row.
 */
export async function getProductsByIds(ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  const { products } = await getProductPage({ ids: ids.join(",") });
  // The server already filtered, but getProductPage answers an unreachable
  // backend with the entire bundled seed catalog — which for this call would
  // turn "the API is down" into "here are 40 products you did not ask for".
  const wanted = new Set(ids);
  return products.filter((p) => wanted.has(p.id));
}

/**
 * The whole catalog, walked page by page.
 *
 * Still needed where any product id has to resolve and the server can't know
 * which ones in advance: the cart and the account order history both receive
 * the catalog and look up ids held in the browser, and the sitemap needs every
 * slug. Those are low-traffic or build-time.
 *
 * Note the cost before adding a caller: this is `ceil(total / 200)` requests
 * fired in parallel — 23 of them at 4,500 products, not the single request it
 * looks like. If the caller knows which ids it wants, use `getProductsByIds`.
 *
 * The shop and the product page must NOT use this — they were the reason the
 * storefront exhausted its host, and both now ask for the page they need.
 */
export async function getProducts(): Promise<Product[]> {
  try {
    const first = await getProductPage({ limit: MAX_PAGE });
    if (first.products.length >= first.total) return first.products;

    const rest = await Promise.all(
      Array.from(
        { length: Math.ceil((first.total - MAX_PAGE) / MAX_PAGE) },
        (_, i) => getProductPage({ limit: MAX_PAGE, offset: (i + 1) * MAX_PAGE }),
      ),
    );
    return [...first.products, ...rest.flatMap((page) => page.products)];
  } catch (err) {
    console.error("[api] products unavailable, using fallback catalog:", err);
    return fallbackCatalog;
  }
}

/* ===== Service catalogues (admin-managed) ===== */

/** One card from GET /api/services or /api/industrial-services. */
export interface ServiceCard {
  id: string;
  slug: string;
  name: string;
  dsc: string;
  /** Cloudinary URL, "" when none uploaded. */
  image: string;
  features: string[];
  sort: number;
  /** Which half of the 50/50 card the photo takes on the home page. */
  imageSide: ServiceImageSide;
  /** The marker in front of each feature line. */
  bulletStyle: ServiceBulletStyle;
}

export type ServiceImageSide = "left" | "right";
export type ServiceBulletStyle = "tick" | "dot" | "plain";

/** Bookable service cards (/services). Falls back to the bundled list. */
export async function getServices(): Promise<ServiceCard[]> {
  try {
    return await unwrap(api.api.services.get(), "GET /api/services");
  } catch (err) {
    console.error("[api] services unavailable, using fallback list:", err);
    return [];
  }
}

/**
 * The home page's showcase cards.
 *
 * A separate catalogue from `getServices()` on purpose: the front page is a
 * shop window, and nothing on it is bookable. Editing a showcase card changes
 * the home page and nothing else.
 */
export async function getShowcaseCards(): Promise<ServiceCard[]> {
  try {
    return await unwrap(api.api["showcase-cards"].get(), "GET /api/showcase-cards");
  } catch (err) {
    console.error("[api] showcase cards unavailable, using empty list:", err);
    return [];
  }
}

/** One person on the contact page. */
export interface TeamMember {
  id: string;
  name: string;
  role: string;
  bio: string;
  /** Cloudinary URL, "" when none uploaded. */
  photo: string;
  sort: number;
}

/** The people on the contact page. Empty until the client adds real ones —
 *  the roster this replaced was invented and had to be deleted. */
export async function getTeam(): Promise<TeamMember[]> {
  try {
    return await unwrap(api.api.team.get(), "GET /api/team");
  } catch (err) {
    console.error("[api] team unavailable, using empty list:", err);
    return [];
  }
}

/** Display-only infrastructure cards (/industrial). */
export async function getIndustrialServices(): Promise<ServiceCard[]> {
  try {
    return await unwrap(api.api["industrial-services"].get(), "GET /api/industrial-services");
  } catch (err) {
    console.error("[api] industrial services unavailable, using fallback list:", err);
    return [];
  }
}

export async function getProductBySlug(slug: string): Promise<Product | null> {
  try {
    // 404 is "no such product", not a failure — distinguish it from the
    // backend being unreachable, which falls through to the seed catalog.
    const { data, error } = await api.api.products({ slug }).get();
    if (error) {
      const status = failureStatus(error);
      if (status === 404) return null;
      throw new ApiError({ status, method: "GET", path: `/api/products/${slug}`, body: error.value });
    }
    return data as Product;
  } catch (err) {
    // Production: fail (500, retried) rather than answer `null`, which the
    // page turns into a 404 — telling customers and search engines that a
    // real product doesn't exist because the API blinked.
    if (process.env.NODE_ENV === "production") throw err;
    console.error("[api] product unavailable, using fallback catalog:", err);
    return fallbackCatalog.find((p) => p.slug === slug) ?? null;
  }
}

/* ===== Site config (admin-managed, public) ===== */

export interface PaymentOption {
  label: string;
  sub: string;
  /**
   * Choosing this method sends the customer to a payment gateway before the
   * order is confirmed. Derived server-side from the configured methods; the
   * storefront never sees anything about how we authenticate to the gateway.
   */
  online?: boolean;
}

export interface SiteConfig {
  featuredIds: string[];
  /** The home page's second product row, above the booking forms. Optional so
   *  a backend that predates it degrades to an empty row, not a crash. */
  homeRowIds?: string[];
  slides: HeroSlide[];
  copy: SiteCopy;
  contact: SiteContact;
  gtm: string | { id: string } | null;
  paymentOptions: PaymentOption[];
}

export async function getSiteConfig(): Promise<SiteConfig | null> {
  try {
    return await unwrap(api.api["site-config"].get(), "GET /api/site-config");
  } catch (err) {
    console.error("[api] site-config unavailable, using defaults:", err);
    return null;
  }
}

/* ===== Customer auth (phone + password, better-auth session cookie) ===== */

export interface Customer {
  id: string;
  name: string;
  /** Login identity — never editable from the profile form. */
  phone: string;
  /** Where password-reset codes are delivered. "" on accounts created before
   *  it was collected, and on guest-checkout rows — those can't self-reset. */
  email: string;
  address: string;
  /** Delivery zone — the backend prices delivery/installation as a two-tier
   *  inside/outside-Dhaka boolean. */
  insideDhaka: boolean;
}

export async function registerCustomer(
  name: string,
  phone: string,
  email: string,
  password: string,
): Promise<void> {
  await unwrap(
    api.api.auth.register.post({ name, phone, email, password }),
    "POST /api/auth/register",
  );
}

export async function loginCustomer(phone: string, password: string): Promise<void> {
  await unwrap(api.api.auth.login.post({ phone, password }), "POST /api/auth/login");
}

/**
 * Set a password on the number a guest just ordered with, offered on the
 * order success screen. Only works for a phone that has ordered but has no
 * account yet — the backend answers the same way for every other case, so
 * don't try to distinguish them here.
 */
export async function claimAccount(
  phone: string,
  password: string,
  email?: string,
): Promise<void> {
  await unwrap(
    api.api.auth.claim.post({ phone, password, ...(email ? { email } : {}) }),
    "POST /api/auth/claim",
  );
}

/**
 * Texts a 6-digit code to the phone the account signs in with.
 *
 * Always succeeds — the response never reveals whether the number belongs to
 * an account, and the code only travels by SMS (or email, for the accounts
 * that have an address on file). It is never in a response body.
 */
export async function requestPasswordReset(phone: string): Promise<{ ok: boolean }> {
  return unwrap(
    api.api.auth["forgot-password"].post({ phone }),
    "POST /api/auth/forgot-password",
  );
}

/** otp is the 6-digit code from requestPasswordReset. */
export async function resetPassword(phone: string, otp: string, password: string): Promise<void> {
  await unwrap(
    api.api.auth["reset-password"].post({ phone, otp, password }),
    "POST /api/auth/reset-password",
  );
}

/** The signed-in customer, or null when there is no session. */
export async function getMe(): Promise<Customer | null> {
  const { customer } = await unwrap(api.api.me.get(), "GET /api/me");
  return customer;
}

export async function customerLogout(): Promise<void> {
  await api.api.auth.logout.post();
}

/** Edit the signed-in customer's saved name/address/zone — phone stays fixed
 *  since it's the login identity. Every field is optional; send only what
 *  changed. */
export async function updateProfile(
  patch: Partial<Pick<Customer, "name" | "address" | "insideDhaka">>,
): Promise<Customer> {
  const { customer } = await unwrap(api.api.me.patch(patch), "PATCH /api/me");
  return customer;
}

/* ===== Orders (session-scoped) ===== */

export type OrderStatus =
  | "Processing"
  | "Confirmed"
  | "On the way"
  | "Delivered"
  | "Cancelled";

export interface MyOrderItem {
  productId: string;
  qty: number;
  unitPrice: number;
}

export interface MyOrder {
  id: string;
  customer: string;
  phone: string;
  address: string;
  items: MyOrderItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  pay: string;
  status: OrderStatus;
  createdAt: string;
  /**
   * The parcel, once it has been handed to someone. Null before that.
   *
   * Only what the customer is entitled to: who has it, the number they can
   * quote on the phone, and where to follow it. The amount the rider collects
   * and who that rider is stay on the admin side.
   */
  tracking: {
    courier: string;
    trackingCode: string;
    /** "" when the courier has no tracking page. */
    trackingUrl: string;
    status: string;
  } | null;
}

export async function getMyOrders(): Promise<MyOrder[]> {
  return unwrap(api.api.my.orders.get(), "GET /api/my/orders");
}

/**
 * Checkout payload. No amounts — the server reprices the whole cart from the
 * catalog and returns the authoritative order (see cal-bk.md).
 *
 * `name`/`phone`/`address` are omitted entirely by a signed-in customer
 * ordering to their saved address: the backend takes identity from the session
 * cookie, so sending them would be at best redundant and at worst a way to
 * post against someone else's account. `saveAddress` asks the backend to make
 * this the account's new default — it is ignored for guests, who have no
 * account to save to.
 */
export interface PlaceOrderInput {
  name?: string;
  phone?: string;
  address?: string;
  insideDhaka: boolean;
  pay: string;
  items: { productId: string; qty: number }[];
  saveAddress?: boolean;
}

export interface PlacedOrder {
  orderId: string;
  total: number;
  status: OrderStatus;
  /**
   * Proof that this browser placed this order, needed to start an online
   * payment for it. Order ids are sequential, so the backend will not open a
   * gateway session without it (or a session that owns the order).
   */
  payToken: string;
}

export async function placeOrder(input: PlaceOrderInput): Promise<PlacedOrder> {
  return unwrap(api.api.orders.post(input), "POST /api/orders");
}

/** Where an online payment for this order should send the customer. */
export interface PaymentSession {
  redirectUrl: string;
  merchantTxnId: string;
}

/**
 * Open a gateway session for an order that was just placed.
 *
 * The order already exists at this point and stays "Processing" until the
 * gateway says otherwise — abandoning the payment page leaves a real order
 * behind to follow up, not a hole.
 */
export async function startPayment(
  orderId: string,
  payToken: string,
): Promise<PaymentSession> {
  return unwrap(
    api.api.orders({ id: orderId }).pay.post({ payToken }),
    "POST /api/orders/:id/pay",
  );
}

export interface PaymentStatus {
  paid: boolean;
  status: string;
  orderId: string;
}

/**
 * Ask the backend how a payment ended. The backend asks the gateway — landing
 * on the success URL is not itself proof of anything, so this is what the
 * return page believes rather than the URL it arrived on.
 */
export async function getPaymentStatus(merchantTxnId: string): Promise<PaymentStatus> {
  return unwrap(
    api.api.payments({ txn: merchantTxnId }).status.get(),
    "GET /api/payments/:txn/status",
  );
}

/** One row of the bundle ladder, priced by the server from the product's
 *  quantity offers — never typed as campaign copy, so the advertised total is
 *  always the total the cart charges. */
export interface CampaignBundle {
  qty: number;
  unitPrice: number;
  total: number;
  wasTotal: number;
  saving: number;
}

/** Every label on the campaign's order form, so it can run in any language. */
export interface CampaignFormLabels {
  name: string;
  phone: string;
  address: string;
  packageLabel: string;
  deliveryLabel: string;
  totalLabel: string;
  submit: string;
  namePlaceholder: string;
  phonePlaceholder: string;
  addressPlaceholder: string;
  successMessage: string;
  /** Delivery-zone chooser. Optional: a campaign written before these existed
   *  has no value stored, and the form falls back to English. */
  zoneLabel?: string;
  zoneInsideLabel?: string;
  zoneOutsideLabel?: string;
}

export interface PublicLandingPage {
  /** Already resolved server-side — falls back to the product name. */
  headline: string;
  slug: string;
  offerPrice: number;
  compareAtPrice: number;
  /** Derived server-side so the page and the ad creative can't disagree. */
  /** compareAtPrice − offerPrice. Rendered, never recomputed here. */
  youSave: number;
  ribbonText: string;
  buttonLabel: string;
  footerNote: string;
  benefitBullets: string[];
  imageHint: string;
  gtmId: string;

  /* ===== Campaign page content — every visitor-facing string ===== */
  hotlineLabel: string;
  hotlineNumber: string;
  headerCtaLabel: string;
  trustBadges: string[];
  subheadline: string;
  discountBadge: string;
  heroCtaNote: string;
  brandStripTitle: string;
  brandLogos: string[];
  /** Shown in the hero in place of the pack shot. "" keeps the photo. */
  heroVideoUrl: string;
  /** Heading over the "what's in the box" gallery. */
  videoTitle: string;
  /** The block's single demo video, before it became a gallery. Superseded by
   *  `galleryItems`; the migration backfilled and blanked it. */
  videoUrl: string;
  /** The gallery's slides, ordered. `kind` is server-decided at upload time —
   *  a URL alone cannot say whether it is a picture or a clip. */
  galleryItems?: { url: string; kind: "image" | "video"; alt: string }[];
  featuresTitle: string;
  features: { title: string; body: string }[];
  specTitle: string;
  specMeta: string;
  specs: { value: string; label: string }[];
  bundlesTitle: string;
  bundlesSubtitle: string;
  bundleUnitLabel: string;
  bundleMaxQty: number;
  qcTitle: string;
  qcBody: string;
  qcPoints: string[];
  /** Cloudinary URL for the quality block. Superseded by `qcImages`; the
   *  migration blanked it, so it only carries a value on a row written by an
   *  older admin client. */
  qcImage: string;
  /** The quality block's photos, ordered. Optional for the same reason the
   *  theme colours below are: a payload from a backend predating the column
   *  must degrade, not crash. */
  qcImages?: string[];
  qcImageHint: string;
  countdownTitle: string;
  countdownNote: string;
  /** ISO timestamp, or "" for no deadline. */
  countdownEndsAt: string;
  countdownCtaLabel: string;
  countdownAssurance: string;
  testimonialsTitle: string;
  testimonials: { quote: string; name: string; location: string }[];
  formTitle: string;
  formIntro: string;
  /* Theme — every colour the campaign paints with. Optional so a payload from
   * a backend predating these columns degrades to the renderer's fallbacks
   * rather than painting `undefined` into a style attribute. */
  colorHeroBg?: string;
  colorHeroText?: string;
  colorBandBg?: string;
  colorBandText?: string;
  colorTintBg?: string;
  colorPageBg?: string;
  colorPageText?: string;
  colorAccent?: string;
  colorHighlight?: string;
  colorCtaBg?: string;
  colorCtaText?: string;
  /** Ordered product ids for the row above the page body. */
  productRowIds?: string[];
  /** Price-band labels; blank falls back to English. */
  priceCompareLabel?: string;
  priceOfferLabel?: string;
  formLabels: CampaignFormLabels;
  footerTagline: string;
  footerAbout: string;
  footerLines: string[];

  bundles: CampaignBundle[];
  product: Product;
}

/** null for unknown AND unpublished slugs — the route can't tell them apart,
 *  which is what keeps an unpublished campaign genuinely unlisted. */
export async function getLandingPage(slug: string): Promise<PublicLandingPage | null> {
  try {
    const { data, error } = await api.api["landing-pages"]({ slug }).get();
    if (error) return null;
    return data as PublicLandingPage;
  } catch (err) {
    console.error("[api] landing page unavailable:", err);
    return null;
  }
}

/* ===== Leads & contact messages ===== */

/** Home-service booking (/services). `serviceId` must be a real Service.id —
 *  the backend 404s otherwise so leads stay groupable by service in reporting. */
export interface LeadInput {
  serviceId: string;
  customer: string;
  /** Optional, unlike the `city` it replaced — that was required, so the form
   *  used to invent the string "Not given" to satisfy it. */
  address?: string;
  phone?: string;
  email?: string;
  notes?: string;
}

export async function submitLead(lead: LeadInput): Promise<void> {
  await unwrap(api.api.leads.post(lead), "POST /api/leads");
}

/* ===== Industrial enquiries ===== */

export const INDUSTRIAL_SECTORS = [
  "Manufacturing",
  "Textile & RMG",
  "Pharmaceutical",
  "Food & Beverage",
  "Data centre",
  "Hospital & healthcare",
  "Commercial building",
  "Power & utility",
  "Other",
] as const;
export type IndustrialSector = (typeof INDUSTRIAL_SECTORS)[number];

export const INDUSTRIAL_SCOPES = [
  "New installation",
  "Upgrade / retrofit",
  "Maintenance contract",
  "Consultancy only",
] as const;
export type IndustrialScope = (typeof INDUSTRIAL_SCOPES)[number];

export const INDUSTRIAL_TIMELINES = [
  "Immediate",
  "1-3 months",
  "3-6 months",
  "6+ months",
  "Planning / budgeting",
] as const;
export type IndustrialTimeline = (typeof INDUSTRIAL_TIMELINES)[number];

/**
 * B2B enquiry from /industrial — a different fact set from LeadInput because
 * an industrial deal is qualified on company, sector, connected load and
 * timeline rather than on a person and a city.
 *
 * `industrialServiceId` is optional and best-effort: the page falls back to
 * the static list in lib/industrial.ts when the API is down, and those ids
 * have no row behind them. The backend links it only when it resolves and
 * always stores `serviceName`, so a stale id costs the link, not the lead.
 */
export interface IndustrialLeadInput {
  industrialServiceId?: string;
  serviceName: string;
  company: string;
  contactName: string;
  designation?: string;
  phone: string;
  email?: string;
  sector: IndustrialSector;
  scope: IndustrialScope;
  timeline: IndustrialTimeline;
  siteLocation?: string;
  load?: string;
  budget?: string;
  notes?: string;
}

export async function submitIndustrialLead(lead: IndustrialLeadInput): Promise<void> {
  await unwrap(api.api["industrial-leads"].post(lead), "POST /api/industrial-leads");
}

export interface ContactInput {
  name: string;
  message: string;
  phone?: string;
  email?: string;
}

export async function submitContactMessage(input: ContactInput): Promise<void> {
  await unwrap(api.api.contact.post(input), "POST /api/contact");
}
