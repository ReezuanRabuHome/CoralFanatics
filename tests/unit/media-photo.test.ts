import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { MediaPhoto } from "@/components/MediaPhoto";

const photo = { keyBase: "seed/acropora-lime-00f3eecab5d8", width: 2000, height: 1708, alt: "Lime Acropora CF-SPS-0146" };
const html = (props: Parameters<typeof MediaPhoto>[0]) => renderToStaticMarkup(createElement(MediaPhoto, props));

describe("MediaPhoto", () => {
  test("a WebP srcset over the sizes that exist, a JPEG fallback, lazy, with the fade and crop of Photo", () => {
    const out = html({ photo, sizes: "50vw" });
    const k = `/media/${photo.keyBase}`;
    expect(out).toContain(
      `<source type="image/webp" srcSet="${k}/400.webp 400w, ${k}/600.webp 600w, ${k}/1000.webp 1000w, ${k}/1600.webp 1600w" sizes="50vw"/>`,
    );
    expect(out).toContain(`src="${k}/1000.jpg"`);
    expect(out).toContain(`srcSet="${k}/400.jpg 400w, ${k}/600.jpg 600w, ${k}/1000.jpg 1000w, ${k}/1600.jpg 1600w"`);
    expect(out).not.toContain("2400");
    expect(out).toContain('alt="Lime Acropora CF-SPS-0146"');
    expect(out).toContain('loading="lazy"');
    expect(out).toMatch(/class="img-fade object-cover "/);
    expect(out).toContain('data-loaded="false"');
    expect(out).toContain("aspect-ratio:1 / 1");
  });

  test("priority photos load at once; the alt text can be given; no photo shows the placeholder", () => {
    const top = html({ photo, sizes: "100vw", priority: true, alt: "Lime Acropora, specimen CF-SPS-0146", ratio: "1 / 0.86" });
    expect(top).toContain('loading="eager"');
    expect(top).toContain('fetchPriority="high"');
    expect(top).toContain('alt="Lime Acropora, specimen CF-SPS-0146"');
    expect(top).toContain("aspect-ratio:1 / 0.86");
    const none = html({ sizes: "50vw", alt: "Ocellaris Clownfish, representative photo" });
    expect(none).not.toContain("<img");
    expect(none).toContain("Ocellaris Clownfish, representative photo");
  });
});
