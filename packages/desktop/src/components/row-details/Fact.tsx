import type { ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One line of the details: a glyph in the color of its kind, then its text, wrapping rather than cut. */
export function Fact({
  icon,
  iconClassName,
  className,
  children,
}: {
  icon: ReactElement;
  iconClassName?: string;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <li className="flex items-start gap-2 leading-4">
      <span
        aria-hidden
        className={cn(
          "inline-flex h-4 w-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5",
          iconClassName,
        )}
      >
        {icon}
      </span>
      <div className={cn("min-w-0 flex-1 break-words", className)}>{children}</div>
    </li>
  );
}

/** A sentence about a number, which is what the eye looks for in it. */
export function CountFact({
  count,
  sentence,
  ...glyph
}: {
  count: number;
  /** In the interface's language, `count` included wherever that language puts it. */
  sentence: string;
  icon: ReactElement;
  iconClassName: string;
}): ReactElement {
  const figure = String(count);
  const at = sentence.indexOf(figure);
  return (
    <Fact {...glyph} className="text-muted-foreground">
      {at < 0 ? (
        sentence
      ) : (
        <>
          {sentence.slice(0, at)}
          <span className="font-semibold text-foreground tabular-nums">{figure}</span>
          {sentence.slice(at + figure.length)}
        </>
      )}
    </Fact>
  );
}
