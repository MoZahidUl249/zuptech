import Image from "next/image";
import type { TeamMember } from "@/lib/api";
import { isOptimizableImageSrc } from "@/lib/images";

/**
 * The people on the contact page.
 *
 * This replaces a roster of six invented staff that used to be hardcoded in
 * `lib/team.ts` and was deleted for that reason — publishing fabricated people
 * for a real business is worse than publishing none. Every row here is
 * admin-entered, and the section renders nothing until someone enters one, so
 * an empty list leaves the page exactly as it was.
 */
export function TeamStrip({ members }: { members: TeamMember[] }) {
  if (members.length === 0) return null;

  return (
    <section className="px-5 pt-10" aria-labelledby="team-heading">
      <div className="mx-auto max-w-[1120px]">
        <h2
          id="team-heading"
          className="mb-6 text-[clamp(20px,3vw,26px)] font-bold tracking-[-0.02em]"
        >
          Who you&apos;ll be talking to
        </h2>
        {/* Two per row only from lg. At sm–md a two-column card is under
            300px wide, and the photo beside the text left the text ~45px. */}
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          {members.map((m) => (
            <article
              key={m.id}
              className="flex flex-col gap-4 rounded-[2px] border border-zup-body/6 bg-white p-4 sm:flex-row sm:gap-5 sm:p-5"
            >
              {/* Phones: photo on top, full card width, text underneath. It
                  used to sit beside the text at a fixed 192px, which on a
                  360px screen left the name and bio a 78px column — two words
                  a line. From sm the card is wide enough for side by side,
                  as a fixed square so a row of people lines up regardless of
                  the aspect ratio each photo was uploaded at. */}
              <div className="relative aspect-[4/3] w-full flex-none overflow-hidden rounded-2xl sm:aspect-auto sm:h-48 sm:w-48 lg:h-54 lg:w-54">
                {m.photo ? (
                  <Image
                    src={m.photo}
                    alt={m.name}
                    fill
                    // Must track the box above: `sizes` is what next/image uses
                    // to pick a source width, so leaving it behind would serve
                    // an image too small for the box and it would look soft.
                    sizes="(min-width: 640px) 216px, calc(100vw - 72px)"
                    unoptimized={!isOptimizableImageSrc(m.photo)}
                    // Portraits are framed head-high; keep the face in view
                    // when the wide phone crop trims the top and bottom.
                    className="object-cover object-[50%_25%]"
                  />
                ) : (
                  <div
                    className="absolute inset-0 bg-[repeating-linear-gradient(-45deg,#EFF1F4_0_12px,#F6F7F9_12px_24px)]"
                    aria-hidden
                  />
                )}
              </div>

              <div className="min-w-0 flex-1">
                <h3 className="text-[18px] font-bold leading-snug tracking-[-0.01em] text-zup-body sm:text-[17px]">
                  {m.name}
                </h3>
                <p className="mt-1 text-[12.5px] font-bold uppercase tracking-[0.08em] text-zup-orange">
                  {m.role}
                </p>
                {m.bio ? (
                  <p className="mt-2.5 max-w-[60ch] text-[14.5px] leading-[1.65] text-zup-gray sm:text-[14px]">
                    {m.bio}
                  </p>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
