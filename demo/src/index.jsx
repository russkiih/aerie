import { Composition, registerRoot } from "remotion";
import { WhatHappened } from "./WhatHappened.jsx";
import { AskClaude } from "./AskClaude.jsx";

const size = { width: 720, height: 900, fps: 30 };
registerRoot(() => (
  <>
    <Composition id="what-happened" component={WhatHappened} durationInFrames={300} {...size} />
    <Composition id="ask-claude" component={AskClaude} durationInFrames={390} {...size} />
  </>
));
