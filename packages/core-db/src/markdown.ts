import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { ContentDataError } from "./db.js";

const uuidPattern = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const assetPattern = new RegExp(`^asset:(${uuidPattern})$`, "i");
const contentId = new RegExp(`^${uuidPattern}$`, "i");
const linkBase = "https://content.invalid";

export function isContentId(value: string) {
  return contentId.test(value);
}

type Node = {
  type: string;
  url?: string;
  lang?: string | null;
  value?: string;
  children?: Node[];
};

function parseMarkdown(body: string) {
  return fromMarkdown(body, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
}

function collectAssets(node: Node, ids: Set<string>, inSpoiler = false) {
  if (node.type === "code" && node.lang === "spoiler") {
    if (inSpoiler) {
      throw new ContentDataError(
        "VALIDATION_FAILED",
        "Spoiler blocks cannot be nested.",
      );
    }
    collectAssets(parseMarkdown(node.value ?? ""), ids, true);
    return;
  }
  if (node.type === "html") {
    throw new ContentDataError(
      "VALIDATION_FAILED",
      "Markdown must use text and Markdown syntax.",
    );
  }
  if (node.url !== undefined) {
    const url = node.url.trim();
    const asset = assetPattern.exec(url);
    if (asset) {
      ids.add(asset[1].toLowerCase());
    } else if (
      url.startsWith("//") ||
      /[\p{Cc} \\]/u.test(url) ||
      !URL.canParse(url, linkBase) ||
      (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(url) &&
        !/^(https?:\/\/|mailto:)/i.test(url))
    ) {
      throw new ContentDataError(
        "VALIDATION_FAILED",
        "Markdown contains an unsupported link.",
      );
    } else if (new URL(url, linkBase).pathname.startsWith("/media/content/")) {
      throw new ContentDataError(
        "VALIDATION_FAILED",
        "Reference managed media by its asset ID.",
      );
    }
  }

  for (const child of node.children ?? []) collectAssets(child, ids, inSpoiler);
}

export function markdownAssets(body: string) {
  const ids = new Set<string>();
  collectAssets(parseMarkdown(body), ids);
  return [...ids].sort();
}
