import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { formatScore, getScoreLabel } from "@/lib/careerOps/scoreUtils";

/*
  Landing hero illustration: one résumé feeding three scored jobs. The art is a
  flat asset (public/marketing/matching-art.jpg, 920x635, opaque deep blue), so
  the white frame keeps its own rounding and the image is clipped to match. The
  floating score card is a real link and sits outside the image.
*/

/** Intrinsic size of the art, so the hero reserves the right box (no CLS). */
const ART_WIDTH = 920;
const ART_HEIGHT = 635;

/** The headline score on the floating card. */
const FEATURED_SCORE = 5.0;

export function MatchIllustration() {
  return (
    <div className="relative pb-10">
      <div className="overflow-hidden rounded-[30px] bg-white p-[7px] shadow-[0_30px_60px_-24px_rgba(40,50,140,0.38),0_0_0_1px_rgba(120,110,200,0.12)]">
        <Image
          src="/marketing/matching-art.jpg"
          alt="A résumé feeding into three job cards scored 96%, 92% and 88%"
          width={ART_WIDTH}
          height={ART_HEIGHT}
          preload
          sizes="(min-width: 1024px) 560px, 100vw"
          className="w-full rounded-[24px]"
          style={{ height: "auto" }}
        />
      </div>

      <Link
        href="/swipe"
        className="absolute bottom-0 left-2 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 shadow-[0_18px_40px_-16px_rgba(40,50,140,0.45)] transition-[transform,box-shadow] duration-200 hover:shadow-[0_22px_44px_-16px_rgba(40,50,140,0.55)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 motion-safe:hover:-translate-y-px sm:-left-[18px] sm:gap-3.5 sm:px-[18px] sm:py-3.5"
      >
        <span className="text-[28px] font-extrabold leading-none tracking-[-0.02em] text-excellent-text sm:text-[32px]">
          {formatScore(FEATURED_SCORE)}
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="text-[15px] font-bold text-foreground">
            {getScoreLabel(FEATURED_SCORE)}
          </span>
          <span className="text-[13px] font-medium text-muted-foreground">
            See your job-fit insights
          </span>
        </span>
        <ArrowUpRight
          aria-hidden="true"
          strokeWidth={2.5}
          className="ml-1 size-[18px] flex-none text-excellent-text sm:ml-2"
        />
      </Link>
    </div>
  );
}
