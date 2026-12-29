"use client";

import { Component, createRef, type ReactNode } from "react";
import { EASE_OUT, MOTION, prefersStill } from "@/lib/journey/motion";
import { isStill } from "@/lib/journey/steps";
import type { Screen } from "@/lib/journey/state";

/** `order`: the screens of the way the founder is on. It says which way a question comes from. */
type StageProps = { screen: Screen; order: readonly Screen[]; children: ReactNode };
type Leaving = { copy: HTMLElement; box: DOMRect };

/** The arrival is a page of its own, and so is coming back: to and from them the whole page changes
 *  shape. */
export const isOpening = (screen: Screen): boolean => screen === "arrive" || screen === "comeBack";
const opens = (from: Screen, to: Screen): boolean => isOpening(from) || isOpening(to);

/**
 * One question replacing another.
 *
 * The new screen is in the page at once and its button works at once. What moves out is a copy of
 * the old one, taken just before it goes, which nobody can click and which is removed as it fades.
 * Going forward, the new question comes from the right; going back, from the left. From the arrival
 * the old words fade where they stand and the panel rises over them. To and from a still screen (the
 * review, the payment, the signature) nothing moves.
 *
 * A class, because reading the page just before a change is something only a class can do.
 */
export class Stage extends Component<StageProps> {
  private readonly place = createRef<HTMLDivElement>();
  private readonly question = createRef<HTMLDivElement>();
  private readonly gone = createRef<HTMLDivElement>();
  private readonly goneFromPage = createRef<HTMLDivElement>();
  private focusInside = false;
  private changes: MutationObserver | null = null;

  /** Where an answer takes the place of what held the focus, the focus goes on to the main button,
   *  and not back to the top of the page. A frame later, so that a part which knows better where
   *  the focus belongs has put it there first. */
  componentDidMount() {
    this.changes = new MutationObserver(() =>
      requestAnimationFrame(() => {
        if (this.focusInside && document.activeElement === document.body)
          this.question.current?.querySelector<HTMLElement>(".j-go")?.focus({ preventScroll: true });
      }),
    );
    if (this.place.current)
      this.changes.observe(this.place.current, { childList: true, subtree: true });
  }

  componentWillUnmount() {
    this.changes?.disconnect();
  }

  getSnapshotBeforeUpdate(before: StageProps): Leaving | null {
    const question = this.question.current;
    const moves =
      before.screen !== this.props.screen &&
      !isStill(before.screen) &&
      !isStill(this.props.screen) &&
      !prefersStill();
    if (!moves || !question) return null;
    const copy = question.cloneNode(true) as HTMLElement;
    for (const named of copy.querySelectorAll("[id], [name], [for]")) {
      named.removeAttribute("id");
      named.removeAttribute("name");
      named.removeAttribute("for");
    }
    return { copy, box: question.getBoundingClientRect() };
  }

  componentDidUpdate(before: StageProps, _state: unknown, leaving: Leaving | null) {
    if (before.screen === this.props.screen) return;
    const { order, screen } = this.props;
    const forward = order.indexOf(screen) > order.indexOf(before.screen);
    this.gone.current?.replaceChildren();
    this.goneFromPage.current?.replaceChildren();
    if (leaving && opens(before.screen, this.props.screen)) this.open(leaving);
    else if (leaving) this.move(leaving, forward ? 1 : -1);
    this.focus();
  }

  /** Puts the copy exactly where the old question was, and removes it once it has faded. */
  private fade({ copy, box }: Leaving, layer: HTMLElement, to: string, duration: number) {
    if (box.width === 0) return;
    const now = layer.getBoundingClientRect();
    copy.style.left = `${box.left - now.left}px`;
    copy.style.top = `${box.top - now.top}px`;
    copy.style.width = `${box.width}px`;
    layer.append(copy);
    copy
      .animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: to },
        ],
        { duration, easing: "ease-out", fill: "forwards" },
      )
      .finished.finally(() => copy.remove())
      .catch(() => {});
  }

  private open(leaving: Leaving) {
    const layer = this.goneFromPage.current;
    if (layer) this.fade(leaving, layer, "none", MOTION.clear);
    this.place.current?.animate(
      [
        { opacity: 0, transform: "translateY(18px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: MOTION.arrive, delay: MOTION.clear / 2, easing: EASE_OUT, fill: "backwards" },
    );
  }

  private move(leaving: Leaving, direction: number) {
    const layer = this.gone.current;
    if (layer) this.fade(leaving, layer, `translateX(${-28 * direction}px)`, MOTION.leave);
    const parts = this.question.current?.querySelectorAll<HTMLElement>("[data-part]") ?? [];
    parts.forEach((part, i) => {
      part.animate(
        [
          { opacity: 0, transform: `translateX(${(36 + i * 10) * direction}px)` },
          { opacity: 1, transform: "none" },
        ],
        { duration: MOTION.arrive, delay: Math.min(i, 4) * 25, easing: EASE_OUT, fill: "backwards" },
      );
    });
  }

  /** The first field with a mouse or a trackpad; the question itself on a phone, where a field
   *  would open the keyboard over the page. */
  private focus() {
    const question = this.question.current;
    const field = window.matchMedia("(pointer: fine)").matches
      ? question?.querySelector<HTMLElement>("[data-first]")
      : null;
    (field ?? question?.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }

  render() {
    return (
      <>
        <div ref={this.goneFromPage} className="j-gone" aria-hidden="true" inert />
        <div
          ref={this.place}
          className="j-stage"
          onFocus={() => {
            this.focusInside = true;
          }}
          // The founder went somewhere else. For what is taken away, React tells of no blur.
          onBlur={() => {
            this.focusInside = false;
          }}
        >
          <div ref={this.question} key={this.props.screen} className="j-question">
            {this.props.children}
          </div>
          <div ref={this.gone} className="j-gone" aria-hidden="true" inert />
        </div>
      </>
    );
  }
}

type PlaceProps = { at: string; hold?: boolean; className?: string; children: ReactNode };

/** Something that keeps its identity while the page around it changes: when `at` changes it moves
 *  from where it was to where it is now. With `hold` it stays a moment where it was. */
export class Mover extends Component<PlaceProps> {
  private readonly box = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(before: PlaceProps): DOMRect | null {
    if (before.at === this.props.at || prefersStill()) return null;
    return this.box.current?.getBoundingClientRect() ?? null;
  }

  componentDidUpdate(_before: PlaceProps, _state: unknown, was: DOMRect | null) {
    const box = this.box.current;
    if (!was || !box || was.width === 0) return;
    const is = box.getBoundingClientRect();
    if (is.width === 0) return;
    box.animate(
      [
        {
          transform: `translate(${was.left - is.left}px, ${was.top - is.top}px) scale(${was.width / is.width})`,
        },
        { transform: "none" },
      ],
      {
        duration: MOTION.move,
        delay: this.props.hold ? MOTION.hold : 0,
        easing: EASE_OUT,
        fill: "backwards",
      },
    );
  }

  render() {
    return (
      <div ref={this.box} className={this.props.className} style={{ transformOrigin: "0 0" }}>
        {this.props.children}
      </div>
    );
  }
}
