# Landing page films

The two short films on the landing page, made with [Remotion](https://www.remotion.dev)
and three.js. Every project name and number in them is invented. The words on
the big card in `KnowFirst.jsx` follow `web/lib/insights.mjs`; change both together.

```
cd demo && npm ci && npm run render
```

This writes each film, its first frame and a still image to `web/public/clips`.
It takes about ten minutes and needs no graphics card. Set `CHROME_PATH` to use
a Chrome you already have, and `STILLS_ONLY=1` to redo only the images.

Remotion only runs here, never on the site. Its licence is free for individuals
and companies of up to three people; larger companies need their own.
