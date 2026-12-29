"use client";

import { useState, useSyncExternalStore } from "react";
import { newJourney, type JourneyState } from "@/lib/journey/state";
import { isStill, screenIndex } from "@/lib/journey/steps";
import { readSaved } from "@/lib/journey/storage";
import { CARD, PATH } from "@/lib/journey/words";
import { BodyCard, CardStrip, WhatIsPublic, leanTowards } from "./BodyCard";
import { Backdrop, lightBackdrop } from "./Engraving";
import { FoldedPath, Path } from "./Path";
import { ArriveScreen } from "./screens/ArriveScreen";
import { BuiltScreen } from "./screens/BuiltScreen";
import { CheckoutScreen } from "./screens/CheckoutScreen";
import { CompanyDoesScreen } from "./screens/CompanyDoesScreen";
import { CompanyNameScreen } from "./screens/CompanyNameScreen";
import { DoesScreen } from "./screens/DoesScreen";
import { EmptyScreen } from "./screens/EmptyScreen";
import { HasCompanyScreen } from "./screens/HasCompanyScreen";
import { IdentityScreen } from "./screens/IdentityScreen";
import { KitScreen } from "./screens/KitScreen";
import { MayScreen } from "./screens/MayScreen";
import { NameScreen } from "./screens/NameScreen";
import { PersonScreen } from "./screens/PersonScreen";
import { ReachScreen } from "./screens/ReachScreen";
import { ReceiptScreen } from "./screens/ReceiptScreen";
import { ResidenceScreen } from "./screens/ResidenceScreen";
import { ReviewScreen } from "./screens/ReviewScreen";
import { SaveScreen } from "./screens/SaveScreen";
import { Sheet } from "./Sheet";
import { Mover, Stage } from "./Stage";
import { TopBar } from "./TopBar";
import { useJourney, type JourneyActions } from "./useJourney";

/** `/journey`. What the founder made is in the browser, so the server draws an empty page and the
 *  journey opens once the browser has it. */
export function Journey() {
  const inBrowser = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return inBrowser ? <JourneyRoom /> : <div className="journey" aria-hidden="true" />;
}

function ScreenOf({ journey }: { journey: JourneyActions }) {
  switch (journey.state.screen) {
    case "arrive":
      return <ArriveScreen journey={journey} />;
    case "name":
      return <NameScreen journey={journey} />;
    case "does":
      return <DoesScreen journey={journey} />;
    case "may":
      return <MayScreen journey={journey} />;
    case "save":
      return <SaveScreen journey={journey} />;
    case "hasCompany":
      return <HasCompanyScreen journey={journey} />;
    case "companyName":
      return <CompanyNameScreen journey={journey} />;
    case "companyDoes":
      return <CompanyDoesScreen journey={journey} />;
    case "built":
      return <BuiltScreen journey={journey} />;
    case "person":
      return <PersonScreen journey={journey} />;
    case "residence":
      return <ResidenceScreen journey={journey} />;
    case "identity":
      return <IdentityScreen journey={journey} />;
    case "reach":
      return <ReachScreen journey={journey} />;
    case "kit":
      return <KitScreen journey={journey} />;
    case "review":
      return <ReviewScreen journey={journey} />;
    case "checkout":
      return <CheckoutScreen journey={journey} />;
    case "receipt":
      return <ReceiptScreen journey={journey} />;
    default:
      return <EmptyScreen journey={journey} />;
  }
}

/** The three things that stay on the page: the path, the question, the card. */
export function JourneyRoom({ initial }: { initial?: JourneyState }) {
  const [start] = useState(() => initial ?? readSaved() ?? newJourney());
  const journey = useJourney(start);
  const { state } = journey;
  const layout = state.screen === "arrive" ? "arrive" : "flow";
  const still = isStill(state.screen);

  return (
    <div
      className="journey"
      data-layout={layout}
      data-still={still}
      onPointerMove={(event) => {
        if (still) return;
        lightBackdrop(event);
        if (layout === "arrive") leanTowards(event);
      }}
    >
      <TopBar journey={journey} />
      <main className="j-room">
        {layout === "flow" && (
          <>
            <nav className="j-rail" aria-label={PATH.heading}>
              <Path state={state} onOpen={journey.go} />
            </nav>
            <FoldedPath state={state} onOpen={journey.go} />
          </>
        )}
        <Stage screen={state.screen}>
          <ScreenOf journey={journey} />
        </Stage>
        <aside className="j-side" aria-label={CARD.heading}>
          <Backdrop notch={screenIndex(state.screen)} />
          <Mover at={layout} className="j-side-in">
            <BodyCard state={state} onOpen={journey.go} />
          </Mover>
          {layout === "flow" && <WhatIsPublic />}
        </aside>
      </main>
      {layout === "flow" && (
        <Sheet
          side="bottom"
          label={CARD.heading}
          openLabel={CARD.open}
          closeLabel={CARD.close}
          className="j-strip"
          trigger={<CardStrip state={state} />}
        >
          <BodyCard state={state} onOpen={journey.go} />
          <WhatIsPublic />
        </Sheet>
      )}
    </div>
  );
}
