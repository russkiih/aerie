import { Composition, registerRoot } from "remotion";
import { FPS, H, W } from "./kit.jsx";
import { KnowFirst, LENGTH } from "./KnowFirst.jsx";
import { AskWhy, LENGTH as ASK } from "./AskWhy.jsx";

const size = { width: W, height: H, fps: FPS };
registerRoot(() => (
  <>
    <Composition id="know-first" component={KnowFirst} durationInFrames={LENGTH} {...size} />
    <Composition id="ask-claude" component={AskWhy} durationInFrames={ASK} {...size} />
  </>
));
