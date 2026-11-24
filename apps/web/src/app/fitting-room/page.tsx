import { Suspense } from "react";
import { FittingRoomPage } from "../../modules/studio/fitting-room/FittingRoomPage";

export default function Page() {
  return <Suspense fallback={null}><FittingRoomPage /></Suspense>;
}
