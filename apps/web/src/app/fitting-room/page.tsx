import { Suspense } from "react";
import { FittingRoomPage } from "../../modules/studio/fitting-room/FittingRoomPage";

export const metadata = { title: "试衣间" };

export default function Page() {
  return <Suspense fallback={null}><FittingRoomPage /></Suspense>;
}
