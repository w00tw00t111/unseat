import { describe, expect, it } from "vitest";
import { publicArticleUrl } from "./links";

describe("publicArticleUrl", () => {
  it("prefers APP_URL and trims trailing slashes", () => {
    expect(publicArticleUrl("a1", { APP_URL: "https://help.acme.example/", VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app" })).toBe(
      "https://help.acme.example/help/a1",
    );
  });
  it("falls back to the Vercel production domain", () => {
    expect(publicArticleUrl("a1", { VERCEL_PROJECT_PRODUCTION_URL: "unseat-demo.vercel.app" })).toBe("https://unseat-demo.vercel.app/help/a1");
  });
  it("uses this deployment's URL when there is no production domain", () => {
    expect(publicArticleUrl("a1", { VERCEL_URL: "unseat-git-preview.vercel.app" })).toBe("https://unseat-git-preview.vercel.app/help/a1");
  });
  it("returns null with none, so the title is shown without a link", () => {
    expect(publicArticleUrl("a1", {})).toBeNull();
  });
});
