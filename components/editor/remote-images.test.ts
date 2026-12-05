import { describe, expect, it } from "vitest";
import { countRemoteImages, messageFrameCsp, withRemoteImages } from "./remote-images";

const HTML =
  '<p>Hi</p><img alt="logo" data-remote-src="https://news.example/logo.png?u=1&amp;t=2" width="120">' +
  '<img src="/api/attachments/7f347f92-1911-41a7-aeef-ed57dfd677c5" alt="screenshot">' +
  '<img data-remote-src="http://plain.example/pixel.gif">';

describe("remote images", () => {
  it("counts only https images waiting to be shown", () => {
    expect(countRemoteImages(HTML)).toBe(1);
    expect(countRemoteImages("<p>No images</p>")).toBe(0);
  });

  it("switches https images on, leaves inline attachments and http ones alone", () => {
    const out = withRemoteImages(HTML);
    expect(out).toContain('<img alt="logo" src="https://news.example/logo.png?u=1&amp;t=2" width="120">');
    expect(out).toContain('<img src="/api/attachments/7f347f92-1911-41a7-aeef-ed57dfd677c5" alt="screenshot">');
    expect(out).toContain('<img data-remote-src="http://plain.example/pixel.gif">');
  });

  it("allows other sites' images in the frame only after Show images", () => {
    expect(messageFrameCsp(false)).toBe("default-src 'none'; img-src data: 'self'; style-src 'unsafe-inline'");
    expect(messageFrameCsp(true)).toContain("img-src data: 'self' https:;");
  });
});
