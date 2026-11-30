import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Eyebrow, GradientText } from "@/components/marketing/primitives";
import { MatchIllustration } from "./MatchIllustration";

const CHECKS = [
  "Personalized job scores",
  "Skills gap insights",
  "You choose when to apply",
];

/** Landing hero: headline and calls to action left, match illustration right. */
export function LandingHero() {
  return (
    /* The `hero` class (globals.css) carries the deep-blue gradient and its two
       decorative shapes as pseudo-elements, so the pale lavender/pink blobs
       this section used on the light wash are gone. */
    <section className="hero">
      <div className="relative mx-auto flex max-w-[1240px] flex-wrap items-center gap-14 px-5 pb-14 pt-10 sm:px-8 sm:pb-[84px] sm:pt-[60px]">
        <div className="min-w-0 flex-[1_1_480px]">
          <Eyebrow>
            <span aria-hidden="true">✦</span> AI-POWERED CAREER MATCHING
          </Eyebrow>
          <h1 className="mt-6 text-[clamp(42px,5.4vw,78px)] font-extrabold leading-[1.02] tracking-[-0.035em] text-hero-foreground">
            <span className="block">Know Your Job</span>{" "}
            <span className="block">
              <GradientText tone="hero">Matching Score.</GradientText>
            </span>{" "}
            <span className="block">Find Your Fit.</span>
          </h1>
          <p className="mt-[26px] max-w-[580px] text-[19px] leading-[1.6] text-hero-muted">
            Upload your résumé once. Discover your{" "}
            <strong className="font-bold text-hero-foreground">
              best-fit tech jobs
            </strong>
            ,
            see why each role fits, and build your career with confidence.
          </p>

          <div className="mt-[34px] flex flex-wrap gap-4">
            <Link href="/swipe" className={buttonVariants({ size: "lg" })}>
              Find My Matches
              <ArrowUpRight aria-hidden="true" />
            </Link>
            <Link
              href="/profile"
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              Applying Process Start
              <ArrowRight aria-hidden="true" />
            </Link>
          </div>

          <ul className="mt-[22px] flex flex-wrap gap-x-[22px] gap-y-2 text-sm font-semibold text-hero-muted">
            {CHECKS.map((item) => (
              <li key={item} className="inline-flex items-center gap-1.5">
                <Check
                  aria-hidden="true"
                  strokeWidth={3}
                  className="size-[15px] text-hero-check"
                />
                {item}
              </li>
            ))}
          </ul>
        </div>

        <div className="mx-auto min-w-0 max-w-[560px] flex-[1_1_460px]">
          <MatchIllustration />
        </div>
      </div>
    </section>
  );
}
