import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
for (const path of ["src/commands/video_studio/mod.rs", "src/commands/video_studio/publisher.rs", "src/lib.rs", "build.rs", "permissions/app.toml"]) {
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  assert.doesNotMatch(source, /video_studio_(publish\b|fill_caption)|publisher::(upload|fill_caption)|publisher\.js|WebviewWindowBuilder.*video-publisher/, path);
  if (!path.endsWith("publisher.rs")) assert.match(source, /video_studio_review_text/, path);
}
