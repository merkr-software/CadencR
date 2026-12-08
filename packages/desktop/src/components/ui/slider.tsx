import * as React from "react";
import { Slider as SliderPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

interface SliderProps extends React.ComponentProps<typeof SliderPrimitive.Root> {
  /**
   * Props for every thumb. The thumb is the element with `role="slider"`, so
   * an accessible name (`aria-label`) or a spoken value (`aria-valuetext`) has
   * to reach it rather than the root.
   */
  thumbProps?: React.ComponentProps<typeof SliderPrimitive.Thumb>;
}

function Slider({ className, thumbProps, ...props }: SliderProps) {
  const thumbs = (props.value ?? props.defaultValue ?? [props.min ?? 0]).length;
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        "relative flex w-full touch-none items-center select-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-primary/20"
      >
        <SliderPrimitive.Range data-slot="slider-range" className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      {Array.from({ length: thumbs }, (_, index) => (
        <SliderPrimitive.Thumb
          key={index}
          data-slot="slider-thumb"
          {...thumbProps}
          className={cn(
            "block size-4 shrink-0 rounded-full border border-primary bg-background shadow-sm transition-[color,box-shadow] outline-none hover:ring-4 hover:ring-ring/50 focus-visible:ring-4 focus-visible:ring-control-focus-ring disabled:pointer-events-none",
            thumbProps?.className,
          )}
        />
      ))}
    </SliderPrimitive.Root>
  );
}

export { Slider };
