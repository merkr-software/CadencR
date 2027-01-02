const PR_PATH = "(?:pull|pulls|merge_requests|pull-requests)";
const PR_LINK = new RegExp(`https?:\\/\\/[^\\s)]+?\\/${PR_PATH}\\/(\\d+)`, "i");
const PR_REPO = new RegExp(`^https?:\\/\\/([^/]+)\\/(.+?)\\/(?:-\\/)?${PR_PATH}\\/`, "i");

export interface PrLink {
  /** The link up to its number, without what follows (`/files`, `#discussion…`). */
  url: string;
  number: number;
}

/** The first pull or merge request link of `text`. */
export function findPrLink(text: string): PrLink | null {
  const match = PR_LINK.exec(text);
  return match ? { url: match[0], number: Number(match[1]) } : null;
}

export interface NamedPr {
  number: number;
  /** The link it was named by; null for a bare number. */
  url: string | null;
  /** `#12` or a link can only be a proposal; `12` could be part of a title or a branch. */
  explicit: boolean;
}

/** What was typed names one proposal: its number, or its link. */
export function namedPr(query: string): NamedPr | null {
  const link = findPrLink(query);
  if (link) return { ...link, explicit: true };
  const typed = /^\s*([#!]?)(\d{1,9})\s*$/.exec(query);
  const number = Number(typed?.[2]);
  return typed && number > 0 ? { url: null, number, explicit: typed[1] !== "" } : null;
}

/** `host/owner/repo` of a forge link, for comparing a pasted link to the repo's. */
function repoOf(url: string): string {
  const match = PR_REPO.exec(url);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : "";
}

export function isSameRepoLink(a: string, b: string): boolean {
  return repoOf(a) === repoOf(b);
}
