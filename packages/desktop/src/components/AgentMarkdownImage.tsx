import { useUiTranslation } from "@/lib/i18n/ui";
/**
 * Images an agent posts in chat by local path — typically a QA screenshot,
 * `![after](/tmp/qa/after.png)`. Every local source loads through the service
 * (see `agent-image-blob.ts`), so it renders the same in the local window and
 * over remote access.
 */
import { useCallback, useContext, useId, useMemo, type ReactElement, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  DecodedMarkdownImage,
  isDirectSource,
  MarkdownImageProvider,
  PlainMarkdownImage,
  ProxiedMarkdownImage,
  type MarkdownImageProps,
} from "@/components/markdown-image";
import {
  ConversationImagesContext,
  imageFileName,
  MessageIdContext,
  openConversationImages,
} from "@/components/image-lightbox/conversation-gallery";
import { ImageFigure } from "@/components/image-lightbox/ImageFigure";
import { agentImageKey, inlineImageSizeKey } from "@/components/markdown-image-size";
import { useInsideMarkdownLink } from "@/components/markdown/markdown-link";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-errors";
import { agentImageBlobQuery } from "@/lib/agent-image-blob";
import { isImageFile, isSvgFile } from "@/lib/file-language";
import { openImageLightbox } from "@/stores/image-lightbox-store";

/** Marks a subtree as one feature's conversation, whose local images it can load. */
export function AgentImageScope({
  featureId,
  children,
}: {
  featureId: number | undefined;
  children: ReactNode;
}): ReactElement {
  if (featureId === undefined) return <>{children}</>;
  return (
    <ConversationImagesContext.Provider value={featureId}>
      <MarkdownImageProvider value={AgentMarkdownImage}>{children}</MarkdownImageProvider>
    </ConversationImagesContext.Provider>
  );
}

/**
 * Whether `src` names an image file on the host: a path or a `file:` URL with
 * an extension the service serves. Web and protocol-relative URLs are not.
 */
export function isLocalImageSource(src: string): boolean {
  if (src.startsWith("//")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(src)?.[1];
  if (scheme !== undefined && scheme.toLowerCase() !== "file") return false;
  return isImageFile(src) || isSvgFile(src);
}

/**
 * Images whose size is not remembered: Chromium reports a fallback natural
 * size (fitted in 300×150) for an SVG that declares none, which pinned as its
 * box would shrink a diagram that fills the line.
 */
const SVG_TYPE = "image/svg+xml";

function dataUrlMediaType(src: string): string | undefined {
  return /^data:([^;,]+)/i.exec(src)?.[1];
}

function AgentMarkdownImage(props: MarkdownImageProps): ReactElement {
  const featureId = useContext(ConversationImagesContext);
  const insideLink = useInsideMarkdownLink();
  if (featureId !== null && props.src && isLocalImageSource(props.src)) {
    return (
      <LocalAgentImage {...props} featureId={featureId} src={props.src} insideLink={insideLink} />
    );
  }
  if (!insideLink && props.src && isDirectSource(props.src)) {
    return <DirectAgentImage {...props} src={props.src} />;
  }
  return <PlainMarkdownImage {...props} />;
}

function DirectAgentImage(props: MarkdownImageProps & { src: string }): ReactElement {
  const id = useId();
  const onExpand = useCallback(() => {
    openImageLightbox(
      [
        {
          id: `agent-direct-image:${id}`,
          src: props.src,
          alt: props.alt ?? "",
          mediaType: dataUrlMediaType(props.src),
        },
      ],
      0,
    );
  }, [id, props.alt, props.src]);
  // An inline source is its own identity; its size is kept for the session only.
  const sizeKey = useMemo(
    () => (dataUrlMediaType(props.src) === SVG_TYPE ? undefined : inlineImageSizeKey(props.src)),
    [props.src],
  );
  const image = (
    <DecodedMarkdownImage key={props.src} {...props} onExpand={onExpand} sizeKey={sizeKey} />
  );
  if (!props.standing) return image;
  return (
    <ImageFigure
      standing={props.standing}
      src={props.src}
      mediaType={dataUrlMediaType(props.src)}
      onExpand={onExpand}
    >
      {image}
    </ImageFigure>
  );
}

function LocalAgentImage({
  featureId,
  insideLink,
  ...props
}: MarkdownImageProps & {
  featureId: number;
  src: string;
  insideLink: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const query = useQuery({
    ...agentImageBlobQuery(featureId, props.src),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // A missing file stays missing, even when its row remounts. Only "not
    // referenced" earns one retry: the image can render a beat before the
    // message that shows it is persisted.
    retryOnMount: false,
    retry: (failureCount, error) =>
      failureCount < 1 && apiErrorCode(error) === "IMAGE_NOT_REFERENCED",
    retryDelay: 500,
  });
  const url = useObjectUrl(query.data);
  const errorMessage = query.error
    ? apiErrorMessage(
        query.error,
        t(
          "conversation.stream.agentMarkdownImage.couldNotLoadThisImage",
          "Could not load this image",
        ),
      )
    : null;
  // Names this image for the lightbox and for its remembered size.
  const imageKey = agentImageKey(featureId, props.src);
  const messageId = useContext(MessageIdContext);
  const fileName = imageFileName(props.src);
  const onExpand = useCallback(() => {
    const blob = query.data;
    if (!blob) return;
    openConversationImages({
      featureId,
      messageId,
      shown: { kind: "posted", src: props.src, alt: props.alt ?? "" },
      images: [
        {
          id: imageKey,
          src: null,
          blob,
          alt: props.alt || fileName || "",
          title: props.alt || undefined,
          fileName,
          mediaType: blob.type || undefined,
        },
      ],
    });
  }, [featureId, fileName, imageKey, messageId, props.alt, props.src, query.data]);

  const image = (
    <ProxiedMarkdownImage
      {...props}
      url={url}
      errorMessage={errorMessage}
      onExpand={insideLink ? undefined : onExpand}
      sizeKey={isSvgFile(props.src) ? undefined : imageKey}
    />
  );
  if (!props.standing) return image;
  return (
    <ImageFigure
      standing={props.standing}
      src={errorMessage === null ? url : null}
      fileName={fileName}
      mediaType={query.data?.type}
      onExpand={onExpand}
    >
      {image}
    </ImageFigure>
  );
}
