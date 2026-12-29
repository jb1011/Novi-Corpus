"use client";

import { useState, useSyncExternalStore } from "react";
import { newJourney, ownsCompany, type JourneyState, type Screen } from "@/lib/journey/state";
import { isStill, placeOf, screensOf } from "@/lib/journey/steps";
import { readSaved } from "@/lib/journey/storage";
import { CARD, LIVE, PATH } from "@/lib/journey/words";
import { BodyCard, CardStrip, WhatIsPublic, leanTowards } from "./BodyCard";
import { Backdrop, lightBackdrop } from "./Engraving";
import { MapAbove, MapBeside } from "./LiveMap";
import { FoldedPath, Path } from "./Path";
import { ArriveScreen } from "./screens/ArriveScreen";
import { BuiltScreen } from "./screens/BuiltScreen";
import { CheckoutScreen } from "./screens/CheckoutScreen";
import { ComeBackScreen } from "./screens/ComeBackScreen";
import { CompanyDoesScreen } from "./screens/CompanyDoesScreen";
import { CompanyNameScreen } from "./screens/CompanyNameScreen";
import { ConnectScreen } from "./screens/ConnectScreen";
import { DeclareScreen } from "./screens/DeclareScreen";
import { DoesScreen } from "./screens/DoesScreen";
import { FiledScreen } from "./screens/FiledScreen";
import { HasCompanyScreen } from "./screens/HasCompanyScreen";
import { IdentityScreen } from "./screens/IdentityScreen";
import { KitScreen } from "./screens/KitScreen";
import { LiveScreen } from "./screens/LiveScreen";
import { MayScreen } from "./screens/MayScreen";
import { NameScreen } from "./screens/NameScreen";
import { OurCheckScreen } from "./screens/OurCheckScreen";
import { OwnCompanyScreen } from "./screens/OwnCompanyScreen";
import { PersonScreen } from "./screens/PersonScreen";
import { ReachScreen } from "./screens/ReachScreen";
import { ReceiptScreen } from "./screens/ReceiptScreen";
import { ResidenceScreen } from "./screens/ResidenceScreen";
import { ReviewScreen } from "./screens/ReviewScreen";
import { SaveScreen } from "./screens/SaveScreen";
import { SignScreen } from "./screens/SignScreen";
import { WaitScreen } from "./screens/WaitScreen";
import { Sheet } from "./Sheet";
import { Mover, Stage, isOpening } from "./Stage";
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
    case "comeBack":
      return <ComeBackScreen journey={journey} />;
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
    case "ownCompany":
      return <OwnCompanyScreen journey={journey} />;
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
      return ownsCompany(journey.state) ? (
        <DeclareScreen journey={journey} />
      ) : (
        <ReviewScreen journey={journey} />
      );
    case "ourCheck":
      return <OurCheckScreen journey={journey} />;
    case "checkout":
      return <CheckoutScreen journey={journey} />;
    case "receipt":
      return <ReceiptScreen journey={journey} />;
    case "wait":
      return <WaitScreen journey={journey} />;
    case "filed":
      return <FiledScreen journey={journey} />;
    case "connect":
      return <ConnectScreen journey={journey} />;
    case "sign":
      return <SignScreen journey={journey} />;
    case "live":
      return <LiveScreen journey={journey} />;
  }
}

/** The first screens and the last have a page of their own; in between stand the path, the question
 *  and the card. */
const layoutOf = (screen: Screen) =>
  isOpening(screen) ? "arrive" : screen === "live" ? "live" : "flow";

type Start = { state: JourneyState; found: boolean };
/** What this browser kept, or a new journey. */
function startHere(): Start {
  const saved = readSaved();
  if (saved === null) return { state: newJourney(), found: false };
  return { state: saved, found: layoutOf(saved.screen) === "flow" };
}

/** The page. The card is the one thing that is on it from start to end: it moves from the arrival to
 *  its place beside the questions, and from there onto the map. */
export function JourneyRoom({ initial }: { initial?: JourneyState }) {
  const [start] = useState((): Start => (initial ? { state: initial, found: false } : startHere()));
  const journey = useJourney(start.state, start.found);
  const { state } = journey;
  const layout = layoutOf(state.screen);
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
        <Stage screen={state.screen} order={screensOf(state)}>
          <ScreenOf journey={journey} />
        </Stage>
        <aside className="j-side" aria-label={layout === "live" ? LIVE.map : CARD.heading}>
          <Backdrop notch={placeOf(state)} />
          {layout === "live" && <MapAbove state={state} />}
          <Mover at={layout} hold={layout === "live"} className="j-side-in">
            <BodyCard state={state} onOpen={journey.go} />
          </Mover>
          {layout === "live" && <MapBeside journey={journey} />}
          {layout === "flow" && <WhatIsPublic state={state} />}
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
          <WhatIsPublic state={state} />
        </Sheet>
      )}
    </div>
  );
}
