import { expect, test } from "vitest";

import { linkReferences, referenceOf } from "./references";

const HOME = "https://github.com/acme/shop";
const repositories = [{ url: HOME, name: "acme/shop", projects: [{ id: 1, name: "shop" }] }];

test("links the numbers GitHub would link", () => {
  expect(linkReferences("Closes #12, see (#3) and acme/site#4.", HOME)).toBe(
    `Closes [#12](${HOME}/issues/12), see ([#3](${HOME}/issues/3)) and [acme/site#4](https://github.com/acme/site/issues/4).`,
  );
});

test("leaves code, links, tags and colors as they are", () => {
  const kept = [
    "`#12`",
    "```\ncolor: #123456\n#12\n```",
    "[#12](https://example.com)",
    `${HOME}/issues/1#12`,
    '<a href="#12">',
    "color #12ab34",
    "## Title",
    "a#12",
  ].join("\n");
  expect(linkReferences(kept, HOME)).toBe(kept);
});

test("knows the address of what the page can show", () => {
  expect(referenceOf(`${HOME}/pull/7#discussion_r1`, repositories)?.number).toBe(7);
  expect(referenceOf("https://github.com/Acme/Shop/issues/8", repositories)?.number).toBe(8);
  expect(referenceOf("https://github.com/acme/other/issues/8", repositories)).toBeNull();
  expect(referenceOf(`${HOME}/pull/7/files`, repositories)).toBeNull();
});
