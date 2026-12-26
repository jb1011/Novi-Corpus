"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

const RISE_SEL = [
  ".ed > *",
  ".solo > *",
  ".sparse > *",
  ".about-hero > div:first-child > *",
  ".about-hero .hero-art",
  ".split-hero > div:first-child > *",
  ".link-stage",
  ".one-hero .one-mark",
  ".one-hero > div:last-child > *",
  ".grant-layout > div:first-child > *",
  ".grant-layout .specimen",
  ".record-hero > div:first-child > *",
  ".record-hero .specimen",
  ".chapters article",
  ".doc-index a",
  ".spec-list article",
  ".holders article",
  ".pay-facts article",
  ".beats article",
  ".seq article",
  ".ink-band",
  ".role-empty > *",
  ".answer-spec > h2",
  ".answer-spec > .lead",
  ".answer-spec .specimen",
  ".legal-note",
  ".beta-close",
  ".later-note",
].join(",");

export function MarketingMotion() {
  const pathname = usePathname();

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const staticView = new URLSearchParams(location.search).has("static");
    if (reduce || staticView) document.documentElement.classList.remove("motion");
    else document.documentElement.classList.add("motion");

    const root = document.querySelector(".home2");
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll(RISE_SEL));
    nodes.forEach((el, i) => {
      el.classList.add("rise");
      const delay = Math.min(i % 4, 3);
      if (delay) el.classList.add("d" + delay);
    });

    const showAll = () => {
      nodes.forEach((el) => el.classList.add("in"));
      root.querySelectorAll(".link-stage, .specimen, .one-mark").forEach((el) => {
        el.classList.add("in");
      });
    };

    if (reduce || staticView || !("IntersectionObserver" in window)) {
      showAll();
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
    );
    nodes.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [pathname]);

  return null;
}
