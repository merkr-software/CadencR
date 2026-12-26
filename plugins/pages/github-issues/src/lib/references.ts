import { createContext } from "react";

import type { Repository } from "./repositories";

/** An issue or a pull request named by its number: GitHub counts both together. */
export interface Reference {
  repository: Repository;
  number: number;
}

/** Shows it here. `false` when the address is of something this page does not have. */
export const OpenReference = createContext<(url: string) => boolean>(() => false);

/** What already has a meaning of its own: code, links, HTML tags, addresses. */
const KEPT =
  /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|!?\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])|<[^>\n]*>|https?:\/\/\S+)/;
const NUMBER = /(^|[\s([{,;:])((?:[\w-]+\/[\w.-]+)?)#(\d{1,9})\b/g;

/** Makes links of `#12` and `owner/name#12`, as GitHub shows them. */
export function linkReferences(markdown: string, repositoryUrl: string): string {
  const site = repositoryUrl.split("/").slice(0, 3).join("/");
  return markdown
    .split(KEPT)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(NUMBER, (_, before: string, name: string, number: string) => {
            const home = name ? `${site}/${name}` : repositoryUrl;
            return `${before}[${name}#${number}](${home}/issues/${number})`;
          }),
    )
    .join("");
}

export function referenceOf(url: string, repositories: Repository[]): Reference | null {
  const found = /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/(?:issues|pull)\/(\d{1,9})\/?(?:[?#].*)?$/.exec(
    url,
  );
  const [, home, number] = found ?? [];
  if (!home || !number) return null;
  const repository = repositories.find((one) => one.url.toLowerCase() === home.toLowerCase());
  return repository ? { repository, number: Number(number) } : null;
}
